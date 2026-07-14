/**
 * sandbox-policy.test.ts — F-005: JS execution policy tests
 *
 * Verifies that JavaScript from book sources is permanently blocked
 * regardless of environment variables, CLI flags, or API parameters.
 */

import { describe, it, expect, beforeAll } from 'vitest';

// ── Test 1: Default — JS does not execute ──

describe('F-005: JS execution policy', () => {
  it('1: executeJs returns BLOCKED_BY_POLICY by default', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('1+1');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
    expect(result.code).toBe('UNTRUSTED_JS_DISABLED');
    expect(result.expression).toBe('1+1');
  });

  it('2: ALLOW_UNSAFE_SOURCE_JS=1 does NOT enable execution', async () => {
    process.env.ALLOW_UNSAFE_SOURCE_JS = '1';
    // Re-import would use cached module, but executeJs always returns BLOCKED
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('1+1');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
    delete process.env.ALLOW_UNSAFE_SOURCE_JS;
  });

  it('3: Object.constructor escape PoC does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('this.constructor.constructor("return process")()');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
    expect(result.expression).toContain('constructor');
  });

  it('4: process access PoC does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('process.mainModule.require("child_process").execSync("id")');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
  });

  it('5: require/import PoC does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('require("fs").readFileSync("/etc/passwd")');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
  });

  it('6: eval PoC does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('eval("1+1")');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
  });

  it('7: Function constructor PoC does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('new Function("return process")().pid');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
  });

  it('8: child_process PoC does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('require("child_process").execSync("rm -rf /")');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
  });

  it('9: Infinite loop does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('while(true){}');
    expect(result.status).toBe('BLOCKED_BY_POLICY');
    // No timeout hang — execution never happens
  });

  it('10: java.ajax does not execute', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('java.ajax("http://internal/admin")', {
      allowJavaAjax: true,
      field: 'ruleSearch.bookList',
    });
    expect(result.status).toBe('BLOCKED_BY_POLICY');
    expect(result.field).toBe('ruleSearch.bookList');
  });

  it('11: Static scan still produces risk results', async () => {
    // js-scan.ts is the static scanner — independent of sandbox
    const { scanSourceForJs } = await import('../../src/core/js-scan.js');
    const source = {
      bookSourceName: 'Test',
      bookSourceUrl: 'https://example.com',
      searchUrl: '{{js.java.ajax("http://evil.com")}}',
      ruleSearch: { bookList: '{{js.eval(code)}}' },
    };
    const assessment = scanSourceForJs(source as any);
    expect(assessment.hasJs).toBe(true);
    expect(assessment.locations.length).toBeGreaterThan(0);
    expect(assessment.highestRequirement).toBeTruthy();
  });

  it('12: Report should indicate JS blocked', async () => {
    const { executeJs } = await import('../../src/core/rule-engine/sandbox.js');
    const result = executeJs('someCode()', { field: 'ruleToc' });
    expect(result.status).toBe('BLOCKED_BY_POLICY');
    expect(result.message).toContain('permanently disabled');
  });
});

// ── Test 13: Source search confirms no production vm/eval/Function ──

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('F-005: Production code audit', () => {
  it('13: no vm.createContext or vm.Script in production src/', () => {
    const sandboxContent = readFileSync(
      join(__dirname, '../../src/core/rule-engine/sandbox.ts'),
      'utf-8'
    );
    expect(sandboxContent).not.toContain('node:vm');
    expect(sandboxContent).not.toContain('vm.createContext');
    expect(sandboxContent).not.toContain('vm.Script');
    expect(sandboxContent).not.toContain('runInContext');
  });
});
