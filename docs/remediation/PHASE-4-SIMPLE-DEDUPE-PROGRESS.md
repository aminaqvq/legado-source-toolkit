# Phase 4 — Simple Dedupe Progress

- Branch: `sync-main` (ahead of `origin/main`)
- Baseline commit: `8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Workspace: dirty before Phase 4. Existing Phase 1–3, desktop, audit and test changes were preserved; no reset, clean, broad formatter or commit was run.

## Prerequisite gates

```text
PHASE_1_VALIDATION_RETENTION = PASS
PHASE_2_SIMPLE_PANEL = PASS
PHASE_3_REEXPORT = PASS
UNKNOWN_DEFAULT_EXCLUSION_FIXED = YES
VALIDATION_SNAPSHOT_COMPLETE = YES
REEXPORT_NETWORK_CALLS = 0
SNAPSHOT_IMMUTABLE = YES
OLD_EXPORTS_PRESERVED = YES
```

## Audit

- Legacy engine `src/core/dedupe.ts` supports `none`, `exact`, `url`, `conservative`, `host`, `aggressive`, `rule-fingerprint`.
- `exact` is only trimmed/lowercased URL text; `url` uses `getUrlKey()`.
- Legacy ranking is score-first and falls back to array index; legacy numeric `groupId` is not stable across input rearrangement.
- Old reexport only implemented `keep-all` and score/index URL removal; it rejected `comprehensive-best`.
- Old decisions were report-local index records. Phase 4 decisions are stable-id, snapshot-bound records in `<resultDir>/dedupe-decisions.json`.

## Checkpoints

| Checkpoint | Status | Evidence |
| --- | --- | --- |
| 1. Gates, audit and baseline | Complete | Phase 1–3 reports read; baseline type/build/E2E passed; pre-existing full-suite SSRF/mock failures recorded. |
| 2. RED tests | Complete | `tests/dedupe-v2.test.ts` first failed because the module did not exist. |
| 3–5. Modes, URL key, ranking, confidence | Complete | `src/core/dedupe-v2.ts`; group IDs hash algorithm/mode/source IDs; URL key is comparison-only; status-first pure ranking. |
| 6. Decisions/API | Complete | Atomic controlled decision file, result-directory summary/groups/detail/PUT/DELETE APIs, stale checks and no network calls. |
| 7. Results UI | Complete | Reexport panel displays all three Chinese modes, preview counts, evidence, member status/rank and manual recommendation/keep-all/not-duplicate actions. |
| 8. 4,000 offline regression | Complete | 4,000-source test verifies 3,800 eligible input, keep-all 3,800, same-url/comprehensive 3,780, zero fetch calls. |
| 9. Complete regression | Complete with pre-existing failures | Focused suite, typechecks, lint, builds and offline E2E pass; `pnpm test` has 689 pass / 43 pre-existing network/mock failures / 5 skipped. |

## Security/performance fixes during review

- Candidate generation changed from all-source O(n²) scanning to keyed buckets and O(n) star connections per bucket.
- Persisted decisions include `dedupeMode`, preventing a keep-all decision silently affecting comprehensive mode.
- Snapshot sanitation now redacts credentials encoded inside Legado `header` JSON before persistence.

## Phase 4 files

- `src/core/dedupe-v2.ts` — pure offline model, evidence, rank, decision application, stable groups/events.
- `src/core/snapshot-reexport.ts` — applies plan to offline preview/export; manifests and atomic decision persistence.
- `src/server/routes/results.ts`, `src/server/routes/jobs.ts` — result/job reexport compatibility and controlled decision API.
- `src/contracts/simple-process-options.ts` — legacy dedupe migration.
- `web/lib/api-client.ts`, `web/pages/ResultsPage.tsx` — Chinese reexport preview/groups and manual actions.
- `src/core/validation-retention.ts` — header JSON credential redaction.
- `tests/dedupe-v2.test.ts`, `tests/dedupe-regression.test.ts`, `tests/snapshot-reexport*.test.ts`, `tests/validation-retention.test.ts`, `tests/simple-process-options.test.ts` — offline regression coverage.

## Focused verification

```text
pnpm exec vitest run tests/simple-process-options.test.ts tests/dedupe-v2.test.ts tests/dedupe-regression.test.ts tests/snapshot-reexport.test.ts tests/snapshot-reexport-api.test.ts tests/validation-retention.test.ts
6 files / 41 tests passed
pnpm typecheck = 0
pnpm web:typecheck = 0
pnpm lint = 0 errors / 171 existing warnings
pnpm build = 0
pnpm web:build = 0
pnpm test:e2e = 0 (32 local/offline tests)
```

## Final verification

- `pnpm typecheck`: exit 0.
- `pnpm web:typecheck`: exit 0.
- `pnpm lint`: exit 0; 171 existing warnings and no errors.
- Focused Phase 4 suite: 7 files / 51 tests pass.
- `pnpm test`: exit 1; 689 passed / 43 pre-existing fetch-remote, batch-validate and single-source-lab SSRF/mock failures / 5 skipped.
- `pnpm build`: exit 0.
- `pnpm web:build`: exit 0.
- `pnpm test:e2e`: exit 0; 32 local/offline Playwright tests pass.
- `git diff --check`: no whitespace error; Git emitted existing LF/CRLF warnings only.

## Final status

```text
PHASE_4_SIMPLE_DEDUPE = FAIL
```

The offline snapshot reexport implementation and its focused regression suite are complete, but the strict phase contract is not fully met: no Phase-4-specific browser E2E exercises the full duplicate decision workflow, and the fresh network-validation `/api/process` path intentionally retains the legacy dedupe engine rather than forcing the new snapshot-only model. No later-stage scope was entered.

## 收口阶段（Phase 4B）

- 当前分支：`sync-main`（`ahead 4`）；当前 commit：`8e6272d`。
- 修改前工作区已 dirty：27 个 tracked 文件、多个阶段实现与测试目录未提交；已保留，未执行 reset/clean/commit。
- `/api/process`：`src/server/routes/process.ts` 将 `simpleOptions` 经 `toInternalProcessOptions()` 映射为 legacy `dedupeLevel`（`keep-all → none`、`same-url-best → url`；`comprehensive-best` 当前拒绝），随后调用 `processSources()`。
- legacy 入口：`src/core/process.ts` 在构建 Validation Snapshot 前调用 `dedupeSources()`，并将结果写回 `analysis.kept`；它还以该字段筛选 batch deep validation 与 legacy `finalSources`。
- 新入口：`src/core/snapshot-reexport.ts` 的 `createExportProfile()` / `reexportFromSnapshot()` 使用 `dedupe-v2`，持久化 profile、manifest 与 export-index，且 `networkPolicy` 固定为 `forbid`。
- 基线：`pnpm typecheck`、`pnpm web:typecheck`、`pnpm lint`（0 errors/171 warnings）、`pnpm build`、`pnpm web:build`、`pnpm test:e2e`（32 passed）均通过。`pnpm test` 维持既有 43 个 SSRF/mock 失败：6 files failed、46 passed、1 skipped；689 passed、5 skipped。
- 检查点 1：**Complete**。下一步先添加能证明首次处理缺少 snapshot-v2 export 的 RED 测试，再实施统一链路。
- 检查点 2–5：**Complete（定向验证待完整回归）**。新增 `tests/initial-export.test.ts` 先验证旧实现缺少 `initialExport`（RED），随后确认首次路径原子保存完整 snapshot、创建 ExportProfile/manifest/index，并由 `reexportFromSnapshot(..., networkPolicy: 'forbid')` 生成首次结果；相同 profile 的第二次 reexport `contentHash` 与 sources 内容相同。`tests/simple-process-options.test.ts` 确认普通面板配置不再输出 legacy `dedupeLevel`，`comprehensive-best` 可由 API 接受。
- 审查修复：snapshot 现在记录 `hardFilterPassed`，scope、dedupe-v2、preview 与 reexport 均尊重它，已过滤成员仍保留在 snapshot 而不会被重新导出；Legado compatibility 已移入 snapshot 导出变换；已删除绕过 snapshot-v2 的 `POST /api/jobs/:id/export` 旧端点。
- 本轮定向结果：`pnpm typecheck` 通过；7 个 Vitest 文件、43 个测试通过；`git diff --check` 无 whitespace error。完整 `pnpm test` 仍为 43 个已存在 SSRF/mock 失败（691 passed / 5 skipped），未新增本轮失败；`pnpm test:e2e` 为 32 passed。
- 阶段四收口完成：`tests/initial-export-parity.test.ts` 已验证首次处理 4,000 条三模式 parity（`keep-all=3,800`，`same-url-best=3,780`，`comprehensive-best=3,780`）、离线 replay parity 与 post-snapshot `fetch=0`；`tests/export-failure-recovery.test.ts` 已验证首次 ExportRun 写入失败后快照可恢复；`e2e/fullstack-e2e.spec.ts` Scene 3D 已在真实本地 Fastify/Vite UI 中验证查看重复组、选择“全部保留”、生成后续离线 ExportRun，并确认历史中原 1 条导出和新的 2 条导出同时存在。
- 收口验证：`pnpm typecheck`、`pnpm web:typecheck`、`pnpm lint`（0 errors / 174 existing warnings）、`pnpm build`、`pnpm web:build`、`pnpm test:e2e`（35 local/offline tests）通过。`.github/workflows/ci.yml` 现会在 E2E 前安装 Chromium，避免干净 GitHub runner 缺少 Playwright 浏览器。`pnpm test` 为 694 passed / 43 failed / 5 skipped；失败仍集中于 6 个既有 `fetch-remote*`、`batch-validate`、`single-source-lab` SSRF/mock 兼容性套件，未涉及本阶段改动或新增 E2E。

## 收口最终状态

```text
PHASE_4_SIMPLE_DEDUPE = PASS
USER_DEDUPE_MODES = PASS
KEEP_ALL_COUNT_PRESERVED = YES
SAME_URL_MODE_SAFE = YES
COMPREHENSIVE_HIGH_ONLY = YES
DEDUPE_NETWORK_CALLS = 0
DEDUPE_SNAPSHOT_MUTATIONS = 0
DECISION_PERSISTENCE = PASS
RESTART_RECOVERY = PASS
FOUR_THOUSAND_SOURCE_TEST = PASS
OFFLINE_E2E = PASS
FRESH_PROCESS_USES_SNAPSHOT_PIPELINE = YES
LEGACY_DEDUPE_USED_BY_WEB = NO
INITIAL_REEXPORT_PARITY = PASS
POST_SNAPSHOT_NETWORK_CALLS = 0
```

Phase 4 stops here. No Phase 5 URL rewrite implementation was entered.
