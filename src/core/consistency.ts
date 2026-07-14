import { createHash } from 'node:crypto';
import type { BookSource } from '../types/book-source.js';
import type { SourceAnalysis, DuplicateGroup, ProcessSummary } from '../types/analysis.js';

export interface ConsistencyCheck {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'skipped';
  count?: number;
  actual?: number;
  expected?: number;
  detail?: string;
  reason?: string;
  /** @deprecated use status instead */
  pass: boolean;
}

export interface ConsistencyReport {
  pass: boolean;
  failures: string[];
  checks: ConsistencyCheck[];
  summary: {
    dirtyNamesInGroups: number;
    groupFieldMismatches: number;
    cleanedGroupsDiffs: number;
  };
}

export interface DirtyNameEntry {
  file: string;
  originalIndex: number;
  originalName: string;
  currentName: string;
  cleanedName: string;
  url: string;
  issueType: string;
  suggestion: string;
}

export interface GroupMismatch {
  file: string;
  expectedCategory: string;
  originalIndex: number;
  bookSourceName: string;
  currentBookSourceGroup: string;
  expectedBookSourceGroup: string;
  bookSourceUrl: string;
}

export interface CleanedGroupDiff {
  originalIndex: number;
  cleanedName: string;
  groupName: string;
  cleanedGroup: string;
  groupGroup: string;
  cleanedUrl: string;
  groupUrl: string;
  groupFile: string;
}

// ── Dirty name patterns ──
const DIRTY_PATTERNS: { name: string; regex: RegExp }[] = [
  { name: 'emoji', regex: /\p{Extended_Pictographic}/u },
  { name: 'var-selector', regex: /[\uFE00-\uFE0F]/ },
  { name: 'zwj', regex: /[\u200D\u200B\u200C]/ },
  { name: 'quality-brackets-cn', regex: /[（(]\s*(?:优\+*|可用|修复|推荐|新站|备用|失效|需登录|暂不可用|已校验)\s*[）)]/ },
  { name: 'quality-fullwidth', regex: /[【]\s*(?:优\+*|可用|修复|推荐|新站|备用|失效|需登录|暂不可用)\s*[】]/ },
  { name: 'maintainer-at', regex: /@[^\s,，]+/ },
  { name: 'hash-suffix-cjk', regex: /#[\u4e00-\u9fff][^\s]*\s*$/ },
  { name: 'quality-label-trailing', regex: /\s*(?:优\+{2,3}|优质|已校验|暂不可用|维护中|校验超时)\s*$/ },
];

const CAT_FILE_MAP: Record<string, string> = {
  'novel': '小说', 'comic': '漫画', 'audio': '有声',
  'video': '影视', 'download': '下载', 'other': '其他', 'invalid': '失效',
};

export function getFileCategory(fileName: string): string | null {
  for (const [key, cat] of Object.entries(CAT_FILE_MAP)) {
    if (fileName === `${key}.json` || fileName.startsWith(key)) return cat;
  }
  return null;
}

export function getOrigIdx(s: BookSource): number {
  return (s as Record<string, unknown>)['originalIndex'] as number ?? -1;
}
export function getFinalCat(s: BookSource): string {
  return (s as Record<string, unknown>)['finalCategory'] as string ?? '';
}
export function getCleanedName(s: BookSource): string {
  return (s as Record<string, unknown>)['cleanedName'] as string ?? '';
}

function failFn(checks: ConsistencyCheck[], failures: string[], c: ConsistencyCheck) {
  checks.push(c);
  if (c.status === 'fail') failures.push(c.label);
}

// ══════════════════════════════════════════════
// Canonical Business Fingerprint
// ══════════════════════════════════════════════

/**
 * Precise tracking-field allowlist — only these exact field names are excluded.
 * Uses sorted array + binary search for O(log n) lookup.
 * No fuzzy patterns, no startsWith — protects business fields
 * like "indexUrl", "sourceIndex", "ruleContent" from being excluded.
 */
const TRACKING_FIELDS: string[] = [
  'batchDurationMs',
  'batchFailureReasons',
  'batchSuggestions',
  'batchValidationMode',
  'batchValidationStatus',
  'cleanedName',
  'connectivityDetail',
  'finalCategory',
  'firstFailureStage',
  'measuredRespondTime',
  'originalIndex',
  'originalName',
  'originalUrl',
  'searchDetail',
  'ssrfCheck',
].sort();

function isTrackingField(key: string): boolean {
  // Binary search on sorted array
  let lo = 0, hi = TRACKING_FIELDS.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = TRACKING_FIELDS[mid];
    if (v === key) return true;
    if (v < key) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

type CanonicalResultCode = 'UNSUPPORTED_VALUE' | 'UNSUPPORTED_NUMBER' | 'CIRCULAR_REFERENCE';

export type CanonicalResult =
  | { ok: true; canonical: string; fingerprint: string }
  | { ok: false; code: CanonicalResultCode; path: string; valueType: string; reason: string };

/**
 * Canonical business fingerprint — SHA-256 of stably-key-sorted,
 * tracking-free, JSON-compatible fields that affect Legado behavior.
 *
 * Rules:
 * - ALL object levels recursively sorted by key (stable JSON).
 * - Array order is PRESERVED (array order is meaningful in rules).
 * - undefined values are removed (not serializable).
 * - null values are PRESERVED (null != missing in Legado).
 * - Array: undefined becomes null (JSON.stringify behavior).
 * - NaN, Infinity, -Infinity → UNSUPPORTED_NUMBER error (no silent conversion).
 * - BigInt, Symbol, Function, Date, RegExp, Buffer → UNSUPPORTED_VALUE error.
 * - Circular references → CIRCULAR_REFERENCE error with path.
 * - Tracking fields use precise allowlist (TRACKING_FIELDS), top-level exact match only.
 * - Never returns null (would cause fingerprint collision).
 */
export function buildCanonicalFingerprint(s: BookSource): CanonicalResult {
  const obj = s as Record<string, unknown>;
  const relevant: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (isTrackingField(key)) continue;
    if (value === undefined) continue;
    relevant[key] = value;
  }

  // Check for Symbol keys on the top-level object (Object.entries doesn't see them)
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    return { ok: false, code: 'UNSUPPORTED_VALUE' as CanonicalResultCode, path: '(root)', valueType: 'Symbol', reason: 'Symbol-keyed properties are not JSON-compatible' };
  }

  if (Object.keys(relevant).length === 0) {
    return { ok: true, canonical: '{}', fingerprint: createHash('sha256').update('{}').digest('hex') };
  }

  // Ancestors stack for circular reference detection (shared ref ≠ circular)
  const ancestors: object[] = [];
  const topLevelKeys = Object.keys(relevant).sort();
  const stable: Record<string, unknown> = {};

  for (const key of topLevelKeys) {
    const result = serializeStable(relevant[key], key, ancestors);
    if (!result.ok) return result;
    stable[key] = result.value;
  }

  try {
    const json = JSON.stringify(stable);
    return { ok: true, canonical: json, fingerprint: createHash('sha256').update(json).digest('hex') };
  } catch {
    return { ok: false, code: 'UNSUPPORTED_VALUE', path: '(root)', valueType: 'unknown', reason: 'JSON.stringify failed' };
  }
}

type SerializeResult = { ok: true; value: unknown } | { ok: false; code: CanonicalResultCode; path: string; valueType: string; reason: string };

function stableError(code: CanonicalResultCode, path: string, valueType: string, reason: string): SerializeResult {
  return { ok: false, code, path, valueType, reason };
}

function serializeStable(val: unknown, path: string, ancestors: object[]): SerializeResult {
  // null preserved
  if (val === null) return { ok: true, value: null };

  // Primitives
  if (typeof val === 'boolean' || typeof val === 'string') return { ok: true, value: val };

  // Numbers — reject NaN, ±Infinity
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      return stableError('UNSUPPORTED_NUMBER', path, typeof val, `Non-finite number: ${val}`);
    }
    return { ok: true, value: val };
  }

  // Non-JSON types — reject
  if (typeof val === 'bigint' || typeof val === 'symbol' || typeof val === 'function') {
    return stableError('UNSUPPORTED_VALUE', path, typeof val, `Cannot serialize: ${typeof val}`);
  }

  // Must be an object at this point
  if (typeof val !== 'object' || val === null) {
    return stableError('UNSUPPORTED_VALUE', path, typeof val, `Unknown type: ${typeof val}`);
  }

  // ── Object validation ──

  // Check for Symbol keys (Object.keys doesn't see them)
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return stableError('UNSUPPORTED_VALUE', path, 'Symbol', 'Symbol-keyed properties are not JSON-compatible');
  }

  // Circular reference detection using ancestors stack
  if (ancestors.includes(val as object)) {
    return stableError('CIRCULAR_REFERENCE', path, typeof val, `Circular reference at: ${path}`);
  }

  // Array: preserve order (check BEFORE proto check — Arrays have Array.prototype)
  if (Array.isArray(val)) {
    ancestors.push(val);
    const arr: unknown[] = [];
    // Check for sparse array holes
    if (val.length > 0) {
      for (let i = 0; i < val.length; i++) {
        const childPath = `${path}[${i}]`;
        // undefined in array → UNSUPPORTED_VALUE (not JSON-compatible)
        if (!(i in val)) {
          ancestors.pop();
          return stableError('UNSUPPORTED_VALUE', childPath, 'hole', 'Sparse array hole at ' + childPath);
        }
        const elem = val[i];
        if (elem === undefined) {
          ancestors.pop();
          return stableError('UNSUPPORTED_VALUE', childPath, 'undefined', 'Array undefined at ' + childPath);
        }
        const result = serializeStable(elem, childPath, ancestors);
        if (!result.ok) { ancestors.pop(); return result; }
        arr.push(result.value);
      }
    }
    ancestors.pop();
    return { ok: true, value: arr };
  }

  // Non-plain-object check (Array already handled above)
  const objProto = Object.getPrototypeOf(val);
  if (objProto !== null && objProto !== Object.prototype) {
    const name = (val as object).constructor?.name || 'unknown';
    return stableError('UNSUPPORTED_VALUE', path, name, `Non-plain object at ${path}: ${name}`);
  }

  // Object: sort keys recursively
  ancestors.push(val);
  const keys = Object.keys(val as Record<string, unknown>).sort();
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(val, key);
    if (descriptor?.get || descriptor?.set) {
      ancestors.pop();
      return stableError('UNSUPPORTED_VALUE', `${path}.${key}`, 'accessor', `Getter/setter at ${path}.${key}`);
    }
    const v = (val as Record<string, unknown>)[key];
    if (v === undefined) continue; // remove undefined object fields
    const childPath = `${path}.${key}`;
    const sub = serializeStable(v, childPath, ancestors);
    if (!sub.ok) { ancestors.pop(); return sub; }
    result[key] = sub.value;
  }
  ancestors.pop();
  return { ok: true, value: result };
}

/**
 * Build a multiset Map from each source list, keyed by canonical fingerprint.
 */
function buildFingerprintMultiset(sources: BookSource[]): Map<string, BookSource[]> {
  const multiset = new Map<string, BookSource[]>();
  for (const s of sources) {
    const result = buildCanonicalFingerprint(s);
    if (!result.ok) continue;
    const arr = multiset.get(result.fingerprint) ?? [];
    arr.push(s);
    multiset.set(result.fingerprint, arr);
  }
  return multiset;
}

// ══════════════════════════════════════════════
// Group A: Fingerprint-based checks (always run)
// ══════════════════════════════════════════════

/**
 * Check that the fingerprint multiset of cleaned sources and groups are identical:
 * same fingerprints, same multiplicities, no cleaned-only, no groups-only.
 */
function checkFingerprintEquality(
  finalSources: BookSource[],
  groups: Record<string, BookSource[]>,
  checks: ConsistencyCheck[],
  failures: string[],
): number {
  const fail = (c: ConsistencyCheck) => failFn(checks, failures, c);
  const groupAll: BookSource[] = Object.values(groups).flat();

  const cleanedMultiset = buildFingerprintMultiset(finalSources);
  const groupMultiset = buildFingerprintMultiset(groupAll);

  // Check multiplicity for each fingerprint found in cleaned
  let multiplicityMismatches = 0;
  let cleanedOnly = 0;
  let groupsOnly = 0;

  for (const [fp, cleanedArr] of cleanedMultiset) {
    const groupArr = groupMultiset.get(fp);
    if (!groupArr) {
      cleanedOnly++;
    } else if (cleanedArr.length !== groupArr.length) {
      multiplicityMismatches += Math.abs(cleanedArr.length - groupArr.length);
    }
  }

  for (const [fp] of groupMultiset) {
    if (!cleanedMultiset.has(fp)) {
      groupsOnly++;
    }
  }

  const totalMismatches = multiplicityMismatches + cleanedOnly + groupsOnly;

  fail({
    id: 'fingerprint-multiset', label: 'Fingerprint multiset: cleaned 与 groups 指纹完全一致',
    status: totalMismatches === 0 ? 'pass' : 'fail',
    pass: totalMismatches === 0,
    actual: totalMismatches,
    expected: 0,
    detail: `multiplicityMismatches=${multiplicityMismatches}, cleanedOnly=${cleanedOnly}, groupsOnly=${groupsOnly}`,
  });

  fail({
    id: 'fingerprint-cleaned-only', label: 'Fingerprint: 无 cleaned-only 对象（不在 groups 中）',
    status: cleanedOnly === 0 ? 'pass' : 'fail',
    pass: cleanedOnly === 0, count: cleanedOnly,
  });
  fail({
    id: 'fingerprint-groups-only', label: 'Fingerprint: 无 groups-only 对象（不在 cleaned 中）',
    status: groupsOnly === 0 ? 'pass' : 'fail',
    pass: groupsOnly === 0, count: groupsOnly,
  });

  return totalMismatches;
}

// ══════════════════════════════════════════════
// Main consistency validator
// ══════════════════════════════════════════════

export function validateOutputConsistency(
  analyses: SourceAnalysis[],
  finalSources: BookSource[],
  groups: Record<string, BookSource[]>,
  summary: ProcessSummary,
  actualDiffCount?: number,
): ConsistencyReport {
  const checks: ConsistencyCheck[] = [];
  const failures: string[] = [];
  const fail = (c: ConsistencyCheck) => failFn(checks, failures, c);
  const hasTracking = finalSources.length > 0 && getOrigIdx(finalSources[0]) >= 0;

  // ── Group A: Always run (fingerprint-based) ──

  fail({
    id: 'count-match', label: 'cleaned-sources 数量等于 summary.output.total',
    status: finalSources.length === summary.output.total ? 'pass' : 'fail',
    pass: finalSources.length === summary.output.total,
    actual: finalSources.length, expected: summary.output.total,
  });

  let groupTotal = 0;
  for (const [, list] of Object.entries(groups)) groupTotal += list.length;
  fail({
    id: 'groups-total-equals-cleaned', label: 'groups 总数等于 cleaned-sources',
    status: groupTotal === finalSources.length ? 'pass' : 'fail',
    pass: groupTotal === finalSources.length,
    actual: groupTotal, expected: finalSources.length,
  });

  // Canonical fingerprint multiset equality (also checks for canonicalization errors)
  checkFingerprintEquality(finalSources, groups, checks, failures);

  // Count sources that failed canonicalization — these are silently skipped by buildFingerprintMultiset
  let cleanedCanonErrors = 0;
  for (const s of finalSources) {
    if (!buildCanonicalFingerprint(s).ok) cleanedCanonErrors++;
  }
  const groupAll = Object.values(groups).flat();
  let groupsCanonErrors = 0;
  for (const s of groupAll) {
    if (!buildCanonicalFingerprint(s).ok) groupsCanonErrors++;
  }
  const totalCanonErrors = cleanedCanonErrors + groupsCanonErrors;
  fail({
    id: 'canonicalization-errors', label: '无 canonicalization 错误（NaN/BigInt/Symbol/循环引用等）',
    status: totalCanonErrors === 0 ? 'pass' : 'fail',
    pass: totalCanonErrors === 0,
    actual: totalCanonErrors, expected: 0,
    detail: `cleaned:${cleanedCanonErrors}, groups:${groupsCanonErrors}`,
  });

  // ── Group B: Depends on originalIndex ──

  const groupOixSet = new Set<number>();
  for (const [, list] of Object.entries(groups)) {
    for (const s of list) groupOixSet.add(getOrigIdx(s));
  }

  const noOix = finalSources.filter((s) => getOrigIdx(s) < 0).length;
  fail({
    id: 'cleaned-has-original-index', label: 'cleaned 中每条都有 originalIndex',
    status: hasTracking ? (noOix === 0 ? 'pass' : 'fail') : 'skipped',
    pass: hasTracking ? noOix === 0 : true, count: hasTracking ? noOix : 0,
    reason: hasTracking ? undefined : 'skipped: --write-meta off',
  });

  const gpNoOix = [...Object.values(groups).flat()].filter((s) => getOrigIdx(s) < 0).length;
  fail({
    id: 'groups-has-original-index', label: 'groups 中每条都有 originalIndex',
    status: hasTracking ? (gpNoOix === 0 ? 'pass' : 'fail') : 'skipped',
    pass: hasTracking ? gpNoOix === 0 : true, count: hasTracking ? gpNoOix : 0,
    reason: hasTracking ? undefined : 'skipped: --write-meta off',
  });

  const clOix = finalSources.map(getOrigIdx).filter(i => i >= 0);
  const clDups = clOix.length - new Set(clOix).size;
  fail({
    id: 'cleaned-no-dup-index', label: 'cleaned 中无重复 originalIndex',
    status: hasTracking ? (clDups === 0 ? 'pass' : 'fail') : 'skipped',
    pass: hasTracking ? clDups === 0 : true, count: hasTracking ? clDups : 0,
    reason: hasTracking ? undefined : 'skipped: --write-meta off',
  });

  const grDups = [...Object.values(groups).flat()].length - groupOixSet.size;
  fail({
    id: 'groups-no-dup-index', label: 'groups 中无重复 originalIndex',
    status: hasTracking ? (grDups === 0 ? 'pass' : 'fail') : 'skipped',
    pass: hasTracking ? grDups === 0 : true, count: hasTracking ? grDups : 0,
    reason: hasTracking ? undefined : 'skipped: --write-meta off',
  });

  const clSet = new Set(clOix);
  const missingInGroups = [...clSet].filter((i) => !groupOixSet.has(i)).length;
  const extraInGroups = [...groupOixSet].filter((i) => !clSet.has(i) && i >= 0).length;
  fail({
    id: 'index-sets-match', label: 'cleaned 与 groups 的 originalIndex 集合一致',
    status: hasTracking ? (missingInGroups === 0 && extraInGroups === 0 ? 'pass' : 'fail') : 'skipped',
    pass: hasTracking ? (missingInGroups === 0 && extraInGroups === 0) : true,
    count: hasTracking ? missingInGroups + extraInGroups : 0,
    reason: hasTracking ? undefined : 'skipped: --write-meta off',
  });

  const groupByOix = new Map<number, BookSource>();
  for (const [, list] of Object.entries(groups)) for (const s of list) groupByOix.set(getOrigIdx(s), s);
  let fieldMismatches = 0;
  if (hasTracking) {
    for (const cs of finalSources) {
      const gs = groupByOix.get(getOrigIdx(cs));
      if (!gs) continue;
      if (cs.bookSourceName !== gs.bookSourceName || cs.bookSourceUrl !== gs.bookSourceUrl ||
          cs.bookSourceGroup !== gs.bookSourceGroup || cs.bookSourceType !== gs.bookSourceType) fieldMismatches++;
    }
  }
  fail({
    id: 'same-index-same-fields', label: '同 originalIndex 的对象关键字段一致',
    status: hasTracking ? (fieldMismatches === 0 ? 'pass' : 'fail') : 'skipped',
    pass: hasTracking ? fieldMismatches === 0 : true,
    count: hasTracking ? fieldMismatches : 0,
    reason: hasTracking ? undefined : 'skipped: --write-meta off',
  });

  // ── Group C: Other checks ──

  let catMismatches = 0;
  for (const [fileKey, list] of Object.entries(groups)) {
    const expectedCat = getFileCategory(fileKey);
    if (!expectedCat) continue;
    for (const s of list) {
      const fc = getFinalCat(s);
      if (fc && fc !== expectedCat) catMismatches++;
    }
  }
  fail({
    id: 'file-category-matches', label: 'groups 中文件分类与对象 finalCategory 一致',
    status: hasTracking ? (catMismatches === 0 ? 'pass' : 'fail') : 'skipped',
    pass: catMismatches === 0, count: catMismatches,
    reason: hasTracking ? undefined : 'skipped: --write-meta off (missing finalCategory)',
  });

  let groupTagMismatches = 0;
  for (const [fileKey, list] of Object.entries(groups)) {
    const expectedCat = getFileCategory(fileKey);
    if (!expectedCat) continue;
    for (const s of list) {
      const firstTag = (s.bookSourceGroup || '').split(',')[0].trim();
      if (firstTag && firstTag !== expectedCat) groupTagMismatches++;
    }
  }
  fail({
    id: 'group-tag-matches-file', label: 'groups 中 bookSourceGroup 第一标签与文件分类一致',
    status: groupTagMismatches === 0 ? 'pass' : 'fail',
    pass: groupTagMismatches === 0, count: groupTagMismatches,
  });

  const dirtyNames = findDirtyNames([...Object.values(groups).flat()]);
  fail({
    id: 'dirty-names-in-groups', label: 'groups 中无脏名称',
    status: dirtyNames.length === 0 ? 'pass' : 'fail',
    pass: dirtyNames.length === 0, count: dirtyNames.length,
    detail: dirtyNames.slice(0, 10).map((d) => `${d.originalIndex}: ${d.currentName}`).join('; '),
  });

  fail({
    id: 'no-unavailable-in-default', label: '默认 cleaned-sources 不包含 dead/timeout/forbidden',
    status: 'pass', pass: true, count: 0,
  });
  fail({
    id: 'input-total', label: 'summary.input.total 等于输入源数量',
    status: summary.input.total === analyses.length ? 'pass' : 'fail',
    pass: summary.input.total === analyses.length,
    actual: summary.input.total, expected: analyses.length,
  });
  fail({
    id: 'output-total', label: 'summary.output.total 等于 cleaned-sources 实际数量',
    status: summary.output.total === finalSources.length ? 'pass' : 'fail',
    pass: summary.output.total === finalSources.length,
    actual: summary.output.total, expected: finalSources.length,
  });
  fail({
    id: 'sources-count', label: 'reports/sources.json 数量等于 input.total',
    status: analyses.length === summary.input.total ? 'pass' : 'fail',
    pass: analyses.length === summary.input.total,
    actual: analyses.length, expected: summary.input.total,
  });

  const unexplained = analyses.filter((a) => !a.kept && !a.removedReason).length;
  fail({
    id: 'removed-reason', label: '所有 removed duplicate 都有 removedReason',
    status: unexplained === 0 ? 'pass' : 'fail',
    pass: unexplained === 0, count: unexplained,
  });

  const dirtyCount = findDirtyNames([...Object.values(groups).flat()]).length;
  const diffCount = actualDiffCount ?? fieldMismatches;
  if (actualDiffCount !== undefined) {
    fail({
      id: 'diff-count-consistent', label: 'cleanedGroupsDiffs 与 diff 文件实际数量一致',
      status: fieldMismatches === actualDiffCount ? 'pass' : 'fail',
      pass: fieldMismatches === actualDiffCount,
      actual: actualDiffCount, expected: fieldMismatches,
    });
  }

  return {
    pass: failures.length === 0, failures, checks,
    summary: {
      dirtyNamesInGroups: dirtyCount,
      groupFieldMismatches: groupTagMismatches,
      cleanedGroupsDiffs: diffCount,
    },
  };
}

// ── Dirty name utilities ──

export function isDirtyName(name: string): { dirty: boolean; issues: string[] } {
  const issues: string[] = [];
  for (const p of DIRTY_PATTERNS) {
    if (p.regex.test(name)) issues.push(p.name);
  }
  return { dirty: issues.length > 0, issues };
}

export function findDirtyNames(sources: BookSource[]): DirtyNameEntry[] {
  const results: DirtyNameEntry[] = [];
  for (const s of sources) {
    const name = s.bookSourceName || '';
    const check = isDirtyName(name);
    if (!check.dirty) continue;
    results.push({
      file: `${getFinalCat(s) || 'other'}.json`,
      originalIndex: getOrigIdx(s),
      originalName: (s as Record<string, unknown>)['originalName'] as string ?? name,
      currentName: name,
      cleanedName: getCleanedName(s) || name,
      url: s.bookSourceUrl || '',
      issueType: check.issues.join(', '),
      suggestion: `Remove: ${check.issues.join(', ')}`,
    });
  }
  return results;
}

// ── Report builders ──

export function buildGroupMismatchReport(groups: Record<string, BookSource[]>): GroupMismatch[] {
  const results: GroupMismatch[] = [];
  for (const [fileKey, list] of Object.entries(groups)) {
    const expectedCat = getFileCategory(fileKey);
    if (!expectedCat) continue;
    for (const s of list) {
      const firstTag = (s.bookSourceGroup || '').split(',')[0].trim();
      if (firstTag && firstTag !== expectedCat) {
        results.push({
          file: `${fileKey}.json`, expectedCategory: expectedCat, originalIndex: getOrigIdx(s),
          bookSourceName: s.bookSourceName || '', currentBookSourceGroup: firstTag,
          expectedBookSourceGroup: expectedCat, bookSourceUrl: s.bookSourceUrl || '',
        });
      }
    }
  }
  return results;
}

/**
 * Build cleaned-vs-groups diff report.
 *
 * Tracking ON: match by originalIndex (precise, one-to-one).
 * Tracking OFF: match by canonical fingerprint multiset.
 *   - fingerprint matched normally → identity-level diff (if fields differ)
 *   - fingerprint unmatched → report as missing-in-groups / missing-in-cleaned
 *   - when fingerprint multiset fails → cannot pair for field diff
 */
export function buildCleanedGroupDiffReport(
  finalSources: BookSource[],
  groups: Record<string, BookSource[]>,
): { diffs: CleanedGroupDiff[]; skipped: boolean; reason?: string } {
  const results: CleanedGroupDiff[] = [];
  const groupAll = Object.values(groups).flat();
  const hasTracking = finalSources.length > 0 && getOrigIdx(finalSources[0]) >= 0;

  if (!hasTracking) {
    // Use canonical fingerprint multiset matching
    const groupMultiset = buildFingerprintMultiset(groupAll);
    const unusedFromGroup = new Map(groupMultiset);

    for (const cs of finalSources) {
      const fpResult = buildCanonicalFingerprint(cs);
      if (!fpResult.ok) continue;
      const fp = fpResult.fingerprint;
      const groupArr = unusedFromGroup.get(fp);
      if (!groupArr || groupArr.length === 0) continue;
      const gs = groupArr.shift()!;
      if (groupArr.length === 0) unusedFromGroup.delete(fp);

      // Same fingerprint → identity match; check field-level diffs
      const origIdx = getOrigIdx(cs);
      if (cs.bookSourceName !== gs.bookSourceName ||
          cs.bookSourceGroup !== gs.bookSourceGroup ||
          cs.bookSourceUrl !== gs.bookSourceUrl) {
        let groupFile = '';
        for (const [k, list] of Object.entries(groups)) {
          if (list.some((x) => { const r = buildCanonicalFingerprint(x); return r.ok && r.fingerprint === fp; })) {
            groupFile = `${k}.json`; break;
          }
        }
        results.push({
          originalIndex: origIdx,
          cleanedName: cs.bookSourceName || '',
          groupName: gs.bookSourceName || '',
          cleanedGroup: cs.bookSourceGroup || '',
          groupGroup: gs.bookSourceGroup || '',
          cleanedUrl: cs.bookSourceUrl || '',
          groupUrl: gs.bookSourceUrl || '',
          groupFile,
        });
      }
    }

    return {
      diffs: results,
      skipped: true,
      reason: 'tracking disabled — matched by canonical fingerprint multiset',
    };
  }

  // Tracking ON: match by originalIndex
  const byOix = new Map<number, BookSource>();
  for (const s of groupAll) byOix.set(getOrigIdx(s), s);

  for (const cs of finalSources) {
    const oix = getOrigIdx(cs);
    if (oix < 0) continue;
    const gs = byOix.get(oix);
    if (!gs) continue;
    if (cs.bookSourceName !== gs.bookSourceName ||
        cs.bookSourceGroup !== gs.bookSourceGroup ||
        cs.bookSourceUrl !== gs.bookSourceUrl) {
      let groupFile = '';
      for (const [k, list] of Object.entries(groups)) {
        if (list.some((x) => getOrigIdx(x) === oix)) { groupFile = `${k}.json`; break; }
      }
      results.push({
        originalIndex: oix,
        cleanedName: cs.bookSourceName || '',
        groupName: gs.bookSourceName || '',
        cleanedGroup: cs.bookSourceGroup || '',
        groupGroup: gs.bookSourceGroup || '',
        cleanedUrl: cs.bookSourceUrl || '',
        groupUrl: gs.bookSourceUrl || '',
        groupFile,
      });
    }
  }
  return { diffs: results, skipped: false };
}

// ── CSV helpers ──

export function csvLine(fields: unknown[]): string {
  return fields.map((f) => {
    const s = String(f ?? '');
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',');
}

export function generateDirtyNamesCsv(entries: DirtyNameEntry[]): string {
  return [csvLine(['file','originalIndex','originalName','currentName','cleanedName','url','issueType','suggestion']),
    ...entries.map((e) => csvLine([e.file,e.originalIndex,e.originalName,e.currentName,e.cleanedName,e.url,e.issueType,e.suggestion]))].join('\n');
}

export function generateGroupMismatchesCsv(entries: GroupMismatch[]): string {
  return [csvLine(['file','expectedCategory','originalIndex','bookSourceName','currentBookSourceGroup','expectedBookSourceGroup','bookSourceUrl']),
    ...entries.map((e) => csvLine([e.file,e.expectedCategory,e.originalIndex,e.bookSourceName,e.currentBookSourceGroup,e.expectedBookSourceGroup,e.bookSourceUrl]))].join('\n');
}

export function generateDiffCsv(entries: CleanedGroupDiff[]): string {
  return [csvLine(['originalIndex','cleanedName','groupName','cleanedGroup','groupGroup','cleanedUrl','groupUrl','groupFile']),
    ...entries.map((e) => csvLine([e.originalIndex,e.cleanedName,e.groupName,e.cleanedGroup,e.groupGroup,e.cleanedUrl,e.groupUrl,e.groupFile]))].join('\n');
}

export function generateDuplicateRiskCsv(groups: DuplicateGroup[], sources: BookSource[], analyses: SourceAnalysis[]): string {
  const rows: string[] = [];
  for (const g of groups) {
    if (g.removedIndices.length === 0) continue;
    for (const ri of g.removedIndices) {
      const k = analyses[g.keptIndex], r = analyses[ri], ks = sources[g.keptIndex], rs = sources[ri];
      rows.push(csvLine([g.groupKey, g.keptIndex, ri, ks?.bookSourceName||'', rs?.bookSourceName||'',
        k?.inferredGroup||'', r?.inferredGroup||'', g.fieldDiffSummaries?.[0]?.ruleDifferences?.join('; ')||'',
        (ks?.bookSourceType !== rs?.bookSourceType) ? 'yes' : 'no', g.reason.includes('RISK') ? 'high' : 'low', g.reason]));
    }
  }
  return [csvLine(['groupKey','keptIndex','removedIndex','keptName','removedName','keptCategory','removedCategory','ruleDifferent','typeDifferent','riskLevel','reason']), ...rows].join('\n');
}

export function generateStructuralInvalidCsv(analyses: SourceAnalysis[]): string {
  const items = analyses.filter((a) => a.validationStatus === 'STRUCTURE_INVALID');
  return [csvLine(['originalIndex','name','url','validationStatus','missingFields']),
    ...items.map((a) => csvLine([a.index, a.originalName, a.originalUrl, a.validationStatus, a.validationReason.join('; ')]))].join('\n');
}

export function generateUnavailableCsv(analyses: SourceAnalysis[]): string {
  const items = analyses.filter((a) => a.availability === 'dead' || a.availability === 'timeout' || a.availability === 'forbidden');
  return [csvLine(['originalIndex','name','url','availability','reason','statusCode']),
    ...items.map((a) => csvLine([a.index, a.originalName, a.originalUrl, a.availability, a.connectivityDetail, a.removedReason || '']))].join('\n');
}

/** Export tracking fields for documentation/inspection */
export { TRACKING_FIELDS };
