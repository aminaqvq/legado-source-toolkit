# 修复计划 — PLAN.md

**阶段 0 基线建立完成时间**: 2026-07-14  
**计划目标**: 解决 F-001 至 F-005 五个阻塞问题  
**预计分支**: `remediation/f001-f005-20260714`  
**创建时工作区**: `sync-main` (ahead of `origin/main` by 1 commit)  

---

## 修改顺序与依赖关系

```
F-004 (paths) ──→ F-003 (SSRF) ──→ F-005 (sandbox) ──→ F-001 (assessment) ──→ F-002 (chain)
```

**推理**：路径安全（F-004）是最底层的信任边界，先修复可确保后续修改的输入输出安全。SSRF（F-003）和沙箱逃逸（F-005）是独立运行时安全，可并行进行。Assessment 接入（F-001）依赖上述运行时安全建立后才可信。发布链（F-002）是所有修复完成后最后的完整性保障。

---

## F-004：符号链接 / Junction / Windows 路径边界绕过

### 根因
`resolveSafeOutputDir()` 和 `resolveDownloadPath()` 缺少 `fs.realpathSync` 检查，未抵抗 NTFS junction/symlink 逃逸。

### 影响入口
- `src/server/security/paths.ts:156` — `resolveSafeOutputDir()`
- `src/server/routes/files.ts:13` — `resolveDownloadPath()`
- `src/server/routes/results.ts:10` — `resolveResultDir()`

### 预计修改文件
1. `src/server/security/paths.ts` — 为 `resolveSafeOutputDir()` 增加 realpath 检查
2. `src/server/routes/files.ts` — 修复 `resolveDownloadPath()` 中 realpath 静默通过逻辑
3. `src/server/routes/results.ts` — 增加 realpath 检查

### 预计测试文件
1. `tests/security/paths.test.ts` — unit tests for all resolve functions

### 不允许的伪修复
- 仅在 resolved path 上检查而不做 realpath（不防 junction）
- 对 Windows `\\.\` 前缀不做任何处理就放行
- 使用 `path.resolve()` 后不检查路径规范化的结果（不防分隔符差异）

### 验收标准
1. `resolveSafeOutputDir()` 通过 junction 的 realpath 检查
2. `resolveDownloadPath()` 不再对不存在的文件静默跳过 realpath
3. Windows `\\.\CONIN$` 和 8.3 短名变体被拒绝
4. 所有路径函数接收一个不存在的路径越过 realpath 能正常抛出而非放行

---

## F-003：SSRF IPv6 绕过及 DNS Rebinding/TOCTOU

### 根因
1. `isPrivateIP()` 的 IPv6 私网范围不完整（缺 `::ffff:0:0/96` 全范围、压缩格式绕过）
2. `isSafeURL()` 存在 DNS TOCTOU：解析→检查→请求之间 DNS 可能变化
3. `checkConnectivity()` 和 `fetchWithMeta()` 均存在此问题

### 影响入口
- `src/core/validate-online.ts:45` — `isPrivateIP()`
- `src/core/validate-online.ts:71` — `isSafeURL()`
- `src/core/validate-online.ts:122` — `checkConnectivity()`
- `src/core/fetch-remote.ts:225` — `fetchWithMeta()`

### 预计修改文件
1. `src/core/validate-online.ts` — 补充 IPv6 范围、增加 DNS TOCTOU 缓解措施
2. `src/core/fetch-remote.ts` — 增加 IP 绑定保护或二次验证

### 预计测试文件
1. `tests/security/ssrf.test.ts` — IPv6 private range tests, DNS rebinding simulation

### 不允许的伪修复
- 只加更长的 IPv6 黑名单而不处理 TOCTOU
- 去除重定向 SSRF 检查（已有，保留）
- 移除 `isPrivateIP()` 中对 IPv4-mapped IPv6 的检查

### 验收标准
1. `isPrivateIP('::ffff:10.0.0.1')` 返回 true（IPv4-mapped 私有范围）
2. `isPrivateIP('::ffff:0:0')` 返回 true（全零 IPv4-mapped）
3. DNS 结果为空时 FAIL-CLOSED（已有，保留）
4. DNS TOCTOU 窗口被文档化或通过 socket-level 绑定缓解

---

## F-005：启用不安全 JS 后可从 node:vm 逃逸到宿主 process

### 根因
`vm.createContext()` 暴露了标准构造函数链（`Object.constructor.constructor('return process')()`），且 `vm` 模块本身在 Node.js 文档中明确声明**不是安全边界**。

### 影响入口
- `src/core/rule-engine/sandbox.ts:89` — `executeJs()`
- `src/core/rule-engine/sandbox.ts:140` — `vm.createContext()`
- `src/core/rule-engine/sandbox.ts:143` — `vm.Script.runInContext()`

### 预计修改文件
1. `src/core/rule-engine/sandbox.ts` — 增加构造函数链拦截、限制 `this` 访问

### 预计测试文件
1. `tests/security/sandbox-escape.test.ts` — escape attempt tests

### 不允许的伪修复
- 删除 `Object`/`Error` 等而不替换为安全版本（规则引擎需要这些类型）
- 仅依赖 `vm` 的 `timeout` 参数（不防止逃逸）
- 移除 `allowUnsafeSourceJs` 门控（该门控是策略，不是技术修复）
- 使用 `vm.compileFunction` + `sandbox` 参数（同样有逃逸问题）

### 验收标准
1. `this.constructor.constructor('return process')()` 在 sandbox 中被拦截
2. `(function(){}).constructor('return process')()` 被拦截
3. 正常规则表达式（`String`, `Array`, `Math`, regex 等）仍可正常工作
4. 测试以 `ALLOW_UNSAFE_SOURCE_JS=1` 执行

---

## F-001：Assessment / Disposition / Identity Collision / 统一 Summary 未接入生产主链

### 根因
`assessment.ts`、`identity-collision.ts`、`assessment-summary.ts` 已实现完整逻辑，但 `process.ts` 的主 `processSources()` 函数未调用它们。当前 `buildSummary()` 是本地独立函数，未使用 `assessment-summary.ts`。

### 影响入口
- `src/core/process.ts:724` — `buildSummary()` 本地实现
- `src/core/process.ts:473` — `buildSummary()` 调用点

### 预计修改文件
1. `src/core/process.ts` — 引入 assessment pipeline：Pass 1（独立评估）/Pass 2（碰撞检测）/Pass 3（决议）

### 预计测试文件
1. `tests/process-assessment.integration.test.ts` — processSources 集成测试

### 不允许的伪修复
- 只在 `buildSummary()` 中调用 `buildAssessmentSummary()` 而不处理 collision（只给数字不给决议）
- 跳过 identity collision detection 直接赋 disposition
- 删除旧 `buildSummary()` 前不与新 `buildAssessmentSummary()` 做输出比对

### 验收标准
1. `processSources()` 输出 reports/summary.json 使用 `AssessmentSummary` 格式
2. identity collision 检测独立于 dedupe 级别运行
3. `hard-invalid` 和 `duplicate-variant` 等 disposition 在 summary 中正确反映
4. 旧 `buildSummary()` 输出与新 `buildAssessmentSummary()` 输出在相同输入上一致

---

## F-002：发布 ZIP、源码、测试与审计报告缺少同一次构建的可信证据链

### 根因
无 release/publish 脚本，无产物签名/哈希，无 CI 签名或公证机制。每次构建的输出无法独立验证来自同一次可信构建。

### 影响入口
- `package.json` — 缺失 release/publish 脚本
- 全项目 — 缺失产物验证机制

### 预计修改文件
1. `package.json` — 增加 `release:checksum` 脚本
2. 新增 `scripts/release-checksum.mjs` — 生成 SHA-256 校验清单
3. 新增 `SUPPLY_CHAIN.md` — 文档化验证流程

### 预计测试文件
1. `tests/release-checksum.test.ts`

### 不允许的伪修复
- 将校验和混合进业务输出文件（如 `all-sources-reviewed.json`）中
- 只生成一个 `.sha256` 文件而不验证它
- 将 `.sha256` 纳入 `scripts` 而不纳入 CI

### 验收标准
1. `pnpm release:checksum out/` 生成 `out/checksums.sha256`
2. 每条记录格式 `sha256hex 文件名`
3. `pnpm release:verify out/` 能验证完整性
4. 变更任何输出文件后验证失败
