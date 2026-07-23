# RC Final Acceptance

## Scope

本轮仅处理既有 RC Release Gate 的阻塞项：未重建产物、未重新生成 SBOM/provenance/manifest/attestation、未改业务代码、未重跑完整测试或构建。

## Gate Results

| Gate | Status | Evidence | Remaining condition |
|---|---|---|---|
| FINAL-06 | PASS | `reports/p1-final/clean-source-current-snapshot.json`、frozen install、串行 109 files / 915 tests 与后续 build/E2E/desktop-test 记录。 | 无。 |
| FINAL-07 | NOT VERIFIED | 既有 NSIS/Portable 产物与 `app.asar` 内容已存在。本轮确认 NSIS 安装后的 EXE 可启动、关闭后无新进程残留、静默卸载 exit code 0 且安装目录为空；Portable 从含空格临时路径可启动并清理进程。 | 未完成离线上传 → process → artifact → 重启/reexport 生命周期，也未覆盖中文/只读路径。不得作为完整 Windows release smoke PASS。 |
| FINAL-08 | PASS | `sbom.cdx.json` 是 CycloneDX 1.5，含 583 components；全部 components 具有 SHA-256，581 项有 license，2 项未声明已记录；release artifact checksums 无 mismatch。 | `transport` 与 `benchmarks` 缺 license declaration 已公开记录。 |
| FINAL-09 | BLOCKED_BY_USER_COMMIT | 既有 provenance、release manifest、test attestation 和五项 artifact SHA-256 均完整。 | 工作树仍 dirty，且 `ALLOW_LOCAL_GIT_COMMITS=NO`；provenance 标记 `trustedRelease=false`、unsigned，并记录一个 high production audit finding。未获授权不得 commit 或变更依赖。 |
| FINAL-10 | PASS | 本轮仅删除 `README.md`、`README.en.md` 的行尾空白与末尾多余空行；随后 `git diff --check` 通过。`pnpm typecheck` 通过。 | 无。 |

## Commands Run

| Command / check | Result |
|---|---|
| Existing NSIS silent install | PASS（前序 continuation evidence：76 files，含应用 EXE） |
| Installed EXE launch and cleanup | PASS（前序 continuation evidence：无本次新残留进程） |
| NSIS silent uninstall | PASS（exit code 0，安装目录为空） |
| Portable launch from path containing spaces and cleanup | PASS（无本次新残留进程） |
| `git diff --check -- README.md README.en.md` | PASS |
| `git diff --check` | PASS |
| `pnpm typecheck` | PASS |

## Acceptance Conclusion

FINAL-10 的实际失败已清除。FINAL-07 仍缺少正式的离线业务生命周期 Windows smoke；FINAL-09 仍受用户禁止 commit、unsigned provenance 及既有 high audit finding 限制。RC 不具备 formal release approval 条件。
