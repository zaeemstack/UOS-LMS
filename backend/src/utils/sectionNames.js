const compact = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function normalizeAscSectionName(value) {
  return String(value || '')
    .replace(/^CS-BS\./i, '')
    .replace(/^PHY-BS\./i, 'BS.')
    .replace(/^PHY-MPHIL\.?(PHY\s*\d+)$/i, (_, rest) => `MPHIL.${rest.replace(/\s+/g, '')}-SS`)
    .replace(/^PHY-PHD\.?(PHY\s*\d+)$/i, (_, rest) => `PhD.${rest.replace(/\s+/g, '')}-SS`)
    .replace(/^(BS\.PHY)\s*PHY(?=\s*\d)/i, '$1')
    .replace(/^(BS\.PHY)\s*(\d+)\s+([A-L])(?:\s+M)?$/i, '$1$2-$3')
    .replace(/^(BS\.PHY\d+)\s*([A-L])\s+M$/i, '$1-$2')
    .replace(/\s+SS$/i, '')
    .trim();
}

export function sectionMatchKey(name, departmentCode = '') {
  const key = compact(name);
  const department = compact(departmentCode);
  const duplicatedPrefix = `BS${department}${department}`;

  if (department === 'PHY' && /^PHYMPHILPHY\d+$/.test(key)) {
    return `${key.slice(3)}SS`;
  }
  if (department === 'PHY' && /^PHYPHDPHY\d+$/.test(key)) {
    return `${key.slice(3)}SS`;
  }
  if (!department || !key.startsWith(duplicatedPrefix)) return key;

  return `BS${department}${key.slice(duplicatedPrefix.length)}`
    .replace(/(BS[A-Z]+\d+[A-L])M$/, '$1');
}
