# P1 Windows Packaging and Smoke

本轮重新执行 `pnpm desktop:dist:win`：NSIS 与 Portable 均成功生成，日志为 `reports/p1-final/windows-nsis-portable-build.log`。`app.asar` 已使用打包依赖的 `@electron/asar` 实际列出，记录于 `reports/p1-final/windows-package-content.log`。

Portable EXE 已实际启动，见 `reports/p1-final/windows-portable-launch-smoke.log`；启动器进程出现后，Electron child processes 被显式清理，`windows-process-cleanup.log` 确认无残留。

这不是完整 Windows release smoke：未完成 NSIS 安装→离线上传→process→artifact→重启→reexport→卸载，Portable 也未完成目录含空格/中文与只读目录契约。且 electron-builder 报告默认 Electron icon 被使用，因此 `WINDOWS_ICON = BLOCKED_MISSING_ASSET`。不得将本文件作为正式 Windows PASS 证据。

## Continuation check

未重新打包。使用现有 `release/Legado-Source-Toolkit-Setup-1.6.0-rc.1-x64.exe` 进行了最小额外确认：静默 NSIS 安装到 `%TEMP%\\lst-p1-nsis-smoke` 成功（exit code 0，安装树 76 files，含 `Legado Source Toolkit.exe`）；已安装 EXE 实际启动，并在显式关闭后确认没有本次新建的 `Legado Source Toolkit` 进程残留。另以现有 `@electron/asar@3.4.1` 直接列出 `release/win-unpacked/resources/app.asar`，确认包含 `\\package.json`、`\\dist-desktop\\desktop\\main.js` 和 `\\dist-web\\index.html`。

这只将安装与启动/清理证据从 limited Portable launch 扩展到 limited NSIS install launch；仍未验证上传、离线 process、artifact、重启/reexport、卸载、空格/中文/只读路径，因此 FINAL-07 保持 `NOT VERIFIED`。

## FINAL-07 continuation lifecycle verification — 2026-07-21

未重新打包、未生成 installer、未 build。使用已有 `dist-desktop/` runtime、现有 `node_modules/electron/dist/electron.exe` 与现有 `release/win-unpacked/Legado Source Toolkit.exe` 完成离线生命周期验证；真实日志：`reports/p1-final/windows-offline-lifecycle-final-07.log`。

- 用户目录 `C:\Users\Administrator\Legado Smoke 中文 路径 with spaces\...`：离线上传 → `online:false` process → 初始 export/snapshot artifact SHA-256 校验 → 关闭/重启 → upload、job、artifact 恢复 → offline reexport → 再次关闭/重启后的 reexport download 均 PASS。
- 临时目录 `C:\Users\...\Temp\Legado Smoke 中文 路径 with spaces-...\workspace`：同一完整 lifecycle PASS。
- `node_modules/electron/dist/electron.exe --version` 返回成功；复核现有 unpacked executable 路径存在，未重启或重打包既有 NSIS/Portable 流程。
- 只读/不可写输出边界以 `../escape` 路径触发 API `400 FORBIDDEN`，未写出 workspace；日志事件为 `readonly-path-boundary` / `SAFE_REJECTION`。

`FINAL-07 = PASS`：本轮覆盖已构建 runtime 下的离线业务 lifecycle、中文/空格用户与临时路径、恢复与再次导出；此前 NSIS/Portable 安装启动关闭卸载证据继续保留且未重复执行。
