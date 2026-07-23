# GA Release Readiness

`GA_RELEASE_READY = PASS`

## Current Status

GA Gate 已 PASS：FINAL-07 已以现有 desktop runtime 完成真实 Windows 离线业务 lifecycle 日志；FINAL-09 已将 production dependency 链中的 `brace-expansion` 更新至 `5.0.7`，且 `pnpm audit --prod --json` 返回 `high=0`。

## Gate Summary

| Gate | Status |
|---|---|
| FINAL-06 | PASS |
| FINAL-07 | PASS |
| FINAL-08 | PASS |
| FINAL-09 | PASS |
| FINAL-10 | PASS |

## Evidence Confirmed This GA Check

- `git diff --check`：PASS（无检查错误）。
- `pnpm typecheck`：PASS（FINAL-07/FINAL-09 修复后复跑）。
- `pnpm audit --prod --json`：PASS（`high=0`、`critical=0`、无 advisories；真实 JSON：`reports/p1-final/pnpm-audit-prod-final-09.json`）。
- `git diff --check`：PASS（仅 CRLF checkout 预警，无检查错误）。
- production audit evidence：`reports/p1-final/pnpm-audit-prod.json.log` 的 finding 明确 `dev: false`；`@fastify/static` 位于 `package.json` 的 `dependencies`。
- 已存在的 Windows evidence 仅覆盖 NSIS 安装/启动/关闭/卸载与 Portable 启动/清理；不覆盖离线上传、process、artifact、restart/reexport。

## Remaining Actions

1. 已完成：保留既有 NSIS/Portable smoke，以现有 desktop runtime 记录离线上传 → process → artifact → restart/reexport，覆盖中文/空格用户和临时路径；只读/越界输出安全拒绝。
2. 已完成：`brace-expansion` 已通过 `pnpm.overrides` 更新至 `5.0.7`；production audit `high=0`。
3. 非本轮 Gate 事项：用户可自行审阅并提交当前改动，以及在正式发行流程中生成 clean/signed trusted provenance 与配置正式 icon/签名。

`GA_RELEASE_READY` 只能在 Windows lifecycle 验证完成并处置 production audit finding 后重新评估。

## FINAL-07 / FINAL-09 closure — 2026-07-21

- `FINAL-07 = PASS`：未重新 build 或打包；保留既有 NSIS/Portable 基础 lifecycle 证据，并以现有 desktop runtime 在用户目录和临时目录的中文/空格路径完成离线上传 → process → artifact 校验 → restart recovery → offline reexport → 再次 restart/download。只读/越界输出被 `400 FORBIDDEN` 安全拒绝。真实日志：`reports/p1-final/windows-offline-lifecycle-final-07.log`。
- `FINAL-09 = PASS`：`package.json` 以 `pnpm.overrides` 将 production transitive `brace-expansion` 从 `5.0.6` 精确更新为 `5.0.7`；`pnpm install` 后 `pnpm audit --prod --json` 返回 `high=0`、`critical=0`、无 advisories。真实 JSON：`reports/p1-final/pnpm-audit-prod-final-09.json`。

本轮未生成或改写 SBOM、provenance、manifest，也未重新打包。
