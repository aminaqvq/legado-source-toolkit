#!/usr/bin/env node
import { Command } from 'commander';
import { processSources } from './core/process.js';
import { readBookSources, readBookSourcesFromUrl } from './core/parse.js';
import { cleanBookSourceName } from './core/clean-name.js';
import { classifySource } from './core/classify.js';
import { getHostKey } from './core/normalize-url.js';
import { validateStructure } from './core/validate-structure.js';
import { splitByCategory } from './core/split.js';
import { writeJsonFile, ensureOutputDir } from './utils/fs.js';
import { keyValue, heading, info, success, progress, warn } from './utils/logger.js';
import { isRemoteUrl } from './core/fetch-remote.js';
import { normalizeValidateMode } from './core/batch-validate.js';
import { VERSION } from './constants/version.js';
import path from 'node:path';

const program = new Command();

program
  .name('ls-tk')
  .description('Legado Source Toolkit — 书源 JSON 清洗、校验、分类、去重工具')
  .version(VERSION);

// ── process ──
program
  .command('process')
  .description('完整处理流程：清洗、分类、校验、去重、输出')
  .argument('<input>', '输入 JSON 文件路径 或 远程 URL（支持 http/https）')
  .option('--extra-input <paths...>', '额外输入文件（跨文件合并去重）', undefined)
  .option('-o, --out <dir>', '输出目录', './output')
  .option('--online', '启用在线连通性和搜索校验', false)
  .option('--no-online', '禁用在线校验')
  .option('--dedupe <level>', '去重级别: none | exact | url | conservative | host | aggressive | rule-fingerprint', 'conservative')
  .option('--group-mode <mode>', '分组写入模式: overwrite | append | preserve | category-first | report-only', 'category-first')
  .option('--name-mode <mode>', '名称清洗模式: cautious | standard | pure（兼容旧值 zh-only | loose）', 'standard')
  .option('--concurrency <n>', '并发数', '16')
  .option('--timeout <ms>', '请求超时毫秒', '8000')
  .option('--retry <n>', '重试次数', '1')
  .option('--dry-run', '试运行，不写入文件', false)
  .option('--write-meta', '将分析元数据写回书源 JSON', false)
  .option('--format <fmt>', '输出格式: pretty | minified', 'pretty')
  .option('--keep-disabled', '保留 disabled 的源', false)
  .option('--only-enabled', '仅处理 enabled 的源', false)
  .option('--include-non-http', '保留非 HTTP 源', true)
  .option('--keep-latin-when-needed', 'zh-only 模式下保留拉丁字母', false)
  .option('--allow-risky-dedupe', '允许 host/aggressive 去重时跨分类跨类型删除', false)
  .option('--include-unknown', '在 cleaned-sources 中包含 unknown 状态源', false)
  .option('--include-complex', '在 cleaned-sources 中包含 complex_unverified 状态源', false)
  .option('--include-unavailable', '在 cleaned-sources 中包含 dead/timeout/forbidden 源', false)
  .option('--write-normalized-url', '将规范化后的 URL 写回输出', false)
  .option('--strict', '输出一致性检查失败时以非零退出码退出', false)
  .option('--validate-mode <mode>', '批量深度校验模式: fast | standard | deep (默认不启用)', '')
  .option('--batch-concurrency <n>', '批量校验并发数', '8')
  .option('--filter-dead', '根据名称/分组关键词过滤死源', false)
  .option('--append-quality-stars', '为确认保留的重复组成员添加质量星级', false)
  .option('--clean-legado', '快捷模式: --online --dedupe rule-fingerprint --filter-dead（一键清洗至 Legado 可导入状态）', false)
  .action(async (input: string, options: Record<string, string | boolean>) => {
    const cleanLegado = Boolean(options.cleanLegado);
    const dedupe = cleanLegado ? 'rule-fingerprint' : String(options.dedupe);
    const groupMode = String(options.groupMode);
    const nameMode = String(options.nameMode);
    const format = String(options.format);

    await processSources({
      inputPath: input,
      inputPaths: (() => {
        const extra = options.extraInput;
        if (Array.isArray(extra) && extra.length > 0) return extra as string[];
        return undefined;
      })(),
      outDir: String(options.out),
      online: cleanLegado || Boolean(options.online),
      dedupeLevel: (['none', 'exact', 'url', 'conservative', 'host', 'aggressive', 'rule-fingerprint'] as const).includes(dedupe as never)
        ? dedupe as never
        : 'conservative',
      groupMode: (['overwrite', 'append', 'report-only', 'preserve', 'category-first'] as const).includes(groupMode as never)
        ? groupMode as never
        : 'category-first',
      nameMode: (['cautious', 'standard', 'pure', 'zh-only', 'loose'] as const).includes(nameMode as never)
        ? nameMode as never
        : 'standard',
      concurrency: parseInt(String(options.concurrency), 10) || 16,
      timeout: parseInt(String(options.timeout), 10) || 8000,
      retry: parseInt(String(options.retry), 10) || 1,
      dryRun: Boolean(options.dryRun),
      writeMeta: Boolean(options.writeMeta),
      outputFormat: (['pretty', 'minified'] as const).includes(format as never) ? format as never : 'pretty',
      keepDisabled: Boolean(options.keepDisabled),
      onlyEnabled: Boolean(options.onlyEnabled),
      filterDead: cleanLegado || Boolean(options.filterDead),
      includeNonHttp: Boolean(options.includeNonHttp),
      keepLatinWhenNeeded: Boolean(options.keepLatinWhenNeeded),
      allowRiskyDedupe: Boolean(options.allowRiskyDedupe),
      includeUnknown: Boolean(options.includeUnknown),
      includeComplex: Boolean(options.includeComplex),
      includeUnavailable: Boolean(options.includeUnavailable),
      writeNormalizedUrl: Boolean(options.writeNormalizedUrl),
      strict: Boolean(options.strict),
      validateMode: (() => {
        const raw = String(options.validateMode ?? '');
        if (raw === '') return undefined;
        const mode = normalizeValidateMode(raw);
        if (!mode) {
          console.error(`Error: Invalid --validate-mode "${raw}". Expected one of: fast, standard, deep.`);
          process.exit(1);
        }
        return mode;
      })(),
      appendQualityStars: Boolean(options.appendQualityStars),
      batchConcurrency: (() => {
        const raw = options.batchConcurrency;
        const n = parseInt(String(raw), 10);
        if (!Number.isInteger(n) || n < 1 || n > 100) {
          console.error(`Error: --batch-concurrency must be an integer between 1 and 100, got: ${raw}`);
          process.exit(1);
        }
        return n;
      })(),
    });
  });

// ── inspect ──
program
  .command('inspect')
  .description('快速检查书源 JSON 概况')
  .argument('<input>', '输入 JSON 文件路径 或 远程 URL')
  .action(async (input: string) => {
    heading('Inspecting book sources');

    const { sources } = isRemoteUrl(input)
      ? await readBookSourcesFromUrl(input)
      : readBookSources(input);

    keyValue('Total sources', sources.length);

    // bookSourceType stats
    const typeCounts: Record<string, number> = {};
    for (const s of sources) {
      const t = String(s.bookSourceType ?? 'undefined');
      typeCounts[t] = (typeCounts[t] || 0) + 1;
    }
    heading('bookSourceType 分布');
    for (const [t, c] of Object.entries(typeCounts)) {
      const labels: Record<string, string> = { '0': '小说', '1': '有声', '2': '漫画', '3': '下载' };
      keyValue(`${t} (${labels[t] || 'unknown'})`, c);
    }

    // bookSourceGroup stats
    const groupCounts: Record<string, number> = {};
    for (const s of sources) {
      const g = s.bookSourceGroup || '(none)';
      groupCounts[g] = (groupCounts[g] || 0) + 1;
    }
    heading('bookSourceGroup 分布');
    const topGroups = Object.entries(groupCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    for (const [g, c] of topGroups) {
      keyValue(g, c);
    }

    // Duplicate host stats
    const hostCounts: Record<string, number> = {};
    for (const s of sources) {
      const host = getHostKey(s.bookSourceUrl) || '(none)';
      hostCounts[host] = (hostCounts[host] || 0) + 1;
    }
    const dupHosts = Object.entries(hostCounts).filter(([, c]) => c > 1);
    keyValue('Duplicate hosts', dupHosts.length);

    // Emoji names count
    let emojiCount = 0;
    for (const s of sources) {
      const name = s.bookSourceName ?? '';
      if (/[\u{1F600}-\u{1F6FF}\u{2600}-\u{27BF}]/u.test(name)) {
        emojiCount++;
      }
    }
    keyValue('Names with emoji', emojiCount);

    // Non-HTTP sources
    let nonHttpCount = 0;
    for (const s of sources) {
      if (s.bookSourceUrl && !/^https?:\/\//i.test(s.bookSourceUrl)) {
        nonHttpCount++;
      }
    }
    keyValue('Non-HTTP sources', nonHttpCount);

    // Complex JS sources
    let complexJsCount = 0;
    const jsPatterns = [/<js>/i, /@js:/i, /java\.ajax/i, /\beval\b/i, /Reload/i, /WebView/i];
    for (const s of sources) {
      const searchUrl = s.searchUrl || '';
      if (jsPatterns.some((p) => p.test(searchUrl))) {
        complexJsCount++;
      }
    }
    keyValue('Complex JS sources', complexJsCount);
  });

// ── validate ──
program
  .command('validate')
  .description('仅校验书源（不清洗、不去重）')
  .argument('<input>', '输入 JSON 文件路径 或 远程 URL')
  .option('--online', '启用在线校验（连通性 + 搜索验证）', false)
  .option('--concurrency <n>', '并发数', '16')
  .option('--timeout <ms>', '超时毫秒', '8000')
  .action(async (input: string, _options: Record<string, string | boolean>) => {
    heading('Validating book sources');

    const { sources, analyses } = isRemoteUrl(input)
      ? await readBookSourcesFromUrl(input)
      : readBookSources(input);
    const online = Boolean(_options.online);

    // Structure validation
    const ok: string[] = [];
    const warn: string[] = [];
    const invalid: string[] = [];

    for (let i = 0; i < sources.length; i++) {
      const result = validateStructure(sources[i]);
      analyses[i].validationStatus = result.status;
      analyses[i].validationReason = result.reasons;

      if (result.status === 'STRUCTURE_OK') {
        ok.push(`${i}: ${sources[i].bookSourceName || '(unnamed)'}`);
      } else if (result.status === 'STRUCTURE_WARN') {
        warn.push(`${i}: ${sources[i].bookSourceName || '(unnamed)'} — ${result.reasons.join(', ')}`);
      } else {
        invalid.push(`${i}: ${sources[i].bookSourceName || '(unnamed)'} — ${result.reasons.join(', ')}`);
      }
    }

    keyValue('OK', ok.length);
    keyValue('Warnings', warn.length);
    keyValue('Invalid', invalid.length);

    // Online validation
    if (online) {
      heading('Online validation');
      const { default: pLimit } = await import('p-limit');
      const limit = pLimit(parseInt(String(_options.concurrency), 10) || 16);
      const timeout = parseInt(String(_options.timeout), 10) || 8000;

      // Classify sources first (needed for search check)
      for (let i = 0; i < analyses.length; i++) {
        const cls = classifySource(sources[i], analyses[i]);
        analyses[i].inferredGroup = cls.category;
      }

      const { checkConnectivity } = await import('./core/validate-online.js');
      const { checkSearchUrl } = await import('./core/validate-search.js');

      // Connectivity
      info('Checking connectivity...');
      let connOk = 0, connErr = 0;
      const connTasks = analyses.map((a, i) =>
        limit(async () => {
          const r = await checkConnectivity(sources[i], { timeout });
          if (r.status === 'CONNECT_OK') connOk++;
          else connErr++;
          progress(i + 1, analyses.length, 'Connectivity');
        }),
      );
      await Promise.all(connTasks);
      success(`Connectivity: ${connOk} OK, ${connErr} errors`);

      // Search
      info('Checking search...');
      let searchOk = 0, searchFailed = 0, searchSkipped = 0;
      const searchTasks = analyses.map((a, i) =>
        limit(async () => {
          const r = await checkSearchUrl(sources[i], a.inferredGroup, { timeout });
          if (r.status === 'SEARCH_PARSE_OK' || r.status === 'SEARCH_HTTP_OK' || r.status === 'SEARCH_RULE_LIKELY_OK') searchOk++;
          else if (r.status.startsWith('SEARCH_FAILED')) searchFailed++;
          else searchSkipped++;
          progress(i + 1, analyses.length, 'Search');
        }),
      );
      await Promise.all(searchTasks);
      success(`Search: ${searchOk} OK, ${searchFailed} failed, ${searchSkipped} skipped`);
    }

    if (warn.length > 0) {
      heading('Warnings');
      for (const w of warn) console.log(`  ⚠ ${w}`);
    }
    if (invalid.length > 0) {
      heading('Invalid');
      for (const iv of invalid) console.log(`  ✖ ${iv}`);
    }
  });

// ── clean-name ──
program
  .command('clean-name')
  .description('仅清洗书源名称')
  .argument('<input>', '输入 JSON 文件路径')
  .option('-o, --out <file>', '输出文件路径', './output/cleaned-names.json')
  .option('--name-mode <mode>', '清洗模式: zh-only | loose', 'zh-only')
  .action(async (input: string, options: Record<string, string>) => {
    heading('Cleaning book source names');

    const { sources } = isRemoteUrl(input)
      ? await readBookSourcesFromUrl(input)
      : readBookSources(input);

    for (const source of sources) {
      const result = cleanBookSourceName(source.bookSourceName ?? '', {
        mode: (['zh-only', 'loose'] as const).includes(options.nameMode as never)
          ? options.nameMode as never
          : 'zh-only',
        keepLatinWhenNeeded: false,
      });
      source.bookSourceName = result.cleaned || source.bookSourceName;
      keyValue(source.bookSourceName ?? '(unnamed)', result.cleaned || '(empty — fallback)');
    }

    writeJsonFile(String(options.out), sources, true);
    heading(`Output: ${options.out}`);
  });

// ── split ──
program
  .command('split')
  .description('仅按分类拆分书源')
  .argument('<input>', '输入 JSON 文件路径')
  .option('-o, --out <dir>', '输出目录', './output/groups')
  .action(async (input: string, options: Record<string, string>) => {
    heading('Splitting book sources by category');

    const { sources, analyses } = isRemoteUrl(input)
      ? await readBookSourcesFromUrl(input)
      : readBookSources(input);

    // Classify each source
    for (let i = 0; i < analyses.length; i++) {
      const cls = classifySource(sources[i], analyses[i]);
      analyses[i].inferredGroup = cls.category;
    }

    const groups = splitByCategory(sources);
    const outDir = String(options.out);
    ensureOutputDir(outDir);

    for (const [key, groupSources] of Object.entries(groups)) {
      writeJsonFile(path.join(outDir, `${key}.json`), groupSources, true);
      keyValue(key, groupSources.length);
    }

    heading(`Output: ${outDir}`);
  });

// ── debug ──
program
  .command('debug')
  .description('单源调试：逐步验证书源的搜索→详情→目录→正文规则')
  .argument('<input>', '包含书源的 JSON 文件路径（取第一个源；多个源可加 --index）')
  .option('-k, --keyword <word>', '搜索关键词（默认使用 ruleSearch.checkKeyWord 或 "斗破苍穹"）')
  .option('-i, --index <n>', '调试输入文件中的第几个源（0-based），默认 0', '0')
  .option('-f, --format <fmt>', '输出格式: json | detailed | summary', 'detailed')
  .option('--timeout <ms>', '请求超时毫秒', '10000')
  .action(async (input: string, options: Record<string, string>) => {
    const { verifyAllRules } = await import('./core/verify-rules.js');
    const { readBookSources } = await import('./core/parse.js');
    const srcIdx = parseInt(options.index || '0', 10);

    const { sources } = isRemoteUrl(input)
      ? await readBookSourcesFromUrl(input)
      : readBookSources(input);
    if (sources.length === 0) {
      console.error('Error: no book sources found in input');
      process.exit(1);
    }

    if (srcIdx >= sources.length) {
      console.error(`Error: index ${srcIdx} out of range (${sources.length} sources)`);
      process.exit(1);
    }

    const source = sources[srcIdx];
    const keyword = options.keyword || undefined;
    const timeout = parseInt(options.timeout || '10000', 10);
    const fmt = options.format || 'detailed';

    console.log(`🐛 Debugging: ${source.bookSourceName || '(unnamed)'}`);
    console.log(`   URL: ${source.bookSourceUrl}`);
    console.log(`   Keyword: ${keyword || '(auto)'}`);
    console.log('');

    const result = await verifyAllRules(source, { keyword, timeout });

    if (fmt === 'summary') {
      console.log(result.summary);
    } else if (fmt === 'detailed') {
      for (const step of result.stages) {
        const icon = step.status === 'RULE_VERIFIED' ? '✅' : step.status === 'RULE_SKIPPED' ? '⏭️ ' : step.status === 'RULE_NOT_CHECKED' ? '⊘' : '❌';
        console.log(`${icon} [${step.stage}] ${step.status}`);
        if (step.url) console.log(`   URL: ${step.url}`);
        if (step.error) console.log(`   Error: ${step.error}`);
        if (step.resultSample) console.log(`   Sample: ${step.resultSample}`);
        if (step.resultCount !== undefined) console.log(`   Count: ${step.resultCount}`);
        if (step.responseSize) console.log(`   Size: ${step.responseSize} bytes`);
        console.log(`   Duration: ${step.duration}ms`);
        console.log('');
      }
      console.log(`⏱ Total: ${result.totalDuration}ms`);
      console.log(`📊 ${result.summary}`);
    } else {
      // JSON format
      console.log(JSON.stringify(result, null, 2));
    }
  });

// ── fetch-url ──
program
  .command('fetch-url')
  .description('从远程 URL 获取书源 JSON，支持多 URL、重定向跟踪、融合去重')
  .argument('<urls...>', '一个或多个远程 URL，空格分隔或用引号包裹多行内容')
  .option('-o, --out <file>', '输出文件路径', './output/fetched-sources.json')
  .option('--format <fmt>', '输出格式: pretty | minified', 'pretty')
  .option('--concurrency <n>', '并发数', '2')
  .option('--timeout <ms>', '请求超时毫秒', '15000')
  .option('--report', '输出详细重定向报告', false)
  .option('--dry-run', '仅打印结果，不写入文件', false)
  .action(async (urls: string[], options: Record<string, string | boolean>) => {
    heading('Fetching remote book sources');
    const { batchFetchAndExtractSources } = await import('./core/fetch-remote.js');
    const { mergeBookSources, formatFusionStats } = await import('./core/fusion.js');

    const timeoutMs = parseInt(String(options.timeout), 10) || 15000;
    const concurrency = parseInt(String(options.concurrency), 10) || 2;
    const outputFormat = String(options.format) === 'minified' ? 'minified' : 'pretty';
    const showReport = Boolean(options.report);

    info(`URLs: ${urls.length}, concurrency: ${concurrency}, timeout: ${timeoutMs}ms`);

    const extract = await batchFetchAndExtractSources(urls, {
      timeoutMs,
      concurrency,
      onProgress: (done, total) => progress(done, total, 'Fetching'),
    });

    // ── Print per-URL results ──
    if (showReport) {
      heading('Per-URL results');
      keyValue('Total URLs', urls.length);
      keyValue('Succeeded', extract.totalValid);
      keyValue('Failed', urls.length - extract.fetchResults.filter(r => r.jsonOk).length);
      console.log('');
      for (const fr of extract.fetchResults) {
        const icon = fr.jsonOk ? '✅' : '❌';
        console.log(`${icon} ${fr.requestedUrl}`);
        console.log(`   Status: ${fr.status} | Redirected: ${fr.redirected} (${fr.redirectCount})`);
        console.log(`   Resolved: ${fr.resolvedUrl}`);
        if (fr.contentType) console.log(`   Content-Type: ${fr.contentType}`);
        console.log(`   Body: ${fr.body.length} bytes | Sources: ${fr.sourceCount}`);
        if (fr.error) console.log(`   Error: ${fr.error}`);
        if (fr.validationErrors.length > 0) console.log(`   Validation: ${fr.validationErrors.join('; ')}`);
        console.log('');
      }
    }

    // ── Fusion ──
    if (extract.allSources.length > 0) {
      heading('Fusion results');
      const urlResults = extract.fetchResults.map(fr => ({
        sourceUrl: fr.requestedUrl,
        sources: fr.data && fr.jsonOk
          ? (Array.isArray(fr.data) ? fr.data : [fr.data])
          : [],
      }));

      const fusion = mergeBookSources(urlResults);
      console.log(formatFusionStats(fusion.stats));

      if (fusion.conflicts.length > 0) {
        info('Conflicts:');
        for (const c of fusion.conflicts.slice(0, 10)) {
          console.log(`   Key: ${c.dedupKey}`);
          console.log(`   Kept: ${c.keptName} (${c.keptUrl})`);
          console.log(`   Removed: ${c.removedName} (${c.removedUrl})`);
          console.log(`   Diffs: ${c.fieldDiffs.join(', ')}`);
          console.log('');
        }
        if (fusion.conflicts.length > 10) {
          console.log(`   ... and ${fusion.conflicts.length - 10} more`);
        }
      }

      // ── Write output ──
      if (!options.dryRun) {
        const outPath = String(options.out);
        writeJsonFile(outPath, fusion.mergedSources, outputFormat === 'pretty');
        success(`Output: ${outPath}`);
        info(`Total: ${fusion.stats.finalMergedCount} merged book sources`);
      }
    } else {
      warn('No valid book sources found from any URL');
    }
  });

// ── release ──
program
  .command('release')
  .description('完整发布流程：冻结源码 → 安装 → 类型检查 → 构建 → 测试 → 清单 → 验证')
  .option('--audit-dir <dir>', '审计证据输出目录', 'audit-evidence')
  .option('--allow-dirty', '允许工作区有未提交修改（产物标记 non-release）', false)
  .option('--skip-install', '跳过 pnpm install', false)
  .action(async (options: Record<string, string | boolean>) => {
    const { runReleasePipeline } = await import('./release/release-pipeline.js');
    const result = await runReleasePipeline({
      auditDir: String(options.auditDir),
      allowDirty: Boolean(options.allowDirty),
      skipInstall: Boolean(options.skipInstall),
    });

    if (result.success) {
      console.log(`\n✅ Release pipeline PASSED — Build ID: ${result.buildIdentity.buildId}`);
      process.exit(0);
    } else {
      console.error(`\n❌ Release pipeline FAILED — ${result.errors.length} error(s):`);
      for (const e of result.errors) console.error(`   • ${e}`);
      process.exit(1);
    }
  });

// ── verify ──
program
  .command('verify')
  .description('验证审计证据目录的完整性')
  .argument('[audit-dir]', '审计证据目录路径', 'audit-evidence')
  .action(async (auditDir: string) => {
    const { verifyAuditEvidence } = await import('./release/verify.js');
    const report = verifyAuditEvidence(auditDir);

    console.log(`\n📋 构建证据验证报告`);
    console.log(`──────────────────`);
    let allOk = true;
    for (const check of report.checks) {
      const icon = check.passed ? '✅' : '❌';
      console.log(`  ${icon} ${check.name}: ${check.detail}`);
      if (!check.passed) allOk = false;
    }
    console.log(`\n${allOk ? '✅ 验证通过' : '❌ 验证失败'}${report.passed ? ' — 完整性确认' : ' — 发现不一致'}`);
    process.exit(allOk ? 0 : 1);
  });

program.parse();
