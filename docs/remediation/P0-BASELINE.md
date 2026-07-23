# P0 修改前真实基线

- 捕获时间：2026-07-20
- 分支：`sync-main`，HEAD：`8e6272da1acc79493269aea802cc996b4d8e9099`
- 网络环境：`RUN_ONLINE_TESTS` 已清除；测试不应依赖公网。
- 工作区：已有大范围前序已跟踪与未跟踪改动，完整保护证据位于 `reports/p0-remediation/00-git-status-before.txt`、`01-git-diff-before.patch`、`02-untracked-before.txt`。

## 修改前命令结果

| 命令 | Exit code | 结果 |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | PASS |
| `pnpm web:typecheck` | 0 | PASS |
| `pnpm desktop:typecheck` | 0 | PASS |
| `pnpm lint` | 0 | PASS |
| `pnpm test` | 1 | FAIL |
| `pnpm build` | 0 | PASS |
| `pnpm web:build` | 0 | PASS |
| `pnpm desktop:build` | 0 | PASS |
| `pnpm test:e2e` | 0 | PASS |
| `pnpm test:desktop` | 0 | PASS |

完整 stdout/stderr、开始结束时间和退出码保存在 `reports/p0-remediation/baseline-*.log`。

## pnpm test 失败摘要

- Test files：69 passed、6 failed、1 skipped。
- Tests：831 passed、43 failed、5 skipped。
- 失败文件：
  - `tests/fetch-remote-10m-regression.test.ts`
  - `tests/fetch-remote.test.ts`
  - `tests/fetch-remote-size-limit.test.ts`
  - `tests/fetch-remote-edge.test.ts`
  - `tests/batch-validate.test.ts`
  - `tests/single-source-lab.test.ts`

### 已复现根因：网络测试隔离失效（P0-09，同时暴露 P0-04）

现有 `fetch-remote`、`batch-validate` 和 `single-source-lab` 测试通过 monkey-patch `globalThis.fetch` 拦截 `example.com`。当前 `src/core/fetch-remote.ts` 先调用 `isSafeURL()`，该函数经 `resolveAndClassify()` 执行真实 DNS 分类；本环境中 `example.com` 解析为基准测试保留网段 `198.18.0.56`，因此在 mock 运行前被阻断。

代表性堆栈/断言证据见 `reports/p0-remediation/baseline-test.log`：

- `fetch-remote-edge`：`SSRF blocked for https://example.com/...: Blocked benchmarking address 198.18.0.56 for example.com`。
- `batch-validate`：期望四阶段，实际只产生 `search`；后续步骤被 SSRF 阻断。
- `single-source-lab`：期望 4 次请求，实际为 0；断言收到 `ssrf_blocked` 而不是业务错误。

**分类：**测试隔离问题和生产安全架构问题并存。旧测试不能继续依赖 `globalThis.fetch`；更严重的是 `src/core/fetch-remote.ts` 在安全分类后仍调用普通 `fetch()`，DNS 解析与实际连接没有绑定，构成 DNS rebinding TOCTOU 风险。

## 已确认的其他 P0 根因

| P0 | 代码证据 | 根因类别 | 阻断性 |
| --- | --- | --- | --- |
| P0-01 | `src/core/rule-engine/selector-regex.ts:61-68` | 对动态 `RegExp.exec` 的循环无零长度推进、无匹配/输入/输出限制，且同步正则无可中断隔离 | Critical |
| P0-02 | `src/core/snapshot-reexport.ts:264-272` | `transformSource` 只做顶层展开，`autoFixLegadoIssues()` 会原地修改嵌套规则对象 | High |
| P0-03 | `src/core/validation-retention.ts:282`、`328-344` | `inputHash` 仅包含 `sourceId`/`originalSource`，未重算/验证完整业务内容 | Critical |
| P0-04 | `src/core/fetch-remote.ts:144-204` | 先 DNS 分类，再用独立普通 `fetch()`；重定向也同样未 pin socket | Critical |
| P0-05 | `src/core/dedupe-v2.ts:219-273` | union-find 连通分量聚合证据；组级 `confidence` 可使没有 winner 直接强证据的成员自动删除 | High |
| P0-06 | `src/core/secure-http-client.ts:722-733` | 原始 header 直接序列化，未在最底层验证 name/value 或保留 header | Critical |
| P0-07 | `src/core/secure-http-client.ts:497-546` 及响应解析路径 | raw socket 读到 `end` 后再字符串解析，未充分支持 chunked/compression/1xx/keep-alive/framing 限制 | Critical |
| P0-08 | `src/server/app.ts:121-127` | `HOST` 可设为非 loopback，但未要求 token；`desktopToken` 仅在显式传入时认证 | High |

## 当前结论

本文件只记录修改前证据，不代表当前修复结论。历史基线记录的 43 项失败不再反映本轮真实工作树：本轮基线实际为 2 个失败文件、6 个失败测试，详情在 `reports/p0-remediation/baseline-test.log`；最终结果请见 `P0-TEST-MATRIX.md` 与 `P0-IMMEDIATE-REMEDIATION-REPORT.md`。
