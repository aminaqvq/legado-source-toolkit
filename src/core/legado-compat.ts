import type { BookSource } from '../types/book-source.js';

/**
 * Fields that LS-Toolkit adds for audit/tracking.
 * Legado does not understand these and may ignore them, but we strip them
 * from the import-ready output for cleanliness.
 */
const META_FIELDS = new Set([
  'originalIndex', 'originalName', 'originalUrl',
  'cleanedName', 'finalCategory',
]);

export interface LegadoCompatibilityIssue {
  field: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  autoFixable: boolean;
}

export interface LegadoCompatibilityReport {
  pass: boolean;
  totalIssues: number;
  errors: number;
  warnings: number;
  autoFixed: number;
  issues: LegadoCompatibilityIssue[];
}

/**
 * Validate a single BookSource against Legado's expected schema.
 * This does NOT check rule correctness — only that the JSON structure
 * is safe to import into Legado without crashes or silent data loss.
 */
export function validateLegadoCompatibility(
  source: Record<string, unknown>,
): LegadoCompatibilityReport {
  const issues: LegadoCompatibilityIssue[] = [];

  // ── Required fields ──
  if (!source.bookSourceName || typeof source.bookSourceName !== 'string') {
    issues.push({
      field: 'bookSourceName',
      severity: 'error',
      message: 'Missing or non-string bookSourceName — Legado may reject the source',
      autoFixable: false,
    });
  }

  if (typeof source.bookSourceUrl !== 'string' || !source.bookSourceUrl) {
    issues.push({
      field: 'bookSourceUrl',
      severity: 'error',
      message: 'Missing or non-string bookSourceUrl — Legado requires a source URL',
      autoFixable: false,
    });
  }

  // ── bookSourceType must be 0-3 ──
  if (source.bookSourceType != null) {
    const raw = source.bookSourceType;
    if (typeof raw === 'string' && /^\d+$/.test(raw)) {
      issues.push({
        field: 'bookSourceType',
        severity: 'warning',
        message: `bookSourceType is a string ("${raw}") — Legado expects a number`,
        autoFixable: true,
      });
    } else if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 3) {
      issues.push({
        field: 'bookSourceType',
        severity: 'warning',
        message: `bookSourceType should be an integer 0-3, got: ${JSON.stringify(raw)}`,
        autoFixable: raw === false || raw === true || raw === null ? true : false,
      });
    }
  }

  // ── Rule fields must be strings ──
  const ruleFields: Array<{ obj: Record<string, unknown> | undefined; name: string }> = [
    { obj: source.ruleSearch as Record<string, unknown> | undefined, name: 'ruleSearch' },
    { obj: source.ruleBookInfo as Record<string, unknown> | undefined, name: 'ruleBookInfo' },
    { obj: source.ruleToc as Record<string, unknown> | undefined, name: 'ruleToc' },
    { obj: source.ruleContent as Record<string, unknown> | undefined, name: 'ruleContent' },
  ];

  for (const { obj, name } of ruleFields) {
    if (!obj) continue;
    if (typeof obj !== 'object' || Array.isArray(obj)) {
      issues.push({
        field: name,
        severity: 'error',
        message: `${name} must be an object, got ${typeof obj}`,
        autoFixable: false,
      });
      continue;
    }
    for (const [key, value] of Object.entries(obj)) {
      if (value != null && typeof value !== 'string') {
        issues.push({
          field: `${name}.${key}`,
          severity: 'warning',
          message: `${name}.${key} should be a string, got ${typeof value} — Legado may ignore it`,
          autoFixable: typeof value === 'number' || typeof value === 'boolean',
        });
      }
    }
  }

  // ── enabled must be boolean or absent ──
  if (source.enabled != null && typeof source.enabled !== 'boolean') {
    issues.push({
      field: 'enabled',
      severity: 'warning',
      message: `enabled should be a boolean, got ${typeof source.enabled}`,
      autoFixable: true,
    });
  }

  // ── checkUrl fields must be strings ──
  for (const field of ['searchUrl', 'exploreUrl', 'loginUrl', 'loginUi', 'loginCheckJs', 'jsLib']) {
    const val = source[field];
    if (val != null && typeof val !== 'string') {
      issues.push({
        field,
        severity: 'warning',
        message: `${field} should be a string, got ${typeof val}`,
        autoFixable: typeof val === 'number' || typeof val === 'boolean',
      });
    }
  }

  // ── header must be a string (Legado parses it specially) ──
  if (source.header != null && typeof source.header !== 'string') {
    issues.push({
      field: 'header',
      severity: 'warning',
      message: `header should be a JSON string, got ${typeof source.header}`,
      autoFixable: typeof source.header === 'object' && source.header !== null,
    });
  }

  // ── bookSourceName length ──
  if (typeof source.bookSourceName === 'string' && source.bookSourceName.length > 100) {
    issues.push({
      field: 'bookSourceName',
      severity: 'info',
      message: `bookSourceName is very long (${source.bookSourceName.length} chars) — Legado may truncate in UI`,
      autoFixable: false,
    });
  }

  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.filter(i => i.severity === 'warning').length;

  return {
    pass: errors === 0,
    totalIssues: issues.length,
    errors,
    warnings,
    autoFixed: 0,
    issues,
  };
}

/**
 * Auto-fix common Legado compatibility issues in-place.
 * Returns the number of fixes applied.
 */
export function autoFixLegadoIssues(source: Record<string, unknown>): number {
  let fixes = 0;

  // 1. Remove LS-Toolkit meta fields
  for (const field of META_FIELDS) {
    if (field in source) {
      delete source[field];
      fixes++;
    }
  }

  // 2. Convert bookSourceType from string to number
  if (typeof source.bookSourceType === 'string' && /^\d+$/.test(source.bookSourceType)) {
    source.bookSourceType = parseInt(source.bookSourceType, 10);
    fixes++;
  }

  // 3. Convert null bookSourceType to 0 (text)
  if (source.bookSourceType === null || source.bookSourceType === undefined) {
    source.bookSourceType = 0;
    fixes++;
  }

  // 4. Convert boolean bookSourceType to number
  if (typeof source.bookSourceType === 'boolean') {
    source.bookSourceType = source.bookSourceType ? 1 : 0;
    fixes++;
  }

  // 5. Ensure enabled is boolean
  if (source.enabled != null && typeof source.enabled !== 'boolean') {
    source.enabled = source.enabled === true || source.enabled === 'true' || source.enabled === 1;
    fixes++;
  }

  // 6. Fix non-string rule values
  const ruleObjects: Array<Record<string, unknown> | undefined> = [
    source.ruleSearch as Record<string, unknown> | undefined,
    source.ruleBookInfo as Record<string, unknown> | undefined,
    source.ruleToc as Record<string, unknown> | undefined,
    source.ruleContent as Record<string, unknown> | undefined,
  ];

  for (const obj of ruleObjects) {
    if (!obj || typeof obj !== 'object') continue;
    for (const [key, value] of Object.entries(obj)) {
      if (value != null && typeof value !== 'string') {
        if (typeof value === 'number' || typeof value === 'boolean') {
          obj[key] = String(value);
          fixes++;
        }
      }
    }
  }

  // 7. Fix non-string URL/header fields
  for (const field of ['searchUrl', 'exploreUrl', 'loginUrl', 'loginUi', 'loginCheckJs', 'jsLib'] as const) {
    const val = source[field];
    if (val != null && typeof val !== 'string') {
      if (typeof val === 'number' || typeof val === 'boolean') {
        source[field] = String(val);
        fixes++;
      }
    }
  }

  // 8. Convert object header to JSON string
  if (source.header != null && typeof source.header === 'object' && !Array.isArray(source.header)) {
    try {
      source.header = JSON.stringify(source.header);
      fixes++;
    } catch { /* skip */ }
  }

  return fixes;
}

/**
 * Strip all metadata fields from a BookSource so it's clean for Legado import.
 */
export function stripMetaFields(source: BookSource): BookSource {
  const cleaned = { ...source };
  for (const field of META_FIELDS) {
    delete (cleaned as Record<string, unknown>)[field];
  }
  return cleaned;
}
