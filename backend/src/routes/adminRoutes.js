import { Router } from 'express';
import {
  getLiveAdminDashboard,
  overrideSlotLock,
  getDelinquencyReport,
  getPerimeterAuditLogs,
  getAdminAuditLogs,
  getTimetableMetadata,
  createTimetableSlot,
  deleteTimetableSlot,
  handleBulkImport,
  downloadTemplate,
  getOverrideRequests,
  reviewOverrideRequest,
  getAllUsers,
  resetUserPassword,
  getDepartments,
  createUser,
  deleteUser,
  createDepartment,
  createCourse,
  createSection,
  getAttendanceResetSummary,
  purgeAttendanceRecords,
  getTeacherAttendanceRecordsForAdmin,
  importTimetablePasteAndSmartUpdate,
  getTimetableVersions,
  getTimetableVersionDetails,
  exportTimetableVersionCsv,
  getAdminSections,
  importStudentsByAdmin,
} from '../controllers/adminController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';
import { uploadFileFilter } from '../utils/fileUploadSecurity.js';
import multer from 'multer';
import fs from 'fs';

// Ensure uploads directory exists
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

// Accept strictly validated CSV, PDF, Word, Excel, and Text files up to 25 MB
const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: uploadFileFilter,
});

const router = Router();

// Enforce authentication and ADMIN / HOD authorization on ALL admin routes
router.use(requireAuth, requireRole('ADMIN', 'HOD'));

router.get('/import/template/:type', downloadTemplate);

router.get('/dashboard', getLiveAdminDashboard);
router.post('/override', overrideSlotLock);
router.get('/delinquency-report', getDelinquencyReport);
router.get('/audit-logs', requireRole('ADMIN'), getPerimeterAuditLogs);
router.get('/admin-logs', requireRole('ADMIN'), getAdminAuditLogs);

// Override Requests from Teachers
router.get('/override-requests', getOverrideRequests);
router.post('/override-requests/review', reviewOverrideRequest);

// User & HOD Password Management
router.get('/users', getAllUsers);
router.get('/teachers/:teacherId/attendance', getTeacherAttendanceRecordsForAdmin);
router.post('/users', requireRole('ADMIN'), createUser);
router.delete('/users/:userId', requireRole('ADMIN'), deleteUser);
router.post('/users/reset-password', requireRole('ADMIN'), resetUserPassword);
router.get('/departments', getDepartments);
router.get('/sections', getAdminSections);
router.post('/departments', requireRole('ADMIN'), createDepartment);
router.post('/courses', requireRole('ADMIN', 'HOD'), createCourse);
router.post('/sections', requireRole('ADMIN', 'HOD'), createSection);
router.post('/students/import', upload.single('file'), importStudentsByAdmin);

// Timetable & Class Schedule Management
router.get('/timetable/manage', getTimetableMetadata);
router.post('/timetable/slot', createTimetableSlot);
router.delete('/timetable/slot/:slotId', deleteTimetableSlot);
router.post('/timetable/paste-import', importTimetablePasteAndSmartUpdate);
router.get('/timetable/versions', getTimetableVersions);
router.get('/timetable/versions/:versionCode/details', getTimetableVersionDetails);
router.get('/timetable/versions/:versionCode/export-csv', exportTimetableVersionCsv);

// Bulk CSV Upload Routes
router.post('/import/:type', upload.single('file'), handleBulkImport);

// Academic Reset & Fresh Start (Semester / Post-Pilot Purge)
router.get('/reset-attendance/summary', getAttendanceResetSummary);
router.post('/reset-attendance/purge', purgeAttendanceRecords);

export default router;

