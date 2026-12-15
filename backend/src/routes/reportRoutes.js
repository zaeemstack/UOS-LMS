import { Router } from 'express';
import {
  getAttendanceSummaryReport,
  exportAttendanceReportCsv,
  getFacultyAttendanceAuditLedger,
  getFacultySemesterSummary,
  exportSingleTeacherSemesterCsv,
  getPersonAttendanceLookup,
} from '../controllers/reportController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';

const router = Router();

// Search Teacher / Student attendance across active & archived timetables (department/role scoped in controller)
router.get('/person-attendance', requireAuth, requireRole('ADMIN', 'HOD', 'TEACHER'), getPersonAttendanceLookup);

// HOD and ADMIN can view and export reports
router.use(requireAuth, requireRole('ADMIN', 'HOD'));

router.get('/summary', getAttendanceSummaryReport);
router.get('/export/csv', exportAttendanceReportCsv);
router.get('/faculty-audit-ledger', getFacultyAttendanceAuditLedger);
router.get('/faculty-semester-summary', getFacultySemesterSummary);
router.get('/teacher/:teacherId/export-semester-csv', exportSingleTeacherSemesterCsv);

export default router;
