# P1 Final Completion Plan

生成时间：2026-07-21（执行中）。本文件是当前工作区的差距清单；不替代既有 P0/P1 设计文档。

## 已实现，待本轮重新验证

| Gate | 现有证据 | 本轮动作 |
|---|---|---|
| FINAL-01 | 本地 TLS fixture、HTTPS redirect、protocol、compression、framing、timeout、cancellation tests | 运行指定 HTTP 组；按失败结果补最小测试与修复。 |
| FINAL-02 | `ArtifactRepository`、`initial-process-artifacts.test.ts` | 验证初始 snapshot/export/report/manifest 登记、受控下载、hash 和篡改失败。 |
| FINAL-03 | `restart-recovery-full-lifecycle.test.ts` | 验证原 job/upload/artifact ID、双重启和离线 reexport。 |
| FINAL-04 | 流式上传、边界、持久化、生命周期测试 | 验证当前覆盖；并发/abort/磁盘失败/Windows 文件名若缺失则补齐。 |
| FINAL-05 | 三次独立、输入顺序、timezone/locale tests | 运行并检查是否真的产出要求的可审计比较证据。 |
| FINAL-07 | desktop scripts、已有 NSIS/Portable 产物 | 重新构建，检查 `app.asar`，然后做真实 Windows smoke。 |

## 部分实现或尚无证据

| Gate | 当前差距 | 处理顺序 |
|---|---|---|
| FINAL-01 | 需以本轮运行确认 cancellation/resource cleanup 与完整协议矩阵，而非仅凭文件存在。 | 第一优先级。 |
| FINAL-02/03 | `ArtifactRepository` 当前公开 API 只有 register/list/resolve；删除、过期、orphan、backup/unknown schema 的契约及测试需审计。 | HTTP 通过后。 |
| FINAL-04 | 已有 lifecycle 基础；并发大流、客户端 abort、故障注入、完整 Windows 保留名矩阵需审计。 | Artifact 后。 |
| FINAL-05 | 当前三次测试比较业务对象；尚需确认报告落盘、20 次乱序及 locale/timezone 跨进程证据。 | Upload 后。 |
| FINAL-06 | 尚未发现 clean-source snapshot/frozen-install 自动化脚本。 | 业务 Gate 后创建只包含源码的临时快照并运行。 |
| FINAL-08/09 | 尚未发现完整 CycloneDX、许可证、provenance/attestation 生成器。 | clean-source/Windows 后，使用 lockfile 和 frozen-install manifest 生成。 |
| FINAL-10 | 尚未生成统一命令日志和最终矩阵。 | 最后执行。 |

## 不可替代的阻断规则

- 当前 HEAD 不包含工作树全部改动，且禁止 commit；clean Git checkout 只能记录为 `BLOCKED_BY_USER_COMMIT`。
- Windows smoke 只能由真实安装、启动、离线 process、重启恢复和卸载/进程检查证明；安装包存在不构成通过。
- registry 访问失败时 frozen install/audit 记录为 `NOT_VERIFIED_NETWORK_UNAVAILABLE`，不使用本工作区 `node_modules` 代替。
- 所有 `PASS` 必须有本轮命令日志；失败不会通过修改断言、skip 或隐藏退出码绕过。
