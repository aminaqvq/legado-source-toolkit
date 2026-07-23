# P1 Clean-source Build

本轮创建不包含 `node_modules`、`.git`、dist、release、reports、AuditBundle、journal、uploads 与用户输出的 source snapshot。当前最终 snapshot：`reports/p1-final/clean-source-current-snapshot.json`，440 files，manifest SHA-256 为 `65711d8eba97d6cdd165f586781d6d917ca94feb5465bf4ce9dacb5ffbe99d40`。

`pnpm install --frozen-lockfile` 在该新目录完成，日志：`reports/p1-final/clean-source-current-frozen-install.log`。

默认并行 Vitest 在资源受限 Windows host 上会使多份重型测试超时；不视为源码功能失败。使用 `pnpm vitest run --no-file-parallelism --maxWorkers=1` 的最终 clean-source run 通过：109 files、915 tests、1 skipped file/5 skipped tests。此串行策略必须保留在 release CI 或作为受控 final-verification 命令。

clean Git checkout 仍为 `BLOCKED_BY_USER_COMMIT`，因为当前所需变更未提交且本轮禁止 commit。

## Continuation verification

FINAL-06 以现有 source-only snapshot 和 frozen-install 记录判定为 `PASS`；本轮未重新建立 snapshot、未重新安装依赖、未重跑完整测试。该结论只证明受控 source snapshot 的可构建性，不会把当前 dirty 工作树伪装为 clean Git checkout。
