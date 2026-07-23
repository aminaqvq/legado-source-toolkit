import type { OutputScope } from '../core/validation-retention.js';
import type { ProcessOptions } from '../types/analysis.js';
import type { ExportProfileInput } from '../core/snapshot-reexport.js';
import type { GroupMode } from '../types/book-source.js';

export const SIMPLE_PROCESS_OPTIONS_SCHEMA_VERSION = 1 as const;
export const SAFE_PROCESS_CONCURRENCY = {
  stable: 8,
  auto: 16,
  fast: 32,
} as const;

export function toSafeResultName(value: string): string {
  const normalized = value
    .replace(/\.json$/i, '')
    .replace(/[^\w\-\u4e00-\u9fff]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return normalized || '书源-整理结果';
}

export type SimpleDedupeMode = 'keep-all' | 'same-url-best' | 'comprehensive-best';
export type SimpleGroupingMode = 'preserve' | 'auto';
export type SimpleValidationMode = 'reuse-snapshot' | 'revalidate';
export type SimpleConcurrency = 'auto' | 'stable' | 'fast';

export interface SimpleProcessOptions {
  schemaVersion: typeof SIMPLE_PROCESS_OPTIONS_SCHEMA_VERSION;
  outputScope: OutputScope;
  dedupeMode: SimpleDedupeMode;
  nameMode: 'cautious' | 'standard' | 'pure';
  groupingMode: SimpleGroupingMode;
  resultName: string;
  advanced: {
    validationMode: SimpleValidationMode;
    concurrency: SimpleConcurrency;
    appendQualityStars: boolean;
  };
}

export interface InternalCapabilityMap {
  sameUrlBest: boolean;
  comprehensiveBest: boolean;
  reuseSnapshot: boolean;
}

export const DEFAULT_INTERNAL_CAPABILITIES: InternalCapabilityMap = {
  // `url` uses normalize-url.ts getUrlKey(), then keeps the highest-scoring member.
  sameUrlBest: true,
  // 首次处理会先保存完整快照，再由 snapshot-v2 用同一模式离线生成初始结果。
  comprehensiveBest: true,
  // Phase 1 can export snapshots, but /process cannot yet hydrate one as a new run.
  reuseSnapshot: false,
};

export interface ProcessOptionContext {
  snapshotAvailable: boolean;
  capabilities?: InternalCapabilityMap;
}

export type InternalProcessOptions = Pick<ProcessOptions,
  'outputScope' | 'dedupeLevel' | 'groupMode' | 'nameMode' | 'online' | 'concurrency' |
  'appendQualityStars' | 'writeNormalizedUrl' | 'strict' | 'includeUnknown' |
  'includeComplex' | 'includeUnavailable' | 'allowRiskyDedupe' | 'keepDuplicateVariants'>;

export interface ProcessOptionMappingResult {
  options: InternalProcessOptions;
  warnings: string[];
  unsupportedSelections: string[];
}

/** Separates validation runtime controls from the snapshot-v2 export profile. */
export interface SplitProcessOptionsResult {
  validationOptions: Pick<ProcessOptions, 'online' | 'concurrency' | 'outputScope' | 'appendQualityStars' | 'writeNormalizedUrl' | 'strict' | 'includeUnknown' | 'includeComplex' | 'includeUnavailable' | 'allowRiskyDedupe' | 'keepDuplicateVariants'>;
  exportProfile: ExportProfileInput;
}

export interface LegacyOptionMigrationResult {
  options: SimpleProcessOptions;
  warnings: string[];
}

export function createDefaultSimpleProcessOptions(resultName: string, snapshotAvailable = false): SimpleProcessOptions {
  return {
    schemaVersion: SIMPLE_PROCESS_OPTIONS_SCHEMA_VERSION,
    outputScope: 'recommended',
    dedupeMode: 'keep-all',
    nameMode: 'standard',
    groupingMode: 'preserve',
    resultName: toSafeResultName(resultName),
    advanced: {
      // Do not expose a selection that cannot be executed by /process yet.
      validationMode: snapshotAvailable && DEFAULT_INTERNAL_CAPABILITIES.reuseSnapshot ? 'reuse-snapshot' : 'revalidate',
      concurrency: 'auto',
      appendQualityStars: false,
    },
  };
}

export function toInternalProcessOptions(simple: SimpleProcessOptions, context: ProcessOptionContext): ProcessOptionMappingResult {
  const capabilities = context.capabilities ?? DEFAULT_INTERNAL_CAPABILITIES;
  const warnings: string[] = [];
  const unsupportedSelections: string[] = [];
  const dedupeLevel = mapDedupeMode(simple.dedupeMode, capabilities, warnings, unsupportedSelections);
  const groupMode = mapGroupingMode(simple.groupingMode);

  if (simple.advanced.validationMode === 'reuse-snapshot') {
    if (!context.snapshotAvailable || !capabilities.reuseSnapshot) {
      unsupportedSelections.push('使用已有校验结果');
      warnings.push('当前处理流程尚不能直接复用已有校验结果，请选择重新联网校验。');
    }
  }

  return {
    options: {
      outputScope: simple.outputScope,
      dedupeLevel,
      groupMode,
      nameMode: simple.nameMode,
      online: true,
      concurrency: SAFE_PROCESS_CONCURRENCY[simple.advanced.concurrency],
      appendQualityStars: simple.advanced.appendQualityStars,
      // Safety invariants for every new simple-panel task.
      writeNormalizedUrl: false,
      strict: true,
      includeUnknown: false,
      includeComplex: false,
      includeUnavailable: false,
      allowRiskyDedupe: false,
      keepDuplicateVariants: simple.dedupeMode === 'keep-all',
    },
    warnings,
    unsupportedSelections,
  };
}

export function splitProcessOptions(simple: SimpleProcessOptions): SplitProcessOptionsResult {
  return {
    validationOptions: {
      online: true,
      concurrency: SAFE_PROCESS_CONCURRENCY[simple.advanced.concurrency],
      outputScope: simple.outputScope,
      appendQualityStars: simple.advanced.appendQualityStars,
      writeNormalizedUrl: false,
      strict: true,
      includeUnknown: false,
      includeComplex: false,
      includeUnavailable: false,
      allowRiskyDedupe: false,
      // Dedupe is an export concern; validation cannot discard variants.
      keepDuplicateVariants: true,
    },
    exportProfile: {
      profileName: '首次结果',
      resultName: toSafeResultName(simple.resultName),
      outputScope: simple.outputScope,
      dedupeMode: simple.dedupeMode,
      nameMode: simple.nameMode,
      groupingMode: simple.groupingMode,
      appendQualityStars: simple.advanced.appendQualityStars,
    },
  };
}

export function createProcessSummary(options: SimpleProcessOptions): string {
  const scope = {
    'verified-only': '仅保留确认可用的书源',
    recommended: '保留确认可用和复杂待确认的书源',
    maximum: '最大程度保留未被明确判定为无效的书源',
  }[options.outputScope];
  const dedupe = {
    'keep-all': '不自动删除重复项',
    'same-url-best': '对相同地址的重复项保留评分最佳者',
    'comprehensive-best': '全面识别重复项后保留评分最佳者',
  }[options.dedupeMode];
  const name = { cautious: '使用审慎名称清洗', standard: '使用标准名称清洗', pure: '使用纯净名称' }[options.nameMode];
  const grouping = options.groupingMode === 'preserve' ? '保留原分组' : '自动整理分组';
  return `将${scope}，${dedupe}，${name}，并${grouping}。`;
}

export function migrateLegacyProcessOptions(legacy: unknown, fallbackResultName: string): LegacyOptionMigrationResult {
  const defaults = createDefaultSimpleProcessOptions(fallbackResultName);
  if (isSimpleProcessOptions(legacy)) return { options: legacy, warnings: [] };
  if (!isRecord(legacy)) {
    return { options: defaults, warnings: ['旧配置无法识别，已使用安全默认设置。'] };
  }

  const warnings: string[] = [];
  const outputScope = readOutputScope(legacy, warnings) ?? defaults.outputScope;
  const dedupeMode = readDedupeMode(legacy, warnings) ?? defaults.dedupeMode;
  const nameMode = isNameMode(legacy.nameMode) ? legacy.nameMode : defaults.nameMode;
  const groupingMode = readGroupingMode(legacy, warnings) ?? defaults.groupingMode;
  const concurrency = readConcurrency(legacy.concurrency);
  const appendQualityStars = typeof legacy.appendQualityStars === 'boolean'
    ? legacy.appendQualityStars
    : defaults.advanced.appendQualityStars;

  if (typeof legacy.outDir === 'string' && legacy.outDir.trim() && legacy.resultName === undefined) warnings.push('已迁移旧的结果名称。');
  if (legacy.writeNormalizedUrl === true) warnings.push('旧版本的地址直接写回已停用。请先验证候选地址，再启用安全地址优化。');
  if (legacy.strict === false) warnings.push('新处理任务会始终执行结果完整性检查。');
  if (!isNameMode(legacy.nameMode) && legacy.nameMode !== undefined) warnings.push('旧名称整理方式无法准确迁移，已使用标准方式。');

  return {
    options: {
      schemaVersion: SIMPLE_PROCESS_OPTIONS_SCHEMA_VERSION,
      outputScope,
      dedupeMode,
      nameMode,
      groupingMode,
      resultName: toSafeResultName(
        typeof legacy.resultName === 'string' && legacy.resultName.trim()
          ? legacy.resultName
          : typeof legacy.outDir === 'string' && legacy.outDir.trim()
            ? legacy.outDir
            : fallbackResultName,
      ),
      advanced: { validationMode: 'revalidate', concurrency, appendQualityStars },
    },
    warnings,
  };
}

function mapDedupeMode(mode: SimpleDedupeMode, capabilities: InternalCapabilityMap, warnings: string[], unsupported: string[]): InternalProcessOptions['dedupeLevel'] {
  if (mode === 'same-url-best') {
    if (capabilities.sameUrlBest) return 'url';
    unsupported.push('相同地址保留最佳');
    warnings.push('相同地址保留最佳将在后续去重阶段开放。');
  }
  if (mode === 'comprehensive-best') {
    if (capabilities.comprehensiveBest) return 'conservative';
    unsupported.push('全面去重保留最佳');
    warnings.push('全面去重保留最佳将在后续去重阶段开放。');
  }
  return 'none';
}

function mapGroupingMode(mode: SimpleGroupingMode): GroupMode {
  return mode === 'auto' ? 'category-first' : 'preserve';
}

function readOutputScope(legacy: Record<string, unknown>, warnings: string[]): OutputScope | undefined {
  if (isOutputScope(legacy.outputScope)) return legacy.outputScope;
  if (legacy.outputScope !== undefined) warnings.push('旧保留范围无法准确迁移，已使用推荐保留。');
  if (legacy.includeUnknown === true) return 'maximum';
  if (legacy.includeComplex === true) return 'recommended';
  if (legacy.includeUnknown === false || legacy.includeComplex === false || legacy.includeUnavailable !== undefined) return 'verified-only';
  return undefined;
}

function readDedupeMode(legacy: Record<string, unknown>, warnings: string[]): SimpleDedupeMode | undefined {
  if (legacy.dedupeMode === 'keep-all' || legacy.dedupeMode === 'same-url-best' || legacy.dedupeMode === 'comprehensive-best') return legacy.dedupeMode;
  if (legacy.dedupe === 'none' || legacy.dedupe === 'report-only') return 'keep-all';
  if (legacy.dedupe === 'url') return 'same-url-best';
  // These legacy modes use broader/non-equivalent evidence, so a safe migration
  // must not silently start a new automatic-removal policy.
  if (legacy.dedupe !== undefined) warnings.push('旧去重方式无法安全映射，已改为保留全部。');
  return undefined;
}

function readGroupingMode(legacy: Record<string, unknown>, warnings: string[]): SimpleGroupingMode | undefined {
  if (legacy.groupingMode === 'preserve' || legacy.groupingMode === 'auto') return legacy.groupingMode;
  if (legacy.groupMode === 'preserve' || legacy.groupMode === 'report-only') return 'preserve';
  if (legacy.groupMode === 'category-first') return 'auto';
  if (legacy.groupMode !== undefined) warnings.push('旧分组方式无法准确迁移，已改为保留原分组。');
  return undefined;
}

function readConcurrency(value: unknown): SimpleConcurrency {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'auto';
  if (value <= SAFE_PROCESS_CONCURRENCY.stable) return 'stable';
  if (value >= SAFE_PROCESS_CONCURRENCY.fast) return 'fast';
  return 'auto';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSimpleProcessOptions(value: unknown): value is SimpleProcessOptions {
  if (!isRecord(value) || value.schemaVersion !== SIMPLE_PROCESS_OPTIONS_SCHEMA_VERSION || !isRecord(value.advanced)) return false;
  return isOutputScope(value.outputScope)
    && (value.dedupeMode === 'keep-all' || value.dedupeMode === 'same-url-best' || value.dedupeMode === 'comprehensive-best')
    && isNameMode(value.nameMode)
    && (value.groupingMode === 'preserve' || value.groupingMode === 'auto')
    && typeof value.resultName === 'string'
    && (value.advanced.validationMode === 'reuse-snapshot' || value.advanced.validationMode === 'revalidate')
    && (value.advanced.concurrency === 'auto' || value.advanced.concurrency === 'stable' || value.advanced.concurrency === 'fast')
    && typeof value.advanced.appendQualityStars === 'boolean';
}

function isOutputScope(value: unknown): value is OutputScope {
  return value === 'verified-only' || value === 'recommended' || value === 'maximum';
}

function isNameMode(value: unknown): value is 'cautious' | 'standard' | 'pure' {
  return value === 'cautious' || value === 'standard' || value === 'pure';
}
