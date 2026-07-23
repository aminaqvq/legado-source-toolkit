# Phase 5 — Safe URL Rewrite Progress

- Started: 2026-07-20
- Branch: `sync-main` (`ahead 4` of `origin/main`)
- Commit at start: `8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Workspace: dirty before Phase 5. Existing tracked and untracked work remains preserved; no reset, clean, checkout, broad formatting, deletion, commit, or external validation was performed.

## Prerequisite gate

```text
PHASE_1_VALIDATION_RETENTION = PASS
PHASE_2_SIMPLE_PANEL = PASS
PHASE_3_REEXPORT = PASS
PHASE_4_SIMPLE_DEDUPE = PASS
FRESH_PROCESS_USES_SNAPSHOT_PIPELINE = YES
LEGACY_DEDUPE_USED_BY_WEB = NO
INITIAL_REEXPORT_PARITY = PASS
POST_SNAPSHOT_NETWORK_CALLS = 0
SNAPSHOT_IMMUTABLE = YES
```

Evidence: the final closure section of `docs/remediation/PHASE-4-SIMPLE-DEDUPE-PROGRESS.md` lines 104–122 supersedes its earlier in-progress/failure record.

## Audit

- `src/core/process.ts:518–525` has the only direct legacy assignment of `normalizedUrl` to `bookSourceUrl`, guarded by `writeNormalizedUrl`; simple Web options explicitly set it to `false`.
- `src/core/normalize-url.ts` is comparison/analysis normalization only. It trims decorations, removes trailing slash, and adds `https://` for scheme-less domains. It is therefore not suitable for export write-back.
- The immutable validation snapshot retains `originalSource` and `originalUrl`; snapshot-v2 reexport originally copied `originalSource` and had no URL rewrite path.
- Snapshot-v2 dedupe remains comparison-only and runs before the new final export-copy URL selection.
- Existing full-chain validation supports search, detail, TOC, and content. It remains an explicit validation operation, never an implicit reexport operation.

## Checkpoints

| Checkpoint | Status | Evidence |
| --- | --- | --- |
| 1. Gate/audit/baseline | Complete | All prerequisite markers confirmed; baseline commands recorded below. |
| 2. RED tests | Complete | Initial tests failed on absent candidate module and unsupported `safeUrlRewrite`. |
| 3. Candidate/state model | Complete | `src/core/url-rewrite.ts` has immutable original URL state, conservative candidate generation, assessment/status/reason/evidence models, TTL/stale checks, and atomic persistence. |
| 4. Export integration | Complete | `snapshot-reexport.ts` applies only current `verified-safe` candidates to exported copies; no assessment, rejected, unknown, stale, or disabled profile keeps original URL. |
| 5. API/UI | Complete | Result-directory preview/summary/list/detail endpoints, a bounded asynchronous validation task with status/cancel route, persisted recovery, Chinese safe-address option, explicit validation control, live status and no force-write control are present. |
| 6. Full Phase 5 validation | In progress | Candidate/full-chain/security/stale/persistence/dedupe/API/4,000 tests and SSRF suite pass after fail-closed fixes. Full unit suite retains recorded unrelated SSRF/mock failures; UI E2E exercises the safe-address control with routed local responses, but no browser run performs a real local-server full-chain URL validation because SSRF policy intentionally rejects loopback targets. |

## Modified files

- `src/core/url-rewrite.ts` — conservative candidate generation, assessment models, original/candidate same-condition full-chain evidence, SSRF re-checks, stale checks, atomic persistent store, tamper-resistant export selection and summaries.
- `src/core/verify-rules.ts` — full-chain request helper now uses the IP-binding `secureFetch` transport for every request and redirect hop.
- `src/core/snapshot-reexport.ts` — `safeUrlRewrite` profile option, offline assessment read, export-copy-only URL application, manifest summary/events and actual-output-only invariants.
- `src/server/routes/results.ts` — result-directory candidate preview, summary/list/detail, bounded asynchronous validation task/status/cancel and persisted assessment endpoints.
- `web/lib/api-client.ts`, `web/pages/ResultsPage.tsx` — Chinese safe-address option, summary, explicit validation control, live task status and cancellation.
- `tests/url-rewrite-*.test.ts`, `e2e/pages.spec.ts` — candidate, full-chain regression/unknown paths, SSRF, rollback, stale, tamper handling, API recovery/task boundaries, dedupe isolation, snapshot immutability, zero-network offline reexport, 4,000-source regression and UI control coverage.

## Baseline and focused verification

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | pass |
| `pnpm web:typecheck` | 0 | pass |
| `pnpm lint` | 0 | 0 errors; 174 existing warnings |
| `pnpm test` baseline | 1 | 694 passed / 43 pre-existing SSRF/mock compatibility failures / 5 skipped |
| `pnpm exec vitest run tests/url-rewrite-candidate.test.ts tests/url-rewrite-export.test.ts tests/url-rewrite-persistence.test.ts tests/snapshot-reexport.test.ts` | 0 | 4 files / 18 tests pass |

## Final verification and remaining gate

- 本轮审计发现 `new URL(...).toString()` 会折叠 `.`/`..` 和 `%2e` 路径段；这超出候选生成“不得改变路径、不得重写不确定百分号编码”的范围。`generateConservativeUrlRewriteCandidate()` 现对这类输入返回 `unchanged` 且无候选，保持原地址；对应 RED→GREEN 测试已加入 `tests/url-rewrite-candidate.test.ts`。
- `pnpm exec vitest run tests/url-rewrite-candidate.test.ts tests/url-rewrite-validation.test.ts tests/url-rewrite-security.test.ts tests/url-rewrite-persistence.test.ts tests/url-rewrite-export.test.ts tests/url-rewrite-stale.test.ts tests/url-rewrite-dedupe-isolation.test.ts tests/url-rewrite-api.test.ts tests/url-rewrite-4000.test.ts tests/security/ssrf.test.ts`: **10 files / 98 tests passed**。
- `pnpm typecheck`、`pnpm web:typecheck`、`pnpm lint`（0 errors / 176 existing warnings）、`pnpm build`、`pnpm web:build`、`pnpm test:e2e`（**36 isolated local tests**）和 `git diff --check`：通过。
- `pnpm test`: **757 passed / 43 failed / 5 skipped**。六个失败文件仍为已有的 SSRF/mock 兼容性套件（`fetch-remote*`、`batch-validate`、`single-source-lab`）；Phase 5 定向测试全部通过。
- 验证 API、任务生命周期、持久化、回滚、stale、4,000 条离线回归、快照不可变、重导出零网络与 UI 控件均有定向测试。受控浏览器 E2E 使用 server-only test validator 经过真实候选任务和持久化路径，再生成开启/关闭安全选项的离线导出；生产 API 无法注入该验证器、URL、状态或路径，生产 SSRF 策略未降低。
- E2E 使用动态 loopback API/Vite 端口且 URL rewrite job 绑定 result directory，不能跨目录读取或取消。真实公共书源从未访问。

```text
PHASE_5_SAFE_URL_REWRITE = PASS
```
