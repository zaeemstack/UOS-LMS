# Google Play Console Release Checklist — UOS Attendance

All source code, security hardening, icons, adaptive/monochrome assets, and Play Console store graphics are prepared in this repository.

## 1. Ready-Made Assets in This Repo
- **App Bundle Profile:** `mobile/eas.json` (`production` -> `android.buildType: "app-bundle"`)
- **Android Manifest Config:** `mobile/app.json` (`package: "pk.edu.uosahiwal.attendance"`, `versionCode: 1`, unused `CAMERA` & `RECORD_AUDIO` blocked)
- **Play Store Icon (512x512 PNG):** `mobile/play-store-assets/store-icon-512x512.png`
- **Feature Graphic (1024x500 PNG):** `mobile/play-store-assets/feature-graphic-1024x500.png`
- **Hosted Policy Pages (once backend is live over HTTPS):**
  - Privacy Policy URL: `https://<YOUR_BACKEND_DOMAIN>/privacy-policy`
  - Account Deletion URL: `https://<YOUR_BACKEND_DOMAIN>/account-deletion`

## 2. Deploy Live Backend First
Deploy `backend/` to your HTTPS host with these environment variables:
```env
NODE_ENV=production
PORT=5000
JWT_SECRET=<generate-a-64-char-random-secret>
CORS_ORIGIN=https://<YOUR_BACKEND_DOMAIN>
TRUST_PROXY=true
BYPASS_NETWORK_FENCE=false
BYPASS_ROOM_ROUTER=false
BYPASS_TIMETABLE_LOCK=false
```
Run `npx prisma db push` on the live backend if initializing a fresh database.

## 3. Build Signed `.aab` for Google Play Console
1. Put your live HTTPS backend URL into `mobile/.env`:
   ```env
   EXPO_PUBLIC_API_URL=https://<YOUR_BACKEND_DOMAIN>/api
   ```
2. Build the production Android App Bundle (`.aab`) using Expo EAS:
   ```powershell
   cd mobile
   npx eas-cli login
   npx eas-cli build:configure
   npx eas-cli build --platform android --profile production
   ```
3. Download the generated `.aab` from the EAS build link.

## 4. Play Console Form Answers
- **App Name:** `UOS Attendance`
- **Short Description (<= 80 chars):** `Department of Physics (University of Sahiwal) attendance & timetable portal.`
- **Full Description:**
  `UOS Attendance is the official academic attendance, classroom monitoring, and timetable management portal for the Department of Physics, University of Sahiwal. Faculty members, Heads of Department (HODs), and Campus Monitors can verify campus attendance securely with on-device biometrics, manage CSV/PDF/Word timetables with automatic version archiving, upload student rosters, report empty classrooms, and analyze real-time attendance percentages.`
- **App Access:** Provide a dedicated Play Review account (`Email` + `Password`) in Play Console -> App Content -> App Access so Google reviewers can sign in.
- **Data Safety:**
  - Data collected: Name, Email address, User IDs (Employee/Roll ID), App activity / Academic Attendance logs.
  - Data encrypted in transit: Yes (HTTPS).
  - Data shared with third parties: No.
  - Users can request data deletion: Yes (`https://<YOUR_BACKEND_DOMAIN>/account-deletion`).
