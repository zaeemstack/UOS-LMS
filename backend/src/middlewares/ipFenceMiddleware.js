import { getClientIp } from '../utils/ipUtils.js';

/**
 * Express Middleware: Network Metadata Inspector
 * Campus Wi-Fi / IP perimeter restriction has been removed; requests from any network are allowed.
 */
export const ipFenceMiddleware = () => {
  return async (req, res, next) => {
    req.clientIp = getClientIp(req);
    req.isCampusNetwork = true;
    next();
  };
};

/**
 * Lightweight check to provide client IP metadata without blocking
 */
export const ipInspectorMiddleware = (req, res, next) => {
  req.clientIp = getClientIp(req);
  req.isCampusNetwork = true;
  next();
};
