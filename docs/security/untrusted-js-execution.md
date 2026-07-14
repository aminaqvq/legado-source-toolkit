# Untrusted JavaScript Execution Policy

## Current Status: **PERMANENTLY DISABLED**

As of version 1.6.0-rc.1, Legado Source Toolkit **completely disables** execution of
JavaScript originating from book source files. This is a permanent security policy
decision — no environment variable, CLI flag, API parameter, or UI control can
re-enable it.

## Why

Node.js `node:vm` is [explicitly documented as NOT a security boundary](https://nodejs.org/api/vm.html).
Untrusted code running in a `vm` context can escape via:

- Constructor chain traversal (`this.constructor.constructor('return process')()`)
- Prototype pollution
- `Proxy` traps
- `async function` constructor chains
- `SharedArrayBuffer` and `Atomics` races
- Various other techniques that cannot be mitigated within the same process

No combination of:
- Freezing `globalThis`
- Deleting constructors
- Setting timeouts
- Wrapping in Proxies

...can make `vm` safe for untrusted code.

## What Was Removed

| Component | Status |
|-----------|--------|
| `src/core/rule-engine/sandbox.ts` — `vm.createContext()` + `vm.Script.runInContext()` | Removed — no longer imports `node:vm` |
| `src/constants/defaults.ts` — `allowUnsafeSourceJs()` + `ALLOW_UNSAFE_SOURCE_JS` env var | Removed |
| `src/core/rule-engine/sandbox.ts` — `allowJavaAjax` network bridge | Removed (ignored) |

## What Remains

- **Static scanning** (`src/core/js-scan.ts`) — pattern-matches source fields for JS
  indicators (eval, new Function, java.ajax, etc.) for risk reporting.
  **Does not execute any code.**
- **Structured block result** — `executeJs()` returns a typed `JsExecutionResult`
  with `status: 'BLOCKED_BY_POLICY'` and descriptive message.

## If JS Execution Is Required in the Future

Any future implementation MUST use **process-level isolation**, not in-process sandboxing:

1. **Separate low-privilege process** (child_process, worker_threads, or container)
2. **Dedicated OS user** with no filesystem write access to project directories
3. **Read-only or empty filesystem** — no access to source code, config, or data
4. **No inherited environment variables** — no secrets, tokens, or API keys
5. **No network access by default** — explicit allowlist only
6. **Resource limits**:
   - CPU: hard limit (e.g., 1 second)
   - Memory: hard limit (e.g., 128 MB)
   - Number of processes: 1 (no forking)
   - File descriptors: 0 (no filesystem access)
   - Total wall-clock time: hard deadline with parent kill
7. **Structured IPC** — only JSON messages over stdin/stdout or a dedicated socket
8. **Input/output size limits** — max input 1 MB, max output 10 MB
9. **Parent kill deadline** — if child does not exit within N seconds after completing,
   parent sends SIGKILL

> **Even with all these mitigations, child_process and worker_threads are not
> automatically security boundaries.** Each must be hardened independently.

## References

- [Node.js vm documentation — Security](https://nodejs.org/api/vm.html#vm-executing-javascript)
- [OWASP — Server-Side JavaScript Injection](https://owasp.org/www-community/attacks/Server_Side_JS_Injection)
- [F-005 remediation report](../remediation/F-005.md)
