# P1 Upload Boundaries

上传以 stream 写入临时文件并增量计算 SHA-256；限制为 50 MiB，不建立完整请求 Buffer。49 MiB、精确 50 MiB 与 50 MiB+1 已覆盖。磁盘名由 UUID 生成，原文件名只是 sanitized metadata；Windows 设备名、ADS 冒号、控制字符、尾点/尾空格均不进入磁盘路径。

成功路径：临时文件 rename 后写入原子 journal。若 journal 持久化失败，已提交的文件和 in-memory metadata 均被回滚，避免重启后产生无索引可访问文件。临时文件清理、journal hash 验证、TTL cleanup 和重启恢复均保持 fail-closed。

证据：`reports/p1-final/final-04-journal-rollback-red.log`（RED）与 `final-04-journal-rollback-green.log`（GREEN）。
