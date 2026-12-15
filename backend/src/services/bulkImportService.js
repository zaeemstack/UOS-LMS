import fs from 'fs';
import crypto from 'node:crypto';
import csv from 'csv-parser';
import bcrypt from 'bcryptjs';
import prisma from '../config/db.js';
import {
  buildTeacherLookupIndex,
  resolveOrCreateTeacher,
} from '../utils/teacherMatcher.js';
import { sectionMatchKey } from '../utils/sectionNames.js';

/**
 * Pre-computes a password hash once in memory to avoid hashing 100,000 times.
 * Uses DEFAULT_IMPORT_PASSWORD if provided, otherwise a cryptographically random temporary secret.
 */
let cachedDefaultPasswordHash = null;
async function getDefaultPasswordHash() {
  if (!cachedDefaultPasswordHash) {
    const tempSecret = process.env.DEFAULT_IMPORT_PASSWORD || crypto.randomBytes(12).toString('base64url');
    cachedDefaultPasswordHash = await bcrypt.hash(tempSecret, 10);
  }
  return cachedDefaultPasswordHash;
}

/**
 * High-Speed Bulk Teacher Import from CSV
 */
export async function importTeachersFromCsv(filePath) {
  const defaultPassword = await getDefaultPasswordHash();
  const rows = [];

  // Auto-detect delimiter (comma, tab, or semicolon) from first non-empty line
  let separator = ',';
  try {
    const firstChunk = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const firstLine = firstChunk.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    if (firstLine.includes('\t')) separator = '\t';
    else if (firstLine.includes(';') && !firstLine.includes(',')) separator = ';';
  } catch (_) {}

  return new Promise((resolve, reject) => {
    fs.createReadStream(filePath)
      .pipe(csv({ separator }))
      .on('data', (data) => rows.push(data))
      .on('error', (err) => reject(err))
      .on('end', async () => {
        try {
          let count = 0;
          const errors = [];

          // Pre-fetch all departments for quick in-memory mapping
          const depts = await prisma.department.findMany();
          const deptMap = new Map(depts.map((d) => [d.code.toUpperCase(), d.id]));

          for (const row of rows) {
            try {
              const fullName = row.fullName?.trim();
              const email = row.email?.toLowerCase().trim();
              const employeeId = row.employeeId?.trim();
              const deptCode = (row.departmentCode || 'CS').toUpperCase().trim();

              if (!fullName || !email || !employeeId) continue;

              let deptId = deptMap.get(deptCode);
              if (!deptId) {
                const newDept = await prisma.department.create({
                  data: { name: `Department of ${deptCode}`, code: deptCode },
                });
                deptMap.set(deptCode, newDept.id);
                deptId = newDept.id;
              }

              await prisma.user.upsert({
                where: { email },
                update: { fullName, employeeOrRollId: employeeId, departmentId: deptId },
                create: {
                  email,
                  passwordHash: defaultPassword,
                  fullName,
                  employeeOrRollId: employeeId,
                  role: 'TEACHER',
                  departmentId: deptId,
                },
              });
              count++;
            } catch (rowErr) {
              errors.push({ row, error: rowErr.message });
            }
          }

          resolve({ total: rows.length, imported: count, errors });
        } catch (err) {
          reject(err);
        }
      });
  });
}

/**
 * High-Speed Bulk Student Import from CSV (Optimized for 1 Lakh+ Students)
 */
export async function importStudentsFromCsv(filePath) {
  const defaultPassword = await getDefaultPasswordHash();
  const rows = [];

  // Auto-detect delimiter (comma, tab, or semicolon) from first non-empty line
  let separator = ',';
  try {
    const firstChunk = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const firstLine = firstChunk.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    if (firstLine.includes('\t')) separator = '\t';
    else if (firstLine.includes(';') && !firstLine.includes(',')) separator = ';';
  } catch (_) {}

  return new Promise((resolve, reject) => {
    fs.createReadStream(filePath)
      .pipe(csv({ separator }))
      .on('data', (data) => rows.push(data))
      .on('error', (err) => reject(err))
      .on('end', async () => {
        try {
          let count = 0;
          const errors = [];

          // Pre-cache departments and sections
          const depts = await prisma.department.findMany();
          const deptMap = new Map(depts.map((d) => [d.code.toUpperCase(), d.id]));

          const sections = await prisma.section.findMany();
          const sectionMap = new Map(sections.map((s) => [s.name.toUpperCase(), s.id]));

          // Process in batches of 500
          const BATCH_SIZE = 500;
          for (let i = 0; i < rows.length; i += BATCH_SIZE) {
            const chunk = rows.slice(i, i + BATCH_SIZE);

            for (const row of chunk) {
              try {
                // Flexible header resolution for CSV imports
                const findField = (keys) => {
                  for (const k of Object.keys(row)) {
                    const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (keys.some((target) => norm === target || norm.includes(target))) {
                      const val = row[k];
                      if (val && typeof val === 'string' && val.trim()) return val.trim();
                    }
                  }
                  return '';
                };

                const rollNumber = (row.rollNumber || findField(['rollnumber', 'rollno', 'roll', 'regno', 'reg', 'seat', 'urn', 'id'])).toUpperCase();
                const fullName = row.fullName || findField(['fullname', 'name', 'studentname', 'student']);
                const sectionName = (row.sectionName || findField(['sectionname', 'section', 'sec']) || 'BSCS-6A').toUpperCase();
                const academicYear = row.academicYear || findField(['academicyear', 'session', 'batch', 'year']) || '2025-2026';
                const deptCode = (row.departmentCode || findField(['departmentcode', 'deptcode', 'dept', 'class', 'degree', 'program']) || 'CS').toUpperCase();
                const email = (row.email || findField(['email', 'studentemail']) || `${rollNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}@student.uos.edu.pk`).toLowerCase();

                if (!rollNumber || !fullName) continue;

                // Department resolution
                let deptId = deptMap.get(deptCode);
                if (!deptId) {
                  const newDept = await prisma.department.create({
                    data: { name: `Department of ${deptCode}`, code: deptCode },
                  });
                  deptMap.set(deptCode, newDept.id);
                  deptId = newDept.id;
                }

                // Section resolution
                const secKey = `${sectionName}_${academicYear}`;
                let secId = sectionMap.get(secKey) || sectionMap.get(sectionName);
                if (!secId) {
                  const newSec = await prisma.section.create({
                    data: {
                      name: sectionName,
                      semester: 1,
                      academicYear,
                      departmentId: deptId,
                    },
                  });
                  sectionMap.set(secKey, newSec.id);
                  sectionMap.set(sectionName, newSec.id);
                  secId = newSec.id;
                }

                // Upsert student
                const studentUser = await prisma.user.upsert({
                  where: { email },
                  update: { fullName, employeeOrRollId: rollNumber, departmentId: deptId },
                  create: {
                    email,
                    passwordHash: defaultPassword,
                    fullName,
                    employeeOrRollId: rollNumber,
                    role: 'STUDENT',
                    departmentId: deptId,
                  },
                });

                // Link to section
                await prisma.studentSection.upsert({
                  where: {
                    studentId_sectionId: {
                      studentId: studentUser.id,
                      sectionId: secId,
                    },
                  },
                  update: {},
                  create: {
                    studentId: studentUser.id,
                    sectionId: secId,
                  },
                });

                count++;
              } catch (rowErr) {
                errors.push({ row, error: rowErr.message });
              }
            }
          }

          resolve({ total: rows.length, imported: count, errors: errors.slice(0, 20) });
        } catch (err) {
          reject(err);
        }
      });
  });
}

/**
 * High-Speed Bulk Timetable Import from CSV
 * Supports teacher matching by name (or email/ID), auto-creates teachers if missing,
 * and handles all 8 semesters and multiple sections in a single CSV upload.
 */
export async function importTimetableFromCsv(filePath, versionName = 'v2.0') {
  const defaultPassword = await getDefaultPasswordHash();
  const rows = [];

  // Auto-detect delimiter (comma, tab, or semicolon) from first non-empty line
  let separator = ',';
  try {
    const firstChunk = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const firstLine = firstChunk.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    if (firstLine.includes('\t')) separator = '\t';
    else if (firstLine.includes(';') && !firstLine.includes(',')) separator = ';';
  } catch (_) {}

  return new Promise((resolve, reject) => {
    fs.createReadStream(filePath)
      .pipe(csv({ separator }))
      .on('data', (data) => rows.push(data))
      .on('error', (err) => reject(err))
      .on('end', async () => {
        try {
          let count = 0;
          const errors = [];

          // 1. Pre-cache reference data for instant lookup
          const [depts, courses, sections, rooms, teacherIndex] = await Promise.all([
            prisma.department.findMany(),
            prisma.course.findMany(),
            prisma.section.findMany({
              include: {
                department: { select: { code: true } },
                _count: { select: { students: true } },
              },
            }),
            prisma.room.findMany(),
            buildTeacherLookupIndex(),
          ]);

          // Sort sections so ones with enrolled students come first
          const sortedSections = [...sections].sort((a, b) => (b._count?.students || 0) - (a._count?.students || 0));
          const deptMap = new Map(depts.map((d) => [d.code.toUpperCase(), d.id]));
          const courseMap = new Map(courses.map((c) => [c.code.toUpperCase(), c.id]));
          const sectionMap = new Map(sortedSections.map((s) => [`${s.name.toUpperCase()}_${s.academicYear}`, s.id]));
          const sectionByNameMap = new Map();
          sortedSections.forEach((s) => {
            const key = s.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
            const smart = sectionMatchKey(s.name, s.department?.code || '');
            if (!sectionByNameMap.has(key)) sectionByNameMap.set(key, s.id);
            if (smart && !sectionByNameMap.has(smart)) sectionByNameMap.set(smart, s.id);
          });
          const roomMap = new Map(rooms.map((r) => [r.roomNumber.toUpperCase(), r.id]));

          const getCsvCol = (row, keys) => {
            for (const k of Object.keys(row)) {
              const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
              if (keys.includes(norm)) {
                const val = row[k];
                if (val !== undefined && val !== null && String(val).trim()) return String(val).trim();
              }
            }
            return '';
          };

          for (const row of rows) {
            try {
              const day = (getCsvCol(row, ['dayofweek', 'day']) || 'MONDAY').toUpperCase();
              let startTime = getCsvCol(row, ['starttime', 'start', 'from']);
              let endTime = getCsvCol(row, ['endtime', 'end', 'to']);
              if (!startTime || !endTime) {
                const combinedTime = getCsvCol(row, ['time', 'timeslot', 'slot', 'timing']);
                const tMatch = combinedTime.match(/(\d{1,2}:\d{2})\s*(?:-|–|to|\/)\s*(\d{1,2}:\d{2})/i);
                if (tMatch) {
                  startTime = startTime || tMatch[1];
                  endTime = endTime || tMatch[2];
                }
              }
              const courseCode = (getCsvCol(row, ['coursecode', 'subjectcode', 'course', 'subject']) || 'CS-101').toUpperCase();
              const courseTitle = getCsvCol(row, ['coursetitle', 'subjecttitle', 'subjectname', 'title']) || courseCode;
              const sectionName = (getCsvCol(row, ['sectionname', 'section', 'class']) || 'BSCS-1A').toUpperCase();
              const semester = parseInt(getCsvCol(row, ['semester', 'sem']) || '1', 10) || 1;
              const explicitYear = getCsvCol(row, ['academicyear', 'session', 'year']);
              const academicYear = explicitYear || '2026-2027';
              const deptCode = (getCsvCol(row, ['departmentcode', 'deptcode', 'dept', 'department']) || 'CS').toUpperCase();
              const teacherName = getCsvCol(row, ['teachername', 'teacher', 'instructorname', 'instructor', 'faculty']);
              const teacherEmail = getCsvCol(row, ['teacheremail', 'email']).toLowerCase();
              const teacherIdCode = getCsvCol(row, ['teacheremployeeid', 'employeeid', 'empid']).toUpperCase();
              const roomNumber = (getCsvCol(row, ['roomnumber', 'classroom', 'room']) || 'LH-01').toUpperCase();
              const building = getCsvCol(row, ['building', 'block']) || 'Academic Block';

              if (!day || !startTime || !endTime || !sectionName || (!teacherName && !teacherEmail && !teacherIdCode)) {
                continue;
              }

              // Resolve Department
              let deptId = deptMap.get(deptCode);
              if (!deptId) {
                const newDept = await prisma.department.create({
                  data: { name: `Department of ${deptCode}`, code: deptCode },
                });
                deptMap.set(deptCode, newDept.id);
                deptId = newDept.id;
              }

              // 1. Resolve Course
              let courseId = courseMap.get(courseCode);
              if (!courseId) {
                const newCourse = await prisma.course.create({
                  data: { code: courseCode, title: courseTitle, departmentId: deptId },
                });
                courseMap.set(courseCode, newCourse.id);
                courseId = newCourse.id;
              }

              // 2. Resolve Section (prefer existing section with enrolled students when year omitted)
              const sectionKey = `${sectionName}_${academicYear}`;
              const sectionCompact = sectionName.replace(/[^A-Z0-9]/g, '');
              let sectionId = explicitYear
                ? (sectionMap.get(sectionKey) || sectionByNameMap.get(sectionCompact))
                : (sectionByNameMap.get(sectionCompact) || sectionMap.get(sectionKey));
              if (!sectionId) {
                const newSec = await prisma.section.create({
                  data: { name: sectionName, semester, academicYear, departmentId: deptId },
                });
                sectionMap.set(sectionKey, newSec.id);
                if (!sectionByNameMap.has(sectionCompact)) sectionByNameMap.set(sectionCompact, newSec.id);
                sectionId = newSec.id;
              }

              // 3. Resolve Room
              let roomId = roomMap.get(roomNumber);
              if (!roomId) {
                const newRoom = await prisma.room.create({
                  data: { roomNumber, building, floor: 1 },
                });
                roomMap.set(roomNumber, newRoom.id);
                roomId = newRoom.id;
              }

              // 4. Resolve Teacher (smart match across TEACHER/HOD/ADMIN before creating)
              const teacher = await resolveOrCreateTeacher({
                index: teacherIndex,
                teacherName,
                teacherEmail,
                teacherIdCode,
                departmentId: deptId,
                defaultPasswordHash: defaultPassword,
              });

              // 5. Create Timetable Slot
              await prisma.timetableSlot.create({
                data: {
                  dayOfWeek: day,
                  startTime,
                  endTime,
                  courseId,
                  sectionId,
                  teacherId: teacher.id,
                  roomId,
                  timetableVersion: versionName,
                  isActive: true,
                },
              });

              count++;
            } catch (rowErr) {
              errors.push({ row, error: rowErr.message });
            }
          }

          resolve({ total: rows.length, imported: count, errors: errors.slice(0, 20) });
        } catch (err) {
          reject(err);
        }
      });
  });
}

