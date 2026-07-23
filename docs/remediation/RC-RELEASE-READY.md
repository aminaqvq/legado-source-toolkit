# RC Release Readiness

## Current Release Status

`TECHNICAL_RELEASE_READY = NO`

`RELEASE_READY = NOT_VERIFIED_ON_WINDOWS`

## Gate Summary

| Gate | Status |
|---|---|
| FINAL-06 | PASS |
| FINAL-07 | NOT VERIFIED |
| FINAL-08 | PASS |
| FINAL-09 | BLOCKED_BY_USER_COMMIT |
| FINAL-10 | PASS |

## Current Blockers

1. **FINAL-07 / Windows formal smoke**：已验证 NSIS 安装、启动、关闭、卸载，以及 Portable 从含空格路径启动/清理；但仍未执行离线上传 → process → artifact → 重启/reexport 的完整生命周期，也未覆盖中文与只读路径。因此不能标记 Windows Gate 为 PASS。
2. **FINAL-09 / trusted formal release**：工作树仍 dirty，且 `ALLOW_LOCAL_GIT_COMMITS=NO`；provenance 标记 `trustedRelease=false`、`signingStatus=unsigned`。同时现有 production audit 仍有一个 high finding：`brace-expansion@5.0.6`（`GHSA-3jxr-9vmj-r5cp` / `CVE-2026-13149`）。

## Completed This RC Acceptance

- 仅清理 `README.md` 与 `README.en.md` 的尾随空白和末尾空行，未改业务代码。
- 现有 NSIS installer 已完成静默卸载验证（exit code 0，安装目录为空）。
- 现有 Portable 已从含空格临时路径启动，关闭后无本次新残留 `Legado Source Toolkit` 进程。
- 保留既有 SBOM、provenance、manifest、attestation、checksums；未重新生成。

## Remaining Human Actions

1. 在隔离的 Windows 验收环境执行并留存完整 lifecycle smoke：NSIS 与 Portable 的离线上传、process、artifact 下载/校验、关闭重启、reexport；补充中文目录和只读目录场景。
2. 由用户审阅并提交所需改动，生成 clean Git checkout 的 trusted provenance。
3. 配置正式应用 icon 与代码签名材料。
4. 在获得依赖变更授权后修复或风险接受 `brace-expansion@5.0.6` high advisory，并刷新审计证据。

详见 `RC-FINAL-ACCEPTANCE.md`。
