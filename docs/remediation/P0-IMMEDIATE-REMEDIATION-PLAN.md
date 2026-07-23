# P0 Immediate Remediation 执行计划

**目标：**在保留当前工作区所有既有修改的条件下，消除九个已确认 P0 安全阻断项并以离线测试验证；未满足任一最终验收条件即保持 FAIL。

**约束：**不 reset/clean/删除测试/skip；不降低 SSRF/TLS/header/body 限制；不调用真实公网；不提交、推送、Electron/NSIS/portable 打包；不新增依赖，除非标准 Node 能力无法满足且另行评估。

## 已确认架构与根因

1. `fetch-remote.ts` 与规则验证仍基于 `globalThis.fetch` 的历史测试模式；真实 DNS 分类发生在 mock 前，并且生产连接未绑定已批准 IP。
2. `secure-http-client.ts` 手写 HTTP/1.1 收发和响应解析，不能安全覆盖 chunked、压缩、1xx、持久连接和 framing 攻击面。
3. `selector-regex.ts` 在主线程执行动态 regex，`exec()` 循环无零长度推进和资源上限。
4. 快照重导出浅复制源对象；完整业务内容未被稳定哈希验证。
5. 综合去重以 union-find 组级证据决定自动删除；组内桥接边可污染 winner-to-member 删除判定。
6. `startServer()` 允许任意 `HOST`，但只在显式 desktop token 情况下装载 auth hook。

## 文件边界

| 区域 | 计划修改 | 计划测试 |
| --- | --- | --- |
| HTTP Transport | `src/core/secure-http-client.ts`, `src/core/fetch-remote.ts`, `src/core/validate-online.ts`, 可能的规则网络 seam | `tests/fetch-remote*.test.ts`, `tests/batch-validate.test.ts`, `tests/single-source-lab.test.ts`, 新建 `tests/security/http-*.test.ts`, `tests/secure-http-*.test.ts` |
| Regex | `src/core/rule-engine/selector-regex.ts`，必要时新增同目录 worker | 新建 `tests/security/regex-*.test.ts` |
| Snapshot | `src/core/validation-retention.ts`, `src/core/snapshot-reexport.ts` | 新建 `tests/snapshot-*.test.ts` 和现有 snapshot 回归 |
| Dedupe | `src/core/dedupe-v2.ts` | 新建 `tests/dedupe-transitive-safety.test.ts` 等 |
| Server auth | `src/server/app.ts` | 新建 `tests/server-bind-auth.test.ts` 等 |
| Evidence | `docs/remediation/*`, `reports/p0-remediation/*` | 由命令日志和 Git diff 证明 |

## 实施顺序与验证

### 1. 统一可注入安全 Transport（P0-04、P0-06、P0-07、P0-09）

- **RED：**先用 fake resolver + fake transport/local ephemeral server 替换六个失败文件对 `globalThis.fetch` 的依赖；新增 DNS rebinding、redirect、header CRLF、保留 header、chunked、gzip/deflate/br、keep-alive、POST framing、timeout/body-limit 测试。
- **实现：**以 Node 标准库成熟 HTTP parser（优先 `undici`，若已有 Node 24 内建可用 API 则不新增依赖）为协议层；通过自定义 `connect`/dispatcher 将 DNS 已批准 IP 与实际 socket 绑定，同时保持 Host/SNI/证书验证。每跳 redirect 重做 URL/DNS/socket 验证；收口 header 正规化与保留 header 拒绝。
- **风险/回滚：**API 以可选依赖注入参数保持兼容；回滚为删除新可选 seam，绝不回退安全 pinning。
- **命令：**`pnpm vitest run tests/fetch-remote*.test.ts`、`tests/batch-validate.test.ts`、`tests/single-source-lab.test.ts`、`tests/security`、`tests/secure-http*.test.ts`、`tests/url-rewrite*.test.ts`、`pnpm typecheck`。

### 2. Regex Worker 隔离（P0-01）

- **RED：**新增零长度、Unicode/sticky、输入/模式/输出/匹配上限、非法 regex、`(a+)+$` 硬超时及 worker 恢复测试。
- **实现：**集中 `RegexLimits`；worker 执行动态 `RegExp`，主线程 hard timeout 后 terminate；worker 中安全推进零长度 `lastIndex`，使用 `AdvanceStringIndex` 语义；返回结构化 error code。
- **风险/回滚：**同步 selector API 可能需要转为异步调用链；若公共合同无法迁移，改为在 entrypoint 建立同步静态拒绝与将耗时执行移至异步验证路径，并明确不对主线程暴露不受限动态 regex。
- **命令：**规则引擎、selector、validation、batch/single-source 和 regex security 定向测试。

### 3. 快照深度隔离与完整哈希（P0-02、P0-03）

- **RED：**deepFreeze nested snapshot、原始文件 bytes、失败导出、重复重导出和各业务字段篡改测试。
- **实现：**在 `transformSource()` 先 `structuredClone()`；集中 stable serializer（对象排序、数组保序、显式 undefined/non-finite 策略）与 `snapshotContentHash`；读/预览/profile/export/reexport 均先 `assertValidationSnapshot()` 重算，旧 hash 缺失明确拒绝。
- **风险/回滚：**旧 snapshot 会得到结构化“重新处理”错误而非静默信任；不更改导出 JSON 数据合同。
- **命令：**validation-retention/process/snapshot/initial-export/export-failure/snapshot 通配测试和 typecheck。

### 4. 直接证据去重（P0-05）

- **RED：**A-B-C 桥接、直接强证据、全同 URL、medium 不升级、20 次排序、manual not-duplicate 测试。
- **实现：**保留 candidate component 作为 UI 分组，但自动删除仅针对 winner↔member pair 的直接 strong evidence；每个 removal event 写 winner、removed、directEvidence、confidence、reasonCodes、algorithmVersion；排序使用稳定 key。
- **风险/回滚：**可能减少自动删除（安全保守），不会误删；保留人工决策。
- **命令：**dedupe、initial-export、snapshot-reexport、url-rewrite-dedupe-isolation 和新增定向测试。

### 5. 非 loopback 启动认证（P0-08）

- **RED：**127/::1 无 token、0.0.0.0/::/LAN 无 token 拒绝、强 token 允许、全部敏感 API 401/成功、日志/响应无 token。
- **实现：**集中 `isLoopbackBindHost()` 与 token 强度验证；`startServer()` 在 bind 前拒绝非 loopback 无 token；现有 constant-time hook 覆盖所有 `/api/` 敏感路由，health 依据最小公开合同处理。
- **风险/回滚：**仅影响显式暴露网络又未配置 token 的不安全启动；desktop 的随机 32-byte token 不变。
- **命令：**`pnpm vitest run tests/server*.test.ts tests/*api*.test.ts`、`pnpm test:e2e`、`pnpm test:desktop`。

### 6. 安全审计与最终验收

- 执行模式扫描：动态 `RegExp`、`exec` 循环、裸 fetch/http/tls/net、unsafe header、allowPrivate、TLS bypass、浅复制快照、union-find、HOST/token logging。
- 每个 P0 写 RED/GREEN、相邻回归、typecheck 证据到报告。
- 串行重新运行全部十项命令并保存 `final-*` 日志；最后保存 Git after evidence、变更文件和最终矩阵。

## 回滚策略

不执行 Git 回滚命令。每项修改保持单一边界、由定向测试约束；若一个新适配器导致问题，仅撤销该适配器的本次精确代码编辑，保留用户既有基线修改和安全防护。
