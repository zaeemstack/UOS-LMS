/**
 * Checks whether an HOD user is authorized to access or mutate a resource belonging
 * to one or more department IDs (ADMIN bypasses department scoping).
 */
export function isWithinHodDepartmentScope(reqUser, candidateDepartmentIds = []) {
  if (!reqUser) return false;
  if (reqUser.role === 'ADMIN') return true;
  if (reqUser.role !== 'HOD') return false;
  if (!reqUser.departmentId) return false;

  const rawList = Array.isArray(candidateDepartmentIds)
    ? candidateDepartmentIds
    : [candidateDepartmentIds];
  const validIds = rawList.filter(Boolean);
  if (validIds.length === 0) return false;
  return validIds.includes(reqUser.departmentId);
}

/**
 * Escapes CSV fields and guards against Excel/Spreadsheet Formula Injection (=, +, -, @, \t, \r).
 */
export function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Masks sensitive error messages in production so stack/DB internals never leak.
 */
export function safeErrorMessage(err, fallback = 'Operation failed.') {
  if (process.env.NODE_ENV === 'production') {
    return fallback;
  }
  return err?.message || fallback;
}
