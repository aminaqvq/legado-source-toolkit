# P0 安全属性审计

## 已验证属性

- **动态 regex**：`src/core/rule-engine/selector-regex.ts` 限制 pattern/input/match/output；已知灾难性表达式在编译前拒绝；实际 selector 执行放入可终止 Worker，主线程仅等待 `SharedArrayBuffer` 的 250ms 截止。零长度匹配遵循 Unicode code-point 推进。
- **快照**：导出工作对象使用 `structuredClone`；`snapshotContentHash` 使用稳定键排序序列化，读取、预览与重导出前验证。
- **SSRF**：`secureFetch` 对每个 hop 解析全部 A/AAAA 地址、拒绝不安全集合、直连批准 IP，并核验 socket remote address；TLS 使用原 hostname 的 SNI 与证书校验。
- **Header**：底层 Transport 禁止 CR/LF/NUL/控制字符、非 Latin-1 值、重复及保留 framing/Host 头；跨 origin redirect 删除 Authorization/Cookie/Proxy-Authorization。
- **去重**：`comprehensive-best` 自动移除要求 winner 与被删除成员之间存在直接 strong evidence；中低置信度组保留或进入 review。
- **Server bind**：非 loopback bind 无 token 失败；token 最少 32 bytes；认证 hook 使用 constant-time 比较并覆盖敏感 API。

## 模式扫描结果

扫描输出：`reports/p0-remediation/semgrep-after.txt`。

| 命中 | 分类 | 结论 |
| --- | --- | --- |
| `new RegExp` / `regex.exec` | Fixed | 动态书源 regex 仅在 `selector-regex.ts` 的 Worker 内执行；有输入、输出、匹配数和硬截止限制。名称清洗 regex 由项目常量构成。 |
| `globalThis.fetch` | Accepted with reason | 仅 JS 风险扫描器及既有测试 fixture；生产远程导入不依赖全局 fetch。 |
| `transport.fetch` | Safe | `fetch-remote`、online validation、规则验证都经 `SecureHttpTransport`。 |
| `allowPrivate` | Remaining review surface | 仍保留在兼容 API/规则验证选项中；本轮远程导入和 fetch-urls-service 不传该标志。需在 P0-04 完整 Transport 集成测试中覆盖。 |
| `rejectUnauthorized: false` / `NODE_TLS_REJECT_UNAUTHORIZED` | Safe | 未发现。 |
| `http.request` / `https.request` | Safe | 未命中文本形式；Transport 仅使用 Node 标准 parser 并启用 `rejectUnauthorized: true`。 |
| Host / Content-Length / Transfer-Encoding | Fixed | 由 Transport 生成或保留名单拒绝，大小写归一化。 |

## 剩余阻断项

1. 尚未建立题目要求的本地双 origin redirect 集成测试，无法直接证明跨 origin redirect 实际发送的请求中没有敏感头。
2. 尚未建立完全离线的 `secure-http-protocol` 测试服务器，缺少 chunked、gzip、deflate、brotli、keep-alive、1xx、conflicting framing 与 decompression-limit 的协议级证据。

上述两项使 P0-04/P0-07 最终判定为 FAIL；不应以全量测试通过替代这些安全验收。
