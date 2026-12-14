import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { sanitizeInputMiddleware } from './middlewares/sanitizeMiddleware.js';

import authRoutes from './routes/authRoutes.js';
import timetableRoutes from './routes/timetableRoutes.js';
import attendanceRoutes from './routes/attendanceRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import networkRoutes from './routes/networkRoutes.js';
import reportRoutes from './routes/reportRoutes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const isProd = process.env.NODE_ENV === 'production';
const app = express();

// Hide framework fingerprint & configure trusted proxy cleanly
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);

// Strict Security Headers (CSP, X-Content-Type-Options, Frameguard, Referrer-Policy, HSTS)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
    frameguard: { action: 'deny' },
    dnsPrefetchControl: { allow: false },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xContentTypeOptions: true,
  })
);

// Enforce HTTPS in production (direct TLS or behind reverse proxy)
if (isProd && process.env.FORCE_HTTPS !== 'false') {
  app.use((req, res, next) => {
    const proto = req.headers['x-forwarded-proto'];
    if (!req.secure && proto !== 'https') {
      return res.redirect(301, `https://${req.hostname}${req.originalUrl}`);
    }
    next();
  });
}

// Rate Limiting for Auth & Sensitive Endpoints
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests from this IP. Please try again after 15 minutes.',
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many login attempts from this IP. Please try again after 15 minutes.',
  },
});

// Locked-down CORS Policy:
// - Native mobile apps send no Origin header -> allowed
// - In production: strictly require explicit CORS_ORIGIN allowlist
// - In development: allow localhost / private LAN Expo Web origins, reject arbitrary external sites
const configuredOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter((o) => o && o !== '*');

const LOCAL_DEV_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]|200)\.\d{1,3}\.\d{1,3})(?::\d+)?$/i;

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (configuredOrigins.includes(origin)) return callback(null, true);
      if (!isProd && LOCAL_DEV_ORIGIN_REGEX.test(origin)) return callback(null, true);
      return callback(Object.assign(new Error('CORS policy: Origin not allowed.'), { status: 403 }));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', ...(isProd ? [] : ['x-simulated-ip'])],
    credentials: true,
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(sanitizeInputMiddleware);
app.use('/api', apiLimiter);

// Public health & network diagnostics endpoint (doesn't block so client can check network state)
app.use('/api/network', networkRoutes);

// Core university academic endpoints
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/timetable', timetableRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/reports', reportRoutes);

// Minimal Root Status Endpoint (no internal endpoint enumeration in production)
app.get('/', (_req, res) => {
  res.json(
    isProd
      ? { status: 'online', system: 'University of Sahiwal Attendance API' }
      : {
          status: 'online',
          system: 'University of Sahiwal Attendance Mobile App API',
          version: '2.0.0',
        }
  );
});

// Fallback 404 handler for API routes
app.use('/api', (_req, res) => {
  res.status(404).json({ success: false, message: 'API endpoint not found.' });
});

// Centralized error handler (suppresses internal details in production)
app.use((err, _req, res, _next) => {
  console.error('[Global Error]', err);
  const status = err.name === 'MulterError' ? 400 : (err.status || 500);
  const clientMessage =
    isProd && status >= 500
      ? 'Internal Server Error'
      : err.message || 'Internal Server Error';
  res.status(status).json({
    success: false,
    message: clientMessage,
  });
});

export default app;
