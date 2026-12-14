import prisma from '../config/db.js';
import { getClientIp } from './ipUtils.js';

/**
 * Records privileged ADMIN / HOD actions in AdminAuditLog for tamper-evident accountability.
 */
export async function logAdminAction(req, { action, targetType = null, targetId = null, details = null }) {
  try {
    if (!req?.user?.id) return;
    await prisma.adminAuditLog.create({
      data: {
        actorId: req.user.id,
        actorEmail: req.user.email || 'unknown',
        actorRole: req.user.role || 'UNKNOWN',
        action: String(action || 'UNKNOWN_ACTION'),
        targetType: targetType ? String(targetType) : null,
        targetId: targetId ? String(targetId) : null,
        details: details ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
        ipAddress: req.clientIp || getClientIp(req),
      },
    });
  } catch (err) {
    console.error('[AdminAuditLog] Failed to record admin action:', err.message);
  }
}
