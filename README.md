# University of Sahiwal (UOS) — Attendance & Timetable Portal

Official faculty attendance, timetable management, and academic analytics platform for the **University of Sahiwal**.  
*Developed by **Muhammad Zaeem** & **Muhammad Saif Ullah***

[![Platform](https://img.shields.io/badge/Platform-React%20Native%20%7C%20Expo%20SDK%2058-0a4d36.svg)]()
[![Backend](https://img.shields.io/badge/Backend-Node.js%20%7C%20Express%20%7C%20Prisma-emerald.svg)]()
[![Build](https://img.shields.io/badge/Android-Play%20Store%20AAB%20Ready-green.svg)]()

---

## 1. Overview

The **UOS Attendance Portal** streamlines classroom attendance marking, departmental timetable updates, student roster enrollment, and semester attendance reporting across **Android, iOS, and Web**:

- **Campus Perimeter & Biometric Verification:** Attendance submissions require an active authorized campus network connection and on-device biometric confirmation (Fingerprint / Face ID).
- **Automated Timetable Windowing & Override Workflow:** Scheduled classes automatically open during active class windows and lock after the cutoff, with formal late-override approval by the Head of Department (HOD).
- **Non-Destructive Timetable Versioning:** Uploading a revised timetable (`.csv`, `.pdf`, `.doc`, `.docx`) activates new class slots across all faculty accounts while archiving earlier timetable versions and preserving all historical attendance logs.
- **Unified Search & Attendance Percentage Calculator:** Instantly search any student or faculty member by name, roll number, or employee ID to view Present, Absent, Late, Total, subject breakdowns, and simulate attendance percentages against the 75% rule.

---

## 2. Application Modules

### Teacher / Lecturer Portal
1. **Authenticated Sign-In (`LoginScreen.js`)**
   - Institutional Employee ID / Email and password authentication backed by server-verified JWT sessions.
   - Real-time campus network status badge.
2. **Weekly Schedule Dashboard (`TeacherDashboardScreen.js`)**
   - Monday–Friday timetable view displaying `Open now`, `Upcoming`, `Locked`, and `Completed` class cards.
3. **Class Attendance Register (`MarkAttendanceScreen.js`)**
   - Student roster search, batch marking (`Mark all present` / `Mark all absent`), and `[P] [A] [L]` toggles.
   - Supports importing class student lists and requires on-device biometric confirmation + password verification on submission.
4. **Late Override Requests (`TeacherRequestScreen.js`)**
   - Submit justification requests for locked classes and track live `Pending`, `Approved`, or `Rejected` status from the HOD.
5. **History & Academic Dossier (`HistoryScreen.js`, `TeacherRecordScreen.js`)**
   - Review submitted attendance registers, sent override requests, and date-wise teaching summaries.
6. **Attendance Search & Calculator (`AttendanceSearchCalculatorScreen.js`)**
   - Look up enrolled students' attendance across timetable versions and use the interactive percentage & what-if calculator.

### HOD & Administration Portal
1. **HOD Teaching Schedule (`HodClassesScreen.js`)**
   - Manage and mark attendance for the HOD's assigned courses.
2. **Department Overview & Approvals (`HodOverviewScreen.js`)**
   - Live pending override requests with one-tap Approve / Reject workflow.
3. **Faculty Directory & Dossiers (`HodFacultyScreen.js`)**
   - Browse department faculty members and inspect individual session attendance logs.
4. **Smart Timetable Engine & Student Enrollment (`HodTimetableManagerScreen.js`)**
   - Upload university/department timetables directly from `.csv`, `.pdf`, `.doc`, or `.docx` files.
   - Automatically provisions or matches sections, courses, rooms, and instructors while archiving previous timetable versions safely.
   - Upload student lists (`.csv`, `.pdf`, `.doc`, `.docx`, or text) with automatic Class, Semester, and Section enrollment synced to active timetable slots.
5. **Institute Attendance Lookup & Calculator (`AttendanceSearchCalculatorScreen.js`)**
   - Search any Student or Teacher within scope to view cumulative Present, Absent, Late, Total, Attendance %, Timetable Version totals, subject-wise breakdowns, and target % simulation.
   - Export semester CSV reports and student 75% eligibility summaries from backend reporting endpoints.

---

## 3. Project Structure

```text
├── mobile/                                      # React Native & Expo SDK 58 App (Android / iOS / Web)
│   ├── assets/                                  # UOS icons, adaptive/monochrome Android icons, splash, favicon
│   ├── play-store-assets/                       # Play Console store icon (512x512) & feature graphic (1024x500)
│   ├── src/
│   │   ├── api/client.js                        # Axios & multipart uploader with EXPO_PUBLIC_API_URL support
│   │   ├── components/
│   │   │   ├── PortalBottomNav.js               # Role-based 5-tab navigation bar
│   │   │   └── ProfileModal.js                  # Profile & sign-out modal
│   │   ├── context/AuthContext.js               # Server-verified session & network state provider
│   │   └── screens/
│   │       ├── LoginScreen.js
│   │       ├── TeacherDashboardScreen.js
│   │       ├── MarkAttendanceScreen.js
│   │       ├── HistoryScreen.js
│   │       ├── TeacherRequestScreen.js
│   │       ├── TeacherRecordScreen.js
│   │       ├── HodClassesScreen.js
│   │       ├── HodOverviewScreen.js
│   │       ├── HodFacultyScreen.js
│   │       ├── HodTimetableManagerScreen.js
│   │       └── AttendanceSearchCalculatorScreen.js
│   ├── App.js
│   ├── app.json                                 # Package: pk.edu.uosahiwal.attendance
│   ├── eas.json                                 # EAS Build profiles (APK preview & AAB production)
│   └── package.json
│
├── backend/                                     # Node.js + Express + Prisma API
│   ├── prisma/
│   │   ├── schema.prisma                        # Relational data models & audit logs
│   │   └── seed.js                              # Env-driven initial administrator provisioning
│   ├── src/
│   │   ├── config/db.js                         # Prisma client instance
│   │   ├── controllers/                         # Auth, attendance, timetable, admin, and report controllers
│   │   ├── middlewares/                         # JWT auth, role guards, IP perimeter check, input sanitization
│   │   ├── routes/                              # REST API routes
│   │   ├── services/                            # Lock engine, CSV/PDF/Word timetable & student importers, WebSocket
│   │   ├── utils/                               # Security helpers, file signature validation, audit logger, IP utils
│   │   ├── app.js                               # Express app configuration & Helmet/CORS middleware
│   │   └── server.js                            # HTTP/HTTPS & WebSocket server entrypoint
│   ├── test/                                    # Unit & integration tests
│   └── package.json
│
└── README.md
```

---

## 4. Setup & Deployment

### Prerequisites
- Node.js v18+
- npm

### Backend Setup
1. Configure environment variables in `backend/.env` based on `backend/.env.example` (set `PORT`, `NODE_ENV`, `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGIN`, and network configuration).
2. Install dependencies, initialize the database, and start the API:
   ```powershell
   cd backend
   npm install
   npm run prisma:generate
   npm run prisma:push
   npm start
   ```
3. To provision an initial Admin account without storing credentials in code, supply `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in your environment and run:
   ```powershell
   npm run prisma:seed
   ```

### Mobile App Setup & Production Build
1. Configure `EXPO_PUBLIC_API_URL` in `mobile/.env` pointing to your HTTPS backend endpoint (see `mobile/.env.example`).
2. Install dependencies and run in development:
   ```powershell
   cd mobile
   npm install
   npx expo start
   ```
3. Build a signed Android App Bundle (`.aab`) for Google Play Console using Expo EAS (`mobile/eas.json`):
   ```powershell
   cd mobile
   npx eas-cli login
   npx eas-cli build --platform android --profile production
   ```

---

## 5. Android Build Configuration (`mobile/app.json`)

- **Application ID:** `pk.edu.uosahiwal.attendance`
- **Version:** `1.0.0` (`versionCode: 1`)
- **Declared Permissions:** `USE_BIOMETRIC`, `USE_FINGERPRINT`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE` (`CAMERA` and `RECORD_AUDIO` explicitly blocked)
- **Adaptive & Store Branding:** Full University of Sahiwal icon set (launcher, foreground, background, monochrome, splash, favicon, and Play Store assets).

---

## 6. Ownership

Developed for the **University of Sahiwal (UOS)** by **Muhammad Zaeem** and **Muhammad Saif Ullah**. All rights reserved.
