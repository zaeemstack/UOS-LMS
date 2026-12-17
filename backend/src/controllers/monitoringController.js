import fs from 'fs';
import path from 'path';
import prisma from '../config/db.js';
import emailService from '../services/emailService.js';
import { broadcastMonitoringAlert } from '../services/websocketService.js';
import { validateUploadedImageSignature, safeUnlink } from '../utils/fileUploadSecurity.js';
import { isWithinHodDepartmentScope } from '../utils/securityHelpers.js';
import { logAdminAction } from '../utils/auditLogger.js';

const DAYS_MAP = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const MONITORING_UPLOAD_DIR = path.resolve('uploads', 'monitoring');

function toMinutes(hhmm) {
  const parts = String(hhmm || '').split(':');
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1] || '0', 10);
  if (Number.isNaN(h)) return null;
  return h * 60 + (Number.isNaN(m) ? 0 : m);
}

function computeLiveSlotState(dayOfWeek, startTime, endTime, now) {
  const todayDay = DAYS_MAP[now.getDay()];
  if (dayOfWeek !== todayDay) {
    return { liveStatus: 'SCHEDULED', isRunningNow: false };
  }
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const sMin = toMinutes(startTime);
  const eMin = toMinutes(endTime);
  if (sMin === null || eMin === null) {
    return { liveStatus: 'SCHEDULED', isRunningNow: false };
  }
  if (nowMin >= sMin && nowMin <= eMin) {
    return { liveStatus: 'RUNNING_NOW', isRunningNow: true };
  }
  if (nowMin < sMin) {
    return { liveStatus: 'UPCOMING', isRunningNow: false };
  }
  return { liveStatus: 'ENDED', isRunningNow: false };
}

/**
 * Monitor / HOD / Admin: List live & today's active timetable slots without exposing student rosters.
 * Allows Monitor to match teacher outside the classroom and click photo if empty.
 */
export const getLiveMonitoringSlots = async (req, res) => {
  try {
    const now = new Date();
    const todayDay = DAYS_MAP[now.getDay()];
    const requestedDay = String(req.query.day || todayDay).toUpperCase().trim();

    const whereClause = { isActive: true };
    if (requestedDay !== 'ALL') {
      whereClause.dayOfWeek = requestedDay;
    }

    if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.OR = [
        { course: { departmentId: req.user.departmentId } },
        { section: { departmentId: req.user.departmentId } },
      ];
    } else if (req.user.role === 'MONITOR' && req.user.departmentId) {
      whereClause.OR = [
        { course: { departmentId: req.user.departmentId } },
        { section: { departmentId: req.user.departmentId } },
      ];
    }

    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const slots = await prisma.timetableSlot.findMany({
      where: whereClause,
      include: {
        course: { select: { id: true, code: true, title: true, departmentId: true, department: { select: { name: true, code: true } } } },
        section: { select: { id: true, name: true, semester: true, departmentId: true } },
        teacher: { select: { id: true, fullName: true, employeeOrRollId: true } },
        room: { select: { id: true, roomNumber: true, building: true, floor: true } },
        sessions: {
          where: { date: { gte: startOfDay, lte: endOfDay } },
          select: { id: true, teacherStatus: true, teacherMarkedAt: true },
        },
        inspections: {
          where: { reportedAt: { gte: startOfDay, lte: endOfDay } },
          select: { id: true, status: true, reportedAt: true },
          orderBy: { reportedAt: 'desc' },
        },
      },
      orderBy: [{ startTime: 'asc' }],
    });

    const formatted = slots
      .map((slot) => {
        const timing = computeLiveSlotState(slot.dayOfWeek, slot.startTime, slot.endTime, now);
        return {
          id: slot.id,
          dayOfWeek: slot.dayOfWeek,
          startTime: slot.startTime,
          endTime: slot.endTime,
          liveStatus: timing.liveStatus,
          isRunningNow: timing.isRunningNow,
          courseCode: slot.course?.code || '',
          courseTitle: slot.course?.title || '',
          sectionName: slot.section?.name || '',
          teacherName: slot.teacher?.fullName || '',
          teacherIdCode: slot.teacher?.employeeOrRollId || '',
          roomNumber: slot.room?.roomNumber || '',
          building: slot.room?.building || '',
          floor: slot.room?.floor || 1,
          departmentName: slot.course?.department?.name || 'Department',
          departmentCode: slot.course?.department?.code || '',
          teacherMarkedToday: slot.sessions.length > 0,
          todayAlertsCount: slot.inspections.length,
          latestAlertStatus: slot.inspections[0]?.status || null,
        };
      })
      .sort((a, b) => {
        const rank = { RUNNING_NOW: 0, UPCOMING: 1, SCHEDULED: 2, ENDED: 3 };
        const diff = (rank[a.liveStatus] ?? 4) - (rank[b.liveStatus] ?? 4);
        if (diff !== 0) return diff;
        return a.startTime.localeCompare(b.startTime);
      });

    const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    res.json({
      success: true,
      serverDay: todayDay,
      serverTime: currentTime,
      count: formatted.length,
      slots: formatted,
    });
  } catch (err) {
    console.error('Error fetching live monitoring slots:', err);
    res.status(500).json({ success: false, message: 'Failed to load live monitoring slots.' });
  }
};

/**
 * Monitor: Upload camera photo & alert HOD + Admins when a scheduled room is empty / teacher absent.
 */
export const createMonitoringAlert = async (req, res) => {
  const uploadedPath = req.file?.path || null;
  try {
    const { timetableSlotId, remarks = '', issueType = 'CLASS_EMPTY_NO_TEACHER' } = req.body || {};

    if (!timetableSlotId) {
      safeUnlink(uploadedPath);
      return res.status(400).json({ success: false, message: 'Timetable slot ID is required.' });
    }

    if (!uploadedPath) {
      return res.status(400).json({
        success: false,
        message: 'A camera photo of the empty classroom is required to submit an alert.',
      });
    }

    validateUploadedImageSignature(uploadedPath);

    const slot = await prisma.timetableSlot.findUnique({
      where: { id: timetableSlotId },
      include: {
        course: { include: { department: true } },
        section: true,
        teacher: { select: { id: true, fullName: true, employeeOrRollId: true } },
        room: true,
      },
    });

    if (!slot || !slot.isActive) {
      safeUnlink(uploadedPath);
      return res.status(404).json({ success: false, message: 'Active timetable slot not found.' });
    }

    const deptId = slot.course?.departmentId || slot.section?.departmentId;
    if (req.user.role === 'MONITOR' && req.user.departmentId && req.user.departmentId !== deptId) {
      safeUnlink(uploadedPath);
      return res.status(403).json({
        success: false,
        message: 'Access denied: Cannot report slots outside your assigned department.',
      });
    }

    const allowedIssues = new Set(['CLASS_EMPTY_NO_TEACHER', 'TEACHER_ABSENT', 'ROOM_LOCKED', 'OTHER']);
    const cleanIssue = allowedIssues.has(String(issueType).toUpperCase())
      ? String(issueType).toUpperCase()
      : 'CLASS_EMPTY_NO_TEACHER';

    const report = await prisma.classroomInspectionReport.create({
      data: {
        timetableSlotId: slot.id,
        monitorId: req.user.id,
        departmentId: deptId,
        issueType: cleanIssue,
        remarks: String(remarks || '').trim() || 'Classroom found empty — teacher not present.',
        photoPath: path.basename(uploadedPath),
        photoMimeType: req.file?.mimetype || 'image/jpeg',
        status: 'OPEN',
      },
      include: {
        monitor: { select: { id: true, fullName: true, employeeOrRollId: true } },
        department: { select: { id: true, name: true, code: true } },
        timetableSlot: {
          include: {
            course: { select: { code: true, title: true } },
            section: { select: { name: true } },
            teacher: { select: { fullName: true, employeeOrRollId: true } },
            room: { select: { roomNumber: true, building: true } },
          },
        },
      },
    });

    // Automatically notify Department HOD(s) and all active Admins
    const recipients = await prisma.user.findMany({
      where: {
        isActive: true,
        OR: [
          { role: 'ADMIN' },
          { role: 'HOD', departmentId: deptId },
        ],
      },
      select: { email: true, role: true },
    });

    const recipientEmails = recipients.map((u) => u.email).filter(Boolean);

    broadcastMonitoringAlert({
      id: report.id,
      departmentId: deptId,
      departmentName: report.department?.name,
      courseCode: slot.course?.code,
      courseTitle: slot.course?.title,
      sectionName: slot.section?.name,
      roomNumber: slot.room?.roomNumber,
      teacherName: slot.teacher?.fullName,
      monitorName: report.monitor?.fullName,
      remarks: report.remarks,
      reportedAt: report.reportedAt,
    });

    emailService
      .notifyEmptyClassroomAlert({
        recipients: recipientEmails,
        monitorName: report.monitor?.fullName || 'Monitor',
        teacherName: slot.teacher?.fullName || 'Teacher',
        courseCode: slot.course?.code || '',
        courseTitle: slot.course?.title || '',
        sectionName: slot.section?.name || '',
        roomNumber: slot.room?.roomNumber || '',
        timeSlot: `${slot.dayOfWeek} ${slot.startTime}-${slot.endTime}`,
        remarks: report.remarks,
      })
      .catch(() => {});

    await logAdminAction(req, {
      action: 'MONITORING_ALERT_SUBMITTED',
      targetType: 'ClassroomInspectionReport',
      targetId: report.id,
      details: {
        slotId: slot.id,
        room: slot.room?.roomNumber,
        teacher: slot.teacher?.fullName,
        notifiedCount: recipientEmails.length,
      },
    });

    res.status(201).json({
      success: true,
      message: `Empty class alert sent to HOD & Admins (${recipientEmails.length} notified).`,
      alert: {
        id: report.id,
        status: report.status,
        issueType: report.issueType,
        remarks: report.remarks,
        reportedAt: report.reportedAt,
        photoUrl: `/monitoring/alerts/${report.id}/photo`,
        courseCode: slot.course?.code,
        courseTitle: slot.course?.title,
        sectionName: slot.section?.name,
        roomNumber: slot.room?.roomNumber,
        teacherName: slot.teacher?.fullName,
      },
    });
  } catch (err) {
    safeUnlink(uploadedPath);
    console.error('Error creating monitoring alert:', err);
    res.status(400).json({
      success: false,
      message: err.message || 'Failed to submit monitoring alert.',
    });
  }
};

/**
 * Monitor / HOD / Admin: List classroom monitoring alerts (strictly scoped by role & department).
 */
export const getMonitoringAlerts = async (req, res) => {
  try {
    const whereClause = {};
    if (req.user.role === 'MONITOR') {
      whereClause.monitorId = req.user.id;
    } else if (req.user.role === 'HOD' && req.user.departmentId) {
      whereClause.departmentId = req.user.departmentId;
    }

    if (req.query.status) {
      whereClause.status = String(req.query.status).toUpperCase().trim();
    }

    const alerts = await prisma.classroomInspectionReport.findMany({
      where: whereClause,
      orderBy: { reportedAt: 'desc' },
      take: 100,
      include: {
        monitor: { select: { id: true, fullName: true, employeeOrRollId: true } },
        department: { select: { id: true, name: true, code: true } },
        reviewedBy: { select: { id: true, fullName: true, role: true } },
        timetableSlot: {
          include: {
            course: { select: { code: true, title: true } },
            section: { select: { name: true } },
            teacher: { select: { fullName: true, employeeOrRollId: true } },
            room: { select: { roomNumber: true, building: true } },
          },
        },
      },
    });

    res.json({
      success: true,
      count: alerts.length,
      alerts: alerts.map((a) => ({
        id: a.id,
        status: a.status,
        issueType: a.issueType,
        remarks: a.remarks,
        reportedAt: a.reportedAt,
        reviewedAt: a.reviewedAt,
        reviewNotes: a.reviewNotes,
        photoUrl: `/monitoring/alerts/${a.id}/photo`,
        departmentName: a.department?.name || 'Department',
        monitorName: a.monitor?.fullName || 'Monitor',
        monitorIdCode: a.monitor?.employeeOrRollId || '',
        reviewedByName: a.reviewedBy?.fullName || null,
        courseCode: a.timetableSlot?.course?.code || '',
        courseTitle: a.timetableSlot?.course?.title || '',
        sectionName: a.timetableSlot?.section?.name || '',
        teacherName: a.timetableSlot?.teacher?.fullName || '',
        roomNumber: a.timetableSlot?.room?.roomNumber || '',
        building: a.timetableSlot?.room?.building || '',
        dayOfWeek: a.timetableSlot?.dayOfWeek || '',
        startTime: a.timetableSlot?.startTime || '',
        endTime: a.timetableSlot?.endTime || '',
      })),
    });
  } catch (err) {
    console.error('Error fetching monitoring alerts:', err);
    res.status(500).json({ success: false, message: 'Failed to load monitoring alerts.' });
  }
};

/**
 * Private Storage Endpoint: Stream alert photo ONLY to authorized ADMIN, dept-scoped HOD, or submitting MONITOR.
 */
export const getMonitoringAlertPhoto = async (req, res) => {
  try {
    const { id } = req.params;
    const report = await prisma.classroomInspectionReport.findUnique({ where: { id } });
    if (!report) {
      return res.status(404).json({ success: false, message: 'Monitoring alert not found.' });
    }

    const isAllowed =
      req.user.role === 'ADMIN' ||
      (req.user.role === 'HOD' && isWithinHodDepartmentScope(req.user, [report.departmentId])) ||
      (req.user.role === 'MONITOR' && report.monitorId === req.user.id);

    if (!isAllowed) {
      return res.status(403).json({ success: false, message: 'Access denied to this inspection photo.' });
    }

    const safeFileName = path.basename(report.photoPath || '');
    const fullPath = path.resolve(MONITORING_UPLOAD_DIR, safeFileName);
    if (!fullPath.startsWith(MONITORING_UPLOAD_DIR) || !fs.existsSync(fullPath)) {
      return res.status(404).json({ success: false, message: 'Inspection photo not found on server.' });
    }

    res.setHeader('Content-Type', report.photoMimeType || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=300');
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    console.error('Error serving monitoring photo:', err);
    res.status(500).json({ success: false, message: 'Failed to load inspection photo.' });
  }
};

/**
 * HOD / Admin: Acknowledge or Resolve a classroom monitoring alert
 */
export const reviewMonitoringAlert = async (req, res) => {
  try {
    const { id } = req.params;
    const { status = 'ACKNOWLEDGED', reviewNotes = '' } = req.body || {};
    const cleanStatus = String(status).toUpperCase().trim();

    if (!['ACKNOWLEDGED', 'RESOLVED'].includes(cleanStatus)) {
      return res.status(400).json({ success: false, message: 'Status must be ACKNOWLEDGED or RESOLVED.' });
    }

    const existing = await prisma.classroomInspectionReport.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Monitoring alert not found.' });
    }

    if (!isWithinHodDepartmentScope(req.user, [existing.departmentId])) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Alert belongs to another department.',
      });
    }

    const updated = await prisma.classroomInspectionReport.update({
      where: { id },
      data: {
        status: cleanStatus,
        reviewedById: req.user.id,
        reviewedAt: new Date(),
        reviewNotes: String(reviewNotes || '').trim() || `Marked ${cleanStatus} by ${req.user.fullName}`,
      },
    });

    await logAdminAction(req, {
      action: `MONITORING_ALERT_${cleanStatus}`,
      targetType: 'ClassroomInspectionReport',
      targetId: id,
      details: { status: cleanStatus },
    });

    res.json({
      success: true,
      message: `Monitoring alert marked as ${cleanStatus}.`,
      alert: updated,
    });
  } catch (err) {
    console.error('Error reviewing monitoring alert:', err);
    res.status(500).json({ success: false, message: 'Failed to update monitoring alert.' });
  }
};
