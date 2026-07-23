# P1 Determinism Final

现有 tests 验证三次独立临时根运行的 snapshot business data、export bytes、dedupe 和 manifest business fields 相同；另对 20 个输入旋转顺序验证 winner/removal/evidence 一致，并覆盖 UTC、Asia/Shanghai、America/Los_Angeles 与 `en-US`/`zh-CN` 业务字段一致。

本轮目标复验：`tests/determinism-input-order.test.ts`、`tests/determinism-three-run.test.ts`、`tests/determinism-timezone-locale.test.ts`，3 files / 5 tests PASS，记录于 `reports/p1-final/final-02-to-05-targeted-after-fixes.log`。

限制：当前 locale/timezone 测试在同一 Vitest process 设置环境变量；正式 release 应补充独立 Node 子进程的 artifact-level comparison report。
