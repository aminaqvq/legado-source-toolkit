# GA Release Checklist

## Scope

本文件只基于 `RC-FINAL-ACCEPTANCE.md`、`RC-RELEASE-READY.md`、`P1-FINAL-REPORT.md` 及其引用的现有 audit evidence 汇总 GA Gate；未重新分析项目、未重新打包或生成供应链材料。

## Gate Checklist

| Gate | Status | GA disposition |
|---|---|---|
| FINAL-06 | PASS | Clean-source snapshot、frozen install、串行 109 files / 915 tests 及后续 build/E2E/desktop-test 的既有证据完整。 |
| FINAL-07 | PASS | 保留既有 NSIS 安装/启动/关闭/卸载与 Portable 启动/清理证据；本轮未重新打包，已在现有 runtime 对用户目录和临时目录的中文/空格路径完成离线上传 → process → artifact SHA-256 校验 → restart recovery → offline reexport → 再次 restart/download；只读/越界输出被 `400 FORBIDDEN` 安全拒绝。日志：`reports/p1-final/windows-offline-lifecycle-final-07.log`。 |
| FINAL-08 | PASS | CycloneDX 1.5 SBOM、license/hash 记录与 release artifact checksums 完整；已公开 2 个未声明 license 的 component。 |
| FINAL-09 | PASS | `pnpm.overrides` 将 production transitive `brace-expansion` 固定至 `5.0.7`；`pnpm install` 后 `pnpm audit --prod --json` 返回 `high=0`、`critical=0`、无 advisories。provenance 的 dirty/untrusted/unsigned 状态保留为既有独立证据，未作为 audit 绕过。日志：`reports/p1-final/pnpm-audit-prod-final-09.json`。 |
| FINAL-10 | PASS | 本轮 `git diff --check` 和 `pnpm typecheck` 均通过。 |

## Required GA Actions

- [x] 保留既有 NSIS/Portable 基础 smoke；以现有 desktop runtime 留存离线上传、process、artifact 校验、关闭重启、reexport 的中文/空格用户和临时路径真实日志，并验证只读/越界输出安全拒绝。
- [x] 将 `brace-expansion@5.0.6` 以兼容 override 更新至 `5.0.7`，完成 `pnpm install` 并留存 `high=0` 的 production audit JSON。
- [ ] 由用户审阅并提交工作树改动，生成 clean、signed 的 trusted provenance；配置正式 icon 与签名材料。

## Commands Re-run for GA

| Command | Result |
|---|---|
| `git diff --check` | PASS（仅 CRLF checkout 预警，无检查错误） |
| `pnpm typecheck` | PASS（FINAL-07/FINAL-09 修复后复跑） |
| `pnpm audit --prod --json` | PASS（`high=0`、`critical=0`、无 advisories；`reports/p1-final/pnpm-audit-prod-final-09.json`） |

## Conclusion

FINAL-07 与 FINAL-09 均已在限定范围内关闭；本轮 `pnpm typecheck`、`pnpm audit --prod --json` 与 `git diff --check` 均通过。GA Gate 可标记为 PASS；现有 dirty/untrusted/unsigned provenance 记录保持为既有独立说明，未在本轮重生成或改写。
