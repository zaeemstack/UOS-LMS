import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '../config/db.js';
import { sectionMatchKey } from '../utils/sectionNames.js';

// Polyfills for pdf-parse / pdfjs-dist in headless Node.js
if (typeof globalThis.DOMMatrix === 'undefined') {
  globalThis.DOMMatrix = class DOMMatrix {};
}
if (typeof globalThis.ImageData === 'undefined') {
  globalThis.ImageData = class ImageData {};
}
if (typeof globalThis.Path2D === 'undefined') {
  globalThis.Path2D = class Path2D {};
}

let cachedDefaultPasswordHash = null;
async function getDefaultPasswordHash() {
  if (!cachedDefaultPasswordHash) {
    const tempSecret = process.env.DEFAULT_IMPORT_PASSWORD || crypto.randomBytes(12).toString('base64url');
    cachedDefaultPasswordHash = await bcrypt.hash(tempSecret, 10);
  }
  return cachedDefaultPasswordHash;
}

const compact = (str) => String(str || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Splits a delimited line (CSV, TSV, semicolon, or pipe) respecting quotes.
 */
function splitDelimitedLine(line) {
  const delimiter = line.includes('\t')
    ? '\t'
    : line.includes('|')
      ? '|'
      : line.includes(';')
        ? ';'
        : ',';

  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result.map((c) => c.replace(/^["']|["']$/g, '').trim());
}

/**
 * Scans the top lines / cells of an uploaded file for Class, Section, Semester, and Session metadata.
 */
export function extractHeaderMetadata(rawText, tableRows = []) {
  const meta = {
    className: '',
    sectionName: '',
    semester: null,
    session: '',
  };

  const sampleLines = [
    ...tableRows.slice(0, 8).map((r) => r.join(' ')),
    ...String(rawText || '').split(/\r?\n/).slice(0, 15),
  ]
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of sampleLines) {
    // Stop scanning once we hit an obvious student row
    if (/^(sr|s\.?no|#)/i.test(line) && /roll|name/i.test(line)) break;

    if (!meta.session) {
      const sessMatch = line.match(/(?:session|batch|academic\s*year)\s*[:=\-]?\s*((?:fall|spring)?\s*\d{4}(?:\s*[-–/]\s*\d{2,4})?)/i)
        || line.match(/\b(20\d{2}\s*[-–]\s*20?\d{2})\b/);
      if (sessMatch) {
        meta.session = sessMatch[1].replace(/\s+/g, '').replace('–', '-');
      }
    }

    if (!meta.semester) {
      const semMatch = line.match(/(?:semester|sem)\s*[:=\-]?\s*(\d{1,2})(?:st|nd|rd|th)?/i)
        || line.match(/\b([1-8])(?:st|nd|rd|th)\s+semester\b/i);
      if (semMatch) {
        meta.semester = Math.min(Math.max(parseInt(semMatch[1], 10), 1), 8);
      }
    }

    if (!meta.sectionName) {
      const secMatch = line.match(/(?:section|sec)\s*[:=\-]?\s*([A-Za-z0-9.\-]+(?:\s*\([^)]+\))?)/i);
      if (secMatch) {
        const candidate = secMatch[1].trim();
        if (!/^(roll|name|sr|class|semester|session)/i.test(candidate)) {
          meta.sectionName = candidate;
        }
      }
    }

    if (!meta.className) {
      const classMatch = line.match(/(?:class|program|degree|department|dept)\s*[:=\-]?\s*([A-Za-z0-9.\s\-&]+?)(?=\s*(?:section|sec|semester|sem|session|batch|\||,|$))/i);
      if (classMatch) {
        const val = classMatch[1].trim();
        if (val && !/^(roll|name|student)/i.test(val)) {
          meta.className = val;
        }
      }
    }

    // Also match compact cohort codes in header like "BS.PHY1-A", "BSCS-6A", "MPHIL.PHY1-SS"
    const cohortMatch = line.match(/\b((?:BS|MS|MPHIL|PHD|MCS|MSC|BBA|BE)[.\-\s]*(?:PHY|CS|IT|SE|MATH|CHEM|BIO|ENG|EE|ME|CE)[.\-\s]*\d{0,2}(?:[-\s]*[A-Z]{1,2})?)\b/i);
    if (cohortMatch) {
      const cohort = cohortMatch[1].trim();
      if (!meta.sectionName && /\d/.test(cohort)) {
        meta.sectionName = cohort;
      }
      if (!meta.className) {
        meta.className = cohort;
      }
      if (!meta.semester) {
        const dMatch = cohort.match(/(\d+)/);
        if (dMatch) meta.semester = Math.min(Math.max(parseInt(dMatch[1], 10), 1), 8);
      }
    }
  }

  return meta;
}

/**
 * Extracts student rows [{ rollNumber, fullName, className, sectionName, semester, session, email }]
 * from structured rows (CSV / Word HTML tables / PDF row grid).
 */
function parseStructuredRows(rows) {
  if (!rows || rows.length === 0) return [];

  let headerIdx = -1;
  let rollIdx = -1;
  let nameIdx = -1;
  let classIdx = -1;
  let secIdx = -1;
  let semIdx = -1;
  let sessionIdx = -1;
  let emailIdx = -1;

  // Locate header row in the first 12 rows (must have at least 2 distinct columns)
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    if (rows[i].length < 2) continue;
    const cols = rows[i].map((c) => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
    const rIdx = cols.findIndex((c) =>
      ['rollno', 'rollnumber', 'roll', 'regno', 'registrationno', 'reg', 'seatno', 'urn', 'studentid', 'id'].includes(c) ||
      c.includes('roll') || c.includes('regno')
    );
    const nIdx = cols.findIndex((c, idx) =>
      idx !== rIdx &&
      (['fullname', 'studentname', 'name', 'student', 'candidatename'].includes(c) ||
        (c.includes('name') && !c.includes('father') && !c.includes('class') && !c.includes('section') && !c.includes('file')))
    );

    if (rIdx >= 0 && nIdx >= 0) {
      headerIdx = i;
      rollIdx = rIdx;
      nameIdx = nIdx;
      classIdx = cols.findIndex((c) => ['class', 'classname', 'program', 'degree', 'dept', 'department', 'departmentcode'].includes(c));
      secIdx = cols.findIndex((c) => ['section', 'sectionname', 'sec'].includes(c));
      semIdx = cols.findIndex((c) => ['semester', 'sem'].includes(c));
      sessionIdx = cols.findIndex((c) => ['session', 'academicyear', 'batch', 'year'].includes(c));
      emailIdx = cols.findIndex((c) => c.includes('email'));
      break;
    }
  }

  const parsed = [];
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;

  for (let i = startRow; i < rows.length; i++) {
    const cols = rows[i].map((c) => String(c || '').trim()).filter((c, idx, arr) => !(idx === 0 && /^\d{1,3}\.?$/.test(c) && arr.length >= 3 && headerIdx < 0));
    if (cols.length < 2) continue;

    let rollNumber = '';
    let fullName = '';

    if (headerIdx >= 0) {
      const orig = rows[i].map((c) => String(c || '').trim());
      rollNumber = orig[rollIdx] || '';
      const hasTrailingMetaCols = [classIdx, secIdx, semIdx, sessionIdx, emailIdx].some((idx) => idx > nameIdx);
      if (!hasTrailingMetaCols && orig.length > nameIdx + 1 && nameIdx > rollIdx) {
        fullName = orig.slice(nameIdx).filter(Boolean).join(' ');
      } else {
        fullName = orig[nameIdx] || '';
      }
    } else {
      // Heuristic without header row: find roll-like token and join remaining name tokens
      const rollColIdx = cols.findIndex((c) => /\d/.test(c) && /^[A-Za-z0-9.\-_/]{4,25}$/.test(c) && !/^20\d{2}[-–]20\d{2}$/.test(c));
      const rollCol = rollColIdx >= 0 ? cols[rollColIdx] : '';
      const nameParts = cols.filter((c, idx) =>
        idx !== rollColIdx &&
        /[A-Za-z]{2,}/.test(c) &&
        !/\d{3,}/.test(c) &&
        !/^(class|section|semester|session|university)/i.test(c)
      );
      rollNumber = rollCol;
      fullName = nameParts.join(' ');
    }

    // Skip repeated header rows or non-student summary rows
    if (!rollNumber || !fullName) continue;
    if (/^(roll|reg|sr\.?|s\.?no|name|student|class|section|semester|total)/i.test(rollNumber)) continue;
    if (/^(student\s*name|full\s*name|name)$/i.test(fullName)) continue;

    const orig = rows[i].map((c) => String(c || '').trim());
    parsed.push({
      rollNumber: rollNumber.toUpperCase(),
      fullName: fullName.replace(/\s+/g, ' ').trim(),
      className: classIdx >= 0 ? orig[classIdx] : '',
      sectionName: secIdx >= 0 ? orig[secIdx] : '',
      semester: semIdx >= 0 ? parseInt(orig[semIdx], 10) || null : null,
      session: sessionIdx >= 0 ? orig[sessionIdx] : '',
      email: emailIdx >= 0 ? orig[emailIdx] : '',
    });
  }

  return parsed;
}

/**
 * Fallback line-by-line parser for PDF/Word/TXT lists where rows aren't comma/tab-delimited.
 */
function parseUnstructuredTextLines(rawText) {
  const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const students = [];
  const seenRolls = new Set();

  // Common University Roll Number formats:
  // 26010301-001, BS-PHY-26-01, FA22-BCS-001, F25-PHY-001, 2026-UOS-PHY-01, BSCS22001, 24-PHY-15
  const ROLL_REGEX = /\b((?:\d{4,10}[-/]\d{1,5})|(?:[A-Z]{1,6}\d{0,4}[-/._][A-Z0-9]{1,8}(?:[-/._][A-Z0-9]{1,6})+)|(?:\d{2,4}[-/][A-Z]{2,8}[-/]\d{1,5})|(?:[A-Z]{2,6}[-/]?\d{4,8}))\b/i;

  for (const line of lines) {
    if (/^(university|department|class\s*:|semester\s*:|section\s*:|session\s*:|sr\.?\s*no|roll\s*no)/i.test(line)) {
      continue;
    }

    // Check delimited first
    if (line.includes(',') || line.includes('\t') || line.includes('|') || line.includes(';')) {
      const cols = splitDelimitedLine(line);
      const fromCols = parseStructuredRows([cols]);
      if (fromCols.length > 0 && !seenRolls.has(fromCols[0].rollNumber)) {
        seenRolls.add(fromCols[0].rollNumber);
        students.push(fromCols[0]);
        continue;
      }
    }

    const rollMatch = line.match(ROLL_REGEX);
    if (!rollMatch) continue;

    const rollNumber = rollMatch[1].toUpperCase();
    if (/^20\d{2}[-/]20\d{2}$/.test(rollNumber)) continue; // skip session like 2025-2026

    // Remove leading serial number and the roll number itself to isolate Student Name
    let remaining = line
      .replace(rollMatch[0], ' ')
      .replace(/^\s*\d{1,3}[.)\-\s]+/, ' ')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, ' ')
      .replace(/\b\d{4,}\b/g, ' ')
      .replace(/[|;,\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Keep alphabetic name characters
    const nameMatch = remaining.match(/[A-Za-z][A-Za-z\s.'-]{2,60}/);
    const fullName = nameMatch ? nameMatch[0].trim() : '';

    if (fullName && fullName.length >= 3 && !seenRolls.has(rollNumber)) {
      seenRolls.add(rollNumber);
      students.push({
        rollNumber,
        fullName,
        className: '',
        sectionName: '',
        semester: null,
        session: '',
        email: '',
      });
    }
  }

  return students;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function colRefToIndex(ref) {
  const letters = String(ref || '').match(/^[A-Z]+/i)?.[0]?.toUpperCase() || '';
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(idx - 1, 0);
}

/**
 * Extracts table rows and raw text from an .xlsx workbook buffer using jszip.
 */
async function extractXlsxData(fileBuffer) {
  const JSZip = (await import('jszip')).default || (await import('jszip'));
  const zip = await JSZip.loadAsync(fileBuffer);

  const sharedStrings = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    const ssXml = await ssFile.async('string');
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    const tRegex = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/gi;
    let siMatch;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      let combined = '';
      let tMatch;
      tRegex.lastIndex = 0;
      while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
        if (tMatch[1]) combined += decodeXmlEntities(tMatch[1]);
      }
      sharedStrings.push(combined);
    }
  }

  const sheetPaths = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = parseInt(a.match(/sheet(\d+)\.xml/i)?.[1] || '0', 10);
      const nb = parseInt(b.match(/sheet(\d+)\.xml/i)?.[1] || '0', 10);
      return na - nb;
    });

  const tableRows = [];
  const textLines = [];

  for (const sheetPath of sheetPaths) {
    const sheetXml = await zip.file(sheetPath).async('string');
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
    let rowMatch;

    while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
      const cells = [];
      let cellMatch;
      cellRegex.lastIndex = 0;

      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2] || '';
        const ref = attrs.match(/\br="([^"]+)"/i)?.[1] || '';
        const type = attrs.match(/\bt="([^"]+)"/i)?.[1] || '';
        const colIdx = ref ? colRefToIndex(ref) : cells.length;

        let value = '';
        if (type === 'inlineStr') {
          const tParts = [...inner.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/gi)];
          value = tParts.map((m) => decodeXmlEntities(m[1] || '')).join('');
        } else if (inner) {
          const vRaw = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)?.[1];
          if (vRaw !== undefined) {
            if (type === 's') {
              value = sharedStrings[parseInt(vRaw, 10)] ?? '';
            } else {
              value = decodeXmlEntities(vRaw);
            }
          }
        }

        const trimmed = String(value).replace(/\s+/g, ' ').trim();
        if (trimmed) {
          cells[colIdx] = trimmed;
        }
      }

      const normalizedRow = Array.from({ length: cells.length }, (_, i) => cells[i] || '');
      if (normalizedRow.some((c) => c.length > 0)) {
        tableRows.push(normalizedRow);
        textLines.push(normalizedRow.filter(Boolean).join(' | '));
      }
    }
  }

  return { rawText: textLines.join('\n'), tableRows };
}

/**
 * Extracts rawText + row arrays from CSV, TXT, PDF, DOC, DOCX, or XLSX files.
 */
async function extractStudentDocumentData(fileBuffer, ext) {
  if (ext === '.xlsx') {
    try {
      return await extractXlsxData(fileBuffer);
    } catch (err) {
      console.warn('[Student XLSX Import] jszip parse error:', err.message);
    }
  }

  if (ext === '.pdf') {
    let rawText = '';
    const tableRows = [];
    try {
      const pdfParseModule = await import('pdf-parse');
      if (pdfParseModule && typeof pdfParseModule.PDFParse === 'function') {
        const parser = new pdfParseModule.PDFParse(new Uint8Array(fileBuffer));
        await parser.load();

        if (parser.doc && parser.doc.numPages > 0) {
          for (let pageNum = 1; pageNum <= parser.doc.numPages; pageNum++) {
            const page = await parser.doc.getPage(pageNum);
            const textContent = await page.getTextContent();
            const items = textContent.items
              .filter((it) => it.str && it.str.trim().length > 0)
              .map((it) => ({
                str: it.str.trim(),
                x: it.transform[4],
                y: it.transform[5],
              }))
              .sort((a, b) => b.y - a.y || a.x - b.x);

            // Group text items into visual lines by Y coordinate
            const yGroups = [];
            for (const it of items) {
              const group = yGroups.find((g) => Math.abs(g.y - it.y) <= 4.5);
              if (group) {
                group.items.push(it);
              } else {
                yGroups.push({ y: it.y, items: [it] });
              }
            }

            for (const g of yGroups) {
              const sorted = g.items.sort((a, b) => a.x - b.x);
              const lineStr = sorted.map((it) => it.str).join(' ');
              rawText += lineStr + '\n';
              if (sorted.length >= 2) {
                tableRows.push(sorted.map((it) => it.str));
              }
            }
          }
        }

        if (!rawText.trim()) {
          const textRes = await parser.getText();
          rawText = textRes?.text || '';
        }
      }
    } catch (err) {
      console.warn('[Student PDF Import] pdf-parse error:', err.message);
    }
    return { rawText, tableRows };
  }

  if (ext === '.docx') {
    try {
      const mammoth = (await import('mammoth')).default || (await import('mammoth'));
      const [textResult, htmlResult] = await Promise.all([
        mammoth.extractRawText({ buffer: fileBuffer }),
        mammoth.convertToHtml({ buffer: fileBuffer }),
      ]);
      const rawText = textResult?.value || '';
      const html = htmlResult?.value || '';
      const tableRows = [];

      if (html.includes('<table')) {
        const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
        const tdRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
        let trMatch;
        while ((trMatch = trRegex.exec(html)) !== null) {
          const cells = [];
          let tdMatch;
          while ((tdMatch = tdRegex.exec(trMatch[1])) !== null) {
            cells.push(tdMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
          }
          if (cells.some((c) => c.length > 0)) tableRows.push(cells);
        }
      }
      return { rawText, tableRows };
    } catch (err) {
      console.warn('[Student DOCX Import] mammoth error:', err.message);
    }
  }

  if (ext === '.doc') {
    const buf = fileBuffer.toString('binary');
    const parts = [];
    let run = '';
    for (let i = 0; i < buf.length; i++) {
      const code = buf.charCodeAt(i);
      if ((code >= 32 && code <= 126) || code === 10 || code === 13 || code === 9) {
        run += buf[i];
      } else {
        if (run.length >= 3) parts.push(run);
        run = '';
      }
    }
    if (run.length >= 3) parts.push(run);
    const rawText = parts.join('\n');
    return { rawText, tableRows: [] };
  }

  // CSV / TXT / raw text
  const rawText = fileBuffer.toString('utf8');
  const tableRows = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map(splitDelimitedLine);
  return { rawText, tableRows };
}

/**
 * Resolves department from class name / department code (e.g. "BS Physics" -> PHY, "BSCS" -> CS).
 */
function resolveDepartment(depts, classNameHint = '', sectionNameHint = '') {
  const hint = `${classNameHint} ${sectionNameHint}`.toUpperCase();
  const codeMap = new Map(depts.map((d) => [d.code.toUpperCase(), d]));

  const keywordRules = [
    ['PHY', /\bPHY\b|PHYSICS/i],
    ['CS', /\bBSCS\b|\bCS\b|COMPUTER\s*SCIENCE/i],
    ['SE', /\bBSSE\b|\bSE\b|SOFTWARE/i],
    ['IT', /\bBSIT\b|\bIT\b|INFORMATION\s*TECH/i],
    ['MATH', /\bMATH\b|MATHEMATICS/i],
    ['CHEM', /\bCHEM\b|CHEMISTRY/i],
    ['BIO', /\bBIO\b|BIOTECH/i],
    ['BBA', /\bBBA\b|BUSINESS/i],
    ['EE', /\bBSEE\b|\bEE\b|ELECTRICAL/i],
    ['ME', /\bBSME\b|\bME\b|MECHANICAL/i],
    ['CE', /\bBSCE\b|\bCE\b|CIVIL/i],
  ];

  for (const [code, regex] of keywordRules) {
    if (regex.test(hint) && codeMap.has(code)) {
      return codeMap.get(code);
    }
  }

  for (const d of depts) {
    if (hint.includes(d.code.toUpperCase()) || hint.includes(d.name.toUpperCase())) {
      return d;
    }
  }

  return codeMap.get('PHY') || codeMap.get('CS') || depts[0] || null;
}

/**
 * Matches the best existing Section (preferring sections with active timetable slots!)
 * from Class, Semester, Section, and Session inputs so students automatically appear in class rosters.
 */
async function resolveOrCreateTargetSection({
  sections,
  depts,
  targetSectionId = '',
  className = '',
  sectionName = '',
  semester = null,
  session = '',
}) {
  if (targetSectionId) {
    const direct = sections.find((s) => s.id === targetSectionId);
    if (direct && (direct._count?.slots > 0 || !sectionName)) return direct;
  }

  const dept = resolveDepartment(depts, className, sectionName);
  const deptCode = dept?.code?.toUpperCase() || 'CS';
  const cleanSection = String(sectionName || '').trim();
  const cleanClass = String(className || '').trim();
  const semNum = semester ? Math.min(Math.max(parseInt(semester, 10), 1), 8) : null;

  // Build candidate compact names (e.g. class="BS Physics", sem=1, sec="A" -> "BSPHY1A", "MPHILPHY1SS")
  const candidates = new Set();
  const isMphil = /m\.?phil/i.test(`${cleanClass} ${cleanSection}`);
  const isPhd = /\bph\.?d\b/i.test(`${cleanClass} ${cleanSection}`);
  const prefixProgram = isMphil ? 'MPHIL' : isPhd ? 'PHD' : 'BS';

  if (cleanSection) {
    candidates.add(compact(cleanSection));
    candidates.add(sectionMatchKey(cleanSection, deptCode));
  }
  if (isMphil) {
    candidates.add(`MPHIL${deptCode}${semNum || 1}SS`);
    candidates.add(`MPHIL${deptCode}${semNum || 1}`);
  }
  if (isPhd) {
    candidates.add(`PHD${deptCode}${semNum || 1}SS`);
    candidates.add(`PHD${deptCode}${semNum || 1}`);
  }
  if (cleanClass && semNum && cleanSection && cleanSection.length <= 3) {
    candidates.add(compact(`${cleanClass}${semNum}${cleanSection}`));
    candidates.add(compact(`${prefixProgram}${deptCode}${semNum}${cleanSection}`));
  } else if (semNum && cleanSection && cleanSection.length <= 3) {
    candidates.add(compact(`${prefixProgram}${deptCode}${semNum}${cleanSection}`));
    candidates.add(compact(`${deptCode}${semNum}${cleanSection}`));
  }
  if (cleanClass && cleanSection && !compact(cleanSection).includes(compact(cleanClass))) {
    candidates.add(compact(`${cleanClass}${cleanSection}`));
  }

  // Score existing sections (strongly preferring sections with active timetable slots!)
  let bestSection = null;
  let bestScore = 0;

  for (const sec of sections) {
    let score = 0;
    const secRawCompact = compact(sec.name);
    const secCompact = sectionMatchKey(sec.name, deptCode);
    const activeSlots = sec._count?.slots || 0;

    if (candidates.has(secCompact) || candidates.has(secRawCompact)) {
      score += 100;
    } else if (cleanSection && (secCompact.includes(compact(cleanSection)) || secRawCompact.includes(compact(cleanSection))) && compact(cleanSection).length >= 4) {
      score += 70;
    }

    // Match by Dept + Semester + trailing Section Letter (e.g. "A" matches "BS.PHY1-A" AND "BS.PHYPHY1 A M")
    if (score === 0 && cleanSection.length <= 2) {
      const letter = cleanSection.toUpperCase();
      const sameDept = !dept || sec.departmentId === dept.id || secCompact.includes(deptCode);
      const sameSem = !semNum || sec.semester === semNum;
      const cleanedSecName = sec.name.replace(/\s+(?:M|SS)$/i, '').trim();
      const endsWithLetter = letter ? new RegExp(`[-\\s]${letter}$`, 'i').test(cleanedSecName) : true;
      const matchesProgram = isMphil
        ? /MPHIL/i.test(sec.name)
        : isPhd
          ? /PHD/i.test(sec.name)
          : !/MPHIL|PHD/i.test(sec.name);
      if (sameDept && sameSem && endsWithLetter && matchesProgram) {
        score += 75;
      }
    }

    // Strongly prefer sections that have active timetable slots so students appear in teacher rosters!
    if (score > 0) {
      if (semNum && sec.semester === semNum) score += 10;
      if (session && sec.academicYear === session) score += 10;
      if (activeSlots > 0) score += 50;
      if (score > bestScore) {
        bestScore = score;
        bestSection = sec;
      }
    }
  }

  if (bestSection && bestScore >= 60) {
    return bestSection;
  }

  // Create a clean new section if no existing timetable section matched
  let finalSectionName = cleanSection.toUpperCase();
  if (!finalSectionName || finalSectionName.length <= 2) {
    const prefix = cleanClass
      ? cleanClass.toUpperCase().replace(/\s+/g, '.')
      : `BS.${deptCode}`;
    const letter = finalSectionName || 'A';
    finalSectionName = `${prefix}${semNum || 1}-${letter}`;
  }

  const finalYear = session || '2026-2027';
  const finalSem = semNum || (() => {
    const m = finalSectionName.match(/(\d+)/);
    return m ? Math.min(Math.max(parseInt(m[1], 10), 1), 8) : 1;
  })();

  let targetDeptId = dept?.id;
  if (!targetDeptId) {
    const fallbackDept = await prisma.department.create({
      data: { name: `Department of ${deptCode}`, code: deptCode },
    });
    targetDeptId = fallbackDept.id;
  }

  const existingExact = await prisma.section.findUnique({
    where: {
      name_academicYear: { name: finalSectionName, academicYear: finalYear },
    },
  });
  if (existingExact) return existingExact;

  const created = await prisma.section.create({
    data: {
      name: finalSectionName,
      semester: finalSem,
      academicYear: finalYear,
      departmentId: targetDeptId,
    },
    include: { _count: { select: { slots: true } } },
  });
  sections.push(created);
  return created;
}

/**
 * Universal Student Roster Importer:
 * Supports CSV, PDF, DOC, DOCX, TXT, or pasted text.
 * Resolves Class / Section / Semester from UI inputs AND/OR top of the uploaded document,
 * upserts students, and links them directly to matching Timetable Sections.
 */
export async function importStudentsUniversal({
  filePath = null,
  originalName = '',
  rawText = '',
  targetSectionId = '',
  className = '',
  sectionName = '',
  semester = null,
  session = '',
  slotId = '',
}) {
  const defaultPassword = await getDefaultPasswordHash();
  let extractedText = rawText || '';
  let tableRows = [];

  if (filePath) {
    const ext = path.extname(originalName || filePath).toLowerCase();
    const buffer = fs.readFileSync(filePath);
    const docData = await extractStudentDocumentData(buffer, ext);
    extractedText = docData.rawText || extractedText;
    tableRows = docData.tableRows || [];
  } else if (extractedText) {
    tableRows = extractedText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map(splitDelimitedLine);
  }

  // 1. Parse header metadata from the top of the file
  const fileMeta = extractHeaderMetadata(extractedText, tableRows);

  const effectiveClass = (className || fileMeta.className || '').trim();
  const effectiveSection = (sectionName || fileMeta.sectionName || '').trim();
  const effectiveSemester = semester ? parseInt(semester, 10) : fileMeta.semester;
  const effectiveSession = (session || fileMeta.session || '').trim();

  // 2. Parse student rows (try both structured tables and line-by-line roll extraction, keeping richer result)
  const structuredRows = parseStructuredRows(tableRows);
  const lineRows = parseUnstructuredTextLines(extractedText);
  const studentRows = lineRows.length > structuredRows.length ? lineRows : structuredRows;

  if (studentRows.length === 0) {
    throw new Error(
      'No student records (Roll Number & Student Name) were detected in this file. ' +
      'Please ensure the file lists Roll Numbers and Student Names.'
    );
  }

  // 3. Pre-load Departments, Sections (with active slot counts), and optional slot
  const [depts, sections, slot] = await Promise.all([
    prisma.department.findMany(),
    prisma.section.findMany({
      include: {
        _count: {
          select: {
            slots: { where: { isActive: true } },
          },
        },
      },
    }),
    slotId
      ? prisma.timetableSlot.findUnique({
          where: { id: slotId },
          include: { section: true, course: { include: { department: true } } },
        })
      : null,
  ]);

  let enrolledCount = 0;
  const errors = [];
  const linkedSectionsMap = new Map();

  // Cache default resolved section for rows without per-row section overrides
  const defaultTargetSection = slot?.section || await resolveOrCreateTargetSection({
    sections,
    depts,
    targetSectionId,
    className: effectiveClass,
    sectionName: effectiveSection || 'BS.PHY1-A',
    semester: effectiveSemester,
    session: effectiveSession,
  });

  for (const row of studentRows) {
    try {
      const rollNumber = (row.rollNumber || '').trim().toUpperCase();
      const fullName = (row.fullName || '').trim();
      if (!rollNumber || !fullName) continue;

      const rowClass = (row.className || effectiveClass || '').trim();
      const rowSectionName = (row.sectionName || '').trim();
      const rowSem = row.semester || effectiveSemester;
      const rowSess = (row.session || effectiveSession || '').trim();

      let targetSec = defaultTargetSection;
      if (rowSectionName && compact(rowSectionName) !== compact(defaultTargetSection.name) && !targetSectionId) {
        targetSec = await resolveOrCreateTargetSection({
          sections,
          depts,
          className: rowClass || effectiveClass,
          sectionName: rowSectionName,
          semester: rowSem,
          session: rowSess,
        });
      }

      const deptId = targetSec.departmentId;
      const email = (
        row.email ||
        `${rollNumber.toLowerCase().replace(/[^a-z0-9]/g, '.')}@student.uosahiwal.edu.pk`
      ).toLowerCase().trim();

      // Match existing student by roll number OR email to avoid unique constraint collisions
      let studentUser = await prisma.user.findFirst({
        where: {
          OR: [{ employeeOrRollId: rollNumber }, { email }],
        },
      });

      if (studentUser) {
        studentUser = await prisma.user.update({
          where: { id: studentUser.id },
          data: {
            fullName,
            employeeOrRollId: rollNumber,
            departmentId: deptId,
          },
        });
      } else {
        studentUser = await prisma.user.create({
          data: {
            email,
            passwordHash: defaultPassword,
            fullName,
            employeeOrRollId: rollNumber,
            role: 'STUDENT',
            departmentId: deptId,
          },
        });
      }

      // Enroll student in the target section (which links directly to TimetableSlots!)
      await prisma.studentSection.upsert({
        where: {
          studentId_sectionId: {
            studentId: studentUser.id,
            sectionId: targetSec.id,
          },
        },
        update: {},
        create: {
          studentId: studentUser.id,
          sectionId: targetSec.id,
        },
      });

      // Also attach to slot's section if uploaded directly from a specific class slot
      if (slot && slot.sectionId !== targetSec.id) {
        await prisma.studentSection.upsert({
          where: {
            studentId_sectionId: {
              studentId: studentUser.id,
              sectionId: slot.sectionId,
            },
          },
          update: {},
          create: {
            studentId: studentUser.id,
            sectionId: slot.sectionId,
          },
        });
      }

      linkedSectionsMap.set(targetSec.id, {
        id: targetSec.id,
        name: targetSec.name,
        semester: targetSec.semester,
        academicYear: targetSec.academicYear,
        activeTimetableSlots: targetSec._count?.slots || 0,
      });

      enrolledCount++;
    } catch (err) {
      errors.push({ rollNumber: row.rollNumber, error: err.message });
    }
  }

  return {
    total: studentRows.length,
    imported: enrolledCount,
    enrolledCount,
    resolvedSection: defaultTargetSection.name,
    resolvedSemester: defaultTargetSection.semester,
    resolvedSession: defaultTargetSection.academicYear,
    linkedSections: Array.from(linkedSectionsMap.values()),
    detectedMetadata: fileMeta,
    errors: errors.slice(0, 10),
  };
}
