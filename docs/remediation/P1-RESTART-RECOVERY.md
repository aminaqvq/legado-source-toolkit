# P1 重启恢复

## Finding

服务重启前，job metadata 只存在全局 `jobStore`，第二个 Fastify app 查询同一 job ID 会得到 404。

## Recovery contract

- 同一 `workspaceRoot` 使用 `.lstk-state/jobs.json`。
- 重启时 `pending` 和 `running` 转为 `interrupted`；保留 ID、inputPath、结果目录、进度与已知 artifacts。
- `interrupted` 带有 `interruptedAt`、`interruptionReason: SERVER_RESTART`、`retryable: true`。
- 重启不会把运行任务标成 completed，不会自动恢复执行。

## Evidence

`tests/restart-recovery.test.ts` 创建第一个 journal 后，用同一 data directory 创建真实新 Fastify app；`GET /api/jobs/job-survives-restart` 返回 200 和原 ID 的 `interrupted` 状态。相邻 job-progress/server app 测试也通过。

## Remaining risk

没有真实 multipart upload + process + app force-close 的完整端到端复原，也没有 completed artifact/reexport、双重重启、corruption、SSE reconnect 或旧 schema migration 覆盖。因此完整 P1-03 仍为 FAIL。
