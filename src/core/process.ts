import type { BookSource, AvailabilityStatus } from '../types/book-source.js';
import type { ProcessOptions, ProcessReport, ProcessSummary, SourceAnalysis, ZoneStats } from '../types/analysis.js';
import { readBookSources, readBookSourcesFromMixed } from './parse.js';
import { cleanBookSourceName } from './clean-name.js';
import { cleanSourceName } from './name-cleaning/index.js';
import type { NameCleaningMode } from './name-cleaning/types.js';
import { normalizeUrl } from './normalize-url.js';
import { classifySource } from './classify.js';
import { validateStructure } from './validate-structure.js';
import { checkConnectivityCached as checkConnectivity, resetConnectivityCache } from './validate-online.js';
import { checkSearchUrl } from './validate-search.js';
import { calculateScore } from './score.js';
import { dedupeSources } from './dedupe.js';
import { groupFingerprint, sourceFingerprint } from './source-fingerprint.js';
import { splitByCategory } from './split.js';
import { writeJsonFile, ensureOutputDir, writeTextFile } from '../utils/fs.js';
import { generateSourcesCsv, generateDuplicatesCsv } from '../utils/csv.js';
import { renderHtmlReport, renderLegadoPreFlight } from '../utils/html-report.js';
import {
  validateOutputConsistency, buildGroupMismatchReport, buildCleanedGroupDiffReport,
  findDirtyNames, generateDirtyNamesCsv, generateGroupMismatchesCsv, generateDiffCsv,
  generateDuplicateRiskCsv, generateStructuralInvalidCsv, generateUnavailableCsv,
} from './consistency.js';
import { heading, info, success, warn, progress, keyValue } from '../utils/logger.js';
import { runBatchValidation, mapStagesToBatchResult, summarizeBatchValidation } from './batch-validate.js';
import { validateLegadoCompatibility, autoFixLegadoIssues, stripMetaFields } from './legado-compat.js';
import { scanSourceForJs } from './js-scan.js';
import { buildIndependentAssessment } from './assessment.js';
import { analyzeIdentityCollisions } from './identity-collision.js';
import { finalizeAssessmentWithIdentity, indexCollisionMembers } from './assessment.js';
import { buildAssessmentSummary } from './assessment-summary.js';
import type { SourceAssessment, IdentityCollisionGroup } from '../types/disposition.js';
import { buildValidationAssessment, buildValidationSnapshot, createExportPreview, resolveOutputScope, shouldIncludeByScope, writeValidationSnapshot } from './validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from './snapshot-reexport.js';
import pLimit from 'p-limit';
import path from 'node:path';
import fs from 'node:fs';

/**
 * Main processing pipeline.
 */
export async function processSources(options: ProcessOptions): Promise<ProcessReport> {
  const log = (msg: string) => { options.onLog?.(msg); };
  const setPhase = (phase: string) => { options.onPhaseChange?.(phase); };
  const throwIfCancelled = () => { if (options.shouldCancel?.()) throw new Error('JOB_CANCELLED'); };

  // v1.6 batch validation summary accumulator
  let batchValidationSummary: import('../types/analysis.js').BatchValidationSummary | undefined;

  heading('Legado Source Toolkit — Processing');
  log('▶ 开始处理');

  // ═══ Step 1: Read and parse (support cross-file merge) ═══
  setPhase('读取输入文件');
  info('Reading input file(s)...');
  log('正在读取输入文件...');

  const allPaths = options.inputPaths?.length
    ? [options.inputPath, ...options.inputPaths]
    : [options.inputPath];

  // Auto-detect URL vs local file. Handles both local files and remote URLs.
  const { sources, analyses } = await readBookSourcesFromMixed(allPaths);

  info(`Found ${sources.length} book source(s) across ${allPaths.length} input(s)`);
  log(`✓ 找到 ${sources.length} 个书源 (共 ${allPaths.length} 个来源)`);
  options.onSourceTotal?.(sources.length);

  if (sources.length === 0) {
    warn('Input file contains no sources. Exiting.');
    return createEmptyReport();
  }

  // ═══ Step 1a: Scan all sources for JavaScript (static, no network) ═══
  throwIfCancelled();
  for (let i = 0; i < analyses.length; i++) {
    analyses[i].sourceFingerprint = sourceFingerprint(sources[i]);
    analyses[i].js = scanSourceForJs(sources[i]);
  }

  // ═══ Step 1b: Apply input filters (keepDisabled/onlyEnabled only — URL-based filter after normalization) ═══
  let filterCount = 0;
  for (let i = 0; i < analyses.length; i++) {
    if (options.onlyEnabled && sources[i].enabled !== true) {
      analyses[i].kept = false;
      analyses[i].removedReason = 'Filtered: --only-enabled (source not enabled)';
      analyses[i].transformations?.push(filterEvent(i, 'filter.only-enabled', '仅保留启用书源', false));
      filterCount++;
    }
    if (!options.keepDisabled && sources[i].enabled === false) {
      analyses[i].kept = false;
      analyses[i].removedReason = 'Filtered: disabled source excluded';
      analyses[i].transformations?.push(filterEvent(i, 'filter.disabled', '已排除 disabled 书源', false));
      filterCount++;
    }
  }
  if (filterCount > 0) { info(`Filtered ${filterCount} source(s) via input options`); log(`✓ 过滤 ${filterCount} 个源（来源选项）`); }

  // ═══ Step 1c: Dead source filter (name/group keywords) ═══
  if (options.filterDead) {
    const { DEAD_SOURCE_KEYWORDS, DEAD_GROUP_PATTERNS } = await import('../constants/keywords.js');
    let deadFilterCount = 0;
    for (let i = 0; i < analyses.length; i++) {
      if (!analyses[i].kept) continue;
      const name = (sources[i].bookSourceName ?? '').toLowerCase();
      const group = (sources[i].bookSourceGroup ?? '').toLowerCase();
      const nameDead = DEAD_SOURCE_KEYWORDS.some((kw) => name.includes(kw));
      const groupDead = DEAD_GROUP_PATTERNS.some((re) => re.test(group));
      if (nameDead || groupDead) {
        analyses[i].kept = false;
        analyses[i].removedReason = `Filtered: dead source keyword match (${nameDead ? 'name' : ''}${nameDead && groupDead ? '+' : ''}${groupDead ? 'group' : ''})`;
        analyses[i].transformations?.push(filterEvent(i, 'filter.dead-keyword', '名称或分组命中死源关键词', false));
        deadFilterCount++;
      }
    }
    if (deadFilterCount > 0) {
      info(`Filtered ${deadFilterCount} dead source(s) via name/group keywords`);
      log(`✓ 过滤 ${deadFilterCount} 个死源（名称/分组关键词）`);
    }
  }

  // ═══ Step 2: Clean names ═══
  setPhase('名称清洗');
  heading('Phase 1/6: Name cleaning');
  for (let i = 0; i < analyses.length; i++) {
    const name = sources[i].bookSourceName ?? '';
    if (isNameCleaningMode(options.nameMode)) {
      const result = cleanSourceName(name, { mode: options.nameMode, sourceIndex: i });
      const savedDecision = options.nameDecisions?.find((item) => item.sourceIndex === i);
      const decision = savedDecision?.sourceFingerprint === analyses[i].sourceFingerprint ? savedDecision : undefined;
      const selectedName = decision?.selectedName || result.selectedName;
      analyses[i].nameCleaning = decision
        ? { ...result, selectedName, selectedMode: decision.selectedMode, manuallyConfirmed: true }
        : result;
      analyses[i].baseCleanName = selectedName;
      analyses[i].dedupeKeyName = selectedName;
      analyses[i].displayName = selectedName;
      analyses[i].cleanedName = selectedName;
      analyses[i].cleanNameSteps = result.events.map((event) => ({ reason: event.ruleId, from: event.before, to: event.after }));
      analyses[i].transformations?.push(...result.events.map((event) => ({ ...event, stage: 'name-clean' as const, field: 'bookSourceName' })));
      if (decision) analyses[i].transformations?.push({ id: `${i}-manual-name`, sourceIndex: i, stage: 'manual-decision', ruleId: 'name.manual-decision', category: 'manual', field: 'baseCleanName', before: result.selectedName, after: selectedName, reason: decision.reason, reversible: true });
      analyses[i].warnings.push(...result.warnings);
    } else {
      const result = cleanBookSourceName(name, { mode: options.nameMode, keepLatinWhenNeeded: options.keepLatinWhenNeeded, fallbackUrl: sources[i].bookSourceUrl ?? undefined, sourceIndex: i });
      analyses[i].baseCleanName = result.cleaned;
      analyses[i].dedupeKeyName = result.cleaned;
      analyses[i].displayName = result.cleaned;
      analyses[i].cleanedName = result.cleaned;
      analyses[i].cleanNameSteps = result.steps;
      analyses[i].warnings.push(...result.warnings);
    }
  }
  const nameBuckets = new Map<string, number[]>();
  for (const analysis of analyses) {
    const name = analysis.baseCleanName?.trim();
    if (!name) continue;
    const members = nameBuckets.get(name) ?? [];
    members.push(analysis.index);
    nameBuckets.set(name, members);
  }
  for (const members of nameBuckets.values()) {
    if (members.length < 2) continue;
    for (const index of members) {
      const analysis = analyses[index];
      if (!analysis.warnings.includes('NORMALIZED_NAME_COLLISION')) analysis.warnings.push('NORMALIZED_NAME_COLLISION');
      if (analysis.nameCleaning && !analysis.nameCleaning.warnings.includes('NORMALIZED_NAME_COLLISION')) {
        analysis.nameCleaning.warnings.push('NORMALIZED_NAME_COLLISION');
        analysis.nameCleaning.needsReview = true;
      }
    }
  }
  success(`Names cleaned (mode: ${options.nameMode})`);
  log(`✓ 名称清洗完成 (模式: ${options.nameMode})`);

  // ═══ Step 3: Normalize URLs ═══
  setPhase('URL 规范化');
  heading('Phase 2/6: URL normalization');
  for (let i = 0; i < analyses.length; i++) {
    const norm = normalizeUrl(sources[i].bookSourceUrl);
    analyses[i].normalizedUrl = norm.url;
    analyses[i].normalizedHost = norm.normalizedHost;
    analyses[i].urlStatus = norm.urlStatus;
    analyses[i].urlWarnings = norm.urlWarnings;
  }
  success('URLs normalized');
  log('✓ URL 规范化完成');
  if (!options.includeNonHttp) {
    let nhCount = 0;
    for (let i = 0; i < analyses.length; i++) {
      if (analyses[i].urlStatus !== 'VALID_HTTP') {
        analyses[i].kept = false;
        analyses[i].removedReason = 'Filtered: non-HTTP source excluded';
        analyses[i].transformations?.push(filterEvent(i, 'filter.non-http', '已排除非 HTTP 书源', false));
        nhCount++;
      }
    }
    if (nhCount > 0) info(`Filtered ${nhCount} non-HTTP source(s)`);
  }
  // Capture filter eligibility once; later disposition and manual decisions may not restore it.
  for (const analysis of analyses) analysis.preFilterKept = analysis.kept;

  // ═══ Step 4: Classify ═══
  setPhase('分类');
  heading('Phase 3/6: Classification');
  for (let i = 0; i < analyses.length; i++) {
    const cls = classifySource(sources[i], analyses[i]);
    analyses[i].inferredGroup = cls.category;
    analyses[i].classificationConfidence = cls.confidence;
    analyses[i].classificationTags = cls.tags;
    analyses[i].classificationSignals = cls.signals;
  }
  success('Sources classified');
  log('✓ 分类完成');

  // ═══ Step 5: Validate structure (category-aware) ═══
  setPhase('结构校验');
  heading('Phase 4/6: Structure validation');
  for (let i = 0; i < analyses.length; i++) {
    const struct = validateStructure(sources[i], analyses[i].inferredGroup);
    analyses[i].validationStatus = struct.status;
    analyses[i].validationReason = struct.reasons;

    if (struct.status === 'STRUCTURE_INVALID') {
      analyses[i].availability = 'invalid';
    } else if (struct.status === 'STRUCTURE_WARN' && analyses[i].availability === 'unknown') {
      analyses[i].availability = 'probably_usable';
    }
  }
  const invalidCount = analyses.filter((a) => a.validationStatus === 'STRUCTURE_INVALID').length;
  const warnCount = analyses.filter((a) => a.validationStatus === 'STRUCTURE_WARN').length;
  success(`Structure validated: ${analyses.length - invalidCount - warnCount} OK, ${warnCount} warnings, ${invalidCount} invalid`);
  log(`✓ 结构校验完成: ${analyses.length - invalidCount - warnCount} OK, ${warnCount} 警告, ${invalidCount} 无效`);

  // ═══ Step 6: Online validation (if enabled) ═══
  throwIfCancelled();
  if (options.online) {
    resetConnectivityCache();
    setPhase('在线验证');
    heading('Phase 5/6: Online validation');
    const limit = pLimit(options.concurrency);

    // 6a: Connectivity check
    info('Checking connectivity...');
    let connDone = 0;
    const connectivityTasks = analyses.map((analysis, i) =>
      limit(async () => {
        throwIfCancelled();
        try {
          const result = await checkConnectivity(sources[i], {
            timeout: options.timeout,
            retry: options.retry,
          });
          analysis.connectivityStatus = result.status;
          analysis.connectivityDetail = result.detail;
          if (typeof result.responseTimeMs === 'number') {
            analysis.measuredRespondTime = result.responseTimeMs;
          }
          if (result.headerStatus) analysis.headerStatus = result.headerStatus;
        } catch (e: unknown) {
          if (options.shouldCancel?.()) throw e;
          const msg = e instanceof Error ? e.message : String(e);
          analysis.connectivityStatus = 'CONNECT_ERROR';
          analysis.connectivityDetail = `Error: ${msg}`;
        }
        throwIfCancelled();
        connDone++;
        options.onProgress?.('connectivity', connDone, analyses.length);
        progress(connDone, analyses.length, 'Connectivity');
      }),
    );
    try {
      await Promise.all(connectivityTasks);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`⚠ 连通性检查部分失败: ${msg}`);
      warn(`Connectivity check partial failure: ${msg}`);
    }
    throwIfCancelled();
    success('Connectivity checks complete');
    log('✓ 连通性检查完成');

    // 6b: Search validation
    info('Checking search...');
    let searchDone = 0;
    const searchTasks = analyses.map((analysis, i) =>
      limit(async () => {
        throwIfCancelled();
        try {
          const result = await checkSearchUrl(sources[i], analysis.inferredGroup, {
            timeout: options.timeout,
          });
          analysis.searchStatus = result.status;
          analysis.searchDetail = result.detail;
        } catch (e: unknown) {
          if (options.shouldCancel?.()) throw e;
          const msg = e instanceof Error ? e.message : String(e);
          analysis.searchStatus = 'SEARCH_FAILED';
          analysis.searchDetail = `Error: ${msg}`;
        }
        throwIfCancelled();
        searchDone++;
        options.onProgress?.('search', searchDone, analyses.length);
        progress(searchDone, analyses.length, 'Search');
      }),
    );
    try {
      await Promise.all(searchTasks);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`⚠ 搜索验证部分失败: ${msg}`);
      warn(`Search validation partial failure: ${msg}`);
    }
    throwIfCancelled();
    success('Search checks complete');
    log('✓ 搜索验证完成');
  } else {
    info('Online validation skipped (use --online to enable)');
    log('⊘ 在线验证跳过 (未启用)');
  }

  // ═══ Compute login-related status ═══
  for (let i = 0; i < analyses.length; i++) {
    const src = sources[i];
    if (src.loginUrl || src.loginUi || src.loginCheckJs) {
      analyses[i].loginRelated = true;
      if (/cookie|token|session/i.test(src.loginCheckJs || '')) {
        analyses[i].loginStatus = 'needsLogin';
      } else {
        analyses[i].loginStatus = 'loginRelated';
      }
    }
  }

  // ═══ Compute availability ═══
  for (let i = 0; i < analyses.length; i++) {
    analyses[i].availability = computeAvailability(sources[i], analyses[i]);
  }

  // ═══ Step 7: Score ═══
  setPhase('评分');
  heading('Phase 6/6: Scoring & Deduplication');
  for (let i = 0; i < analyses.length; i++) {
    const result = calculateScore(sources[i], analyses[i]);
    analyses[i].score = result.score;
    analyses[i].scoreBreakdown = result.breakdown;
  }
  success('Scores calculated');
  log('✓ 评分计算完成');

  // ═══ Insert assessment Pass 1 + Pass 2: Build independent assessment + identity collision ═══
  setPhase('评估与身份分析');
  log('正在建立独立评估与身份碰撞检测...');

  // Pass 1: Build independent assessment for every source
  const assessments: SourceAssessment[] = [];
  for (let i = 0; i < analyses.length; i++) {
    assessments.push(buildIndependentAssessment(sources[i], analyses[i]));
  }

  // Pass 2: Analyze identity collisions (before dedupe — must not lose members)
  const collisionResult = analyzeIdentityCollisions(sources, analyses);
  const collisionMap = indexCollisionMembers(collisionResult.groups);

  // Map collision info into assessments
  for (const assessment of assessments) {
    const info = collisionMap.get(assessment.index);
    if (info) {
      assessment.dimensions.identity.collisionGroupId = info.groupId;
      assessment.dimensions.identity.collisionType = info.collisionType;
      assessment.dimensions.identity.unresolved = info.unresolved;
    }
  }

  info(`Assessment: ${assessments.length} sources, ${collisionResult.groups.length} collision group(s)`);
  log(`✓ 评估完成: ${assessments.length} 个源, ${collisionResult.groups.length} 个碰撞组`);

  // Snapshot-v2 Web runs never call the legacy dedupe engine. Duplicate decisions
  // are applied only after the immutable snapshot exists, by dedupe-v2.
  const snapshotPipeline = options.initialExportProfile !== undefined;
  setPhase('去重');
  const preDedupeKept = analyses.map((analysis) => analysis.kept);
  const dedupeResult = snapshotPipeline
    ? { kept: preDedupeKept, groups: [] }
    : dedupeSources(sources, analyses, { level: options.dedupeLevel, allowRiskyDedupe: options.allowRiskyDedupe });
  for (const group of dedupeResult.groups) {
    const members = [group.keptIndex, ...group.removedIndices];
    group.groupFingerprint = groupFingerprint(members.map((index) => analyses[index].sourceFingerprint ?? String(index)));
  }
  for (let i = 0; i < analyses.length; i++) {
    const before = preDedupeKept[i];
    analyses[i].kept = before && dedupeResult.kept[i];
    if (before && !analyses[i].kept) {
      analyses[i].transformations?.push({ id: `${i}-dedupe`, sourceIndex: i, stage: 'dedupe', ruleId: 'dedupe.auto-remove', category: 'dedupe', field: 'kept', before: true, after: false, reason: '自动去重建议移除此重复成员', reversible: true });
    }
  }
  const autoRemovedCount = analyses.filter((a) => !a.kept).length;
  success(`Deduplication complete: ${autoRemovedCount} removed${snapshotPipeline ? ' (snapshot-v2 export pending)' : ` (level: ${options.dedupeLevel})`}`);
  log(`✓ 去重完成: 移除 ${autoRemovedCount} 个${snapshotPipeline ? '（快照导出待执行）' : ` (级别: ${options.dedupeLevel})`}`);

  // ═══ Step 9: Apply group mode ═══
  log('应用分组模式...');
  for (let i = 0; i < analyses.length; i++) {
    const orig = sources[i].bookSourceGroup || '';
    const inferred = analyses[i].inferredGroup;

    switch (options.groupMode) {
      case 'overwrite':
        analyses[i].finalGroup = inferred;
        analyses[i].groupChangeReason = 'overwrite';
        break;
      case 'append':
        if (orig && !orig.includes(inferred)) {
          analyses[i].finalGroup = `${orig}, ${inferred}`;
        } else if (!orig) {
          analyses[i].finalGroup = inferred;
        } else {
          analyses[i].finalGroup = orig;
        }
        analyses[i].groupChangeReason = 'append';
        break;
      case 'preserve':
        analyses[i].finalGroup = orig;
        analyses[i].groupChangeReason = 'preserved-original';
        break;
      case 'category-first': {
        const tags = orig.split(',').map((s) => s.trim()).filter(Boolean);
        const nonCatTags = tags.filter((t) => t !== inferred && t !== '小说' && t !== '漫画' && t !== '有声' && t !== '影视' && t !== '下载');
        if (nonCatTags.length > 0) {
          analyses[i].finalGroup = [inferred, ...nonCatTags].join(', ');
        } else {
          analyses[i].finalGroup = inferred;
        }
        analyses[i].groupChangeReason = 'category-first';
        break;
      }
      case 'report-only':
        // Keep original group unchanged; only record suggested classification in report
        analyses[i].finalGroup = orig;
        analyses[i].groupChangeReason = 'report-only (suggested: ' + inferred + ')';
        break;
      default:
        analyses[i].finalGroup = inferred;
        analyses[i].groupChangeReason = 'overwrite';
    }
  }

  // ═══ Step 7b (moved): Batch deep validation (v1.6) — only for target sources ═══
  if (options.validateMode) {
    // Target validation facts must not depend on legacy duplicate removal.
    const batchTargets = analyses.filter((a) =>
      (snapshotPipeline ? a.preFilterKept !== false : a.kept) &&
      a.urlStatus === 'VALID_HTTP' &&
      a.validationStatus !== 'STRUCTURE_INVALID',
    );

    if (batchTargets.length > 0) {
      setPhase('批量深度校验');
      heading('Phase 6b/6: Batch deep validation');
      const batchLimit = pLimit(options.batchConcurrency ?? 8);
      const batchMode = options.validateMode;
      info(`Starting batch validation on ${batchTargets.length} target source(s) (mode: ${batchMode}, concurrency: ${options.batchConcurrency ?? 8})...`);
      log(`▶ 开始批量深度校验: ${batchTargets.length} 个目标源 (模式: ${batchMode})`);

      let batchDone = 0;
      const totalTargets = batchTargets.length;
      const batchResults: import('./batch-validate.js').BatchSourceValidationResult[] = [];

      const batchTasks = batchTargets.map((analysis) =>
        batchLimit(async () => {
          throwIfCancelled();
          const src = sources[analysis.index];
          const startTime = Date.now();

          // Run the appropriate validation
          const { stageResults } = await runBatchValidation(src, batchMode, {
            timeout: options.timeout,
          });

          const durationMs = Date.now() - startTime;
          throwIfCancelled();

          // Populate analysis fields
          analysis.batchValidationMode = batchMode;
          analysis.batchDurationMs = durationMs;

          const result = mapStagesToBatchResult(
            src, batchMode, analysis, stageResults, durationMs,
          );
          analysis.batchValidationStatus = result.status;
          analysis.batchFailureReasons = result.failureReasons;
          analysis.batchWarnings = result.warnings;
          analysis.batchSuggestions = result.suggestions;
          analysis.firstFailureStage = result.firstFailureStage;

          batchResults.push(result);
          batchDone++;
          options.onProgress?.('batch', batchDone, totalTargets);
          progress(batchDone, totalTargets, 'Batch validate');
        }),
      );
      await Promise.all(batchTasks);
      throwIfCancelled();
      success(`Batch deep validation complete: ${batchDone} target source(s)`);
      log(`✓ 批量深度校验完成: ${batchDone}/${totalTargets} 个目标源`);

      // Compute summary
      batchValidationSummary = summarizeBatchValidation(batchResults);
    } else {
      info('Batch validation skipped: no target sources (all filtered/invalid/non-HTTP)');
      log('⊘ 批量深度校验跳过: 无有效的目标源');
    }
  }

  // ═══ Pass 3: Finalize assessment with identity collision info ═══
  throwIfCancelled();
  setPhase('最终决议');
  for (const assessment of assessments) {
    const info = collisionMap.get(assessment.index);
    finalizeAssessmentWithIdentity(assessment, info);
  }

  // Derive kept/removedReason from final disposition (single source of truth)
  for (let i = 0; i < analyses.length; i++) {
    const assessment = assessments[i];
    if (assessment) {
      const d = assessment.disposition;
      if (d === 'hard-invalid' || (!snapshotPipeline && d === 'duplicate-variant' && !options.keepDuplicateVariants)) {
        analyses[i].kept = false;
        analyses[i].removedReason = `Disposition: ${d} — ${assessment.dispositionReasons.join('; ')}`;
      }
    }
  }

  if (!snapshotPipeline) applyDedupeDecisions(analyses, assessments, dedupeResult.groups, options);

  // Derive scope membership only after all hard filters, dispositions, and manual dedupe decisions.
  // This does not mutate `kept`, so a temporary validation state cannot become a permanent removal.
  const outputScope = resolveOutputScope(options);
  options.outputScope = outputScope;
  for (let i = 0; i < analyses.length; i++) {
    const analysis = analyses[i];
    const sourceId = `${analysis.sourceFingerprint ?? 'source'}:${analysis.index}`;
    analysis.validationAssessment = buildValidationAssessment(sourceId, analysis);
    analysis.exportIncluded = analysis.kept && shouldIncludeByScope(analysis.validationAssessment.status, outputScope);
  }

  const removedCount = analyses.filter((analysis) => !analysis.kept).length;
  applyQualityStars(analyses, dedupeResult.groups, options);
  for (const analysis of analyses) {
    for (const event of analysis.transformations ?? []) event.sourceId = analysis.sourceFingerprint;
  }

  const keptAnalyses = analyses.filter((a) => a.exportIncluded);
  let finalSources: BookSource[] = keptAnalyses.map((a) => {
    const src = { ...sources[a.index] };
    src.bookSourceName = a.displayName || a.baseCleanName || a.cleanedName || src.bookSourceName;
    src.bookSourceGroup = a.finalGroup;
    if (options.writeNormalizedUrl && a.normalizedUrl && a.urlStatus === 'VALID_HTTP') {
      src.bookSourceUrl = a.normalizedUrl;
    }
    if (options.writeMeta) {
      (src as Record<string, unknown>)['originalIndex'] = a.index;
      (src as Record<string, unknown>)['originalName'] = a.originalName;
      (src as Record<string, unknown>)['originalUrl'] = a.originalUrl;
      (src as Record<string, unknown>)['cleanedName'] = a.cleanedName;
      (src as Record<string, unknown>)['baseCleanName'] = a.baseCleanName;
      (src as Record<string, unknown>)['displayName'] = a.displayName;
      (src as Record<string, unknown>)['finalCategory'] = a.inferredGroup;
    }
    return src;
  });

  // Build unified assessment summary
  const assessmentSummary = buildAssessmentSummary(assessments, collisionResult.groups);

  // ═══ Step 11b: Build summary ═══
  const validationSnapshot = buildValidationSnapshot(analyses.map((analysis) => ({
    originalIndex: analysis.index,
    sourceId: analysis.validationAssessment!.sourceId,
    originalSource: sources[analysis.index],
    assessment: analysis.validationAssessment!,
    hardFilterPassed: analysis.preFilterKept !== false,
    score: analysis.score,
    warnings: analysis.warnings,
    risks: analysis.risks,
    originalName: analysis.originalName,
    baseCleanName: analysis.baseCleanName,
    originalUrl: analysis.originalUrl,
  })));
  const summary = buildSummary(analyses, sources, dedupeResult.groups.length, removedCount, false, batchValidationSummary, 'exported');
  const exportPreview = createExportPreview(validationSnapshot, outputScope);

  // Merge assessment data into ProcessReport
  const mergedSummary = {
    ...summary,
    assessmentSummary,
    validationRetention: {
      outputScope,
      snapshotId: validationSnapshot.snapshotId,
      snapshotCreatedAt: validationSnapshot.createdAt,
      ...validationSnapshot.summary,
      exportCount: exportPreview.exportCount,
      scopeExcludedCount: exportPreview.scopeExcludedCount,
    },
  } as ProcessSummary & { assessmentSummary: typeof assessmentSummary };

  // A source becomes progress-complete only after all task-required validation,
  // disposition, and export-scope decisions are stable. This does not change its
  // ValidationStatus or whether it is ultimately exported.
  for (const analysis of analyses) options.onSourceComplete?.(`${analysis.sourceFingerprint ?? 'source'}:${analysis.index}`);

  const report: ProcessReport & { assessments?: SourceAssessment[]; collisionGroups?: IdentityCollisionGroup[]; assessmentSummary?: ReturnType<typeof buildAssessmentSummary> } = {
    summary: mergedSummary,
    sources: analyses,
    duplicates: dedupeResult.groups,
    assessments,
    collisionGroups: collisionResult.groups,
    assessmentSummary,
    validationSnapshot,
  } as any;

  if (options.dryRun) {
    info('Dry run — skipping file output.');
    log('⊘ 试运行模式 — 跳过文件输出');
    return report;
  }

  // ═══ Step 12: Persist snapshot, then derive the first export offline ═══
  throwIfCancelled();
  setPhase('保存校验快照');
  log('正在保存校验快照...');
  ensureOutputDir(options.outDir);
  const reportsDir = path.join(options.outDir, 'reports');
  ensureOutputDir(reportsDir);
  // The snapshot is the recovery boundary: export failures must never erase it.
  writeValidationSnapshot(path.join(reportsDir, 'validation-snapshot.json'), validationSnapshot);
  options.onArtifacts?.({ snapshotAvailable: true });
  if (options.initialExportProfile) {
    setPhase('首次离线导出');
    const profile = createExportProfile(validationSnapshot, options.initialExportProfile);
    const manifest = reexportFromSnapshot(validationSnapshot, profile, { runDir: options.outDir, networkPolicy: 'forbid' });
    // Keep the compatibility artifacts and report sourced from the same snapshot-v2
    // export, not from the legacy `analysis.kept` path.
    finalSources = JSON.parse(fs.readFileSync(path.join(options.outDir, 'exports', manifest.exportId, 'sources.json'), 'utf8')) as BookSource[];
    report.initialExport = { profile, manifest };
    summary.output.total = manifest.summary.finalOutputCount;
    summary.removed.duplicateCount = manifest.summary.removedByDedupe;
    report.summary.output.total = manifest.summary.finalOutputCount;
    report.summary.removed.duplicateCount = manifest.summary.removedByDedupe;
  }

  // ═══ Legado compatibility applies to the exact exported object set ═══
  setPhase('Legado 兼容性检查');
  log('正在验证 Legado 兼容性...');
  let legadoIssues = 0;
  let legadoFixes = 0;
  for (const src of finalSources) {
    legadoIssues += validateLegadoCompatibility(src as unknown as Record<string, unknown>).totalIssues;
    legadoFixes += autoFixLegadoIssues(src as unknown as Record<string, unknown>);
  }
  if (legadoIssues > 0 || legadoFixes > 0) {
    info(`Legado compatibility: ${legadoIssues} issue(s) found, ${legadoFixes} auto-fixed`);
    log(`✓ Legado 兼容性: 发现 ${legadoIssues} 个问题，自动修复 ${legadoFixes} 个`);
  } else {
    success('Legado compatibility: all sources clean');
    log('✓ Legado 兼容性: 全部通过');
  }

  setPhase('生成报告');
  log('正在生成报告和输出...');

  // 1. cleaned-sources.json (legacy compatibility artifact; snapshot-v2 exports live under exports/<exportId>)
  writeJsonFile(
    path.join(options.outDir, 'cleaned-sources.json'),
    finalSources,
    options.outputFormat === 'pretty',
  );

  // 1b. legado-import-ready.json (cleaned + meta stripped + Legado-safe)
  const legadoReady = finalSources.map((s) => stripMetaFields(s));
  writeJsonFile(
    path.join(options.outDir, 'legado-import-ready.json'),
    legadoReady,
    options.outputFormat === 'pretty',
  );

  // 2. all-sources-reviewed.json (complete audit)
  writeJsonFile(
    path.join(options.outDir, 'all-sources-reviewed.json'),
    analyses,
    true,
  );

  // 3. Group splits — use finalSources (same objects as cleaned-sources.json)
  const splitDir = path.join(options.outDir, 'groups');
  ensureOutputDir(splitDir);
  const groups = splitByCategory(finalSources);
  for (const [cat, groupSources] of Object.entries(groups)) {
    writeJsonFile(path.join(splitDir, `${cat}.json`), groupSources, true);
  }

  // 4. Reports
  writeJsonFile(path.join(reportsDir, 'summary.json'), summary, true);
  writeJsonFile(path.join(reportsDir, 'sources.json'), analyses, true);
  writeJsonFile(path.join(reportsDir, 'duplicates.json'), dedupeResult.groups, true);
  writeJsonFile(path.join(reportsDir, 'options.json'), serializableOptions(options), true);
  writeJsonFile(path.join(reportsDir, 'transformations.json'), analyses.flatMap((analysis) => analysis.transformations ?? []), true);
  writeJsonFile(path.join(reportsDir, 'process-report.json'), report, true);
  writeJsonFile(path.join(reportsDir, 'name-cleaning.json'), analyses.map((analysis) => ({ index: analysis.index, sourceId: analysis.sourceFingerprint, originalName: analysis.originalName, baseCleanName: analysis.baseCleanName, dedupeKeyName: analysis.dedupeKeyName, displayName: analysis.displayName, result: analysis.nameCleaning })), true);
  // Preserve prior, fingerprinted decisions unless this run explicitly supplies replacements.
  if (options.nameDecisions !== undefined) writeJsonFile(path.join(reportsDir, 'name-decisions.json'), options.nameDecisions, true);
  if (options.dedupeDecisions !== undefined) writeJsonFile(path.join(reportsDir, 'dedupe-decisions.json'), options.dedupeDecisions, true);
  writeTextFile(path.join(reportsDir, 'sources.csv'), generateSourcesCsv(analyses));
  writeTextFile(path.join(reportsDir, 'duplicates.csv'), generateDuplicatesCsv(dedupeResult.groups));

  // Structural invalid report
  const structuralInvalid = analyses.filter((a) => a.validationStatus === 'STRUCTURE_INVALID');
  writeJsonFile(path.join(reportsDir, 'structural-invalid.json'), structuralInvalid, true);

  // Unavailable report (dead/timeout/forbidden)
  const unavailable = analyses.filter((a) =>
    a.availability === 'dead' || a.availability === 'timeout' || a.availability === 'forbidden',
  );
  writeJsonFile(path.join(reportsDir, 'unavailable.json'), unavailable, true);

  // Risky report (unknown, complex_unverified, low confidence, dedupe risk)
  const risky = analyses.filter((a) =>
    a.availability === 'unknown' || a.availability === 'complex_unverified' ||
    (a.classificationConfidence === 'low' || a.classificationConfidence === 'conflict') ||
    a.risks.length > 0,
  );
  writeJsonFile(path.join(reportsDir, 'risky.json'), risky, true);

  // HTML report
  writeTextFile(path.join(reportsDir, 'report.html'), renderHtmlReport(report));

  // Legado Pre-Flight report
  writeTextFile(path.join(options.outDir, 'legado-preflight.html'), renderLegadoPreFlight(report));

  // Detailed issue reports (must run before consistency check)
  const dirtyNames = findDirtyNames([...Object.values(groups).flat()]);
  const groupMismatches = buildGroupMismatchReport(groups);
  const { diffs: cleanedGroupDiffs, skipped: diffSkipped } = buildCleanedGroupDiffReport(finalSources, groups);

  // ═══ Output consistency check (runs after diff generation to include diff count) ═══
  const consistency = validateOutputConsistency(analyses, finalSources, groups, summary, cleanedGroupDiffs.length);
  writeJsonFile(path.join(reportsDir, 'output-consistency.json'), consistency, true);

  writeJsonFile(path.join(reportsDir, 'dirty-names.json'), dirtyNames, true);
  writeJsonFile(path.join(reportsDir, 'group-mismatches.json'), groupMismatches, true);
  writeJsonFile(path.join(reportsDir, 'cleaned-vs-groups-diff.json'), cleanedGroupDiffs, true);

  writeTextFile(path.join(reportsDir, 'dirty-names.csv'), generateDirtyNamesCsv(dirtyNames));
  writeTextFile(path.join(reportsDir, 'group-mismatches.csv'), generateGroupMismatchesCsv(groupMismatches));
  writeTextFile(path.join(reportsDir, 'cleaned-vs-groups-diff.csv'), generateDiffCsv(cleanedGroupDiffs));
  writeTextFile(path.join(reportsDir, 'duplicate-risk.csv'), generateDuplicateRiskCsv(dedupeResult.groups, sources, analyses));
  writeTextFile(path.join(reportsDir, 'structural-invalid.csv'), generateStructuralInvalidCsv(analyses));
  writeTextFile(path.join(reportsDir, 'unavailable.csv'), generateUnavailableCsv(analyses));

  if (!consistency.pass) {
    heading('⚠ Output Consistency Failures');
    for (const f of consistency.failures) {
      console.log(`  ❌ ${f}`);
    }
    if (options.strict) {
      throw new Error(`Output consistency check failed with ${consistency.failures.length} failure(s)`);
    }
  } else {
    success('Output consistency: all checks passed');
    log('✓ 输出一致性检查: 全部通过');
  }

  options.onArtifacts?.({ reportAvailable: true, exportAvailable: true, outputCommitted: true });
  setPhase('提交输出结果');
  log('✓ 输出已提交');

  // ── Console summary ──
  heading('Results');
  keyValue('Input sources', summary.input.total);
  keyValue('Output sources', summary.output.total);
  keyValue('Removed duplicates', summary.removed.duplicateCount);
  keyValue('Unavailable excluded', summary.removed.unavailableCount);
  keyValue('Invalid (structure)', summary.validation.invalidCount);
  keyValue('Usable', summary.input.availabilityCounts['usable'] || 0);
  keyValue('Probably usable', summary.input.availabilityCounts['probably_usable'] || 0);
  keyValue('Complex (unverified)', summary.input.availabilityCounts['complex_unverified'] || 0);
  keyValue('Dead', summary.input.availabilityCounts['dead'] || 0);
  keyValue('Timeout', summary.input.availabilityCounts['timeout'] || 0);
  keyValue('Avg respond time (src)', `${summary.input.averageRespondTime}ms`);

  success(`Output written to: ${options.outDir}`);
  log(`✓ 输出完成: 输入 ${summary.input.total} → 输出 ${summary.output.total}`);

  return report;
}

// ── Helpers ──

function computeAvailability(
  source: BookSource,
  analysis: SourceAnalysis,
): AvailabilityStatus {
  if (analysis.validationStatus === 'STRUCTURE_INVALID') return 'invalid';

  // Login-related (but don't override connectivity information — record separately)
  // We still return these early to maintain backward compat with existing tests.
  // The orthogonal dimensions are preserved in analysis fields.
  if (analysis.loginStatus === 'needsLogin') return 'needs_login';
  if (analysis.loginStatus === 'loginRelated') return 'login_related';

  if (analysis.connectivityStatus === 'NOT_CHECKED') {
    if (analysis.validationStatus === 'STRUCTURE_OK') return 'unknown';
    if (analysis.validationStatus === 'STRUCTURE_WARN') return 'probably_usable';
    return 'unknown';
  }

  // Non-HTTP source
  if (analysis.connectivityStatus === 'NON_HTTP_SOURCE') {
    if (source.searchUrl && /^https?:\/\//i.test(source.searchUrl)) {
      return 'probably_usable';
    }
    return 'complex_unverified';
  }

  switch (analysis.connectivityStatus) {
    case 'CONNECT_OK':
      // Search verified → usable
      if (analysis.searchStatus === 'SEARCH_HTTP_OK' || analysis.searchStatus === 'SEARCH_RULE_LIKELY_OK' || analysis.searchStatus === 'SEARCH_PARSE_OK') {
        // Core JS sources need Legado App verification even if search passed
        if (analysis.js.highestRequirement === 'core') return 'complex_unverified';
        return 'usable';
      }
      // JS explicitly skipped by safe mode
      if (analysis.searchStatus === 'SEARCH_COMPLEX_JS_SKIPPED' || analysis.searchStatus === 'SEARCH_SKIPPED_JS') {
        return 'complex_unverified';
      }
      if (analysis.searchStatus === 'SEARCH_TEMPLATE_COMPLEX') {
        return 'complex_unverified';
      }
      // Static JS detection: core JS without search validation → complex_unverified
      if (analysis.js.highestRequirement === 'core') return 'complex_unverified';
      // Note: SEARCH_FAILED is NOT changed to unknown here.
      // The orthogonal searchStatus=failed is preserved in the analysis object.
      // Disposition/report layers read searchStatus directly rather than from availability.
      // Main URL OK but search unverified — likely usable but not verified
      return 'probably_usable';

    case 'CONNECT_FORBIDDEN': return 'forbidden';
    case 'CONNECT_DEAD':
      if (analysis.searchStatus === 'SEARCH_HTTP_OK' || analysis.searchStatus === 'SEARCH_RULE_LIKELY_OK') {
        return 'probably_usable';
      }
      return 'dead';
    case 'CONNECT_TIMEOUT': return 'timeout';
    case 'CONNECT_ERROR': return 'unknown';
    default: return 'unknown';
  }
}

function buildZoneStats(analyses: SourceAnalysis[], sources: BookSource[], which: 'all' | 'kept' | 'exported'): ZoneStats & { averageRespondTime: number; measuredAverageRespondTime: number | null } {
  const filtered = which === 'kept' ? analyses.filter((a) => a.kept) : which === 'exported' ? analyses.filter((a) => a.exportIncluded) : analyses;
  const categoryCounts: Record<string, number> = {};
  const availabilityCounts: Record<string, number> = {};
  const typeCounts: Record<string, number> = {};
  const respTimes: number[] = [];
  let totalMeasuredTime = 0;
  let measuredCount = 0;

  // Maximum reasonable response time in ms (2 minutes)
  const MAX_VALID_RESPOND_TIME = 120_000;

  for (const a of filtered) {
    categoryCounts[a.inferredGroup] = (categoryCounts[a.inferredGroup] || 0) + 1;
    typeCounts[String(a.originalType)] = (typeCounts[String(a.originalType)] || 0) + 1;
    availabilityCounts[a.availability] = (availabilityCounts[a.availability] || 0) + 1;
    const src = sources[a.index];
    const rt = src?.respondTime;
    // Validate respondTime: must be finite, non-negative, ≤ MAX_VALID_RESPOND_TIME.
    // Rejects timestamps (Date.now() is ~1.7e12), sentinels (18_000_000), NaN, Infinity.
    if (typeof rt === 'number' && Number.isFinite(rt) && rt >= 0 && rt <= MAX_VALID_RESPOND_TIME) {
      respTimes.push(rt);
    }
    if (typeof a.measuredRespondTime === 'number' && Number.isFinite(a.measuredRespondTime) && a.measuredRespondTime >= 0) {
      totalMeasuredTime += a.measuredRespondTime;
      measuredCount++;
    }
  }

  // Compute median, p90, p95 for respond times
  const sorted = [...respTimes].sort((a, b) => a - b);
  const count = sorted.length;
  const median = count > 0 ? percentile(sorted, 0.5) : 0;
  const p90 = count > 0 ? percentile(sorted, 0.9) : 0;
  const p95 = count > 0 ? percentile(sorted, 0.95) : 0;
  const avg = count > 0 ? Math.round(sorted.reduce((s, v) => s + v, 0) / count) : 0;

  return {
    total: filtered.length,
    categoryCounts,
    availabilityCounts,
    typeCounts,
    averageRespondTime: avg,
    measuredAverageRespondTime: measuredCount > 0 ? Math.round(totalMeasuredTime / measuredCount) : null,
  };
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.ceil(p * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function buildSummary(
  analyses: SourceAnalysis[],
  sources: BookSource[],
  duplicateGroupCount: number,
  removedCount: number,
  _filterUnavailable: boolean,
  batchValidation?: import('../types/analysis.js').BatchValidationSummary,
  outputScope: 'kept' | 'exported' = 'kept',
): ProcessSummary {
  const input = buildZoneStats(analyses, sources, 'all');
  const output = buildZoneStats(analyses, sources, outputScope);

  let unavailableCount = 0;
  for (const a of analyses) {
    if (!a.kept && a.removedReason?.startsWith('Excluded:')) unavailableCount++;
  }

  return {
    generatedAt: new Date().toISOString(),
    input: { ...input, total: analyses.length },
    output,
    removed: {
      duplicateCount: removedCount,
      unavailableCount,
      riskyCount: analyses.filter((a) => !a.kept && a.removedReason?.includes('risk')).length,
    },
    validation: {
      okCount: analyses.filter((a) => a.validationStatus === 'STRUCTURE_OK').length,
      warnCount: analyses.filter((a) => a.validationStatus === 'STRUCTURE_WARN').length,
      invalidCount: analyses.filter((a) => a.validationStatus === 'STRUCTURE_INVALID').length,
    },
    batchValidation,
  };
}

function serializableOptions(options: ProcessOptions): Omit<ProcessOptions, 'onPhaseChange' | 'onLog' | 'onProgress'> {
  const { onPhaseChange: _onPhaseChange, onLog: _onLog, onProgress: _onProgress, ...serializable } = options;
  return serializable;
}

function isNameCleaningMode(mode: import('../types/book-source.js').NameMode): mode is NameCleaningMode {
  return mode === 'cautious' || mode === 'standard' || mode === 'pure';
}

function filterEvent(sourceIndex: number, ruleId: string, reason: string, after: boolean): import('../types/analysis.js').TransformationEvent {
  return { id: `${sourceIndex}-${ruleId}`, sourceIndex, stage: 'filter', ruleId, category: 'filter', field: 'kept', before: true, after, reason, reversible: false };
}

function applyDedupeDecisions(
  analyses: SourceAnalysis[],
  assessments: SourceAssessment[],
  groups: import('../types/analysis.js').DuplicateGroup[],
  options: ProcessOptions,
): void {
  for (const decision of options.dedupeDecisions ?? []) {
    const group = groups.find((item) => item.groupId === decision.groupId);
    if (!group || decision.groupFingerprint !== group.groupFingerprint) continue;
    const members = [group.keptIndex, ...group.removedIndices];
    for (const index of members) {
      const analysis = analyses[index];
      const before = analysis.kept;
      const requested = decision.notDuplicate || decision.retainedIndices.includes(index);
      const finalDisposition = assessments[index]?.disposition;
      const preFilterEligible = analysis.preFilterKept !== false
        && analysis.validationStatus !== 'STRUCTURE_INVALID'
        && finalDisposition !== 'hard-invalid';
      if (requested && preFilterEligible) {
        analysis.kept = true;
        analysis.removedReason = null;
      } else if (!requested && analysis.kept) {
        analysis.kept = false;
        analysis.removedReason = `Manual duplicate decision: ${decision.reason}`;
      }
      analysis.transformations?.push({ id: `${index}-manual-dedupe-${group.groupId}`, sourceIndex: index, stage: 'manual-decision', ruleId: 'dedupe.manual-decision', category: 'dedupe', field: 'kept', before, after: analysis.kept, reason: decision.reason, reversible: true, metadata: { duplicateGroupId: group.groupId, requested, preFilterEligible } });
    }
  }
}

function applyQualityStars(
  analyses: SourceAnalysis[],
  groups: import('../types/analysis.js').DuplicateGroup[],
  options: ProcessOptions,
): void {
  for (const analysis of analyses) analysis.displayName = analysis.baseCleanName || analysis.cleanedName || analysis.originalName;
  if (!options.appendQualityStars) return;
  for (const group of groups) {
    const retained = [group.keptIndex, ...group.removedIndices]
      .map((index) => analyses[index])
      .filter((analysis) => analysis.kept && analysis.preFilterKept !== false)
      .sort(compareQualityRank);
    if (retained.length < 2) continue;
    for (let rank = 0; rank < retained.length; rank++) {
      const stars = Math.max(0, Math.min(3, retained.length - 1) - rank);
      if (!stars) continue;
      const analysis = retained[rank];
      const before = analysis.displayName || analysis.baseCleanName || analysis.originalName;
      const after = `${analysis.baseCleanName || analysis.cleanedName || analysis.originalName}${'★'.repeat(stars)}`;
      analysis.displayName = after;
      analysis.transformations?.push({ id: `${analysis.index}-quality-stars-${group.groupId}`, sourceIndex: analysis.index, stage: 'display-name', ruleId: 'name.append-quality-stars', category: 'display-name', field: 'displayName', before, after, reason: `该书源在当前重复组的保留成员中排名第 ${rank + 1}`, reversible: true, metadata: { duplicateGroupId: group.groupId, rank: rank + 1, retainedCount: retained.length, score: analysis.score, stars } });
    }
  }
}

function compareQualityRank(a: SourceAnalysis, b: SourceAnalysis): number {
  return b.score - a.score
    || validationRank(b) - validationRank(a)
    || searchRank(b) - searchRank(a)
    || contentRank(b) - contentRank(a)
    || a.risks.length - b.risks.length
    || ruleCompleteness(b) - ruleCompleteness(a)
    || a.index - b.index;
}

function validationRank(analysis: SourceAnalysis): number { return analysis.validationStatus === 'STRUCTURE_OK' ? 2 : analysis.validationStatus === 'STRUCTURE_WARN' ? 1 : 0; }
function searchRank(analysis: SourceAnalysis): number { return analysis.searchStatus === 'SEARCH_PARSE_OK' || analysis.searchStatus === 'SEARCH_RULE_LIKELY_OK' ? 1 : 0; }
function contentRank(analysis: SourceAnalysis): number { return analysis.ruleVerifyContentStatus === 'PASS' ? 1 : 0; }
function ruleCompleteness(analysis: SourceAnalysis): number { return Object.values(analysis.scoreBreakdown).filter((value) => value > 0).length; }

function createEmptyReport(): ProcessReport {
  return {
    summary: {
      generatedAt: new Date().toISOString(),
      input: { total: 0, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0 },
      output: { total: 0, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0, measuredAverageRespondTime: null },
      removed: { duplicateCount: 0, unavailableCount: 0, riskyCount: 0 },
      validation: { okCount: 0, warnCount: 0, invalidCount: 0 },
      batchValidation: undefined,
    },
    sources: [],
    duplicates: [],
  };
}
