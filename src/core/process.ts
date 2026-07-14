import type { BookSource, AvailabilityStatus } from '../types/book-source.js';
import type { ProcessOptions, ProcessReport, ProcessSummary, SourceAnalysis, ZoneStats } from '../types/analysis.js';
import { readBookSources, readBookSourcesFromMixed } from './parse.js';
import { cleanBookSourceName } from './clean-name.js';
import { normalizeUrl } from './normalize-url.js';
import { classifySource } from './classify.js';
import { validateStructure } from './validate-structure.js';
import { checkConnectivityCached as checkConnectivity, resetConnectivityCache } from './validate-online.js';
import { checkSearchUrl } from './validate-search.js';
import { calculateScore } from './score.js';
import { dedupeSources } from './dedupe.js';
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
import pLimit from 'p-limit';
import path from 'node:path';

/**
 * Main processing pipeline.
 */
export async function processSources(options: ProcessOptions): Promise<ProcessReport> {
  const log = (msg: string) => { options.onLog?.(msg); };
  const setPhase = (phase: string) => { options.onPhaseChange?.(phase); };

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

  if (sources.length === 0) {
    warn('Input file contains no sources. Exiting.');
    return createEmptyReport();
  }

  // ═══ Step 1a: Scan all sources for JavaScript (static, no network) ═══
  for (let i = 0; i < analyses.length; i++) {
    analyses[i].js = scanSourceForJs(sources[i]);
  }

  // ═══ Step 1b: Apply input filters (keepDisabled/onlyEnabled only — URL-based filter after normalization) ═══
  let filterCount = 0;
  for (let i = 0; i < analyses.length; i++) {
    if (options.onlyEnabled && sources[i].enabled !== true) {
      analyses[i].kept = false;
      analyses[i].removedReason = 'Filtered: --only-enabled (source not enabled)';
      filterCount++;
    }
    if (!options.keepDisabled && sources[i].enabled === false) {
      analyses[i].kept = false;
      analyses[i].removedReason = 'Filtered: disabled source excluded';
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
    const result = cleanBookSourceName(sources[i].bookSourceName ?? '', {
      mode: options.nameMode,
      keepLatinWhenNeeded: options.keepLatinWhenNeeded,
      fallbackUrl: sources[i].bookSourceUrl ?? undefined,
      sourceIndex: i,
    });
    analyses[i].cleanedName = result.cleaned;
    analyses[i].cleanNameSteps = result.steps;
    analyses[i].warnings.push(...result.warnings);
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
        nhCount++;
      }
    }
    if (nhCount > 0) info(`Filtered ${nhCount} non-HTTP source(s)`);
  }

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
          const msg = e instanceof Error ? e.message : String(e);
          analysis.connectivityStatus = 'CONNECT_ERROR';
          analysis.connectivityDetail = `Error: ${msg}`;
        }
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
    success('Connectivity checks complete');
    log('✓ 连通性检查完成');

    // 6b: Search validation
    info('Checking search...');
    let searchDone = 0;
    const searchTasks = analyses.map((analysis, i) =>
      limit(async () => {
        try {
          const result = await checkSearchUrl(sources[i], analysis.inferredGroup, {
            timeout: options.timeout,
          });
          analysis.searchStatus = result.status;
          analysis.searchDetail = result.detail;
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          analysis.searchStatus = 'SEARCH_FAILED';
          analysis.searchDetail = `Error: ${msg}`;
        }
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

  // ═══ Step 8: Deduplicate ═══
  setPhase('去重');
  const dedupeResult = dedupeSources(sources, analyses, {
    level: options.dedupeLevel,
    allowRiskyDedupe: options.allowRiskyDedupe,
  });
  for (let i = 0; i < analyses.length; i++) {
    analyses[i].kept = dedupeResult.kept[i];
  }
  const removedCount = analyses.filter((a) => !a.kept).length;
  success(`Deduplication complete: ${removedCount} removed (level: ${options.dedupeLevel})`);
  log(`✓ 去重完成: 移除 ${removedCount} 个 (级别: ${options.dedupeLevel})`);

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

  // ═══ Step 10: Build output filtering ═══
  // Default cleaned-sources excludes dead/timeout/forbidden
  const excludedAvail: Set<string> = new Set();
  if (!options.includeUnavailable) {
    excludedAvail.add('dead');
    excludedAvail.add('timeout');
    excludedAvail.add('forbidden');
    excludedAvail.add('invalid');
  }
  if (!options.includeUnknown) {
    excludedAvail.add('unknown');
  }
  if (!options.includeComplex) {
    excludedAvail.add('complex_unverified');
  }

  // kept = dedupe result AND availability filter
  for (let i = 0; i < analyses.length; i++) {
    if (!analyses[i].kept) continue;
    if (excludedAvail.has(analyses[i].availability)) {
      analyses[i].kept = false;
      analyses[i].removedReason = `Excluded: availability=${analyses[i].availability}`;
    }
  }

  // ═══ Step 7b (moved): Batch deep validation (v1.6) — only for target sources ═══
  if (options.validateMode) {
    // Target: kept + valid HTTP + structurally sound
    const batchTargets = analyses.filter((a) =>
      a.kept &&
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
          const src = sources[analysis.index];
          const startTime = Date.now();

          // Run the appropriate validation
          const { stageResults } = await runBatchValidation(src, batchMode, {
            timeout: options.timeout,
          });

          const durationMs = Date.now() - startTime;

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
      success(`Batch deep validation complete: ${batchDone} target source(s)`);
      log(`✓ 批量深度校验完成: ${batchDone}/${totalTargets} 个目标源`);

      // Compute summary
      batchValidationSummary = summarizeBatchValidation(batchResults);
    } else {
      info('Batch validation skipped: no target sources (all filtered/invalid/non-HTTP)');
      log('⊘ 批量深度校验跳过: 无有效的目标源');
    }
  }

  const keptAnalyses = analyses.filter((a) => a.kept);
  const finalSources: BookSource[] = keptAnalyses.map((a) => {
    const src = { ...sources[a.index] }; // shallow clone so we can mutate
    src.bookSourceName = a.cleanedName || src.bookSourceName;
    src.bookSourceGroup = a.finalGroup;
    // Only write normalized URL if safe
    if (options.writeNormalizedUrl && a.normalizedUrl && a.urlStatus === 'VALID_HTTP') {
      src.bookSourceUrl = a.normalizedUrl;
    }
    // ── Tracking fields for audit / traceability ──
    if (options.writeMeta) {
      (src as Record<string, unknown>)['originalIndex'] = a.index;
      (src as Record<string, unknown>)['originalName'] = a.originalName;
      (src as Record<string, unknown>)['originalUrl'] = a.originalUrl;
      (src as Record<string, unknown>)['cleanedName'] = a.cleanedName;
      (src as Record<string, unknown>)['finalCategory'] = a.inferredGroup;
    }
    return src;
  });

  // ═══ Step 11a: Legado compatibility validation ═══
  setPhase('Legado 兼容性检查');
  log('正在验证 Legado 兼容性...');
  let legadoIssues = 0;
  let legadoFixes = 0;
  for (const src of finalSources) {
    const compat = validateLegadoCompatibility(src as unknown as Record<string, unknown>);
    legadoIssues += compat.totalIssues;
    const fixes = autoFixLegadoIssues(src as unknown as Record<string, unknown>);
    legadoFixes += fixes;
  }
  if (legadoIssues > 0 || legadoFixes > 0) {
    info(`Legado compatibility: ${legadoIssues} issue(s) found, ${legadoFixes} auto-fixed`);
    log(`✓ Legado 兼容性: 发现 ${legadoIssues} 个问题，自动修复 ${legadoFixes} 个`);
  } else {
    success('Legado compatibility: all sources clean');
    log('✓ Legado 兼容性: 全部通过');
  }

  // ═══ Pass 3: Finalize assessment with identity collision info ═══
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
      if (d === 'hard-invalid' || d === 'duplicate-variant') {
        analyses[i].kept = false;
        analyses[i].removedReason = `Disposition: ${d} — ${assessment.dispositionReasons.join('; ')}`;
      }
    }
  }

  // Build unified assessment summary
  const assessmentSummary = buildAssessmentSummary(assessments, collisionResult.groups);

  // ═══ Step 11b: Build summary ═══
  const summary = buildSummary(analyses, sources, dedupeResult.groups.length, removedCount, excludedAvail.size > 0, batchValidationSummary);

  // Merge assessment data into ProcessReport
  const mergedSummary = { ...summary, assessmentSummary } as ProcessSummary & { assessmentSummary: typeof assessmentSummary };

  const report: ProcessReport & { assessments?: SourceAssessment[]; collisionGroups?: IdentityCollisionGroup[]; assessmentSummary?: ReturnType<typeof buildAssessmentSummary> } = {
    summary: mergedSummary,
    sources: analyses,
    duplicates: dedupeResult.groups,
    assessments,
    collisionGroups: collisionResult.groups,
    assessmentSummary,
  } as any;

  if (options.dryRun) {
    info('Dry run — skipping file output.');
    log('⊘ 试运行模式 — 跳过文件输出');
    return report;
  }

  // ═══ Step 12: Write output files ═══
  setPhase('输出写入');
  log('正在写入输出文件...');
  ensureOutputDir(options.outDir);

  // 1. cleaned-sources.json (only kept + availability-filtered)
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
  const reportsDir = path.join(options.outDir, 'reports');
  ensureOutputDir(reportsDir);

  writeJsonFile(path.join(reportsDir, 'summary.json'), summary, true);
  writeJsonFile(path.join(reportsDir, 'sources.json'), analyses, true);
  writeJsonFile(path.join(reportsDir, 'duplicates.json'), dedupeResult.groups, true);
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

function buildZoneStats(analyses: SourceAnalysis[], sources: BookSource[], which: 'all' | 'kept'): ZoneStats & { averageRespondTime: number; measuredAverageRespondTime: number | null } {
  const filtered = which === 'kept' ? analyses.filter((a) => a.kept) : analyses;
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
): ProcessSummary {
  const input = buildZoneStats(analyses, sources, 'all');
  const output = buildZoneStats(analyses, sources, 'kept');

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
