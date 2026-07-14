/** Normalize a directory path for frontend display.
 *  Converts absolute paths like `D:\\project\\my-output` → `my-output`.
 *  Keeps relative paths like `my-dir` or `output-verify` as-is. */
export function normalizeDisplayDir(value: string): string {
  if (!value || typeof value !== 'string') return '';
  // Already a clean relative name (alphanumeric, hyphens, underscores only)
  if (/^[\w-]+$/.test(value) && value.length <= 80) return value;
  // Strip drive letters and absolute prefixes
  let cleaned = value.replace(/\\/g, '/');
  // Remove leading drive letter / absolute prefix
  cleaned = cleaned.replace(/^[A-Za-z]:\//, '').replace(/^\/+/, '');
  // Find the last meaningful directory segment
  const parts = cleaned.split('/').filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (p && !p.startsWith('.') && p.length <= 80 && /^[\w-]+$/.test(p)) return p;
  }
  // Fallback: return the last segment if it looks reasonable
  const last = parts[parts.length - 1];
  if (last && !last.startsWith('.') && last.length <= 80) return last.replace(/[^\w-]/g, '');
  return '';
}

/** Normalize a directory for API calls — same as display normalization. */
export function normalizeApiDir(value: string): string {
  return normalizeDisplayDir(value);
}

/** Check if a value looks like an absolute path. */
export function isAbsoluteDir(value: string): boolean {
  if (!value) return false;
  return /^[A-Za-z]:[\\/]/.test(value) || /^\//.test(value);
}

/** Validate that a result directory name is acceptable. */
export function isValidResultDir(value: string): boolean {
  return /^[\w-]+$/.test(value) && value.length <= 80 && !value.startsWith('.') && !value.includes('..');
}
