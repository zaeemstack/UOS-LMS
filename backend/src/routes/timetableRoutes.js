import { Router } from 'express';
import { getTeacherTodaySchedule, getSlotRosterForMarking } from '../controllers/timetableController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';

const router = Router();

// Timetable roster routes are restricted from MONITOR/STUDENT accounts
router.use(requireAuth, requireRole('TEACHER', 'HOD', 'ADMIN'));

// Routes for teacher to view timetable and roster
router.get('/today', getTeacherTodaySchedule);
router.get('/slots', getTeacherTodaySchedule);
router.get('/slot/:slotId/roster', getSlotRosterForMarking);

export default router;
