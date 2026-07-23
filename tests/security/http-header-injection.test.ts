import { describe, expect, it } from 'vitest';
import { validateRequestHeaders } from '../../src/core/secure-http-client.js';

describe('secure transport header validation', () => {
  it.each([
    ['CRLF value', { 'x-safe': 'ok\r\nHost: attacker.test' }],
    ['bare CR', { 'x-safe': 'ok\rvalue' }],
    ['bare LF', { 'x-safe': 'ok\nvalue' }],
    ['NUL', { 'x-safe': 'ok\0value' }],
    ['invalid name', { 'x bad': 'value' }],
    ['reserved Host case bypass', { HOST: 'attacker.test' }],
    ['reserved framing case bypass', { 'Transfer-Encoding': 'chunked' }],
  ])('rejects %s', (_label, headers) => {
    expect(() => validateRequestHeaders(headers)).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST_HEADER' }));
  });

  it('normalizes ordinary header names while rejecting values Node cannot serialize safely', () => {
    expect(validateRequestHeaders({ 'X-Source': 'Legado', 'user-agent': 'Legado' }))
      .toEqual({ 'x-source': 'Legado', 'user-agent': 'Legado' });
    expect(() => validateRequestHeaders({ 'x-source': '阅读工具' }))
      .toThrow(expect.objectContaining({ code: 'INVALID_REQUEST_HEADER' }));
  });
});
