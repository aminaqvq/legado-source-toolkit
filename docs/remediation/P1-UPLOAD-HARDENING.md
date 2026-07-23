# P1 上传加固

## Finding

原 upload route 使用 `data.toBuffer()`，multipart 容许 100 MiB，随后才在内存中检查 50 MiB。上传 metadata 也只存在模块级 Map。

## Implementation

- Fastify multipart `fileSize` 统一为 50 MiB。
- `UploadStore.saveStream` 通过临时文件流式写入，实时累加大小并计算 SHA-256。
- 超限立即 destroy stream；异常路径删除临时文件；成功后 rename 到 UUID 文件名。
- JSON 检查在持久化文件上执行，不再一次性 buffer multipart body。
- invalid JSON 与 Fastify truncated upload 只删除当前 upload，不清空其它 workspace uploads。
- upload metadata 使用 workspace-scoped `uploads/index.json`，重启后保留原始 `uploadId`。
- remote fetch batch 写入时传递 `app.workspaceRoot`；preview/clear 同样按 workspace 隔离。

## Validation

- `tests/upload-persistence.test.ts`：原 `uploadId` 可由新 store 恢复。
- `tests/upload-streaming.test.ts`：流式 hash 和超限临时文件清理。
- 定向测试在 `reports/p1-release-readiness/p1-upload-recovery-green.log`。

## Remaining risk

尚未完成 49/50/50+1 MiB、四并发、客户端实际断连、磁盘满与 Windows 保留名全矩阵；这些项目保持未验证状态。
