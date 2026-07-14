/**
 * sandbox.ts — F-005: JavaScript execution policy
 *
 * SECURITY DECISION: JavaScript from untrusted book sources is PERMANENTLY
 * DISABLED. Node.js `vm` is NOT a security boundary — untrusted code can
 * escape via constructor chains, prototype pollution, or various other
 * techniques that cannot be mitigated within the same process.
 *
 * This module provides a BLOCKED_BY_POLICY result for all JS execution
 * requests. Static scanning (js-scan.ts) remains available for risk
 * assessment, but no code from book sources is ever executed.
 *
 * If JS execution is ever needed in the future, it MUST run in a separate
 * low-privilege process or container (see docs/security/untrusted-js-execution.md).
 *
 * @see docs/security/untrusted-js-execution.md
 */

// ── Types ──

export interface JsExecutionResult {
  status: 'BLOCKED_BY_POLICY';
  code: 'UNTRUSTED_JS_DISABLED';
  /** Human-readable explanation */
  message: string;
  /** The original JS expression that was blocked */
  expression: string;
  /** Source field or location context */
  field?: string;
}

export interface SandboxOptions {
  /** Execution timeout in ms (ignored — JS execution disabled) */
  timeout?: number;
  /** Search keyword available as `key` in JS (ignored — JS execution disabled) */
  key?: string;
  /** Base URL available as `baseUrl` in JS (ignored) */
  baseUrl?: string;
  /** Page number available as `page` in JS (ignored) */
  page?: number;
  /** Additional variables (ignored) */
  variables?: Record<string, unknown>;
  /** Current result context (ignored) */
  resultContext?: { text?: string; html?: string };
  /** Whether to allow java.ajax HTTP calls (ignored — JS execution disabled) */
  allowJavaAjax?: boolean;
  /** Source field or location for reporting */
  field?: string;
}

// ── Constants ──

/** @deprecated Kept for backward-compat references. JS execution is permanently disabled. */
export const SKIPPED_UNSAFE_JS = 'BLOCKED_BY_POLICY:UNTRUSTED_JS_DISABLED';

// ── Main API ──

/**
 * Evaluate a JavaScript expression from a book source.
 *
 * ALWAYS returns BLOCKED_BY_POLICY. No JavaScript from untrusted sources
 * is ever executed, regardless of environment variables, CLI flags, or API
 * parameters. This is a permanent security policy.
 *
 * @param code - The JS expression (not executed, only recorded)
 * @param options - Context for reporting (ignored for execution)
 * @returns Structured BLOCKED_BY_POLICY result
 */
export function executeJs(
  code: string,
  options: SandboxOptions = {},
): JsExecutionResult {
  return {
    status: 'BLOCKED_BY_POLICY',
    code: 'UNTRUSTED_JS_DISABLED',
    message: 'JavaScript execution from book sources is permanently disabled. '
      + 'Node.js vm is not a security boundary. '
      + 'See docs/security/untrusted-js-execution.md for details.',
    expression: code,
    field: options.field,
  };
}

/**
 * Check if a JS expression is syntactically valid.
 *
 * NOTE: This only checks syntax — it does NOT execute the code.
 * Returns true for any non-empty string.
 */
export function validateJs(code: string): boolean {
  return typeof code === 'string' && code.trim().length > 0;
}

/**
 * Error class for sandbox execution failures.
 * NOTE: executeJs() now returns a structured result instead of throwing.
 * This class is kept for backward compatibility with existing catch blocks.
 * New code should check the result.status field.
 */
export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxError';
  }
}
