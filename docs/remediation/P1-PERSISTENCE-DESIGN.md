# P1 持久化设计

## Finding

启动时 `JobStore` 和 `UploadStore` 都只使用进程内 `Map`。服务重启后原始 `jobId`、`uploadId` 与关联元数据无法由 API 恢复。

## Decision

不新增 SQLite 依赖。当前 Fastify runtime 是单进程本地应用，采用 workspace-scoped 原子 JSON journal：

- `uploads/index.json` 保存 upload metadata；
- `.lstk-state/jobs.json` 保存 JobStore metadata；
- 写入使用临时文件、`fsync` 与 atomic rename；Job journal 在替换前保留 `.bak`；
- journal 有 `schemaVersion`，损坏或未知版本不会猜测恢复任务；
- 每个 `createServerApp({ workspaceRoot })` 创建独立 `JobStore`，防止多个 workspace 共享全局 job index。

## State boundaries

- `pending` / `running` 在重启时统一转为 `interrupted`，并记录 `SERVER_RESTART`、`interruptedAt`、`retryable: true`。
- 不会把运行任务标记为 `completed`，也不会自动从中间执行。
- terminal jobs 保持原状态。
- Job journal 序列化时对 bearer token、cookie、authorization、password 等键和值做脱敏。

## Compatibility

现有无参数 `new JobStore()` 保持内存行为，现有单元测试不需要文件系统。路由注册新增可选 store 参数，默认仍使用遗留单例；`createServerApp` 传入 workspace-scoped store。

## Remaining risk

当前 journal 适用于单进程写入。多进程同时操作一个 workspace 需要替换为 SQLite 或加入跨进程锁；未实现 artifact repository、migration runner 和完整 restart/reexport 生命周期，因此 P1-02/P1-03 不能标为 PASS。
