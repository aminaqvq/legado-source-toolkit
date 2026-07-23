# P0 测试与验收矩阵

> 最终判定基于 `reports/p0-remediation/final-*.log`。`RUN_ONLINE_TESTS` 在所有最终命令前均被清除。

## 最终命令

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm typecheck` | PASS | `final-typecheck.log` |
| `pnpm web:typecheck` | PASS | `final-web-typecheck.log` |
| `pnpm desktop:typecheck` | PASS | `final-desktop-typecheck.log` |
| `pnpm lint` | PASS（0 errors，154 既有 warnings） | `final-lint.log` |
| `pnpm test` | PASS：87 files passed、1 skipped；858 tests passed、5 skipped | `final-test.log` |
| `pnpm build` | PASS | `final-build.log` |
| `pnpm web:build` | PASS | `final-web-build.log` |
| `pnpm desktop:build` | PASS | `final-desktop-build.log` |
| `pnpm test:e2e` | PASS：39 passed | `final-e2e.log` |
| `pnpm test:desktop` | PASS：4 files / 8 tests | `final-desktop-test.log` |
| `git diff --check` | PASS | `final-git-diff-check.log` |

## P0 定向验证

| P0 | 定向测试 / 代码证据 | 状态 |
| --- | --- | --- |
| P0-01 | `regex-zero-length`、`regex-redos-timeout`、`rule-engine`：45 passed；同步 selector 使用 Worker + SharedArrayBuffer 的 250ms 硬截止 | PASS（本轮新增兼容性回归） |
| P0-02 | `snapshot-nested-immutability`、`snapshot-byte-immutability` | PASS |
| P0-03 | `snapshot-content-hash` 与 validation/snapshot 回归 | PASS |
| P0-04 | SSRF 分类、DNS pinning 与 redirect helper 测试通过；但没有本地双 origin 的完整 redirect 链路测试 | FAIL（验证缺口） |
| P0-05 | `dedupe-transitive-safety`、`dedupe-order-independence`、dedupe 回归 | PASS |
| P0-06 | `http-header-injection`：CR/LF/NUL/保留头/非 Latin-1 值拒绝 | PASS |
| P0-07 | Node `http`/`https` parser、压缩与大小限制实现存在；未提供题目要求的本地 chunked/gzip/deflate/br/keep-alive/冲突 framing 协议测试 | FAIL（验证缺口） |
| P0-08 | `server-bind-auth`、`server-route-auth-coverage`、`server-token-redaction` | PASS |
| P0-09 | 原失败网络测试均改为注入 fake transport；全量 `pnpm test` 为 0 failed | PASS |

## 结论

虽然全量命令均通过，但 P0-04 与 P0-07 缺少合同要求的离线端到端 Transport 协议验证。因此不能声称 `P0_IMMEDIATE_REMEDIATION = PASS`。
