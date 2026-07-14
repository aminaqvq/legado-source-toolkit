# 阶段 0 输出报告

## 1. 基线摘要

- **项目根目录**: `D:\legado-source-toolkit`
- **Git**: `sync-main` @ `19acd3c`, ahead of `origin/main` by 1 commit
- **远程**: `https://github.com/aminaqvq/legado-source-toolkit.git`
- **版本**: `1.6.0-rc.1`
- **环境**: Node.js v24.18.0, pnpm 9.15.0, Windows 11 IoT LTSC
- **工作区**: 42 modified + 54 untracked files（全部保留，未触碰）

## 2. 工作区安全状况

| 维度 | 状态 |
|------|------|
| 用户未提交修改 | ✅ 全部保留（42 modified + 54 untracked） |
| 无破坏性命令 | ✅ 未执行 reset / clean / force checkout |
| 无业务代码修改 | ✅ 未触碰任何源文件 |
| 无 git push | ✅ 仅本地操作 |
| 无数据删除 | ✅ |

## 3. 五项问题调用链

| 问题 | 入口 | 关键代码位置 | 状态 |
|------|------|-------------|------|
| F-001: Assessment 未接入 | `process.ts` → 未调用 `assessment.ts` | `src/core/assessment.ts`, `identity-collision.ts`, `assessment-summary.ts` | **确认断开** — 零引用 |
| F-002: 发布缺少证据链 | `process.ts` 输出写入（L487-574） | 无签名/哈希/CI机制 | 确认缺失 |
| F-003: SSRF IPv6/TOCTOU | `validate-online.ts:isSafeURL()`(L71), `isPrivateIP()`(L45), `fetch-remote.ts:fetchWithMeta()`(L225) | IPv6 范围不全, DNS TOCTOU | 确认漏洞 |
| F-004: 路径边界绕过 | `paths.ts:resolveSafeOutputDir()`(L156), `files.ts:resolveDownloadPath()`(L13) | 缺少 realpath, Windows 路径特例 | 确认漏洞 |
| F-005: vm 逃逸 | `sandbox.ts:executeJs()`(L89), `vm.createContext()`(L140) | 构造函数链逃逸 | 确认漏洞 |

## 4. 测试基线结果

| 命令 | 结果 |
|------|------|
| `pnpm typecheck` | ✅ PASS |
| `pnpm web:typecheck` | ✅ PASS |
| `pnpm lint` | ✅ PASS (121 warnings) |
| `pnpm build` | ✅ PASS |
| `pnpm web:build` | ✅ PASS |
| `pnpm test` | ❌ FAILED: 28/29 suites, 557/563 tests — 1 failure (mock issue in fetch-remote-edge) |

## 5. 新建文件列表

| 文件 | 说明 |
|------|------|
| `docs/remediation/BASELINE.md` | 环境基线、调用链、测试结果完整报告 |
| `docs/remediation/PLAN.md` | 五问题修复计划及优先级依赖 |
| `docs/remediation/research-notes.md` | IPv6/SSRF/vm/Windows 路径研究笔记 |
| `docs/remediation/command-log.jsonl` | 所有命令的时序与退出码记录 |
| `docs/remediation/E_STAGE_OUTPUT.md` | 本文件 — 阶段输出摘要 |

## 6. 风险与阻塞

- **测试失败 1 个**: `fetch-remote-edge.test.ts` 的 301 重定向测试 mock 问题，不影响五问题评估
- **工作区 54 个未跟踪文件**: 含先前审计产物和新建模块（`assessment.ts` 等），版本可能重复
- **`fetch-remote.ts` 为 v2.0**: 与现有代码可能有兼容问题
- **Windows 11 IoT LTSC**: 非标准 Windows 环境，ntfs 行为需单独验证

## 7. 下一阶段建议

按 PLAN.md 定义的顺序：
```
F-004 → F-003 → F-005 → F-001 → F-002
```

建议：
1. 在 `remediation/f001-f005-20260714` 分支上进行
2. 从路径安全开始（F-004），逐层向上
3. 每条修复后运行全部测试确保回归
4. F-001 接入前先做旧/新 summary 输出对比验证
