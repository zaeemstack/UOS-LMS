import fs from 'fs';
import path from 'path';

export const ALLOWED_UPLOAD_EXTS = new Set(['csv', 'pdf', 'doc', 'docx', 'xlsx', 'xls', 'txt', 'tsv']);

const ALLOWED_MIMES = new Set([
  'text/csv',
  'text/plain',
  'text/comma-separated-values',
  'text/tab-separated-values',
  'application/csv',
  'application/x-csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/pdf',
  'application/x-pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/octet-stream',
]);

export function uploadFileFilter(_req, file, cb) {
  const safeName = path.basename(file.originalname || '');
  const ext = safeName.includes('.') ? safeName.split('.').pop().toLowerCase() : '';
  const mime = (file.mimetype || '').toLowerCase();

  const validMime =
    ALLOWED_MIMES.has(mime) ||
    mime.startsWith('text/') ||
    mime.includes('pdf') ||
    mime.includes('word') ||
    mime.includes('excel') ||
    mime.includes('spreadsheet') ||
    mime.includes('csv');

  if (ALLOWED_UPLOAD_EXTS.has(ext) || (!ext && validMime)) {
    cb(null, true);
  } else {
    const err = new Error(`Rejected unsupported file upload (${safeName || mime}). Only CSV, PDF, Word, Excel, and Text files are permitted.`);
    err.status = 400;
    cb(err);
  }
}

/**
 * Inspects file magic bytes on disk to prevent spoofed extensions or binary/executable uploads.
 */
export function validateUploadedFileSignature(filePath, originalName = '') {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('Uploaded file not found on server.');
  }

  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    throw new Error('Uploaded file is empty.');
  }

  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(Math.min(512, stat.size));
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  // Block dangerous executable signatures (Windows PE MZ, Linux ELF, Mach-O, shebang scripts)
  const hex2 = head.subarray(0, 2).toString('hex');
  const hex4 = head.subarray(0, 4).toString('hex');
  if (
    hex2 === '4d5a' || // MZ (.exe / .dll)
    hex4 === '7f454c46' || // ELF binary
    hex4 === 'cafebabe' ||
    hex4 === 'feedface' ||
    head.subarray(0, 2).toString('latin1') === '#!'
  ) {
    throw new Error('Security violation: Executable or script files are strictly forbidden.');
  }

  const safeExt = path.basename(originalName || '').split('.').pop().toLowerCase();
  const magic4 = head.subarray(0, 4).toString('latin1');

  if (safeExt === 'pdf' && magic4 !== '%PDF') {
    throw new Error('Invalid PDF signature: File header does not match PDF format.');
  }
  if ((safeExt === 'docx' || safeExt === 'xlsx') && !magic4.startsWith('PK')) {
    throw new Error(`Invalid ${safeExt.toUpperCase()} archive signature.`);
  }
  if ((safeExt === 'doc' || safeExt === 'xls') && hex4 !== 'd0cf11e0' && !magic4.startsWith('PK')) {
    // Allow legacy RTF/text-based .doc or valid OLE2 compound document; block HTML scripts disguised as .doc
    const lowerPreview = head.toString('utf8').toLowerCase();
    if (lowerPreview.includes('<script')) {
      throw new Error('Security violation: Script content detected inside document.');
    }
  }
  if (['csv', 'txt', 'tsv'].includes(safeExt)) {
    // Ensure plain text files do not contain binary null bytes or embedded HTML scripts
    if (head.includes(0x00)) {
      throw new Error('Invalid text/CSV file: Binary null bytes detected.');
    }
    const lowerPreview = head.toString('utf8').toLowerCase();
    if (lowerPreview.includes('<script')) {
      throw new Error('Security violation: Script tags are not allowed in uploaded text files.');
    }
  }
}

export function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

export const ALLOWED_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);

export function imageUploadFilter(_req, file, cb) {
  const safeName = path.basename(file.originalname || '');
  const ext = safeName.includes('.') ? safeName.split('.').pop().toLowerCase() : '';
  const mime = (file.mimetype || '').toLowerCase();

  if (ALLOWED_IMAGE_EXTS.has(ext) || (!ext && mime.startsWith('image/'))) {
    cb(null, true);
  } else {
    const err = new Error('Rejected unsupported image upload. Only JPG, PNG, WEBP, or HEIC photos are permitted.');
    err.status = 400;
    cb(err);
  }
}

export function validateUploadedImageSignature(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error('Uploaded photo file not found.');
  }
  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    throw new Error('Uploaded photo file is empty.');
  }

  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(Math.min(16, stat.size));
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  const hex2 = head.subarray(0, 2).toString('hex');
  const hex4 = head.subarray(0, 4).toString('hex');
  if (hex2 === '4d5a' || hex4 === '7f454c46' || head.subarray(0, 2).toString('latin1') === '#!') {
    throw new Error('Security violation: Executable files are forbidden.');
  }

  const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const isPng = hex4 === '89504e47';
  const isWebp = head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
  const isHeic = head.subarray(4, 8).toString('latin1') === 'ftyp';

  if (!isJpeg && !isPng && !isWebp && !isHeic) {
    throw new Error('Invalid photo signature: Uploaded file is not a valid JPEG, PNG, WEBP, or HEIC image.');
  }
}
