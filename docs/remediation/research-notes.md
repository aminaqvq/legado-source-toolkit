# 研究发现笔记 — research-notes.md

## SSRF IPv6 私有范围参考

**来源**: RFC 4291 (IPv6 Addressing Architecture), RFC 4193 (Unique Local IPv6), RFC 6874 (Zone IDs)

### 需要检查的 IPv6 私有/特殊范围

| 范围 | 描述 | 当前是否检查 |
|------|------|------------|
| `::1/128` | Loopback | 是 — `isPrivateIP('::1')` |
| `::/128` | Unspecified | 是 — `isPrivateIP('::')` |
| `::ffff:0:0/96` | IPv4-mapped IPv6 | 部分 — 仅检查 `::ffff:x.x.x.x` 但不检查 `::ffff:0:0` 低 96 位为零情况 |
| `::ffff:0:0:0/96` | IPv4-translated | 否 — **缺失** |
| `64:ff9b::/96` | IPv4/IPv6 translation (NAT64) | 否 — **缺失** |
| `64:ff9b:1::/48` | Local NAT64 prefix | 否 — **缺失** |
| `100::/64` | Discard-only | 否 — **缺失** |
| `2001::/32` | Teredo tunneling（潜在绕过） | 否 |
| `2001:db8::/32` | Documentation（非路由） | 否 |
| `2002::/16` | 6to4（潜在绕过） | 否 |
| `fc00::/7` | Unique-Local | 是 — 检查 `fc`/`fd` 前缀 |
| `fe80::/10` | Link-Local | 是 — 第二 nibble 检查 |
| `ff00::/8` | Multicast | 是 — `startsWith('ff')` |

## DNS Rebinding / TOCTOU 缓解参考

**来源**:
- [OWASP SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- Node.js `dns.resolver` vs net `connect` — 两次解析独立性

### 可行缓解措施
1. **DNS pinning**: 使用 `dns.lookup()`（和 net 模块同源 API）替代 `dns.resolve4/resolve6`
2. **Double-fetch**: 连接建立后重新解析 DNS 对比两次结果
3. **Socket-level IP binding**: 先解析 IP，连接到 IP（而非 hostname），设置 `Host` header
4. **Deny on DNS mismatch**: 如果 `dns.resolve4` 返回多个 A 记录 → 拒绝请求

当前代码中，`isSafeURL()` 使用 `dns.resolve4` + `dns.resolve6` 分别查询，`fetch()` 底层使用 Go 的 DNS 解析器，两者不同。

## node:vm 沙箱逃逸研究

**来源**: Node.js Security WG docs, known vm escape vectors

### 已知逃逸技术
1. `this.constructor.constructor('return process')()` — 通过构造函数链
2. `(function(){}).constructor('return process')()` — 通过函数构造函数
3. `Object.getPrototypeOf(async function(){}).constructor('return process')()` — 通过异步函数
4. `String.constructor('return process')()` — 原始包装器

### Node.js 官方立场
> "vm 模块不是安全机制。**不要用它来运行不可信代码。**"
> — https://nodejs.org/api/vm.html

### 缓解措施（非完全替代品）
- `const vm = require('vm'); const ctx = vm.createContext(Object.create(null));` — 限制原型链
- 移除 `require('module')` 和 `process` 引用
- 使用 `--experimental-vm-modules` 沙箱（同样不提供严格安全）

## Windows 路径安全参考

**来源**:
- [MSDN File Paths on Windows](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)
- Node.js `fs.realpathSync` 在 Windows 上跟随 junction

### Windows 路径绕过技术
1. **NTFS Junction**: `mklink /J link target` — `path.resolve()` 不解析，`fs.realpathSync()` 解析
2. **符号链接**: `mklink link target` — 同上
3. **8.3 短名**: `DOCUME~1` 绕过后缀检查
4. **保留名**: `CON`, `NUL`, `PRN`, `AUX` 等
5. **NTFS 流**: `file:stream:$DATA` 绕过存在性检查
6. **`\\.\` 前缀**: 绕过相对路径检查
7. **`\\?\` 前缀**: 长路径模式下不解析 `.`/`..`
8. **大小写不敏感**: 路径正则匹配可能失效

### 当前防护分析
- `resolveSafeInputPath()` 有 realpath 检查（第 134-142 行）
- `resolveSafeOutputDir()` 无 realpath 检查
- `resolveDownloadPath()` realpath 检查在文件不存在时静默通过
- 无一处处理 `\\.\` 或 `\\?\` 前缀
