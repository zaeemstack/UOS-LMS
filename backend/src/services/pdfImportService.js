import fs from 'fs';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '../config/db.js';
import {
  buildTeacherLookupIndex,
  isRoomLikeText,
  matchExistingTeacher,
  resolveOrCreateTeacher,
  sanitizeTeacherCandidate,
} from '../utils/teacherMatcher.js';
import { normalizeAscSectionName, sectionMatchKey } from '../utils/sectionNames.js';

// Polyfills required for pdf-parse / pdfjs-dist in headless Node.js
if (typeof globalThis.DOMMatrix === 'undefined') {
  globalThis.DOMMatrix = class DOMMatrix {};
}
if (typeof globalThis.ImageData === 'undefined') {
  globalThis.ImageData = class ImageData {};
}
if (typeof globalThis.Path2D === 'undefined') {
  globalThis.Path2D = class Path2D {};
}

let cachedDefaultPasswordHash = null;
async function getDefaultPasswordHash() {
  if (!cachedDefaultPasswordHash) {
    const tempSecret = process.env.DEFAULT_IMPORT_PASSWORD || crypto.randomBytes(12).toString('base64url');
    cachedDefaultPasswordHash = await bcrypt.hash(tempSecret, 10);
  }
  return cachedDefaultPasswordHash;
}

const VALID_DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

// Day coordinate bands in aSc Timetables (points from bottom y=0 to top y=595)
const ASC_DAYS = [
  { name: 'MONDAY', yMin: 403, yMax: 498 },
  { name: 'TUESDAY', yMin: 310, yMax: 403 },
  { name: 'WEDNESDAY', yMin: 216, yMax: 310 },
  { name: 'THURSDAY', yMin: 122, yMax: 216 },
  { name: 'FRIDAY', yMin: 25, yMax: 122 }
];

// Period columns in aSc Timetables (x coordinate bands)
const ASC_PERIODS = [
  { period: 1, startTime: '08:00', endTime: '09:00', xMin: 80, xMax: 142 },
  { period: 2, startTime: '09:00', endTime: '10:00', xMin: 142, xMax: 200 },
  { period: 3, startTime: '10:00', endTime: '11:00', xMin: 200, xMax: 257 },
  { period: 4, startTime: '11:00', endTime: '12:00', xMin: 257, xMax: 315 },
  { period: 5, startTime: '12:00', endTime: '13:00', xMin: 315, xMax: 372 },
  { period: 6, startTime: '13:00', endTime: '14:00', xMin: 372, xMax: 430 },
  { period: 7, startTime: '14:00', endTime: '15:00', xMin: 430, xMax: 487 },
  { period: 8, startTime: '15:00', endTime: '16:00', xMin: 487, xMax: 545 },
  { period: 9, startTime: '16:00', endTime: '17:00', xMin: 545, xMax: 602 },
  { period: 10, startTime: '17:00', endTime: '18:00', xMin: 602, xMax: 660 },
  { period: 11, startTime: '18:00', endTime: '19:00', xMin: 660, xMax: 717 },
  { period: 12, startTime: '19:00', endTime: '20:00', xMin: 717, xMax: 780 }
];

function isRoomText(str) {
  return isRoomLikeText(str) || /\b\d+\.[G\d]+\.[\w-]+|\bSeminar Hall|\bHALL-?\d+|\bLH-?\d+|\bLab\b/i.test(str);
}

function isTeacherLine(str, teacherIndex) {
  if (!str || isRoomText(str)) return false;
  if (/^(dr|prof|mr|ms|mrs|miss|engr|lect|hafiz)\.?\s+/i.test(str.trim())) return true;
  if (/^(ms\.|mr\.|dr\.)[a-z]/i.test(str.trim())) return true; // handles "Ms.Yousra"
  if (teacherIndex && matchExistingTeacher(teacherIndex, { teacherName: str })) return true;
  return false;
}

function normalizeTeacherName(rawName) {
  if (!rawName || rawName.toLowerCase().includes('faculty member')) return 'Faculty Member';
  let clean = sanitizeTeacherCandidate(rawName).replace(/\s+/g, ' ').trim();
  clean = clean.replace(/Muhamma\s+d/gi, 'Muhammad');
  clean = clean.replace(/parmal/gi, 'Parvez');
  clean = clean.replace(/HUSSIAN/gi, 'Hussain');
  // Add space after Dr./Ms./Mr. if missing (e.g. "Ms.Yousra" -> "Ms. Yousra")
  clean = clean.replace(/\b(dr|mr|ms|mrs|prof)\.([a-z])/gi, '$1. $2');

  return clean.split(' ').filter(Boolean).map(part => {
    if (/^(dr|mr|ms|mrs|prof)\.?$/i.test(part)) {
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase().replace(/\.$/, '') + '.';
    }
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }).join(' ');
}

function generateCourseCode(subjectTitle, sectionName = 'CS') {
  const deptPrefix = sectionName.startsWith('PHY') || sectionName.includes('PHY')
    ? 'PHY'
    : sectionName.startsWith('IT')
      ? 'IT'
      : sectionName.startsWith('SE')
        ? 'SE'
        : 'CS';
  const codeMatch = subjectTitle.match(/\b([A-Z]{2,5}[-\s]?\d{3,4}[A-Z]?)\b/i);
  if (codeMatch) return codeMatch[1].replace(/\s+/g, '-').toUpperCase();

  if (/Zero Math/i.test(subjectTitle)) return 'MATH-001';

  const clean = subjectTitle.replace(/\([^)]*\)/g, '').replace(/[^a-zA-Z0-9\s]/g, ' ').trim();
  const words = clean.split(/\s+/).filter(w => !['and', 'of', '&', 'for', 'in', 'to', 'the', 'a', 'an'].includes(w.toLowerCase()));
  const initials = words.map(w => w[0].toUpperCase()).join('');
  return `${deptPrefix}-${initials.slice(0, 6) || '101'}`;
}

function parseCellByClusters(cellItems, teacherIndex = null) {
  if (!cellItems || cellItems.length === 0) return null;

  // Group items into horizontal lines (clusters by Y), sorting each line left-to-right by X
  const sortedByY = [...cellItems].sort((a, b) => b.y - a.y || a.x - b.x);
  const clusters = [];
  let currentCluster = [sortedByY[0]];

  for (let i = 1; i < sortedByY.length; i++) {
    const prev = sortedByY[i - 1];
    const curr = sortedByY[i];
    if (prev.y - curr.y >= 8.5) {
      clusters.push(currentCluster.sort((a, b) => a.x - b.x));
      currentCluster = [curr];
    } else {
      currentCluster.push(curr);
    }
  }
  clusters.push(currentCluster.sort((a, b) => a.x - b.x));

  const lines = clusters.map((c) => c.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean);

  const subjectParts = [];
  const teacherParts = [];
  const roomParts = [];

  for (const line of lines) {
    // Check if a room token is embedded inside a longer line
    const embeddedRoom = line.match(/\b\d+\.[G\d]+\.[\w-]+(?:\s*\([^)]*\))?/i);
    if (isRoomText(line)) {
      roomParts.push(line);
    } else if (isTeacherLine(line, teacherIndex)) {
      if (embeddedRoom) {
        roomParts.push(embeddedRoom[0].trim());
        const cleanedTeacher = line.replace(embeddedRoom[0], '').trim();
        if (cleanedTeacher) teacherParts.push(cleanedTeacher);
      } else {
        teacherParts.push(line);
      }
    } else {
      if (embeddedRoom) {
        roomParts.push(embeddedRoom[0].trim());
        const cleanedSub = line.replace(embeddedRoom[0], '').trim();
        if (cleanedSub) subjectParts.push(cleanedSub);
      } else {
        subjectParts.push(line);
      }
    }
  }

  let subject = subjectParts.join(' ').replace(/\s+/g, ' ').trim();
  let teacher = teacherParts.join(' ').replace(/\s+/g, ' ').trim();
  let room = roomParts[0] ? roomParts[0].replace(/\s+/g, ' ').trim() : '';

  // Fallbacks if classification missed anything
  if (!subject && lines.length > 0) {
    subject = lines.find((l) => !isRoomText(l) && !isTeacherLine(l, teacherIndex)) || lines[0];
  }
  if (!teacher) {
    teacher = 'Faculty Member';
  }
  if (!room) {
    room = 'Academic Block';
  }

  teacher = normalizeTeacherName(teacher);
  if (isRoomText(teacher)) teacher = 'Faculty Member';

  return { subject, teacher, room };
}

/**
 * Picks the actual class/section header on an aSc Timetables page, ignoring PC/user watermarks like "KaranPC".
 */
function detectAscSectionHeader(items, pageNum) {
  const headerItems = items.filter((it) => it.y > 530);
  const noiseRegex = /\b(timetable|generated|asc|university|sahiwal|printed|page|karanpc|hamza|admin|pc|laptop|desktop)\b/i;

  // 1. Prefer explicit academic cohort patterns like "BS.PHY1-A", "CS-BS.CS 1 A", "MPHIL.PHY1", "PhD.PHY1"
  const cohortMatch = headerItems.find((it) =>
    /\b(BS|MS|MPHIL|M\.?PHIL|PHD|MCS|MSC|BBA|BE)[.\-\s]*(PHY|CS|IT|SE|MATH|CHEM|BIO|ENG|EE|ME|CE)?[.\-\s]*\d*/i.test(it.str) &&
    !/timetable/i.test(it.str)
  );

  // 2. Fallback: first non-noise header item that isn't just a short computer username
  const fallback = headerItems.find((it) => {
    const s = it.str.trim();
    if (!s || noiseRegex.test(s)) return false;
    if (/^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}$/.test(s)) return false; // date
    return s.length >= 3;
  });

  const rawSection = (cohortMatch || fallback)?.str || `Section P${pageNum}`;
  return normalizeAscSectionName(rawSection) || `P${pageNum}`;
}

/**
 * High-accuracy aSc Timetables parser (Page-by-page grid extraction)
 */
async function parseAscTimetable(parser, defaultPassword, defaultDeptId, deptMap, courseMap, sectionMap, roomMap, teacherIndex, versionName = 'v2.0') {
  const numPages = parser.doc.numPages;
  console.log(`[PDF Import - aSc Parser] Detected aSc Timetables format across ${numPages} pages.`);

  let importedCount = 0;
  const errors = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    try {
      const page = await parser.doc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const items = textContent.items
        .filter(it => it.str && it.str.trim().length > 0)
        .map(it => ({
          str: it.str.trim(),
          x: Math.round(it.transform[4] * 10) / 10,
          y: Math.round(it.transform[5] * 10) / 10
        }));

      const cleanSection = detectAscSectionHeader(items, pageNum);

      // Find or create Section (matching existing enrolled sections first)
      const normClean = normalizeAscSectionName(cleanSection);
      const compactClean = normClean.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const inferredDept = normClean.toUpperCase().includes('PHY') ? 'PHY' : '';
      const matchKeyClean = sectionMatchKey(normClean, inferredDept);
      let sectionId =
        sectionMap.get(matchKeyClean) ||
        sectionMap.get(compactClean) ||
        sectionMap.get(cleanSection.toUpperCase().replace(/[^A-Z0-9]/g, '')) ||
        sectionMap.get(cleanSection.toUpperCase().replace(/\s+/g, '-')) ||
        sectionMap.get(cleanSection.toUpperCase());
      if (!sectionId) {
        const semMatch = normClean.match(/(\d+)/);
        const semNum = semMatch ? Math.min(Math.max(parseInt(semMatch[1], 10), 1), 8) : 1;

        let deptId = defaultDeptId;
        if (normClean.toUpperCase().includes('PHY') && deptMap.has('PHY')) deptId = deptMap.get('PHY');
        if (normClean.startsWith('IT') && deptMap.has('IT')) deptId = deptMap.get('IT');
        if (normClean.startsWith('SE') && deptMap.has('SE')) deptId = deptMap.get('SE');

        const newSec = await prisma.section.create({
          data: {
            name: normClean,
            semester: semNum,
            academicYear: '2026-2027',
            departmentId: deptId,
          },
        });
        sectionMap.set(normClean.toUpperCase().replace(/\s+/g, '-'), newSec.id);
        sectionMap.set(compactClean, newSec.id);
        sectionMap.set(matchKeyClean, newSec.id);
        sectionId = newSec.id;
      }

      for (const day of ASC_DAYS) {
        for (const p of ASC_PERIODS) {
          const cellItems = items
            .filter(it => it.x >= p.xMin && it.x < p.xMax && it.y >= day.yMin && it.y < day.yMax);

          if (cellItems.length === 0) continue;

          const parsed = parseCellByClusters(cellItems, teacherIndex);
          if (!parsed || !parsed.subject) continue;

          // 1. Room
          const roomKey = parsed.room.toUpperCase().replace(/\s+/g, '-');
          let roomId = roomMap.get(roomKey);
          if (!roomId) {
            const building = parsed.room.toLowerCase().includes('hall') ? 'Seminar Block' : 'Academic Block';
            const newRoom = await prisma.room.create({
              data: { roomNumber: parsed.room, building, floor: 1 },
            });
            roomMap.set(roomKey, newRoom.id);
            roomId = newRoom.id;
          }

          // 2. Course
          const courseCode = generateCourseCode(parsed.subject, cleanSection);
          const courseKey = courseCode.toUpperCase();
          let courseId = courseMap.get(courseKey);
          if (!courseId) {
            let deptId = defaultDeptId;
            if (cleanSection.toUpperCase().includes('PHY') && deptMap.has('PHY')) deptId = deptMap.get('PHY');
            if (cleanSection.startsWith('IT') && deptMap.has('IT')) deptId = deptMap.get('IT');
            if (cleanSection.startsWith('SE') && deptMap.has('SE')) deptId = deptMap.get('SE');

            const newCourse = await prisma.course.create({
              data: {
                code: courseCode,
                title: parsed.subject,
                creditHours: parsed.subject.toLowerCase().includes('lab') ? 1 : 3,
                departmentId: deptId,
              },
            });
            courseMap.set(courseKey, newCourse.id);
            courseId = newCourse.id;
          }

          // 3. Teacher (Fuzzy match existing TEACHER/HOD/ADMIN before creating)
          let deptId = defaultDeptId;
          if (cleanSection.toUpperCase().includes('PHY') && deptMap.has('PHY')) deptId = deptMap.get('PHY');
          if (cleanSection.startsWith('IT') && deptMap.has('IT')) deptId = deptMap.get('IT');
          if (cleanSection.startsWith('SE') && deptMap.has('SE')) deptId = deptMap.get('SE');

          const teacher = await resolveOrCreateTeacher({
            index: teacherIndex,
            teacherName: parsed.teacher,
            departmentId: deptId,
            defaultPasswordHash: defaultPassword,
          });

          // 4. Create Timetable Slot
          await prisma.timetableSlot.create({
            data: {
              dayOfWeek: day.name,
              startTime: p.startTime,
              endTime: p.endTime,
              courseId,
              sectionId,
              roomId,
              teacherId: teacher.id,
              timetableVersion: versionName,
              isActive: true,
            },
          });

          importedCount++;
        }
      }
    } catch (pageErr) {
      errors.push({ page: pageNum, error: pageErr.message });
    }
  }

  return {
    total: importedCount,
    imported: importedCount,
    errors: errors.slice(0, 10),
  };
}

/**
 * Fallback / Generic PDF Timetable parser for unformatted or tabular stream PDFs
 */
function normalizeTime(rawTime, isEndTime = false, startTimeStr = null) {
  if (!rawTime) return isEndTime ? '10:00' : '08:30';
  let clean = rawTime.trim().toUpperCase();
  const isPM = clean.includes('PM');
  const isAM = clean.includes('AM');
  clean = clean.replace(/[^\d:]/g, '');

  const parts = clean.split(':');
  let hour = parseInt(parts[0], 10);
  const min = parts[1] ? parts[1].padStart(2, '0') : '00';

  if (isNaN(hour)) return isEndTime ? '10:00' : '08:30';

  if (isPM && hour < 12) hour += 12;
  if (isAM && hour === 12) hour = 0;

  if (!isPM && !isAM) {
    if (hour >= 1 && hour <= 6) {
      hour += 12;
    } else if (isEndTime && startTimeStr) {
      const startHour = parseInt(startTimeStr.split(':')[0], 10);
      if (hour < startHour && hour <= 11) {
        hour += 12;
      }
    }
  }

  return `${String(hour).padStart(2, '0')}:${min}`;
}

const TIME_REGEX = /(\d{1,2}:\d{2})\s*(?:AM|PM)?\s*(?:-|–|—|to|\/)\s*(\d{1,2}:\d{2})\s*(?:AM|PM)?/i;
const SECTION_REGEX = /\b((?:BS|MS|MCS|MSc)?[A-Z]{2,5}[-\s]?(?:1st|2nd|3rd|4th|5th|6th|7th|8th|\d{1,2})[-\s]?[A-Z]?)\b/i;
const COURSE_CODE_REGEX = /\b([A-Z]{2,5}[-\s]?\d{3,4}[A-Z]?)\b/i;
const ROOM_REGEX = /\b(LH[-\s]?\d+|Lab[-\s]?\d+|Room[-\s]?\d+|Hall[-\s]?[A-Z0-9]+|CL[-\s]?\d+|LT[-\s]?\d+|Auditorium)\b/i;
const TEACHER_PREFIX_REGEX = /(?:Dr\.|Prof\.|Mr\.|Ms\.|Mrs\.|Engr\.|Lect\.)\s+([A-Za-z][A-Za-z\s.]{2,30})/i;

/**
 * Main PDF Import Entry Point
 */
export async function importTimetableFromPdf(filePath, versionName = 'v2.0') {
  const pdfBuffer = fs.readFileSync(filePath);
  const defaultPassword = await getDefaultPasswordHash();

  // Load Department, Course, Section, Room, Teacher lookups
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

  const sortedSections = [...sections].sort((a, b) => (b._count?.students || 0) - (a._count?.students || 0));
  const deptMap = new Map(depts.map((d) => [d.code.toUpperCase(), d.id]));
  const courseMap = new Map(courses.map((c) => [c.code.toUpperCase(), c.id]));
  const sectionMap = new Map();
  sortedSections.forEach((s) => {
    const dashed = s.name.toUpperCase().replace(/\s+/g, '-');
    const compactKey = s.name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const deptCode = s.department?.code || (s.name.toUpperCase().includes('PHY') ? 'PHY' : '');
    const smartKey = sectionMatchKey(s.name, deptCode);
    if (!sectionMap.has(dashed)) sectionMap.set(dashed, s.id);
    if (!sectionMap.has(compactKey)) sectionMap.set(compactKey, s.id);
    if (smartKey && !sectionMap.has(smartKey)) sectionMap.set(smartKey, s.id);
  });
  const roomMap = new Map(rooms.map((r) => [r.roomNumber.toUpperCase().replace(/\s+/g, '-'), r.id]));

  const defaultDeptId =
    depts[0]?.id ||
    (await prisma.department.create({ data: { name: 'Department of Computer Science & IT', code: 'CS' } })).id;

  // Attempt aSc Timetables coordinate extraction via pdf-parse v2
  try {
    const pdfParseModule = await import('pdf-parse');
    if (pdfParseModule && typeof pdfParseModule.PDFParse === 'function') {
      const parser = new pdfParseModule.PDFParse(new Uint8Array(pdfBuffer));
      await parser.load();

      if (parser.doc && parser.doc.numPages > 0) {
        // Inspect first page to see if it's an aSc Timetables document
        const page1 = await parser.doc.getPage(1);
        const textContent = await page1.getTextContent();
        const hasAscMarker = textContent.items.some(
          it => it.str && (it.str.includes('aSc Timetables') || it.str.includes('Timetable generated'))
        );

        if (hasAscMarker) {
          const ascResult = await parseAscTimetable(
            parser,
            defaultPassword,
            defaultDeptId,
            deptMap,
            courseMap,
            sectionMap,
            roomMap,
            teacherIndex,
            versionName
          );
          if (ascResult && ascResult.imported > 0) {
            return ascResult;
          }
          console.warn('[PDF Import] aSc grid yielded 0 slots, falling back to generic text parser...');
        }
      }
    }
  } catch (ascErr) {
    console.warn('[PDF Import] aSc coordinate parser check skipped/failed:', ascErr.message);
  }

  // Fallback: Generic text stream extraction
  let rawText = '';
  try {
    const pdfParseModule = await import('pdf-parse');
    if (pdfParseModule && typeof pdfParseModule.PDFParse === 'function') {
      const parser = new pdfParseModule.PDFParse(new Uint8Array(pdfBuffer));
      await parser.load();
      const res = await parser.getText();
      rawText = res?.text || '';
    }
  } catch (_) {}

  const globalTimeRegex = new RegExp(TIME_REGEX.source, 'gi');
  const timeMatches = [...rawText.matchAll(globalTimeRegex)];

  if (timeMatches.length === 0) {
    throw new Error(
      'No timetable slots detected in this PDF. ' +
      'Please ensure the PDF contains times (e.g. 08:30 - 10:00), Days (e.g. Monday), Course Codes, and Sections.'
    );
  }

  let currentDay = 'MONDAY';
  let importedCount = 0;
  const errors = [];

  for (let i = 0; i < timeMatches.length; i++) {
    const match = timeMatches[i];
    const prevEnd = i === 0 ? 0 : timeMatches[i - 1].index + timeMatches[i - 1][0].length;
    const preText = rawText.substring(prevEnd, match.index).toUpperCase();

    for (const d of VALID_DAYS) {
      if (preText.includes(d)) {
        currentDay = d;
        break;
      }
    }

    const nextStart = i + 1 < timeMatches.length ? timeMatches[i + 1].index : rawText.length;
    const slotBlock = rawText.substring(match.index, nextStart);

    try {
      const rawStart = match[1];
      const rawEnd = match[2];
      const startTime = normalizeTime(rawStart, false);
      const endTime = normalizeTime(rawEnd, true, startTime);

      const secMatch = slotBlock.match(SECTION_REGEX);
      const courseMatch = slotBlock.match(COURSE_CODE_REGEX);
      const roomMatch = slotBlock.match(ROOM_REGEX);
      const teacherPrefixMatch = slotBlock.match(TEACHER_PREFIX_REGEX);

      const sectionName = secMatch ? secMatch[1].replace(/(\d)([A-L])/i, '$1-$2').toUpperCase() : 'BSCS-1A';
      const courseCode = courseMatch ? courseMatch[1].replace(/\s+/g, '-').toUpperCase() : 'CS-101';
      const roomNumber = roomMatch ? roomMatch[1].replace(/\s+/g, '-').toUpperCase() : 'LH-01';
      const teacherName = teacherPrefixMatch ? normalizeTeacherName(teacherPrefixMatch[0]) : 'Faculty Member';

      // Course
      let courseId = courseMap.get(courseCode);
      if (!courseId) {
        const newCourse = await prisma.course.create({
          data: {
            code: courseCode,
            title: `Course ${courseCode}`,
            creditHours: 3,
            departmentId: defaultDeptId,
          },
        });
        courseMap.set(courseCode, newCourse.id);
        courseId = newCourse.id;
      }

      // Section
      const secSmartKey = sectionMatchKey(sectionName, sectionName.includes('PHY') ? 'PHY' : '');
      let sectionId = sectionMap.get(secSmartKey) || sectionMap.get(sectionName.replace(/[^A-Z0-9]/g, '')) || sectionMap.get(sectionName);
      if (!sectionId) {
        const semMatch = sectionName.match(/(\d+)/);
        const semNum = semMatch ? Math.min(Math.max(parseInt(semMatch[1], 10), 1), 8) : 1;

        const newSec = await prisma.section.create({
          data: {
            name: sectionName,
            semester: semNum,
            academicYear: '2026-2027',
            departmentId: defaultDeptId,
          },
        });
        sectionMap.set(sectionName, newSec.id);
        sectionMap.set(secSmartKey, newSec.id);
        sectionId = newSec.id;
      }

      // Room
      let roomId = roomMap.get(roomNumber);
      if (!roomId) {
        const newRoom = await prisma.room.create({
          data: { roomNumber, building: 'Academic Block', floor: 1 },
        });
        roomMap.set(roomNumber, newRoom.id);
        roomId = newRoom.id;
      }

      // Teacher
      const teacher = await resolveOrCreateTeacher({
        index: teacherIndex,
        teacherName,
        departmentId: defaultDeptId,
        defaultPasswordHash: defaultPassword,
      });

      // Create Timetable Slot
      await prisma.timetableSlot.create({
        data: {
          dayOfWeek: currentDay,
          startTime,
          endTime,
          courseId,
          sectionId,
          roomId,
          teacherId: teacher.id,
          timetableVersion: versionName,
          isActive: true,
        },
      });

      importedCount++;
    } catch (err) {
      errors.push({ block: slotBlock.slice(0, 50), error: err.message });
    }
  }

  return {
    total: timeMatches.length,
    imported: importedCount,
    errors: errors.slice(0, 10),
  };
}
