import crypto from 'node:crypto';
import prisma from '../config/db.js';
import bcrypt from 'bcryptjs';
import { evaluateSlotStatus } from '../services/lockEngineService.js';
import { broadcastSlotUnlocked, broadcastTimetableUpdated } from '../services/websocketService.js';
import emailService from '../services/emailService.js';
import { buildTeacherLookupIndex, resolveOrCreateTeacher } from '../utils/teacherMatcher.js';
import { validateUploadedFileSignature, safeUnlink } from '../utils/fileUploadSecurity.js';
import { logAdminAction } from '../utils/auditLogger.js';
import { isWithinHodDepartmentScope, escapeCsvCell } from '../utils/securityHelpers.js';

/**
 * Ensures each timetable upload receives a distinct versionCode so a later upload
 * never overwrites an archived timetable's history or duration.
 */
async function resolveUniqueVersionCode(requestedCode) {
  const base = String(requestedCode || 'v1.0').trim() || 'v1.0';
  const [savedVersions, existingSlots] = await Promise.all([
    prisma.timetableVersion.findMany({ select: { versionCode: true } }),
    prisma.timetableSlot.findMany({
      distinct: ['timetableVersion'],
      select: { timetableVersion: true },
    }),
  ]);
  const used = new Set([
    ...savedVersions.map((v) => v.versionCode),
    ...existingSlots.map((s) => s.timetableVersion),
  ]);
  if (!used.has(base)) return base;

  const match = base.match(/^v?(\d+)/i);
  let num = match ? parseInt(match[1], 10) + 1 : 2;
  while (used.has(`v${num}.0`)) {
    num++;
  }
  return `v${num}.0`;
}

/**
 * Archives previously active slots and stamps archivedAt on the retiring TimetableVersion.
 */
async function archivePreviousTimetableVersions(prevActiveIds = []) {
  if (prevActiveIds.length > 0) {
    await prisma.timetableSlot.updateMany({
      where: { id: { in: prevActiveIds } },
      data: { isActive: false },
    });
  }
  const now = new Date();
  await prisma.timetableVersion.updateMany({
    where: { isActive: true },
    data: { isActive: false, archivedAt: now },
  });
}

function formatVersionDuration(startAt, endAt, isActive) {
  if (!startAt) return { durationDays: 0, durationLabel: isActive ? 'Ongoing' : 'Archived' };
  const start = new Date(startAt).getTime();
  const end = endAt ? new Date(endAt).getTime() : Date.now();
  const diffDays = Math.max(1, Math.ceil((end - start) / (1000 * 60 * 60 * 24)));
  const weeks = Math.floor(diffDays / 7);
  const remDays = diffDays % 7;
  let span = `${diffDays} day${diffDays === 1 ? '' : 's'}`;
  if (weeks >= 1) {
    span = remDays > 0 ? `${weeks} wk${weeks > 1 ? 's' : ''} ${remDays}d` : `${weeks} week${weeks > 1 ? 's' : ''}`;
  }
  return {
    durationDays: diffDays,
    durationLabel: isActive ? `Active · ${span}` : `Ran for ${span}`,
  };
}

const DAYS_MAP = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

/**
 * Admin / HOD Live Dashboard:
 * Overview of all classes scheduled today across the campus with their real-time state.
 */
/**
 * Admin / HOD Live Dashboard:
 * Overview of all classes scheduled today across the campus with their real-time state.
 * Scoped by department for HODs, full university view for ADMIN.
 */
export const getLiveAdminDashboard = async (req, res) => {
  try {
    const now = new Date();
    const currentDay = DAYS_MAP[now.getDay()];
    const todayDateStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayDateEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

    const whereClause = { dayOfWeek: currentDay, isActive: true };

    // HOD Scope: filter by department
    if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.OR = [
        { teacher: { departmentId: req.user.departmentId } },
        { course: { departmentId: req.user.departmentId } },
        { section: { departmentId: req.user.departmentId } },
      ];
    } else if (req.query.departmentId) {
      whereClause.OR = [
        { teacher: { departmentId: req.query.departmentId } },
        { course: { departmentId: req.query.departmentId } },
        { section: { departmentId: req.query.departmentId } },
      ];
    }

    const slots = await prisma.timetableSlot.findMany({
      where: whereClause,
      include: {
        course: { include: { department: true } },
        section: {
          include: {
            department: true,
            _count: { select: { students: true } },
          },
        },
        room: true,
        teacher: {
          select: { id: true, fullName: true, employeeOrRollId: true, email: true, departmentId: true, department: true },
        },
        sessions: {
          where: {
            date: {
              gte: todayDateStart,
              lt: todayDateEnd,
            },
          },
          include: {
            studentRecords: true,
            overrideBy: {
              select: { fullName: true, role: true },
            },
          },
        },
      },
      orderBy: { startTime: 'asc' },
    });

    let totalSlots = slots.length;
    let completedCount = 0;
    let activeOpenCount = 0;
    let lockedCount = 0;
    let upcomingCount = 0;

    const evaluatedSlots = slots.map((slot) => {
      const todaySession = slot.sessions[0] || null;
      const evalStatus = evaluateSlotStatus(slot, todaySession);

      if (evalStatus.status === 'COMPLETED') completedCount++;
      else if (evalStatus.status === 'ACTIVE_OPEN' || evalStatus.status === 'UNLOCKED_OVERRIDE') activeOpenCount++;
      else if (evalStatus.status === 'LOCKED_LATE' || evalStatus.status === 'LOCKED_EXPIRED') lockedCount++;
      else if (evalStatus.status === 'UPCOMING') upcomingCount++;

      return {
        id: slot.id,
        startTime: slot.startTime,
        endTime: slot.endTime,
        courseCode: slot.course.code,
        courseTitle: slot.course.title,
        department: slot.teacher.department?.name || slot.course.department?.name || 'N/A',
        sectionName: slot.section.name,
        studentCount: slot.section._count.students,
        roomNumber: slot.room.roomNumber,
        building: slot.room.building,
        teacher: slot.teacher,
        lockEvaluation: evalStatus,
        session: todaySession
          ? {
              id: todaySession.id,
              teacherStatus: todaySession.teacherStatus,
              teacherMarkedAt: todaySession.teacherMarkedAt,
              clientIp: todaySession.clientIp,
              isOverridden: todaySession.isOverridden,
              overrideReason: todaySession.overrideReason,
              overrideBy: todaySession.overrideBy?.fullName || null,
              totalMarkedCount: todaySession.studentRecords.length,
              presentCount: todaySession.studentRecords.filter((r) => r.status === 'PRESENT').length,
              absentCount: todaySession.studentRecords.filter((r) => r.status === 'ABSENT').length,
              lateCount: todaySession.studentRecords.filter((r) => r.status === 'LATE').length,
              studentRecords: todaySession.studentRecords,
            }
          : null,
      };
    });

    res.json({
      success: true,
      currentDay,
      serverTime: now.toISOString(),
      userRole: req.user.role,
      userDepartment: req.user.department?.name || null,
      metrics: {
        totalSlots,
        completedCount,
        activeOpenCount,
        lockedCount,
        upcomingCount,
      },
      slots: evaluatedSlots,
    });
  } catch (err) {
    console.error('Error fetching admin live dashboard:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch live dashboard.' });
  }
};

/**
 * Admin / HOD Override:
 * Unlocks a locked class (late-entry lock or expired period) with an audited justification.
 */
export const overrideSlotLock = async (req, res) => {
  try {
    const { slotId, reason } = req.body;

    if (!slotId || !reason) {
      return res.status(400).json({
        success: false,
        message: 'Slot ID and justification reason are required for an override.',
      });
    }

    const now = new Date();
    const todayDateStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayDateEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

    const slot = await prisma.timetableSlot.findUnique({
      where: { id: slotId },
      include: { teacher: true, course: true, section: true },
    });

    if (!slot) {
      return res.status(404).json({ success: false, message: 'Slot not found.' });
    }

    if (!isWithinHodDepartmentScope(req.user, [slot.course?.departmentId, slot.section?.departmentId, slot.teacher?.departmentId])) {
      return res.status(403).json({ success: false, message: 'Forbidden: Slot belongs to another department.' });
    }

    // Upsert session to set override
    const existingSession = await prisma.attendanceSession.findFirst({
      where: {
        timetableSlotId: slotId,
        date: {
          gte: todayDateStart,
          lt: todayDateEnd,
        },
      },
    });

    let session;
    if (existingSession) {
      session = await prisma.attendanceSession.update({
        where: { id: existingSession.id },
        data: {
          isLocked: false,
          isOverridden: true,
          overrideReason: reason,
          overrideById: req.user.id,
          overrideAt: now,
        },
      });
    } else {
      session = await prisma.attendanceSession.create({
        data: {
          timetableSlotId: slotId,
          date: todayDateStart,
          teacherId: slot.teacherId,
          clientIp: req.clientIp || 'ADMIN_OVERRIDE',
          sessionStatus: 'LOCKED', // Pending teacher marking
          isLocked: false,
          isOverridden: true,
          overrideReason: reason,
          overrideById: req.user.id,
          overrideAt: now,
        },
      });
    }

    // Broadcast instant unlock event to teacher UI
    broadcastSlotUnlocked(slotId, {
      overrideReason: reason,
      adminName: req.user.fullName,
      unlockedAt: now.toISOString(),
    });

    await logAdminAction(req, {
      action: 'OVERRIDE_GRANTED',
      targetType: 'TimetableSlot',
      targetId: slotId,
      details: { courseCode: slot.course.code, reason },
    });

    res.json({
      success: true,
      message: `Override successfully granted for ${slot.course.code}. The teacher can now mark attendance.`,
      session,
    });
  } catch (err) {
    console.error('Error in overrideSlotLock:', err);
    res.status(500).json({ success: false, message: 'Failed to process override.' });
  }
};

/**
 * Delinquency Report:
 * Identifies classes where teachers arrived late or failed to mark attendance.
 * Department-scoped for HODs.
 */
export const getDelinquencyReport = async (req, res) => {
  try {
    const whereClause = {
      OR: [
        { teacherStatus: 'LATE' },
        { isOverridden: true },
        { sessionStatus: 'LOCKED' },
      ],
    };

    if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.teacher = { departmentId: req.user.departmentId };
    }

    const sessions = await prisma.attendanceSession.findMany({
      where: whereClause,
      include: {
        teacher: {
          select: { id: true, fullName: true, employeeOrRollId: true, department: true },
        },
        timetableSlot: {
          include: {
            course: true,
            section: true,
            room: true,
          },
        },
        overrideBy: {
          select: { fullName: true },
        },
      },
      orderBy: { date: 'desc' },
      take: 100,
    });

    // Calculate Faculty Academic Audit & Punctuality metrics
    const teacherWhere = { role: 'TEACHER', isActive: true };
    if (req.user.role === 'HOD' && req.user.departmentId) {
      teacherWhere.departmentId = req.user.departmentId;
    }

    const teachers = await prisma.user.findMany({
      where: teacherWhere,
      select: {
        id: true,
        fullName: true,
        employeeOrRollId: true,
        email: true,
        department: { select: { id: true, name: true, code: true } },
        taughtSlots: {
          where: { isActive: true },
          select: { id: true },
        },
        markedSessions: {
          select: {
            id: true,
            sessionStatus: true,
            teacherStatus: true,
          },
        },
      },
      orderBy: { fullName: 'asc' },
    });

    const facultyAudit = teachers.map((t) => {
      const scheduledSlotsCount = t.taughtSlots.length;
      const conductedSessionsCount = t.markedSessions.filter(
        (s) => s.sessionStatus === 'COMPLETED' || s.teacherStatus === 'PRESENT' || s.teacherStatus === 'LATE'
      ).length;
      const missedCount = t.markedSessions.filter(
        (s) => s.sessionStatus === 'LOCKED' || s.teacherStatus === 'MISSED'
      ).length;

      let completionRate = 100;
      if (scheduledSlotsCount > 0) {
        const total = conductedSessionsCount + missedCount;
        completionRate = total > 0 ? Math.round((conductedSessionsCount / total) * 100) : 100;
      }

      return {
        teacherId: t.id,
        teacherName: t.fullName,
        employeeId: t.employeeOrRollId,
        email: t.email,
        department: t.department?.name || 'N/A',
        scheduledSlotsCount,
        conductedSessionsCount,
        missedCount,
        completionRate,
      };
    });

    res.json({
      success: true,
      report: sessions.map((s) => ({
        id: s.id,
        date: s.date,
        teacherName: s.teacher.fullName,
        employeeId: s.teacher.employeeOrRollId,
        department: s.teacher.department?.name || 'N/A',
        course: `${s.timetableSlot.course.code} - ${s.timetableSlot.course.title}`,
        section: s.timetableSlot.section.name,
        scheduledTime: `${s.timetableSlot.startTime} - ${s.timetableSlot.endTime}`,
        markedAt: s.teacherMarkedAt,
        teacherStatus: s.teacherStatus,
        clientIp: s.clientIp,
        isOverridden: s.isOverridden,
        overrideReason: s.overrideReason,
        overrideBy: s.overrideBy?.fullName || null,
      })),
      facultyAudit,
    });
  } catch (err) {
    console.error('Error fetching delinquency report:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch delinquency report.' });
  }
};


/**
 * Network Perimeter Audit Logs:
 * Inspect blocked outside connection attempts.
 */
export const getPerimeterAuditLogs = async (req, res) => {
  try {
    const logs = await prisma.networkAuditLog.findMany({
      orderBy: { timestamp: 'desc' },
      take: 100,
    });
    res.json({ success: true, logs });
  } catch (err) {
    console.error('Error fetching audit logs:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch audit logs.' });
  }
};

/**
 * Admin Action Audit Logs (ADMIN only):
 * Inspect all privileged Admin / HOD actions.
 */
export const getAdminAuditLogs = async (req, res) => {
  try {
    const logs = await prisma.adminAuditLog.findMany({
      orderBy: { timestamp: 'desc' },
      take: 150,
    });
    res.json({ success: true, logs });
  } catch (err) {
    console.error('Error fetching admin action logs:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch admin action logs.' });
  }
};

/**
 * Get Metadata for Timetable Management (Teachers, Courses, Sections, Rooms)
 */
export const getTimetableMetadata = async (req, res) => {
  try {
    const hodDeptId = req.user.role === 'HOD' ? req.user.departmentId : null;
    const deptFilter = hodDeptId ? { departmentId: hodDeptId } : {};

    const [teachers, courses, sections, rooms] = await Promise.all([
      prisma.user.findMany({
        where: { role: 'TEACHER', isActive: true, ...deptFilter },
        select: { id: true, fullName: true, employeeOrRollId: true, email: true },
        orderBy: { fullName: 'asc' },
      }),
      prisma.course.findMany({
        where: deptFilter,
        select: { id: true, code: true, title: true },
        orderBy: { code: 'asc' },
      }),
      prisma.section.findMany({
        where: deptFilter,
        select: { id: true, name: true, semester: true },
        orderBy: { name: 'asc' },
      }),
      prisma.room.findMany({
        select: { id: true, roomNumber: true, building: true },
        orderBy: { roomNumber: 'asc' },
      }),
    ]);

    const allSlots = await prisma.timetableSlot.findMany({
      where: {
        isActive: true,
        ...(hodDeptId
          ? {
              OR: [
                { course: { departmentId: hodDeptId } },
                { section: { departmentId: hodDeptId } },
                { teacher: { departmentId: hodDeptId } },
              ],
            }
          : {}),
      },
      include: {
        teacher: { select: { fullName: true } },
        course: { select: { code: true, title: true } },
        section: { select: { name: true } },
        room: { select: { roomNumber: true, building: true } },
      },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });

    res.json({
      success: true,
      metadata: { teachers, courses, sections, rooms },
      slots: allSlots,
    });
  } catch (err) {
    console.error('Error fetching timetable metadata:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch metadata.' });
  }
};

/**
 * Create a New Timetable Slot
 */
export const createTimetableSlot = async (req, res) => {
  try {
    const { teacherId, courseId, sectionId, roomId, dayOfWeek, startTime, endTime } = req.body;

    if (!teacherId || !courseId || !sectionId || !roomId || !dayOfWeek || !startTime || !endTime) {
      return res.status(400).json({
        success: false,
        message: 'All fields (teacher, course, section, room, day, start & end time) are required.',
      });
    }

    const [courseObj, sectionObj, teacherObj] = await Promise.all([
      prisma.course.findUnique({ where: { id: courseId }, select: { departmentId: true } }),
      prisma.section.findUnique({ where: { id: sectionId }, select: { departmentId: true } }),
      prisma.user.findUnique({ where: { id: teacherId }, select: { departmentId: true } }),
    ]);

    if (!courseObj || !sectionObj || !teacherObj) {
      return res.status(404).json({ success: false, message: 'Referenced teacher, course, or section not found.' });
    }

    if (!isWithinHodDepartmentScope(req.user, [courseObj.departmentId, sectionObj.departmentId, teacherObj.departmentId])) {
      return res.status(403).json({ success: false, message: 'Forbidden: Cannot schedule slots for another department.' });
    }

    const newSlot = await prisma.timetableSlot.create({
      data: {
        teacherId,
        courseId,
        sectionId,
        roomId,
        dayOfWeek: dayOfWeek.toUpperCase(),
        startTime: startTime.trim(),
        endTime: endTime.trim(),
      },
      include: {
        teacher: { select: { fullName: true } },
        course: { select: { code: true, title: true } },
        section: { select: { name: true } },
        room: { select: { roomNumber: true } },
      },
    });

    await logAdminAction(req, {
      action: 'SLOT_CREATED',
      targetType: 'TimetableSlot',
      targetId: newSlot.id,
      details: { dayOfWeek: newSlot.dayOfWeek, startTime: newSlot.startTime, courseId, sectionId },
    });

    res.json({
      success: true,
      message: 'New timetable class slot successfully scheduled!',
      slot: newSlot,
    });
  } catch (err) {
    console.error('Error creating timetable slot:', err);
    res.status(500).json({ success: false, message: 'Failed to create slot.' });
  }
};

/**
 * Delete a Timetable Slot
 */
export const deleteTimetableSlot = async (req, res) => {
  try {
    const { slotId } = req.params;
    const slot = await prisma.timetableSlot.findUnique({
      where: { id: slotId },
      include: { course: true, section: true, teacher: true },
    });

    if (!slot) {
      return res.status(404).json({ success: false, message: 'Timetable slot not found.' });
    }

    if (!isWithinHodDepartmentScope(req.user, [slot.course?.departmentId, slot.section?.departmentId, slot.teacher?.departmentId])) {
      return res.status(403).json({ success: false, message: 'Forbidden: Slot belongs to another department.' });
    }

    // Delete associated attendances first
    await prisma.studentAttendance.deleteMany({
      where: { attendanceSession: { timetableSlotId: slotId } },
    });
    await prisma.attendanceSession.deleteMany({
      where: { timetableSlotId: slotId },
    });
    await prisma.timetableSlot.delete({
      where: { id: slotId },
    });

    await logAdminAction(req, {
      action: 'SLOT_DELETED',
      targetType: 'TimetableSlot',
      targetId: slotId,
      details: { courseCode: slot.course?.code, section: slot.section?.name },
    });

    res.json({ success: true, message: 'Timetable slot deleted successfully.' });
  } catch (err) {
    console.error('Error deleting slot:', err);
    res.status(500).json({ success: false, message: 'Failed to delete slot.' });
  }
};

/**
 * Bulk Import Handlers
 */
import path from 'path';
import fs from 'fs';
import {
  importTeachersFromCsv,
  importStudentsFromCsv,
  importTimetableFromCsv,
} from '../services/bulkImportService.js';
import { importTimetableFromPdf } from '../services/pdfImportService.js';
import { importTimetableFromWord } from '../services/wordImportService.js';
import { importStudentsUniversal } from '../services/studentImportService.js';

export const handleBulkImport = async (req, res) => {
  const { type } = req.params; // 'teachers' | 'students' | 'timetable'

  if (!req.file && !(type === 'students' && req.body?.rawText?.trim())) {
    return res.status(400).json({ success: false, message: 'Please upload a CSV, PDF, or Word file.' });
  }

  const filePath = req.file?.path || null;
  const originalName = (req.file?.originalname || '').toLowerCase();
  const mimeType = (req.file?.mimetype || '').toLowerCase();

  let headerMagic = '';
  if (filePath) {
    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(4);
      fs.readSync(fd, buf, 0, 4, 0);
      fs.closeSync(fd);
      headerMagic = buf.toString('latin1');
    } catch (_) {}
  }

  const isPdf = originalName.endsWith('.pdf') || mimeType.includes('pdf') || headerMagic === '%PDF';
  const isWord =
    originalName.endsWith('.doc') ||
    originalName.endsWith('.docx') ||
    mimeType.includes('word') ||
    mimeType.includes('officedocument') ||
    headerMagic.startsWith('PK');
  const requestedVersion = (req.body?.versionCode || req.body?.versionName || 'v1.0').trim();
  let versionName = requestedVersion;
  let versionLabel = (req.body?.versionLabel || `Timetable ${requestedVersion}`).trim();

  try {
    if (filePath) {
      validateUploadedFileSignature(filePath, req.file?.originalname || '');
    }

    let result;
    if (type === 'teachers') {
      result = await importTeachersFromCsv(filePath);
    } else if (type === 'students') {
      result = await importStudentsUniversal({
        filePath,
        originalName: req.file?.originalname || '',
        rawText: req.body?.rawText || '',
        targetSectionId: req.body?.targetSectionId || '',
        className: req.body?.className || '',
        sectionName: req.body?.sectionName || '',
        semester: req.body?.semester || null,
        session: req.body?.session || '',
      });
    } else if (type === 'timetable') {
      // Snapshot previously active slot IDs & ensure unique version code so history never overwrites
      const prevActiveSlots = await prisma.timetableSlot.findMany({
        where: { isActive: true },
        select: { id: true },
      });
      const prevActiveIds = prevActiveSlots.map((s) => s.id);
      versionName = await resolveUniqueVersionCode(requestedVersion);
      if (!req.body?.versionLabel) {
        versionLabel = `Timetable ${versionName}`;
      }

      if (isPdf) {
        result = await importTimetableFromPdf(filePath, versionName);
      } else if (isWord) {
        result = await importTimetableFromWord(filePath, versionName, req.file?.originalname || '');
      } else {
        result = await importTimetableFromCsv(filePath, versionName);
      }

      if (result.imported > 0) {
        if (req.body?.archivePrevious !== 'false') {
          await archivePreviousTimetableVersions(prevActiveIds);
        }
        await prisma.timetableVersion.create({
          data: {
            versionCode: versionName,
            label: versionLabel,
            isActive: true,
            archivedAt: null,
            slotCount: result.imported,
            uploadedBy: req.user?.fullName || 'HOD/Admin',
          },
        });

        broadcastTimetableUpdated({
          versionCode: versionName,
          versionLabel,
          importedCount: result.imported,
        });
      }
    } else {
      safeUnlink(filePath);
      return res.status(400).json({ success: false, message: 'Invalid import type.' });
    }

    // Clean up uploaded temporary file
    safeUnlink(filePath);

    if (result.imported === 0) {
      return res.status(422).json({
        success: false,
        message: `No ${type} records were imported. Found ${result.total || 0} candidate rows, but none matched the required format.`,
        result,
      });
    }

    await logAdminAction(req, {
      action: `BULK_IMPORT_${type.toUpperCase()}`,
      targetType: type,
      targetId: type === 'timetable' ? versionName : null,
      details: { imported: result.imported, total: result.total, file: req.file?.originalname || 'rawText' },
    });

    res.json({
      success: true,
      message: `Bulk import completed! Successfully processed ${result.imported} of ${result.total} records.`,
      result,
    });
  } catch (err) {
    safeUnlink(filePath);
    console.error('Bulk import error:', err);
    res.status(400).json({ success: false, message: 'Bulk import failed: ' + err.message });
  }
};

export const downloadTemplate = (req, res) => {
  const ALLOWED_TEMPLATES = new Set(['teachers', 'students', 'timetable']);
  const type = String(req.params.type || '').toLowerCase().trim();
  if (!ALLOWED_TEMPLATES.has(type)) {
    return res.status(400).json({ success: false, message: 'Invalid template type.' });
  }
  const fileName = `${type}_sample.csv`;
  const filePath = path.resolve('templates', fileName);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, message: 'Template not found.' });
  }

  res.download(filePath, fileName);
};

/**
 * Fetch Override Requests for HOD or Admin
 */
export const getOverrideRequests = async (req, res) => {
  try {
    const whereClause = {};
    if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.departmentId = req.user.departmentId;
    }

    const requests = await prisma.overrideRequest.findMany({
      where: whereClause,
      include: {
        teacher: { select: { id: true, fullName: true, email: true, employeeOrRollId: true } },
        timetableSlot: {
          include: {
            course: true,
            section: true,
            room: true,
          },
        },
        department: true,
        hod: { select: { fullName: true } },
      },
      orderBy: { requestedAt: 'desc' },
    });

    res.json({ success: true, requests });
  } catch (err) {
    console.error('Error fetching override requests:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch requests.' });
  }
};

/**
 * HOD / Admin Reviews (Approves/Rejects) a Teacher Override Request
 */
export const reviewOverrideRequest = async (req, res) => {
  try {
    const { requestId, status, reviewNotes } = req.body; // status: 'APPROVED' | 'REJECTED'

    if (!requestId || !['APPROVED', 'REJECTED'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Request ID and valid status (APPROVED or REJECTED) are required.',
      });
    }

    const request = await prisma.overrideRequest.findUnique({
      where: { id: requestId },
      include: {
        teacher: true,
        timetableSlot: {
          include: { course: true, section: true },
        },
      },
    });

    if (!request) {
      return res.status(404).json({ success: false, message: 'Override request not found.' });
    }

    if (!isWithinHodDepartmentScope(req.user, [request.departmentId])) {
      return res.status(403).json({ success: false, message: 'Forbidden: Override request belongs to another department.' });
    }

    const updatedRequest = await prisma.overrideRequest.update({
      where: { id: requestId },
      data: {
        status,
        hodId: req.user.id,
        reviewedAt: new Date(),
        reviewNotes: reviewNotes || null,
      },
    });

    if (status === 'APPROVED') {
      const now = new Date();
      const todayDateStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayDateEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

      const existingSession = await prisma.attendanceSession.findFirst({
        where: {
          timetableSlotId: request.timetableSlotId,
          date: { gte: todayDateStart, lt: todayDateEnd },
        },
      });

      if (existingSession) {
        await prisma.attendanceSession.update({
          where: { id: existingSession.id },
          data: {
            isLocked: false,
            isOverridden: true,
            overrideReason: `HOD Approved: ${request.reason}`,
            overrideById: req.user.id,
            overrideAt: now,
          },
        });
      } else {
        await prisma.attendanceSession.create({
          data: {
            timetableSlotId: request.timetableSlotId,
            date: todayDateStart,
            teacherId: request.teacherId,
            clientIp: req.clientIp || 'HOD_APPROVED',
            sessionStatus: 'LOCKED',
            isLocked: false,
            isOverridden: true,
            overrideReason: `HOD Approved: ${request.reason}`,
            overrideById: req.user.id,
            overrideAt: now,
          },
        });
      }

      broadcastSlotUnlocked(request.timetableSlotId, {
        overrideReason: request.reason,
        adminName: req.user.fullName,
        unlockedAt: now.toISOString(),
      });
    }

    // Send instant notification email to the instructor
    if (request.teacher?.email) {
      emailService.notifyTeacherOfDecision({
        teacherEmail: request.teacher.email,
        teacherName: request.teacher.fullName,
        courseCode: request.timetableSlot?.course?.code || 'Lecture Slot',
        sectionName: request.timetableSlot?.section?.name || '',
        status,
        reviewNotes,
        hodName: req.user.fullName,
      }).catch((emailErr) => console.error('[Email Dispatcher Error]', emailErr));
    }

    await logAdminAction(req, {
      action: `OVERRIDE_${status}`,
      targetType: 'OverrideRequest',
      targetId: requestId,
      details: { teacherId: request.teacherId, status },
    });

    res.json({
      success: true,
      message: `Override request has been ${status.toLowerCase()} by HOD.`,
      request: updatedRequest,
    });
  } catch (err) {
    console.error('Error reviewing override request:', err);
    res.status(500).json({ success: false, message: 'Failed to review request.' });
  }
};

/**
 * Get All Users (Admin / HOD view)
 */
export const getAllUsers = async (req, res) => {
  try {
    const { role, departmentId } = req.query;
    const whereClause = {};

    if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.departmentId = req.user.departmentId;
    } else if (departmentId) {
      whereClause.departmentId = departmentId;
    }

    if (role) {
      whereClause.role = role.toUpperCase();
    }

    const users = await prisma.user.findMany({
      where: whereClause,
      select: {
        id: true,
        email: true,
        fullName: true,
        employeeOrRollId: true,
        role: true,
        isActive: true,
        mustChangePassword: true,
        department: { select: { id: true, name: true, code: true } },
        _count: { select: { taughtSlots: { where: { isActive: true } } } },
        createdAt: true,
      },
      orderBy: [{ role: 'asc' }, { fullName: 'asc' }],
    });

    const formattedUsers = users.map(u => ({
      ...u,
      username: u.email.split('@')[0],
      _count: {
        ...u._count,
        timetableSlots: u._count?.taughtSlots || 0,
      },
    }));

    res.json({ success: true, users: formattedUsers });
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch users.' });
  }
};

/**
 * Reset User Password (Admin only)
 */
export const resetUserPassword = async (req, res) => {
  try {
    const { userId, newPassword } = req.body;

    if (!userId || !newPassword || String(newPassword).length < 6) {
      return res.status(400).json({
        success: false,
        message: 'User ID and a new password (minimum 6 characters) are required.',
      });
    }

    const targetUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    await prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
    });

    await logAdminAction(req, {
      action: 'PASSWORD_RESET',
      targetType: 'User',
      targetId: userId,
      details: { targetEmail: targetUser.email, targetRole: targetUser.role },
    });

    res.json({
      success: true,
      message: `Password for ${targetUser.fullName} (${targetUser.role}) has been reset successfully. User will be prompted to change it on next login.`,
    });
  } catch (err) {
    console.error('Error resetting password:', err);
    res.status(500).json({ success: false, message: 'Failed to reset user password.' });
  }
};

/**
 * Get All Departments
 */
export const getDepartments = async (req, res) => {
  try {
    const departments = await prisma.department.findMany({
      include: {
        _count: { select: { users: true, courses: true, sections: true } },
      },
      orderBy: { code: 'asc' },
    });
    res.json({ success: true, departments });
  } catch (err) {
    console.error('Error fetching departments:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch departments.' });
  }
};

/**
 * Create New User (Faculty, HOD, Admin, Student)
 */
export const createUser = async (req, res) => {
  try {
    const { fullName, email, employeeOrRollId, role, departmentId, password } = req.body;
    if (!fullName || !email || !employeeOrRollId || !password) {
      return res.status(400).json({
        success: false,
        message: 'Full name, email, employee ID/Roll No, and password are required.',
      });
    }

    const ALLOWED_ROLES = new Set(['TEACHER', 'HOD', 'ADMIN', 'STUDENT', 'MONITOR']);
    const requestedRole = String(role || 'TEACHER').toUpperCase().trim();
    if (!ALLOWED_ROLES.has(requestedRole)) {
      return res.status(400).json({ success: false, message: 'Invalid role specified.' });
    }

    if (String(password).length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const cleanId = employeeOrRollId.trim();

    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          { email: normalizedEmail },
          { employeeOrRollId: cleanId },
        ],
      },
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'User with this email or ID already exists.',
      });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const newUser = await prisma.user.create({
      data: {
        fullName: fullName.trim(),
        email: normalizedEmail,
        employeeOrRollId: cleanId,
        role: requestedRole,
        departmentId: departmentId || null,
        passwordHash,
        isActive: true,
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        employeeOrRollId: true,
        role: true,
        departmentId: true,
        isActive: true,
        department: { select: { id: true, name: true, code: true } },
        createdAt: true,
      },
    });

    await logAdminAction(req, {
      action: 'USER_CREATED',
      targetType: 'User',
      targetId: newUser.id,
      details: { email: newUser.email, role: newUser.role },
    });

    res.status(201).json({
      success: true,
      message: `User ${newUser.fullName} (${newUser.role}) created successfully.`,
      user: newUser,
    });
  } catch (err) {
    console.error('Error creating user:', err);
    res.status(500).json({ success: false, message: 'Failed to create user.' });
  }
};

/**
 * Delete User
 */
export const deleteUser = async (req, res) => {
  try {
    const { userId } = req.params;
    if (req.user.id === userId) {
      return res.status(400).json({ success: false, message: 'Cannot delete your own admin account.' });
    }

    await prisma.user.delete({ where: { id: userId } });
    await logAdminAction(req, {
      action: 'USER_DELETED',
      targetType: 'User',
      targetId: userId,
    });
    res.json({ success: true, message: 'User deleted successfully.' });
  } catch (err) {
    console.error('Error deleting user:', err);
    res.status(500).json({ success: false, message: 'Failed to delete user. Ensure user has no active timetable or attendance dependencies.' });
  }
};

/**
 * Create Department
 */
export const createDepartment = async (req, res) => {
  try {
    const { name, code } = req.body;
    if (!name || !code) {
      return res.status(400).json({ success: false, message: 'Department name and code are required.' });
    }

    const dept = await prisma.department.create({
      data: {
        name: name.trim(),
        code: code.trim().toUpperCase(),
      },
    });

    res.status(201).json({
      success: true,
      message: `Department ${dept.name} created successfully.`,
      department: dept,
    });
  } catch (err) {
    console.error('Error creating department:', err);
    res.status(500).json({ success: false, message: 'Failed to create department. Code must be unique.' });
  }
};

/**
 * Create Course
 */
export const createCourse = async (req, res) => {
  try {
    const { code, title, creditHours, departmentId } = req.body;
    if (!code || !title || !departmentId) {
      return res.status(400).json({ success: false, message: 'Course code, title, and department are required.' });
    }

    const course = await prisma.course.create({
      data: {
        code: code.trim().toUpperCase(),
        title: title.trim(),
        creditHours: parseInt(creditHours || 3, 10),
        departmentId,
      },
      include: { department: true },
    });

    res.status(201).json({
      success: true,
      message: `Course ${course.code} created successfully.`,
      course,
    });
  } catch (err) {
    console.error('Error creating course:', err);
    res.status(500).json({ success: false, message: 'Failed to create course. Code must be unique.' });
  }
};

/**
 * Create Section
 */
export const createSection = async (req, res) => {
  try {
    const { name, semester, academicYear, departmentId } = req.body;
    if (!name || !departmentId) {
      return res.status(400).json({ success: false, message: 'Section name and department are required.' });
    }

    const section = await prisma.section.create({
      data: {
        name: name.trim(),
        semester: parseInt(semester || 1, 10),
        academicYear: (academicYear || '2025-2026').trim(),
        departmentId,
      },
      include: { department: true },
    });

    res.status(201).json({
      success: true,
      message: `Section ${section.name} created successfully.`,
      section,
    });
  } catch (err) {
    console.error('Error creating section:', err);
    res.status(500).json({ success: false, message: 'Failed to create section.' });
  }
};

/**
 * Get Attendance Reset & Fresh Start Summary
 * Displays how many sessions and records exist, plus preserved entities.
 */
export const getAttendanceResetSummary = async (req, res) => {
  try {
    const isHod = req.user.role === 'HOD';
    const deptId = isHod ? req.user.departmentId : (req.query.departmentId || null);

    let sessionWhere = {};
    let slotWhere = {};

    if (deptId) {
      slotWhere = {
        OR: [
          { course: { departmentId: deptId } },
          { section: { departmentId: deptId } },
          { teacher: { departmentId: deptId } },
        ],
      };
      sessionWhere = {
        timetableSlot: slotWhere,
      };
    }

    const [
      totalSessions,
      totalStudentLogs,
      totalOverrideRequests,
      earliestSession,
      latestSession,
      totalTeachers,
      totalStudents,
      totalCourses,
      totalSections,
      totalRooms,
      totalSlots,
    ] = await Promise.all([
      prisma.attendanceSession.count({ where: sessionWhere }),
      prisma.studentAttendance.count({
        where: deptId ? { attendanceSession: sessionWhere } : {},
      }),
      prisma.overrideRequest.count({
        where: deptId ? { departmentId: deptId } : {},
      }),
      prisma.attendanceSession.findFirst({
        where: sessionWhere,
        orderBy: { date: 'asc' },
        select: { date: true, teacherMarkedAt: true },
      }),
      prisma.attendanceSession.findFirst({
        where: sessionWhere,
        orderBy: { date: 'desc' },
        select: { date: true, teacherMarkedAt: true },
      }),
      prisma.user.count({ where: { role: 'TEACHER', ...(deptId ? { departmentId: deptId } : {}) } }),
      prisma.user.count({ where: { role: 'STUDENT', ...(deptId ? { departmentId: deptId } : {}) } }),
      prisma.course.count({ where: deptId ? { departmentId: deptId } : {} }),
      prisma.section.count({ where: deptId ? { departmentId: deptId } : {} }),
      prisma.room.count(),
      prisma.timetableSlot.count({ where: slotWhere }),
    ]);

    res.json({
      success: true,
      summary: {
        totalSessions,
        totalStudentLogs,
        totalOverrideRequests,
        earliestDate: earliestSession ? earliestSession.date : null,
        latestDate: latestSession ? latestSession.date : null,
        preserved: {
          totalTeachers,
          totalStudents,
          totalCourses,
          totalSections,
          totalRooms,
          totalSlots,
        },
      },
    });
  } catch (err) {
    console.error('Error fetching reset summary:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch attendance reset summary.' });
  }
};

/**
 * Purge Attendance Records for Fresh Semester Start / Post-Pilot Reset
 * Safely removes only marked sessions and student attendance records.
 * Teachers, students, rooms, and timetable slots remain 100% untouched.
 */
export const purgeAttendanceRecords = async (req, res) => {
  try {
    const { confirmationCode } = req.body;

    if (!confirmationCode || confirmationCode.trim().toUpperCase() !== 'RESET') {
      return res.status(400).json({
        success: false,
        message: 'Security validation failed: Please type RESET to confirm data purge.',
      });
    }

    const isHod = req.user.role === 'HOD';
    const deptId = isHod ? req.user.departmentId : (req.body.departmentId || null);

    let sessionWhere = {};
    let slotWhere = {};

    if (deptId) {
      slotWhere = {
        OR: [
          { course: { departmentId: deptId } },
          { section: { departmentId: deptId } },
          { teacher: { departmentId: deptId } },
        ],
      };
      sessionWhere = {
        timetableSlot: slotWhere,
      };
    }

    // Execute atomic cleanup
    const result = await prisma.$transaction(async (tx) => {
      // 1. Delete student attendance records
      const studentLogsDeleted = await tx.studentAttendance.deleteMany({
        where: deptId ? { attendanceSession: sessionWhere } : {},
      });

      // 2. Delete override requests
      const overridesDeleted = await tx.overrideRequest.deleteMany({
        where: deptId ? { departmentId: deptId } : {},
      });

      // 3. Delete attendance sessions
      const sessionsDeleted = await tx.attendanceSession.deleteMany({
        where: sessionWhere,
      });

      return {
        sessionsCount: sessionsDeleted.count,
        studentLogsCount: studentLogsDeleted.count,
        overridesCount: overridesDeleted.count,
      };
    });

    console.log(
      `[ACADEMIC RESET] ${req.user.fullName} (${req.user.role}) initiated fresh start: Purged ${result.sessionsCount} sessions, ${result.studentLogsCount} student logs, ${result.overridesCount} overrides.`
    );

    await logAdminAction(req, {
      action: 'ATTENDANCE_PURGED',
      targetType: 'AttendanceSession',
      targetId: deptId || 'ALL',
      details: result,
    });

    res.json({
      success: true,
      message: `Fresh start complete! Successfully wiped ${result.sessionsCount} sessions and ${result.studentLogsCount} student attendance records. Teachers and timetable schedules remain untouched.`,
      stats: result,
    });
  } catch (err) {
    console.error('Error purging attendance records:', err);
    res.status(500).json({ success: false, message: 'Failed to reset attendance records.' });
  }
};

/**
 * HOD / Admin: Get Individual Teacher's Submitted Attendance Records
 */
export const getTeacherAttendanceRecordsForAdmin = async (req, res) => {
  try {
    const { teacherId } = req.params;
    const teacher = await prisma.user.findUnique({
      where: { id: teacherId },
      select: {
        id: true,
        fullName: true,
        employeeOrRollId: true,
        email: true,
        departmentId: true,
        department: { select: { name: true, code: true } },
      },
    });

    if (!teacher) {
      return res.status(404).json({ success: false, message: 'Teacher not found.' });
    }

    if (!isWithinHodDepartmentScope(req.user, [teacher.departmentId])) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Teacher belongs to another department.',
      });
    }

    const sessions = await prisma.attendanceSession.findMany({
      where: { teacherId },
      include: {
        timetableSlot: {
          include: {
            course: true,
            section: true,
            room: true,
          },
        },
        studentRecords: true,
      },
      orderBy: { date: 'desc' },
      take: 100,
    });

    const formatted = sessions.map((sess) => {
      const totalStudents = sess.studentRecords.length;
      const present = sess.studentRecords.filter((r) => r.status === 'PRESENT').length;
      const absent = sess.studentRecords.filter((r) => r.status === 'ABSENT').length;
      const late = sess.studentRecords.filter((r) => r.status === 'LATE').length;

      return {
        id: sess.id,
        date: sess.date,
        markedAt: sess.teacherMarkedAt,
        teacherStatus: sess.teacherStatus,
        clientIp: sess.clientIp,
        courseCode: sess.timetableSlot?.course?.code || 'PHY-101',
        courseTitle: sess.timetableSlot?.course?.title || 'Academic Course',
        sectionName: sess.timetableSlot?.section?.name || 'Section A',
        roomNumber: sess.timetableSlot?.room?.roomNumber || 'LH-1',
        isOverridden: sess.isOverridden,
        overrideReason: sess.overrideReason,
        biometricVerified: sess.biometricVerified,
        biometricType: sess.biometricType,
        timetableVersion: sess.timetableSlot?.timetableVersion || 'v1.0',
        stats: { totalStudents, present, absent, late },
      };
    });

    res.json({ success: true, teacher, history: formatted });
  } catch (err) {
    console.error('Error fetching teacher records for admin:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch teacher attendance records.' });
  }
};

/**
 * HOD / Admin: Smart Timetable Paste Import & Teacher Reassignment
 */
export const importTimetablePasteAndSmartUpdate = async (req, res) => {
  try {
    const {
      rawText,
      versionName: requestedVer = 'v2.0',
      versionLabel: requestedLabel,
      archivePrevious = true,
    } = req.body;

    if (!rawText || !rawText.trim()) {
      return res.status(400).json({ success: false, message: 'Timetable text content is required.' });
    }

    const lines = rawText.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid lines found in pasted timetable.' });
    }

    const versionName = await resolveUniqueVersionCode(requestedVer);
    const versionLabel = (requestedLabel || `Timetable ${versionName}`).trim();
    const tempSecret = process.env.DEFAULT_IMPORT_PASSWORD || crypto.randomBytes(12).toString('base64url');
    const defaultPassword = await bcrypt.hash(tempSecret, 10);

    const [depts, courses, sections, rooms, teacherIndex, prevActiveSlots] = await Promise.all([
      prisma.department.findMany(),
      prisma.course.findMany(),
      prisma.section.findMany(),
      prisma.room.findMany(),
      buildTeacherLookupIndex(),
      prisma.timetableSlot.findMany({ where: { isActive: true }, select: { id: true } }),
    ]);

    const prevActiveIds = prevActiveSlots.map((s) => s.id);
    const courseMap = new Map(courses.map((c) => [c.code.toUpperCase(), c.id]));
    const sectionMap = new Map(sections.map((s) => [s.name.toUpperCase(), s.id]));
    const roomMap = new Map(rooms.map((r) => [r.roomNumber.toUpperCase(), r.id]));

    let defaultDeptId = depts[0]?.id;
    if (!defaultDeptId) {
      const genDept = await prisma.department.create({
        data: { name: 'General Academic Department', code: 'GEN' },
      });
      defaultDeptId = genDept.id;
    }

    let importedCount = 0;
    const errors = [];

    const headerLine = lines[0].toLowerCase();
    const startIndex = (headerLine.includes('day') || headerLine.includes('course') || headerLine.includes('time')) ? 1 : 0;

    for (let i = startIndex; i < lines.length; i++) {
      const line = lines[i].trim();
      const delimiter = line.includes('\t') ? '\t' : ',';
      const parts = line.split(delimiter).map((p) => p.trim().replace(/^["']|["']$/g, ''));

      if (parts.length < 5) continue;

      const day = parts[0].toUpperCase();
      const startTime = parts[1];
      const endTime = parts[2];
      const courseCode = parts[3].toUpperCase();
      const courseTitle = parts[4] || courseCode;
      const sectionName = (parts[5] || 'BSCS-1A').toUpperCase();
      const teacherName = parts[6] || '';
      const roomNumber = (parts[7] || 'LH-1').toUpperCase();

      if (!['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].includes(day)) {
        continue;
      }

      try {
        let courseId = courseMap.get(courseCode);
        if (!courseId) {
          const newC = await prisma.course.create({
            data: { code: courseCode, title: courseTitle, departmentId: defaultDeptId },
          });
          courseMap.set(courseCode, newC.id);
          courseId = newC.id;
        }

        let sectionId = sectionMap.get(sectionName);
        if (!sectionId) {
          const newS = await prisma.section.create({
            data: { name: sectionName, semester: 1, academicYear: '2026-2027', departmentId: defaultDeptId },
          });
          sectionMap.set(sectionName, newS.id);
          sectionId = newS.id;
        }

        let roomId = roomMap.get(roomNumber);
        if (!roomId) {
          const newR = await prisma.room.create({
            data: { roomNumber, building: 'Academic Block', floor: 1 },
          });
          roomMap.set(roomNumber, newR.id);
          roomId = newR.id;
        }

        const teacher = await resolveOrCreateTeacher({
          index: teacherIndex,
          teacherName,
          departmentId: defaultDeptId,
          defaultPasswordHash: defaultPassword,
        });

        await prisma.timetableSlot.create({
          data: {
            dayOfWeek: day,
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
      } catch (rowErr) {
        errors.push({ line, error: rowErr.message });
      }
    }

    if (importedCount === 0) {
      return res.status(422).json({
        success: false,
        message: 'No valid timetable rows could be parsed. Existing timetable was not changed.',
        errors: errors.slice(0, 5),
      });
    }

    // Archive previous timetable slots & stamp archivedAt ONLY after new timetable succeeded
    if (archivePrevious) {
      await archivePreviousTimetableVersions(prevActiveIds);
    }
    await prisma.timetableVersion.create({
      data: {
        versionCode: versionName,
        label: versionLabel,
        isActive: true,
        archivedAt: null,
        slotCount: importedCount,
        uploadedBy: req.user?.fullName || 'HOD/Admin',
      },
    });

    broadcastTimetableUpdated({
      versionCode: versionName,
      versionLabel,
      importedCount,
    });

    res.json({
      success: true,
      message: `New Timetable (${versionName}) successfully implemented! ${importedCount} slots active. Previous attendance records remain safely preserved.`,
      importedCount,
      version: versionName,
      versionLabel,
      errors: errors.slice(0, 5),
    });
  } catch (err) {
    console.error('Error in importTimetablePasteAndSmartUpdate:', err);
    res.status(500).json({ success: false, message: 'Failed to process timetable import: ' + err.message });
  }
};

/**
 * HOD / Admin: Get Timetable Versions History
 */
export const getTimetableVersions = async (req, res) => {
  try {
    const slotWhere = {};
    if (req.user.role === 'HOD' && req.user.departmentId) {
      slotWhere.OR = [
        { course: { departmentId: req.user.departmentId } },
        { section: { departmentId: req.user.departmentId } },
      ];
    }

    const [slots, savedVersions, sessionStats] = await Promise.all([
      prisma.timetableSlot.findMany({
        where: slotWhere,
        select: { timetableVersion: true, isActive: true, createdAt: true },
      }),
      prisma.timetableVersion.findMany({
        orderBy: { createdAt: 'desc' },
      }),
      prisma.attendanceSession.groupBy({
        by: ['timetableVersion'],
        where: req.user.role === 'HOD' && req.user.departmentId ? { timetableSlot: slotWhere } : {},
        _count: { id: true },
        _min: { date: true },
        _max: { date: true },
      }),
    ]);

    const metaMap = new Map(savedVersions.map((v) => [v.versionCode, v]));
    const sessMap = new Map(sessionStats.map((s) => [s.timetableVersion || 'v1.0', s]));
    const versionMap = {};

    slots.forEach((s) => {
      const v = s.timetableVersion || 'v1.0';
      if (!versionMap[v]) {
        const meta = metaMap.get(v);
        const sStat = sessMap.get(v);
        const activeFrom = meta?.createdAt || s.createdAt;
        const activeUntil = meta?.archivedAt || null;
        versionMap[v] = {
          versionCode: v,
          label: meta?.label || (v === 'v1.0' ? 'Initial Official Timetable (v1.0)' : `Timetable ${v}`),
          slotCount: 0,
          sessionCount: sStat?._count?.id || 0,
          firstSessionDate: sStat?._min?.date || null,
          lastSessionDate: sStat?._max?.date || null,
          isActive: Boolean(meta?.isActive),
          uploadedBy: meta?.uploadedBy || null,
          activeFrom,
          activeUntil,
        };
      }
      versionMap[v].slotCount++;
      if (s.isActive) versionMap[v].isActive = true;
    });

    const versions = Object.values(versionMap)
      .map((item) => {
        const dur = formatVersionDuration(
          item.activeFrom,
          item.isActive ? null : item.activeUntil || item.lastSessionDate,
          item.isActive
        );
        return {
          ...item,
          durationDays: dur.durationDays,
          durationLabel: dur.durationLabel,
        };
      })
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || new Date(b.activeFrom) - new Date(a.activeFrom));

    res.json({ success: true, versions });
  } catch (err) {
    console.error('Error fetching timetable versions:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch timetable versions.' });
  }
};

async function fetchVersionSlotsWithRecords(reqUser, versionCode) {
  const slotWhere = { timetableVersion: versionCode };
  if (reqUser.role === 'HOD' && reqUser.departmentId) {
    slotWhere.OR = [
      { course: { departmentId: reqUser.departmentId } },
      { section: { departmentId: reqUser.departmentId } },
    ];
  }

  const [versionMeta, slots] = await Promise.all([
    prisma.timetableVersion.findUnique({ where: { versionCode } }),
    prisma.timetableSlot.findMany({
      where: slotWhere,
      include: {
        course: true,
        section: true,
        teacher: { select: { fullName: true, employeeOrRollId: true, email: true } },
        room: true,
        sessions: {
          orderBy: { date: 'asc' },
          include: {
            studentRecords: {
              include: {
                student: { select: { fullName: true, employeeOrRollId: true } },
              },
            },
          },
        },
      },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    }),
  ]);

  return { versionMeta, slots };
}

/**
 * HOD / Admin: View full Timetable Version details (slots, dates, duration, and attendance logs)
 */
export const getTimetableVersionDetails = async (req, res) => {
  try {
    const versionCode = String(req.params.versionCode || '').trim();
    if (!versionCode) {
      return res.status(400).json({ success: false, message: 'Timetable version code is required.' });
    }

    const { versionMeta, slots } = await fetchVersionSlotsWithRecords(req.user, versionCode);
    if (slots.length === 0) {
      return res.status(404).json({ success: false, message: `No slots found for timetable ${versionCode}.` });
    }

    const isActive = slots.some((s) => s.isActive) || Boolean(versionMeta?.isActive);
    const activeFrom = versionMeta?.createdAt || slots[0]?.createdAt;
    let totalSessions = 0;
    let totalStudentLogs = 0;
    let totalPresent = 0;
    let totalAbsent = 0;
    let totalLate = 0;
    let lastSessDate = null;

    const formattedSlots = slots.map((slot) => {
      const sessions = slot.sessions.map((sess) => {
        totalSessions++;
        if (!lastSessDate || new Date(sess.date) > new Date(lastSessDate)) {
          lastSessDate = sess.date;
        }
        let p = 0;
        let a = 0;
        let l = 0;
        const students = sess.studentRecords.map((rec) => {
          totalStudentLogs++;
          if (rec.status === 'PRESENT') { p++; totalPresent++; }
          else if (rec.status === 'ABSENT') { a++; totalAbsent++; }
          else if (rec.status === 'LATE') { l++; totalLate++; }
          return {
            rollNumber: rec.student?.employeeOrRollId || '—',
            fullName: rec.student?.fullName || 'Student',
            status: rec.status,
          };
        });
        return {
          id: sess.id,
          date: new Date(sess.date).toISOString().split('T')[0],
          teacherStatus: sess.teacherStatus,
          presentCount: p,
          absentCount: a,
          lateCount: l,
          totalStudents: students.length,
          students,
        };
      });

      return {
        id: slot.id,
        dayOfWeek: slot.dayOfWeek,
        startTime: slot.startTime,
        endTime: slot.endTime,
        courseCode: slot.course?.code || '',
        courseTitle: slot.course?.title || '',
        sectionName: slot.section?.name || '',
        teacherName: slot.teacher?.fullName || '',
        teacherId: slot.teacher?.employeeOrRollId || '',
        roomNumber: slot.room?.roomNumber || '',
        isActive: slot.isActive,
        sessionsCount: sessions.length,
        sessions,
      };
    });

    const dur = formatVersionDuration(
      activeFrom,
      isActive ? null : versionMeta?.archivedAt || lastSessDate,
      isActive
    );
    const overallPercentage =
      totalStudentLogs > 0 ? Number((((totalPresent + totalLate) / totalStudentLogs) * 100).toFixed(2)) : 0;

    res.json({
      success: true,
      version: {
        versionCode,
        label: versionMeta?.label || versionCode,
        isActive,
        uploadedBy: versionMeta?.uploadedBy || 'HOD/Admin',
        activeFrom,
        activeUntil: versionMeta?.archivedAt || null,
        durationDays: dur.durationDays,
        durationLabel: dur.durationLabel,
        totalSlots: formattedSlots.length,
        totalSessions,
        totalStudentLogs,
        totalPresent,
        totalAbsent,
        totalLate,
        overallPercentage,
      },
      slots: formattedSlots,
    });
  } catch (err) {
    console.error('Error fetching timetable version details:', err);
    res.status(500).json({ success: false, message: 'Failed to load timetable archive details.' });
  }
};

/**
 * HOD / Admin: Export complete archived or active Timetable Version data (Slots + Attendance Logs) as CSV
 */
export const exportTimetableVersionCsv = async (req, res) => {
  try {
    const versionCode = String(req.params.versionCode || '').trim();
    if (!versionCode) {
      return res.status(400).json({ success: false, message: 'Timetable version code is required.' });
    }

    const { versionMeta, slots } = await fetchVersionSlotsWithRecords(req.user, versionCode);

    if (slots.length === 0) {
      return res.status(404).json({ success: false, message: `No slots found for timetable ${versionCode}.` });
    }

    const csvRows = [];
    csvRows.push([
      'Version',
      'Version Label',
      'Version Status',
      'Active From',
      'Archived At',
      'Day',
      'Time Slot',
      'Course Code',
      'Course Title',
      'Section',
      'Room',
      'Teacher Name',
      'Teacher ID',
      'Session Date',
      'Teacher Status',
      'Student Roll No',
      'Student Name',
      'Student Status',
    ].join(','));

    const activeFromStr = versionMeta?.createdAt ? new Date(versionMeta.createdAt).toISOString().split('T')[0] : '';
    const archivedAtStr = versionMeta?.archivedAt ? new Date(versionMeta.archivedAt).toISOString().split('T')[0] : 'Active';

    for (const slot of slots) {
      const slotMeta = [
        escapeCsvCell(versionCode),
        escapeCsvCell(versionMeta?.label || versionCode),
        escapeCsvCell(slot.isActive ? 'ACTIVE' : 'ARCHIVED'),
        escapeCsvCell(activeFromStr),
        escapeCsvCell(archivedAtStr),
        escapeCsvCell(slot.dayOfWeek),
        escapeCsvCell(`${slot.startTime}-${slot.endTime}`),
        escapeCsvCell(slot.course?.code),
        escapeCsvCell(slot.course?.title),
        escapeCsvCell(slot.section?.name),
        escapeCsvCell(slot.room?.roomNumber),
        escapeCsvCell(slot.teacher?.fullName),
        escapeCsvCell(slot.teacher?.employeeOrRollId),
      ];

      if (slot.sessions.length === 0) {
        csvRows.push([...slotMeta, escapeCsvCell('No Session Marked'), '', '', '', ''].join(','));
        continue;
      }

      for (const sess of slot.sessions) {
        const sessDate = new Date(sess.date).toISOString().split('T')[0];
        if (sess.studentRecords.length === 0) {
          csvRows.push([
            ...slotMeta,
            escapeCsvCell(sessDate),
            escapeCsvCell(sess.teacherStatus),
            '',
            '',
            escapeCsvCell('Teacher Only'),
          ].join(','));
          continue;
        }

        for (const rec of sess.studentRecords) {
          csvRows.push([
            ...slotMeta,
            escapeCsvCell(sessDate),
            escapeCsvCell(sess.teacherStatus),
            escapeCsvCell(rec.student?.employeeOrRollId),
            escapeCsvCell(rec.student?.fullName),
            escapeCsvCell(rec.status),
          ].join(','));
        }
      }
    }

    const safeVer = versionCode.replace(/[^a-zA-Z0-9._-]/g, '_');
    const csvContent = '\uFEFF' + csvRows.join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Timetable_${safeVer}_Archive.csv"`);
    res.status(200).send(csvContent);
  } catch (err) {
    console.error('Error exporting timetable version CSV:', err);
    res.status(500).json({ success: false, message: 'Failed to export timetable version archive.' });
  }
};

/**
 * HOD / Admin: List Sections with Student Count & Active Timetable Class Count
 */
export const getAdminSections = async (req, res) => {
  try {
    const whereClause = {};
    if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.departmentId = req.user.departmentId;
    }

    const sections = await prisma.section.findMany({
      where: whereClause,
      include: {
        department: { select: { id: true, name: true, code: true } },
        _count: {
          select: {
            students: true,
            slots: { where: { isActive: true } },
          },
        },
      },
      orderBy: [{ semester: 'asc' }, { name: 'asc' }],
    });

    // Prioritize sections that belong to active timetable slots
    const sorted = [...sections].sort((a, b) => (b._count?.slots || 0) - (a._count?.slots || 0));

    res.json({
      success: true,
      sections: sorted.map((s) => ({
        id: s.id,
        name: s.name,
        semester: s.semester,
        academicYear: s.academicYear,
        departmentCode: s.department?.code || 'CS',
        departmentName: s.department?.name || 'Department',
        studentCount: s._count?.students || 0,
        activeSlotsCount: s._count?.slots || 0,
      })),
    });
  } catch (err) {
    console.error('Error fetching admin sections:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch sections.' });
  }
};

/**
 * HOD / Admin: Upload Student Roster (CSV, PDF, Word, TXT, or pasted text)
 * Automatically detects/applies Class, Section, Semester and binds students to active Timetable Classes.
 */
export const importStudentsByAdmin = async (req, res) => {
  const tempFilePath = req.file?.path || null;
  try {
    const {
      targetSectionId = '',
      className = '',
      sectionName = '',
      semester = '',
      session = '',
      rawText = '',
    } = req.body || {};

    if (!tempFilePath && !rawText.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please select a CSV, PDF, Word, or Text student list file (or paste student records).',
      });
    }

    if (tempFilePath) {
      validateUploadedFileSignature(tempFilePath, req.file?.originalname || '');
    }

    if (targetSectionId.trim() && req.user.role === 'HOD') {
      const targetSec = await prisma.section.findUnique({
        where: { id: targetSectionId.trim() },
        select: { departmentId: true },
      });
      if (!targetSec) {
        safeUnlink(tempFilePath);
        return res.status(404).json({ success: false, message: 'Target section not found.' });
      }
      if (!isWithinHodDepartmentScope(req.user, [targetSec.departmentId])) {
        safeUnlink(tempFilePath);
        return res.status(403).json({
          success: false,
          message: 'Access denied: Cannot import students into another department section.',
        });
      }
    }

    const result = await importStudentsUniversal({
      filePath: tempFilePath,
      originalName: req.file?.originalname || '',
      rawText: rawText.trim(),
      targetSectionId: targetSectionId.trim(),
      className: className.trim(),
      sectionName: sectionName.trim(),
      semester: semester ? parseInt(semester, 10) : null,
      session: session.trim(),
    });

    safeUnlink(tempFilePath);

    await logAdminAction(req, {
      action: 'STUDENT_IMPORT',
      targetType: 'Section',
      targetId: result.resolvedSection,
      details: {
        enrolledCount: result.enrolledCount,
        semester: result.resolvedSemester,
        session: result.resolvedSession,
      },
    });

    res.json({
      success: true,
      message: result.linkedSections.some((section) => section.activeTimetableSlots > 0)
        ? `${result.enrolledCount} students enrolled into ${result.resolvedSection} (Sem ${result.resolvedSemester}, ${result.resolvedSession}) and linked to its active timetable classes.`
        : `${result.enrolledCount} students enrolled into ${result.resolvedSection}, but no active timetable classes matched this section. Select the timetable section before importing.`,
      ...result,
    });
  } catch (err) {
    if (tempFilePath) {
      try {
        fs.unlinkSync(tempFilePath);
      } catch (_) {}
    }
    console.error('Error in importStudentsByAdmin:', err);
    res.status(400).json({
      success: false,
      message: err.message || 'Failed to import students.',
    });
  }
};




