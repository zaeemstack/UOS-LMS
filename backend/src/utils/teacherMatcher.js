import prisma from '../config/db.js';

/**
 * Detects whether a string represents a classroom/lab/room code rather than a person's name.
 */
export function isRoomLikeText(str) {
  if (!str) return false;
  const s = String(str).trim();
  if (!s) return false;
  return (
    /\b\d+\.[g\d]+\.[\w-]+/i.test(s) || // e.g., 4.1.20, 4.1.21, 4.G.6-B, 4.1.7 (ctr)
    /\(\s*(ctr|phy\s*lab[^)]*|lab[^)]*|room[^)]*)\s*\)/i.test(s) ||
    /\b(seminar\s*hall|hall[-\s]*\d+|lh[-\s]*\d+|lt[-\s]*\d+|cl[-\s]*\d+|room[-\s]*\d+|academic\s*block|physics\s*lab|mechanics[-\s]*lab|solid\s*state\s*physics\s*laboratory)\b/i.test(s) ||
    /^\d+(\.\d+)+/.test(s)
  );
}

/**
 * Strips honorific titles, parenthetical tags like "(HOD Physics)", and common middle-name
 * abbreviations like "M." / "Muhammad" so variations like:
 *   "Dr. M. Asif Nawaz" <-> "Dr. M. Asif Nawaz (HOD Physics)"
 *   "Asghar Javed"      <-> "Dr. Muhammad Asghar Javed"
 *   "Mr. Rana Shahzad Haider" <-> "Mr Rana Shahzad Haider Anjum"
 *   "Shabbir"           <-> "Dr. Muhammad Shabbir"
 * all resolve to the exact faculty user account.
 */
function stripParentheticals(str) {
  return String(str || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeNameCompact(str) {
  return stripParentheticals(str)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const TITLE_STOPWORDS = new Set([
  'dr', 'prof', 'mr', 'ms', 'mrs', 'miss', 'engr', 'lect', 'sir', 'madam',
  'hod', 'incharge', 'lecturer', 'assistant', 'associate', 'professor',
  'muhammad', 'mohammad', 'mohd', 'm', 'hafiz', 'rana',
  'group', 'groupa', 'groupb', 'a', 'b', 'c',
]);

function extractCoreTokens(str, keepAll = false) {
  const cleaned = stripParentheticals(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (keepAll) return tokens;
  const core = tokens.filter((t) => !TITLE_STOPWORDS.has(t) && t.length > 1);
  return core.length > 0 ? core : tokens;
}

/**
 * Cleans raw extracted teacher text (removes embedded room codes, group prefixes, etc.).
 */
export function sanitizeTeacherCandidate(rawName) {
  if (!rawName) return '';
  let clean = String(rawName)
    .replace(/\b\d+\.[g\d]+\.[\w-]+(?:\s*\([^)]*\))?/gi, ' ')
    .replace(/\bGroup[-\s]*[A-Z]\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean;
}

/**
 * Builds an in-memory index over all teaching-capable users (TEACHER, HOD, ADMIN).
 */
export async function buildTeacherLookupIndex() {
  const staff = await prisma.user.findMany({
    where: {
      role: { in: ['TEACHER', 'HOD', 'ADMIN'] },
      isActive: true,
    },
    orderBy: [
      // Prefer official accounts first when multiple exist
      { email: 'asc' },
    ],
  });

  // Prioritize official @uosahiwal.edu.pk / HOD / FAC- accounts over auto-generated ones
  const sorted = [...staff].sort((a, b) => {
    const score = (u) => {
      let s = 0;
      if (u.email?.endsWith('@uosahiwal.edu.pk')) s += 10;
      if (u.role === 'HOD') s += 5;
      if (u.employeeOrRollId?.startsWith('FAC-')) s += 5;
      if (isRoomLikeText(u.fullName)) s -= 100;
      return s;
    };
    return score(b) - score(a);
  });

  const emailMap = new Map();
  const empIdMap = new Map();
  const compactMap = new Map();
  const coreKeyMap = new Map();
  const staffList = [];

  const register = (user) => {
    if (!user || isRoomLikeText(user.fullName)) return;
    if (user.email) emailMap.set(user.email.toLowerCase().trim(), user);
    if (user.employeeOrRollId) empIdMap.set(user.employeeOrRollId.toUpperCase().trim(), user);

    const compact = normalizeNameCompact(user.fullName);
    if (compact && !compactMap.has(compact)) {
      compactMap.set(compact, user);
    }

    const coreTokens = extractCoreTokens(user.fullName);
    const coreKey = coreTokens.join(' ');
    if (coreKey && !coreKeyMap.has(coreKey)) {
      coreKeyMap.set(coreKey, user);
    }

    staffList.push({
      user,
      compact,
      coreTokens,
      allTokens: extractCoreTokens(user.fullName, true),
    });
  };

  sorted.forEach(register);

  return {
    emailMap,
    empIdMap,
    compactMap,
    coreKeyMap,
    staffList,
    register,
  };
}

/**
 * Attempts to match an existing faculty member (TEACHER / HOD / ADMIN) using
 * email, employee ID, normalized name, or core token overlap.
 */
export function matchExistingTeacher(index, { teacherName = '', teacherEmail = '', teacherIdCode = '' }) {
  if (!index) return null;

  if (teacherEmail) {
    const hit = index.emailMap.get(teacherEmail.toLowerCase().trim());
    if (hit) return hit;
  }

  if (teacherIdCode) {
    const hit = index.empIdMap.get(teacherIdCode.toUpperCase().trim());
    if (hit) return hit;
  }

  const sanitized = sanitizeTeacherCandidate(teacherName);
  if (!sanitized || isRoomLikeText(sanitized)) return null;
  if (/^faculty\s*member$/i.test(sanitized)) return null;

  // 1. Exact normalized match (without parentheticals)
  const compact = normalizeNameCompact(sanitized);
  if (compact && index.compactMap.has(compact)) {
    return index.compactMap.get(compact);
  }

  // 2. Exact core token match (strips Dr./Mr./Ms./M./Muhammad/Hafiz/Rana)
  const queryCore = extractCoreTokens(sanitized);
  const queryCoreKey = queryCore.join(' ');
  if (queryCoreKey && index.coreKeyMap.has(queryCoreKey)) {
    return index.coreKeyMap.get(queryCoreKey);
  }

  // 3. Token subset / super-set match (e.g. "Shahzad Haider" <-> "Mr Rana Shahzad Haider Anjum",
  //    or "Dr. Farooq" <-> "Dr. Farooq Aziz", or "Shabbir" <-> "Dr. Muhammad Shabbir")
  if (queryCore.length >= 1) {
    const candidates = [];
    for (const entry of index.staffList) {
      if (entry.coreTokens.length === 0) continue;

      const allQueryInEntry = queryCore.every((qt) =>
        entry.coreTokens.some((et) => et === qt || (qt.length >= 4 && et.startsWith(qt)))
      );
      const allEntryInQuery = entry.coreTokens.every((et) =>
        queryCore.some((qt) => qt === et || (et.length >= 4 && qt.startsWith(et)))
      );

      if (allQueryInEntry || allEntryInQuery) {
        candidates.push(entry);
      }
    }

    if (candidates.length === 1) {
      return candidates[0].user;
    }
    if (candidates.length > 1) {
      // Pick candidate with highest token overlap ratio
      candidates.sort((a, b) => {
        const score = (e) => {
          const matches = queryCore.filter((qt) => e.coreTokens.includes(qt)).length;
          return matches / Math.max(queryCore.length, e.coreTokens.length);
        };
        return score(b) - score(a);
      });
      return candidates[0].user;
    }
  }

  // 4. Compact substring match (handles merged cell strings containing a real teacher's name)
  if (compact.length >= 6) {
    const subMatches = index.staffList.filter(
      (e) => e.compact.length >= 6 && (compact.includes(e.compact) || e.compact.includes(compact))
    );
    if (subMatches.length === 1) {
      return subMatches[0].user;
    }
  }

  return null;
}

/**
 * Resolves a teacher from an existing account or cleanly creates a new TEACHER account.
 * Rejects room codes so rooms are never created as teacher users.
 */
export async function resolveOrCreateTeacher({
  index,
  teacherName = '',
  teacherEmail = '',
  teacherIdCode = '',
  departmentId,
  defaultPasswordHash,
}) {
  const existing = matchExistingTeacher(index, { teacherName, teacherEmail, teacherIdCode });
  if (existing) return existing;

  let cleanName = sanitizeTeacherCandidate(teacherName);
  if (!cleanName || isRoomLikeText(cleanName)) {
    cleanName = teacherIdCode ? `Faculty (${teacherIdCode})` : 'Faculty Member';
  }

  // Re-check Faculty Member fallback in index
  if (cleanName === 'Faculty Member') {
    const fm = index.compactMap.get('facultymember');
    if (fm) return fm;
  }

  const emailSlug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '') || 'faculty';
  const email = (teacherEmail || `${emailSlug}@uosahiwal.edu.pk`).toLowerCase().trim();

  // Check by email first before creating
  let teacher = await prisma.user.findUnique({
    where: { email },
  });

  if (!teacher) {
    let empId = (teacherIdCode || '').toUpperCase().trim();
    if (!empId) {
      empId = `EMP-${Date.now().toString().slice(-4)}${Math.floor(10 + Math.random() * 89)}`;
    } else {
      const existingById = await prisma.user.findUnique({ where: { employeeOrRollId: empId } });
      if (existingById) return existingById;
    }

    teacher = await prisma.user.create({
      data: {
        email,
        fullName: cleanName,
        employeeOrRollId: empId,
        passwordHash: defaultPasswordHash,
        role: 'TEACHER',
        departmentId,
        mustChangePassword: true,
      },
    });
  }

  index.register(teacher);
  return teacher;
}
