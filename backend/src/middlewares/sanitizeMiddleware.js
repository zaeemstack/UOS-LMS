const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively strips null bytes, control characters, and prototype-pollution keys
 * from request payloads (body, query, params).
 */
export function sanitizeValue(value, depth = 0) {
  if (depth > 10) return value;

  if (typeof value === 'string') {
    // Remove null bytes and ASCII control characters except tab/newline/carriage-return
    return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }

  if (value && typeof value === 'object') {
    const cleanObj = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      cleanObj[key] = sanitizeValue(value[key], depth + 1);
    }
    return cleanObj;
  }

  return value;
}

export function sanitizeInputMiddleware(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    const cleanedQuery = sanitizeValue(req.query);
    for (const k of Object.keys(req.query)) {
      delete req.query[k];
    }
    Object.assign(req.query, cleanedQuery);
  }
  if (req.params && typeof req.params === 'object') {
    const cleanedParams = sanitizeValue(req.params);
    for (const k of Object.keys(req.params)) {
      delete req.params[k];
    }
    Object.assign(req.params, cleanedParams);
  }
  next();
}
