import type { BookSource, JsAssessment, JsRequirement } from '../types/book-source.js';

/**
 * JS patterns for detection across ALL source fields.
 * Ordered from strongest evidence to weakest.
 */
const JS_PATTERNS: { name: string; regex: RegExp; severity: 'core' | 'network' | 'optional' }[] = [
  { name: 'java.ajax', regex: /java\.ajax/i, severity: 'network' },
  { name: 'window.fetch(', regex: /window\.fetch\s*\(/i, severity: 'network' },
  { name: 'globalThis.fetch(', regex: /globalThis\.fetch\s*\(/i, severity: 'network' },
  { name: 'self.fetch(', regex: /self\.fetch\s*\(/i, severity: 'network' },
  { name: 'fetch(', regex: /(?<![\w$.])fetch\s*\(/i, severity: 'network' },
  { name: 'eval(', regex: /\beval\s*\(/i, severity: 'core' },
  { name: 'new Function', regex: /\bnew\s+Function\b/i, severity: 'core' },
  { name: '@js:', regex: /@js:/i, severity: 'core' },
  { name: '<js>', regex: /<js>/i, severity: 'core' },
  { name: '{{js', regex: /\{\{js/i, severity: 'core' },
  { name: 'WebView', regex: /WebView/i, severity: 'network' },
  { name: 'cookie', regex: /(?:window\.)?document\.cookie|(?:cookie|source)\.(?:get|set)\s*\(|source\.(?:get|set)Cookie\s*\(|java\.(?:get|set)Cookie/i, severity: 'network' },
  { name: 'source.getKey', regex: /source\.getKey/i, severity: 'network' },
  { name: 'source.login', regex: /source\.login/i, severity: 'network' },
  { name: 'cache', regex: /\bcache\b/i, severity: 'optional' },
  { name: 'Reload', regex: /Reload/i, severity: 'optional' },
];

export interface JsScanLimits {
  maxDepth: number;
  maxNodes: number;
  maxStringLength: number;
  maxLocations: number;
  maxWarnings: number;
}

const CORE_FIELDS = new Set([
  'searchUrl', 'exploreUrl', 'ruleSearch', 'ruleBookInfo', 'ruleToc', 'ruleContent',
]);

const DEFAULT_LIMITS: JsScanLimits = {
  maxDepth: 64,
  maxNodes: 100_000,
  maxStringLength: 1_000_000,
  maxLocations: 10_000,
  maxWarnings: 100,
};

const NETWORK_FIELDS = new Set([
  'loginUrl', 'loginCheckJs', 'loginUi', 'header', 'jsLib',
]);

const DEFAULT_JS_ASSESSMENT: JsAssessment = {
  hasJs: false,
  locations: [],
  features: [],
  requirements: { core: false, network: false, auth: false, optional: false },
  highestRequirement: 'none',
  skippedBySafeMode: false,
  scanTruncated: false,
  scanWarnings: [],
};

/**
 * Recursively scan all string fields in a book source for JavaScript patterns.
 */
export function scanSourceForJs(source: BookSource, limits?: Partial<JsScanLimits>): JsAssessment {
  const locations: string[] = [];
  const features: string[] = [];
  const warnings: { code: string; path: string; limit: number; actual: number }[] = [];
  let maxSeverity: 'none' | 'optional' | 'network' | 'core' = 'none';
  let nodeCount = 0;
  const lim = { ...DEFAULT_LIMITS, ...limits };

  scanObject(source, '', locations, features, (severity) => {
    if (severity === 'core') maxSeverity = 'core';
    else if (severity === 'network' && maxSeverity !== 'core') maxSeverity = 'network';
    else if (severity === 'optional' && maxSeverity === 'none') maxSeverity = 'optional';
  }, 0, lim, () => nodeCount++, warnings);

  const truncated = nodeCount >= lim.maxNodes;
  const hR = computeHighestRequirement(locations, maxSeverity);

  return {
    hasJs: features.length > 0,
    locations: [...new Set(locations)],
    features: [...new Set(features)],
    requirements: {
      core: locations.some(l => CORE_FIELDS.has(l.split('.')[0])),
      network: locations.some(l => NETWORK_FIELDS.has(l.split('.')[0])),
      auth: locations.some(l => l.startsWith('login') || l.includes('auth')),
      optional: (maxSeverity as string) === 'optional',
    },
    highestRequirement: hR,
    skippedBySafeMode: false,
    scanTruncated: truncated,
    scanWarnings: warnings.map(w => `[${w.code}] ${w.path}: limit=${w.limit}, actual=${w.actual}`),
  };
}

function computeHighestRequirement(locations: string[], maxSeverity: JsRequirement): 'none' | 'optional' | 'auth' | 'core' | 'network' {
  if (maxSeverity === 'none') return 'none';

  // Priority: network > core > auth > optional > none
  const hasNetworkJs = locations.some((loc) => {
    const field = loc.split('.')[0];
    return NETWORK_FIELDS.has(field);
  });
  if (hasNetworkJs) return 'network';

  const hasCoreJs = locations.some((loc) => {
    const field = loc.split('.')[0];
    return CORE_FIELDS.has(field);
  });
  if (hasCoreJs) return 'core';

  const hasAuthJs = locations.some(l => l.startsWith('login') || l.includes('auth'));
  if (hasAuthJs) return 'auth';

  return 'optional';
}

/** Try to push a warning, returns true if pushed. Handles maxWarnings limit. */
function tryPushWarning(
  code: string, path: string, limit: number, actual: number,
  limits: JsScanLimits, warnings: { code: string; path: string; limit: number; actual: number }[],
): boolean {
  if (warnings.length >= limits.maxWarnings) {
    if (!warnings.some(w => w.code === 'WARNINGS_TRUNCATED')) {
      warnings.push({ code: 'WARNINGS_TRUNCATED', path: '', limit: limits.maxWarnings, actual: warnings.length + 1 });
    }
    return false;
  }
  warnings.push({ code, path, limit, actual });
  return true;
}

function scanObject(
  obj: unknown,
  path: string,
  locations: string[],
  features: string[],
  onSeverity: (s: 'core' | 'network' | 'optional') => void,
  depth: number,
  limits: JsScanLimits,
  countNode: () => void,
  warnings: { code: string; path: string; limit: number; actual: number }[],
): void {
  // Depth limit
  if (depth > limits.maxDepth) {
      tryPushWarning('MAX_DEPTH', path, limits.maxDepth, depth, limits, warnings);
    return;
  }

  // Nodes limit
  countNode();

  if (typeof obj === 'string') {
    // String length limit
    if (obj.length > limits.maxStringLength) {
      tryPushWarning('MAX_STRING_LENGTH', path, limits.maxStringLength, obj.length, limits, warnings);
    }
    for (const pattern of JS_PATTERNS) {
      if (pattern.regex.test(obj)) {
        if (locations.length < limits.maxLocations) {
          locations.push(path || '(root)');
          features.push(pattern.name);
          onSeverity(pattern.severity);
        }
        break;
      }
    }
    return;
  }

  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      scanObject(obj[i], `${path}[${i}]`, locations, features, onSeverity, depth + 1, limits, countNode, warnings);
    }
    return;
  }

  if (obj !== null && typeof obj === 'object') {
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (key === 'originalIndex' || key === 'finalCategory' || key === 'cleanedName' ||
          key === 'originalName' || key === 'originalUrl' || key === 'enabled' ||
          key === 'respondTime' || key === 'lastUpdateTime' || key === 'weight' ||
          key === 'bookSourceType' || key === 'concurrentRate') continue;
      scanObject(value, path ? `${path}.${key}` : key, locations, features, onSeverity, depth + 1, limits, countNode, warnings);
    }
  }
}

export { DEFAULT_JS_ASSESSMENT };
