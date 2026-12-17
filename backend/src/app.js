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
import monitoringRoutes from './routes/monitoringRoutes.js';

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
        styleSrc: ["'self'", "'unsafe-inline'"],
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
app.use('/api/monitoring', monitoringRoutes);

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

// Google Play Console: Hosted Privacy Policy & Account Deletion Pages
app.get('/privacy-policy', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Privacy Policy — UOS Attendance</title>
  <style>
    body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:780px;margin:32px auto;padding:0 18px;color:#0f172a;line-height:1.6}
    h1,h2{color:#0a4d36}
    .card{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin:16px 0}
  </style>
</head>
<body>
  <h1>Privacy Policy — UOS Attendance</h1>
  <p><strong>Effective Date:</strong> December 2026 · <strong>Organization:</strong> University of Sahiwal</p>
  <div class="card">
    <h2>1. Information We Collect</h2>
    <ul>
      <li><strong>Account Information:</strong> Full name, official email address, employee/roll ID, department, and role issued by the university administration.</li>
      <li><strong>Attendance Records:</strong> Class session timestamps, student attendance status (Present, Absent, Late, Excused), and override justification notes.</li>
      <li><strong>Device &amp; Network Verification Signals:</strong> Local campus Wi-Fi network verification (gateway/subnet check) and client IP address for anti-proxy audit logging.</li>
      <li><strong>Biometric Verification:</strong> Fingerprint / Face ID prompts are processed strictly on-device by the Android/iOS operating system via standard OS biometric APIs; biometric templates or raw scans are never transmitted to or stored by our servers.</li>
    </ul>
  </div>
  <div class="card">
    <h2>2. How Data Is Used &amp; Protected</h2>
    <p>Collected data is used solely for academic attendance management, timetable scheduling, and semester eligibility reporting at University of Sahiwal. All authentication and API communications are encrypted in transit over HTTPS using signed JWT tokens. We do not sell, rent, or share personal data with third-party advertisers.</p>
  </div>
  <div class="card">
    <h2>3. Data Retention &amp; Account Deletion</h2>
    <p>Academic records are retained per University policy. Authorized administrators may delete user accounts or purge attendance records directly from the administrative portal, or users may request account/data deletion via <a href="/account-deletion">Account Deletion Instructions</a>.</p>
  </div>
</body>
</html>`);
});

app.get('/account-deletion', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Account &amp; Data Deletion — UOS Attendance</title>
  <style>
    body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:740px;margin:32px auto;padding:0 18px;color:#0f172a;line-height:1.6}
    h1,h2{color:#0a4d36}
    .card{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin:16px 0}
  </style>
</head>
<body>
  <h1>Account &amp; Data Deletion — UOS Attendance</h1>
  <div class="card">
    <p>UOS Attendance accounts are provisioned by University of Sahiwal administration for authorized faculty, HODs, and enrolled students.</p>
    <h2>How to Request Deletion</h2>
    <ol>
      <li>Contact your Department HOD or System Administrator using your official university email address with your Employee ID or Roll Number.</li>
      <li>The administrator can permanently deactivate or delete your user account from the Admin Management Portal.</li>
      <li>Note: Official semester attendance audit logs required for university compliance may be retained as part of institutional academic records.</li>
    </ol>
  </div>
</body>
</html>`);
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
