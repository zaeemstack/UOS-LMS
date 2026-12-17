import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import {
  getLiveMonitoringSlots,
  createMonitoringAlert,
  getMonitoringAlerts,
  getMonitoringAlertPhoto,
  reviewMonitoringAlert,
} from '../controllers/monitoringController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';
import { imageUploadFilter } from '../utils/fileUploadSecurity.js';

const uploadDir = path.resolve('uploads', 'monitoring');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const uploadPhoto = multer({
  dest: uploadDir,
  limits: { fileSize: 8 * 1024 * 1024 }, // 8 MB max per inspection photo
  fileFilter: imageUploadFilter,
});

const router = Router();

router.use(requireAuth, requireRole('MONITOR', 'HOD', 'ADMIN'));

router.get('/live-slots', getLiveMonitoringSlots);
router.get('/alerts', getMonitoringAlerts);
router.get('/alerts/:id/photo', getMonitoringAlertPhoto);
router.post('/alerts', requireRole('MONITOR', 'ADMIN'), uploadPhoto.single('photo'), createMonitoringAlert);
router.post('/alerts/:id/review', requireRole('HOD', 'ADMIN'), reviewMonitoringAlert);

export default router;
