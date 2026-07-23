# P1 Artifact Lifecycle

`ArtifactRepository` 仅持久化 allowlist metadata：artifact ID、job ID、类型、相对路径、大小、SHA-256、时间、媒体类型和安全下载名。绝对路径、URL、Cookie、Authorization 和 token 不写入 journal。

文件先原子落盘，再在 size/hash 校验后登记。下载前重新 realpath、限制 workspace、拒绝 symlink escape、验证常规文件与 SHA-256；缺失或篡改返回 fail-closed。初始 process 产物包含 validation snapshot、initial export、reports 与 manifest；reexport 产物同样登记。

重启测试验证 jobId/uploadId/artifactId 不变，并在 A→B→C 两次重启后下载原 export、离线 reexport 和下载 reexport。

Windows 保留下载名（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9`）会转为 `upload-<name>`。

证据：`reports/p1-final/final-02-to-05-targeted-after-fixes.log`。
