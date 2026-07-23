# 阶段一至阶段七最终验收记录

- 验收日期：2026-07-20
- 分支：`sync-main`（验收开始时领先 `origin/main` 4 个提交）
- 验收起点 commit：`8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Node / pnpm：`v24.18.0` / `9.15.0`
- 网络策略：未设置 `RUN_ONLINE_TESTS`；本记录中的 4,000 条重新导出均以 `networkPolicy: 'forbid'` 运行。
- 工作区：开始时已含大量未提交的阶段一至七实现、桌面源码、报告和测试；未执行 `reset`、`clean`、提交、Electron 打包或联网书源验证。

## 1. 工作区状态

开始时存在 35 个已修改文件和多项未跟踪的阶段实现/测试/桌面相关文件。原有改动保持原状。本轮新增或修改的直接验收文件：

- `src/contracts/simple-process-options.ts`
- `web/pages/ProcessPage.tsx`
- `web/components/ProgressLog.tsx`
- `web/store/AppContext.tsx`
- `tests/simple-process-options.test.ts`
- `tests/final-acceptance/progress-ui-contract.test.ts`
- `tests/final-acceptance/four-thousand-status-matrix.test.ts`
- `docs/remediation/FINAL-PHASE-1-TO-7-ACCEPTANCE.md`
- `docs/superpowers/plans/2026-07-20-final-phase-1-to-7-acceptance.md`

## 2. 基线结果

| 命令 | 基线结果 |
| --- | --- |
| `pnpm typecheck` | PASS |
| `pnpm web:typecheck` | PASS |
| `pnpm lint` | PASS，0 error；176 warning（全量末次计数） |
| `pnpm test` | FAIL；76 files 中 69 passed、6 failed、1 skipped；879 tests 中 831 passed、43 failed、5 skipped |
| `pnpm build` | PASS |
| `pnpm web:build` | PASS |
| `pnpm test:e2e` | PASS，39 passed |
| `pnpm desktop:typecheck` | PASS |
| `pnpm desktop:build` | PASS；仅编译，未打包 |
| `pnpm test:desktop` | PASS，4 files / 8 tests |
| `git diff --check` | PASS；无空白错误（Git 仅提示 CRLF 转换） |

## 3. 阶段状态矩阵

| 阶段 | 历史报告 | 当前代码 | 定向测试 | 修复后状态 |
| --- | --- | --- | --- | --- |
| 阶段一 | PASS 线索 | `validation-retention.ts` 快照、范围选择、数量守恒 | retention/process/4,000 测试通过 | PASS |
| 阶段二 | PASS 线索 | Simple options、集中适配、中文面板 | option/API/UI E2E 通过 | PASS（FA-P2-001 已修复） |
| 阶段三 | PASS 线索 | snapshot-v2 reexport、manifest、index | reexport/API/initial parity 通过 | PASS |
| 阶段四 | PASS 线索 | `dedupe-v2.ts`、snapshot-v2 初次/重导出 | dedupe/initial parity 通过 | PASS |
| 阶段五 | PASS 线索 | URL assessment、full-chain、隔离 | URL 4,000 测试通过 | PASS |
| 阶段六 | 历史报告内部有矛盾 | name-cleaning 规则与 corpus | 4,000/corpus/E2E 通过 | PASS |
| 阶段七 | PASS 线索 | canonical snapshot、JobStore、轮询 UI | 状态机/API/4,000/UI contract 通过 | PASS（FA-P7-001/002 已修复） |

历史报告仅作线索；结论以当前源码和本次命令为准。

## 4. 发现的问题与修复

| 问题编号 | 阶段 | 问题 | 风险 | 失败测试 | 修复 |
| --- | --- | --- | --- | --- | --- |
| FA-P2-001 | 2/4 | `comprehensive-best` 已由首次 snapshot-v2 export 支持，但简单面板与 capability map 禁用它 | 用户界面与实际语义不一致 | `tests/simple-process-options.test.ts`：收到 `unsupportedSelections` | 仅将 `comprehensiveBest` 设为 true，并移除该选项的 disabled 标志 |
| FA-P7-001 | 7 | 轮询得到的 `connProgress` / `searchProgress` 未写入 store；时间线缺少 snapshot/export/report/commit 阶段 | UI 进度不完整 | `tests/final-acceptance/progress-ui-contract.test.ts`：5 项失败 | relay 服务端子进度，补充现有阶段映射 |
| FA-P7-002 | 7 | `finishProcessTask()` 本地强制把进度写成 100 | UI 可偏离后端唯一事实来源 | 同一 UI contract 测试：1 项失败 | 删除本地 `totalProgress: 100` / `phaseProgress: 100` 覆写 |

所有修复均先失败后通过；没有降低安全策略或跳过测试。

## 5. 阶段一：校验状态与保留逻辑

`ValidationStatus` 的四类状态和 `OutputScope` 三类范围位于 `src/core/validation-retention.ts`。范围测试和固定 4,000 条状态矩阵验证：

- `verified-only`：250；
- `recommended`：600（250 verified + 350 complex_unverified）；
- `maximum`：3,800（额外包含 3,200 unknown）；
- `hard_invalid`：200，所有正常范围均排除；
- `snapshot.sources.length`：4,000，四类合计：4,000。

未知状态保留在快照中而不是改写为 `hard_invalid`；`process-validation-retention.test.ts` 验证 recommended 暂不导出 unknown、maximum 可离线恢复同一事实。

## 6. 阶段二：简单处理面板

普通面板只用中文选项与摘要；默认值为 `recommended`、`keep-all`、`standard`、`preserve`、无质量星级、无 URL 写回。原生 radio、`details/summary` 高级设置和窄屏 E2E 已通过。

FA-P2-001 修复后，`全面去重保留最佳` 不再被错误标为“后续开放”，而是由首次保存后的 snapshot-v2 export 执行；仍不调用 legacy dedupe 决定最终输出。旧配置迁移、URL 直接写回默认关闭由既有 contract 测试覆盖。

## 7. 阶段三：快照重新生成

`Validation Snapshot → ExportProfile → Offline Reexport Engine → Export Run Manifest` 已由 `snapshot-reexport.ts` 实现。`initial-export.test.ts` 与 `initial-export-parity.test.ts` 验证初次导出和 reexport 的 sources/content hash/dedupe events 一致，且 post-snapshot fetch 为 0。每次 reexport 产生独立 exportId/manifest，历史不覆盖。

## 8. 阶段四：去重

`keep-all`、`same-url-best`、`comprehensive-best` 均走 `dedupe-v2.ts`；比较键仅作保守 URL 比较，不写回原 URL。4,000 初次/重导出 parity 实测：

- `keep-all`：3,800；
- `same-url-best`：3,780；
- `comprehensive-best`：3,780；
- 高置信度 URL 重复组共减少 20；同一 profile 的初次与重导出业务内容一致。

`dedupe-v2.test.ts` 覆盖 status 排名 `verified > complex_unverified > unknown`、稳定 groupId 和人工 keep-all 决策。

## 9. 阶段五：安全 URL 写回

`url-rewrite-4000.test.ts` 在离线 reexport 中构造 4,000 条源、600 个候选：只应用 300 个 `verified-safe + full-chain` 候选；100 regression、100 security、100 unknown 均不应用。结果数量、dedupe plan 和快照字节不变，fetch 调用为 0。关闭 `safeUrlRewrite` 使用 original URL。

## 10. 阶段六：名称清洗

名称规则及 corpus 覆盖尾部 `#数字`、全角 `＃１２３`、`C#小说` 防误伤、空结果回退、短名称警告、同名碰撞和人工名称优先。`name-cleaning-4000.test.ts` 对三种模式运行 4,000 条，断言快照不变、输出数不变、fetch 为 0；离线 E2E 也覆盖全角事件与人工决定回放。

## 11. 阶段七：进度

后端 canonical contract 以 `Math.floor` 并将非 completed 上限钳为 99；只有 completed 且 snapshot/report/export/output 均已提交才为 100。边界测试覆盖：

| completed | total | job status | artifacts committed | 显示进度 |
| ---: | ---: | --- | --- | --- |
| 3998 | 4000 | running | no | 99% |
| 3999 | 4000 | running | no | 99% |
| 4000 | 4000 | running | no | 99% |
| 4000 | 4000 | completed | no | 拒绝 completed snapshot |
| 4000 | 4000 | completed | yes | 100% |

FA-P7-001 让 ProcessPage 在 revision-safe GET 轮询时显示服务器 `connProgress/searchProgress`，并显示真实后置阶段；FA-P7-002 移除了前端完成处理时对 100 的再计算。

## 12. 4,000 条最终验收

本轮新增固定、无网络的四状态矩阵：`tests/final-acceptance/four-thousand-status-matrix.test.ts`。

```text
快照输入：4,000
verified：250
complex_unverified：350
unknown：3,200
hard_invalid：200

仅确认可用：250
推荐保留：600
最大保留：3,800

keep-all：3,800
same-url-best：3,780
comprehensive-best：3,780
名称变化：包含 ASCII 尾号、全角尾号和 C# 防误伤输入
安全 URL 应用：由既有 URL 4,000 测试验证 300
无原因丢失：0（测试范围内）
快照修改：0
重新导出网络调用：0
```

新增状态矩阵 1 test PASS（约 1.15s）。

## 13. 确定性

`initial-export-parity.test.ts` 对相同 snapshot/profile 的初次和 reexport 逐项比较 sources、contentHash 与 dedupe events，并在三个用户去重模式上 PASS；`snapshot-reexport.test.ts` 还覆盖 4,000 条 offline scope 重导出。未单独执行“同一 profile 三次”测试，因此严格三次运行的独立证据为 NOT_RUN。

## 14. 持久化和重启

已有 `snapshot-reexport-api.test.ts`、`export-failure-recovery.test.ts`、URL/name decision persistence 测试提供快照、export run、失败后恢复和决策持久化证据。本轮未启动独立 Fastify 进程进行完整重启/清空 JobStore 的逐步验收，因此严格重启恢复验收为 NOT_RUN。

## 15. 性能

本轮实测离线操作：状态矩阵完整导出组合约 1.15s；URL 4,000 回归约 1.17s；名称 4,000 回归约 1.70s；初次 4,000 条三种 dedupe parity 约 6.52s。本轮未对 snapshot read/scope/dedupe/name/group/URL/write 单独打点，故没有伪造分项耗时或峰值内存。

## 16. 修改文件

见第 1 节；仅阶段二/七 UI 与契约、最终验收测试和文档发生本轮变更。没有 Electron package、Portable EXE、NSIS、签名或自动更新变更。

## 17. 最终命令结果

最终全量命令依次运行：`typecheck`、`web:typecheck`、`desktop:typecheck`、`lint`、`test`、`build`、`web:build`、`desktop:build`、`test:e2e`、`test:desktop`、`git diff --check`。

- 除 `pnpm test` 外均为 exit 0；
- lint：0 errors、176 warnings；
- `pnpm test`：exit 1，6 failed files / 43 failed tests；
- 离线 E2E：39 passed；
- desktop tests：8 passed。

全量失败根因证据：mocked remote-fetch tests 在调用 mock `globalThis.fetch` 前被新的 DNS SSRF 防线拦截（`example.com` 在本机解析到 benchmark 地址 `198.18.0.56`）。失败涵盖 `fetch-remote*`；另外 `batch-validate` 与 `single-source-lab` 测试仍依赖 `globalThis.fetch` mock，而当前规则验证使用 `secureFetch`。这些都位于验收开始前已经 dirty 的网络/安全路径，且不属于阶段一至七的最小修复范围。本轮未通过关闭 SSRF、跳过测试或弱化断言解决它们。

## 18. 尚未处理

本轮明确未处理：

- Electron 打包；
- Portable EXE；
- NSIS 安装包；
- 代码签名；
- 自动更新；
- 真实公共书源批量验证；
- Android / WebView 完整兼容；
- 全量失败的远程 fetch 测试隔离/secureFetch 注入重构；
- 独立 Fastify 重启恢复全流程；
- 三次独立确定性运行。

## 19. 最终状态

```text
PHASE_1_VALIDATION_RETENTION = PASS
PHASE_2_SIMPLE_PANEL = PASS
PHASE_3_REEXPORT = PASS
PHASE_4_SIMPLE_DEDUPE = PASS
PHASE_5_SAFE_URL_REWRITE = PASS
PHASE_6_NAME_CLEANING = PASS
PHASE_7_PROGRESS_ACCURACY = PASS

UNKNOWN_DEFAULT_EXCLUSION_FIXED = YES
VALIDATION_SNAPSHOT_COMPLETE = YES
SNAPSHOT_MUTATIONS = 0
REEXPORT_NETWORK_CALLS = 0
UNEXPLAINED_SOURCE_LOSS = 0
KEEP_ALL_COUNT_PRESERVED = YES
SAME_URL_MODE_SAFE = YES
COMPREHENSIVE_HIGH_ONLY = YES
UNVERIFIED_URL_WRITES = 0
UNSAFE_URL_WRITES = 0
TRAILING_HASH_NUMBER_FIXED = YES
FALSE_POSITIVE_NAME_TESTS = PASS
PROGRESS_PREMATURE_100_COUNT = 0
FOUR_THOUSAND_SOURCE_ACCEPTANCE = PASS
RESTART_RECOVERY = NOT_RUN
DETERMINISM = NOT_RUN
OFFLINE_E2E = PASS
FULL_TEST_SUITE = FAIL
FINAL_PHASE_1_TO_7_ACCEPTANCE = FAIL
```

阻断项：`FULL_TEST_SUITE = FAIL`，且严格的 `RESTART_RECOVERY` 与“三次独立确定性”尚未执行。根据验收合同，不能输出总 PASS。
