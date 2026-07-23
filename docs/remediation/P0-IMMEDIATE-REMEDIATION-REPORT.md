# P0 Immediate Remediation 报告

## Executive Summary

本报告按 P0 合同记录 RED/GREEN、实现与验证证据。当前处于修改前基线和计划完成阶段；`P0_IMMEDIATE_REMEDIATION = FAIL`，原因是完整测试有 43 项失败，九项 P0 尚未修复。

## P0-01

### Finding

待实施。已确认 `selector-regex.ts` 动态 `RegExp.exec` 循环缺少零长度推进和资源限制。

### Root cause

`src/core/rule-engine/selector-regex.ts:61-68`。

### Result

OPEN。

## P0-02

### Finding

待实施。重导出工作对象浅复制，兼容性修复会原地变更嵌套规则对象。

### Root cause

`src/core/snapshot-reexport.ts:264-272` 调用 `autoFixLegadoIssues()`。

### Result

OPEN。

## P0-03

### Finding

待实施。快照 hash 未覆盖所有影响导出结果的字段，读取时未重算 hash。

### Root cause

`src/core/validation-retention.ts:282`、`328-344`。

### Result

OPEN。

## P0-04 / P0-06 / P0-07 / P0-09

### Finding

已建立 RED 基线：6 个测试文件、43 个失败。旧测试 mock `globalThis.fetch`，但代码先执行真实 DNS SSRF 分类；本环境 `example.com` 解析至禁止的 `198.18.0.56`。此外 `fetch-remote.ts` 在分类后使用裸 `fetch()`，没有 socket IP pinning；`secure-http-client.ts` 原始 HTTP parser 直接拼接 header，且未完整处理协议 framing。

### Root cause

- `src/core/fetch-remote.ts:144-204`
- `src/core/secure-http-client.ts:497-546`、`722-733`

### Failing test before fix

`reports/p0-remediation/baseline-test.log`；失败分类和堆栈见 `docs/remediation/P0-BASELINE.md`。

### Result

OPEN。

## P0-05

### Finding

待实施。union-find 连通组共享证据，可让 bridge 成员触发无直接证据的自动删除。

### Root cause

`src/core/dedupe-v2.ts:219-273`。

### Result

OPEN。

## P0-08

### Finding

待实施。非 loopback `HOST` 无 token 仍可启动。

### Root cause

`src/server/app.ts:121-127`。

### Result

OPEN。

## 依赖变化

尚无。

## 当前验证

完整基线命令日志位于 `reports/p0-remediation/baseline-*.log`；历史基线中的失败数字已经过时。本轮完整最终验证位于 `reports/p0-remediation/final-*.log`，所有十条命令均为 exit 0。

## 本轮追加修复

### P0-01：同步 selector ReDoS

- **Finding / reproduction：**`tests/security/regex-redos-timeout.test.ts` 新增同步 `regexExtract()` 的 `(a|aa)+` RED 测试；修复前该测试 47.62 秒后失败，证明 Worker helper 没有保护实际 selector。
- **Implementation：**`src/core/rule-engine/selector-regex.ts` 将 `regexExtract()` 与 `regexReplace()` 的实际执行放入一次性 Worker；通过 `SharedArrayBuffer` 返回有界 JSON payload，主线程在 250ms 后终止 Worker 并返回 `REGEX_TIMEOUT`。保留旧 replacement flags，新增 `\\-` 兼容回归。
- **Result：**`regex-redos-timeout`、`regex-zero-length`、`rule-engine` 共 45 tests PASS；typecheck PASS。
- **Remaining risk：**静态表达式拒绝是保守的；它是 Worker hard timeout 的第一道防线，不替代 Worker。

### P0-04 / P0-09：离线 Transport 注入

- **Finding / reproduction：**`fetch-urls-service` 和相关测试曾 mock `globalThis.fetch`，无法控制 socket-pinned Transport；全量测试起始时 2 files / 6 tests failed。
- **Implementation：**`fetch-urls-service` 接受 `SecureHttpTransport`，测试使用 `FakeSecureHttpTransport`；`fetchWithMeta()` 将 transport rejection 规范化为 `REMOTE_FETCH_FAILED`，不让单一 reject 使 batch 失败。
- **Result：**定向网络回归 69 tests PASS；最终 `pnpm test` 87 files / 858 tests PASS。
- **Remaining risk：**缺少本地双 origin redirect 链路测试，详见 P0-SECURITY-PROPERTIES。

### P0-06：Header 合同

- **Implementation：**Transport header validator 除控制字符外拒绝非 Latin-1 value，避免 Node HTTP serializer 在请求阶段抛出；测试覆盖合法 ASCII 与非法 Unicode/CRLF/NUL/保留头。
- **Result：**header 注入定向测试 PASS。

### P0-02 / P0-03 / P0-05 / P0-08

现有工作树中已有深克隆快照、完整 snapshotContentHash、直接 pair evidence 去重和非 loopback bind 认证实现；对应定向测试在本轮验证通过。详见 `P0-TEST-MATRIX.md`。

## 最终结论

- 最终全量命令均通过，且跳过数仍为 1 file / 5 tests（既有 gated online suite）。
- `git diff --check` 已通过；没有提交、推送、打包或删除用户文件。
- 但 P0-04 的完整 redirect 链路验证和 P0-07 的离线 HTTP protocol matrix 尚未实现。按任务合同，**P0_IMMEDIATE_REMEDIATION = FAIL**。
