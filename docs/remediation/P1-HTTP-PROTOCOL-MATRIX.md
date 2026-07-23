# P1 HTTP / TLS / Cancellation Matrix

本轮在真实本地 HTTP/HTTPS socket 上复验，未访问公网。

- HTTPS → HTTP：`REDIRECT_PROTOCOL_DOWNGRADE`，目标未被连接。
- HTTP → HTTPS 与 HTTPS → HTTPS：允许；每跳重新解析 DNS，固定连接批准 IP，重新生成 `Host`，TLS 保持 `rejectUnauthorized: true` 和 hostname/SNI 校验。
- 跨 Origin：移除 `Authorization`、`Cookie`、`Proxy-Authorization`；同 Origin 保留凭据。
- Redirect：覆盖相对路径、fragment 不发送、userinfo 拒绝、loop/limit、301/302/303 method 变换、307/308 method/body 保留。
- Response：覆盖 gzip/deflate/brotli、解压后大小限制、framing 冲突、无效 chunk/状态/压缩、header 限制、timeout。
- Cancellation：覆盖 pre-abort、DNS 中 abort、body streaming abort、后续请求可用；所有 `pinnedRequest` 错误路径清除 timer/listener 并 destroy request/response stream。

证据：`reports/p1-final/final-01-http-matrix-after-fixes.log`，7 files / 25 tests PASS。
