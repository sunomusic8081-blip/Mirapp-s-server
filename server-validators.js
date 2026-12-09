export function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

export function slugify(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

export function safeExternalUrl(value, { optional = true } = {}) {
  if (value === undefined || value === null || value === '') return optional ? null : false;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return false;
    if (!url.hostname || url.username || url.password) return false;
    return url.toString();
  } catch {
    return false;
  }
}

export function isValidImageUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}
