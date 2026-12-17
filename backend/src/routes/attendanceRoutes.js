import { Router } from 'express';
import {
  submitDualAttendance,
  getTeacherAttendanceHistory,
  createOverrideRequest,
  getTeacherOverrideRequests,
  importStudentsForClass,
} from '../controllers/attendanceController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';
import { ipFenceMiddleware } from '../middlewares/ipFenceMiddleware.js';
import { uploadFileFilter } from '../utils/fileUploadSecurity.js';
import multer from 'multer';
import fs from 'fs';

// Ensure uploads directory exists
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB max
  fileFilter: uploadFileFilter,
});

const router = Router();

// Attendance operations are strictly barred from MONITOR / STUDENT accounts
router.use(requireAuth, requireRole('TEACHER', 'HOD', 'ADMIN'));

// Strict Security: Attendance submission can ONLY be executed when connected to University Wi-Fi!
router.post('/submit', ipFenceMiddleware({ logViolations: true }), submitDualAttendance);
router.get('/history', getTeacherAttendanceHistory);
router.post('/request-override', createOverrideRequest);
router.get('/override-requests', getTeacherOverrideRequests);

// Teacher Class Student Roster Import (CSV, TXT, Excel-CSV list)
router.post('/import-students', upload.single('file'), importStudentsForClass);

export default router;

