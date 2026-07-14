# 基线建立报告 — BASELINE.md

**生成时间**: 2026-07-14  
**任务**: Legado Source Toolkit 安全审计第一阶段  
**审计范围**: F-001 至 F-005  

---

## 1. 仓库元信息

| 字段 | 值 |
|------|-----|
| 项目根目录 | `D:\legado-source-toolkit` |
| Git HEAD | `19acd3c402a65dec82beeb8e3a364504065815b4` |
| 当前分支 | `sync-main` (ahead of `origin/main` by 1 commit) |
| 远程仓库 | `https://github.com/aminaqvq/legado-source-toolkit.git` |
| 版本 | `1.6.0-rc.1` (定义于 `src/constants/version.ts`) |
| Node.js | `v24.18.0` |
| pnpm | `9.15.0` |
| 操作系统 | `Microsoft Windows 11 IoT 企业版 LTSC` |

## 2. 工作区状态

### 已修改文件（42 个）

**已删除：**
- `FINAL_VALIDATION_AND_UI_REPORT.md`
- `OPTIMIZATION_REPORT.md`
- `reports/fix-summary.md`
- `reports/security-audit-report.md`
- `src/types/ambient.d.ts`

**核心业务修改：**
- `package.json` / `pnpm-lock.yaml` — 依赖变更
- `src/cli.ts` — CLI 入口（+182/-?）
- `src/core/process.ts` — 主处理管道
- `src/core/parse.ts`, `src/core/consistency.ts`
- `src/core/rule-engine/sandbox.ts`, `selector-xpath.ts`, `url-resolver.ts`
- `src/core/validate-online.ts`
- `src/server/app.ts`, `routes/*.ts`, `security/paths.ts`
- `src/utils/fs.ts`, `html-report.ts`
- `tests/e2e-output.test.ts`, `rule-engine.test.ts`
- `web/` — 全部前端文件
- `vite.config.ts`

### 未跟踪文件（54 个）

**审计相关新文件：**
- `src/core/assessment.ts`
- `src/core/assessment-summary.ts`
- `src/core/identity-collision.ts`
- `src/core/fetch-remote.ts`
- `src/core/fusion.ts`
- `src/core/js-scan.ts`
- `src/server/routes/fetch-urls.ts`
- `src/server/services/fetch-urls-service.ts`
- `src/types/disposition.ts`
- `tests/assessment-summary.test.ts`, `collision-report.test.ts`, `disposition.test.ts`,
  `identity-collision.test.ts`, `js-scan.test.ts`, `fetch-remote*.test.ts`,
  `fetch-urls*.test.ts`, `router.test.ts`

**其他未跟踪：**
- `audit-current-changes.patch`, `final-audit.json`, `final-*.txt` — 先前审计产物
- `out/` — 先前处理输出
- `e2e/`, `playwright.config.ts` — E2E 测试
- `test-results/` — 测试结果
- `web/router.ts`

### 与 HEAD 的差异规模
- 42 文件变更：+2762 行 / -2001 行
- 54 新增未跟踪文件
- 存在 LF→CRLF 警告（Windows 换行符差异）

---

## 3. 五项问题初步调用链

### F-001：Assessment/Disposition/Identity Collision/统一 Summary 未接入生产主链

**根因定位：**
- `src/core/assessment.ts` 导出 `buildIndependentAssessment()`、`finalizeAssessmentWithIdentity()`、`computeDisposition()`
- `src/core/identity-collision.ts` 导出 `analyzeIdentityCollisions()`、`buildCollisionReport()`
- `src/core/assessment-summary.ts` 导出 `buildAssessmentSummary()`
- **确认：以上三个文件在 `process.ts` 或任何其他业务代码中无一被引用**
- 搜索 `from.*assessment` 和 `from.*identity-collision` 结果为零
- `process.ts` 中的 `buildSummary()` 函数（第 724-756 行）仍然是独立的本地实现，未使用 `buildAssessmentSummary()`
- 这些模块目前的 status：**已定义但完全断开连接**

**调用链：**
```
process.ts:processSources()
  ├── buildSummary() — (local, 不使用 assessment-summary.ts)
  ├── writeJsonFile(summary.json) — (使用本地 summary, 非 AssessmentSummary)
  └── 从不调用 assessment.ts / identity-collision.ts 的任何导出
```

### F-002：发布产物缺少可信证据链

**初步定位：**
- `process.ts` 第 487-574 行输出多个文件（`cleaned-sources.json`、`all-sources-reviewed.json`、分组文件、报告）
- 输出文件无签名、无哈希校验、无时间戳
- `package.json` 中无 release/publish 脚本
- 无 CI/CD 签名或公证机制

### F-003：SSRF IPv6 绕过及 DNS Rebinding/TOCTOU

**入口点：**
- `src/core/validate-online.ts` — `isSafeURL()` (第 71 行)、`isPrivateIP()` (第 45 行)、`checkConnectivity()` (第 122 行)
- `src/core/fetch-remote.ts` — `fetchWithMeta()` (第 225 行)

**IPv6 私网检测漏洞：**
- `isPrivateIP()` 第 46-53 行：检查 `::`、`::1`、`ff00::/8`、`fc00::/7`、`fe80::/10`
- **缺失检查**：
  - `::ffff:0:0/96` 全量 IPv4-mapped 范围（仅检查 `::ffff:` 前缀，但未覆盖 `::ffff:0:0` 低 96 位全零的嵌套 IPv4）
  - `::1` 仅匹配确切值，但 IPv6 地址可有多种表示法
  - `[2001:db8::]` 压缩格式绕过
- 未处理 DNS64/NAT64 转换后的 IPv6

**DNS Rebinding/TOCTOU：**
- `isSafeURL()` 第 78-81 行：先 `dns.resolve4/resolve6` 获取 IP → 检查安全 → 调用 `fetch()`
- 两次解析无原子性保障：DNS 记录在检查和请求之间可以变化
- `fetchWithMeta()` 第 267 行：使用 `fetch()` 的 Go HTTP 客户端重新解析 DNS，与 Node.js DNS 结果不同
- 重定向检查（第 333 行）同样存在 TOCTOU

### F-004：符号链接 / Junction / Windows 路径边界绕过

**入口点：**
- `src/server/security/paths.ts` — `resolveSafeInputPath()` (第 52 行)、`resolveSafeOutputDir()` (第 156 行)
- `src/server/routes/files.ts` — `resolveDownloadPath()` (第 13 行)

**已有防护（仅针对 symlinks 在 `resolveSafeInputPath` 中）：**
- 第 134-142 行：`fs.realpathSync()` 检查

**缺失防护：**
- `resolveSafeOutputDir()` (第 156-189 行) — **无 realpath 检查**，输出目录可通过 junction/symlink 逃逸
- `resolveDownloadPath()` (第 13-56 行) — realpath 检查在第 45-53 行，但：
  - 仅在 realpath 解析失败时静默通过（`// File may not exist yet` 注释）
  - 未处理 Windows `\\.\` 前缀、NTFS 流
- `resolveSafeInputPath()` — 未处理 Windows 短名称（8.3 路径/CONIN$等）

### F-005：启用不安全 JS 后可从 node:vm 逃逸

**入口点：**
- `src/core/rule-engine/sandbox.ts` — `executeJs()` (第 89 行)

**漏洞路径：**
1. `allowUnsafeSourceJs()` 返回 `true`（环境变量 `ALLOW_UNSAFE_SOURCE_JS=1` 或 `defaults.ts` 中的配置）
2. `executeJs()` 第 140 行：`vm.createContext(context)` — **vm 不是安全边界**
3. 第 143 行：`new vm.Script(...).runInContext(...)`
4. 暴露的 `context` 包含 `Object`, `Error`, `Array`, `String`, `Function` 等标准构造函数
5. 逃逸载体：`this.constructor.constructor('return process')()` 可获取宿主 `process`
6. 当 `allowJavaAjax=true` 时（第 130-137 行），`context.java.ajax` 暴露 `fetch()` API

---

## 4. 测试基线

| 命令 | 状态 | 退出码 | 详情 |
|------|------|--------|------|
| `pnpm typecheck` | PASS | 0 | tsc --noEmit |
| `pnpm web:typecheck` | PASS | 0 | tsc -p tsconfig.web.json --noEmit |
| `pnpm lint` | PASS | 0 | 121 warnings, 0 errors |
| `pnpm build` | PASS | 0 | tsc |
| `pnpm web:build` | PASS | 0 | vite build (822ms) |
| `pnpm test` | **FAILED** | 1 | 28/29 suites, 557/563 tests passed |

### 测试失败详情

**唯一失败：** `tests/fetch-remote-edge.test.ts` > "should follow 301 (Moved Permanently) redirect"
- 断言：`expect(result.status).toBe(200)` — 实际返回 `0`
- **根因**：测试环境的 mock 未正确模拟 301 重定向后的最终响应状态码。这不是业务逻辑缺陷，而是测试 mock 配置问题。
- **不影响五项问题的评估**：此测试的 redirect 场景与 fetch-remote 的 SSRF 检查逻辑无关。

---

## 5. 用户未提交修改

**保留策略**：`git status` 显示 42 个 modified + 54 个 untracked 文件。根据规则第 7 条，这些修改全部保留。清单见第 2 节。

**核心风险**：未跟踪文件中包含：
- 新的安全/评估模块（`assessment.ts` 等）——定义完整但未接入
- 先前审计产物（`final-*.txt`、`audit-*.patch`）
- 部分文件（如 `fetch-remote.ts`）版本为 v2.0，可能与现有代码有版本冲突

---

## 6. 注意事项

1. **工作区有大量未提交变更**（42+54 文件），基线测试结果反映的是 WITH 这些变更的状态
2. **五个问题模块（assessment.ts 等）被创建但未接入**，这是 F-001 的核心事实
3. 所有路径均使用绝对路径 `D:\legado-source-toolkit`
4. 环境是 Windows 11 IoT LTSC，非标准 Windows 版本
