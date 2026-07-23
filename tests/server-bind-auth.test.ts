import { describe, expect, it } from 'vitest';
import { assertServerBindSecurity } from '../src/server/app.js';

describe('non-loopback bind authentication', () => {
  it.each(['127.0.0.1', '127.42.0.1', '::1', 'localhost'])('permits loopback host %s without a token', host => {
    expect(() => assertServerBindSecurity(host)).not.toThrow();
  });

  it.each(['0.0.0.0', '::', '192.168.1.10', '8.8.8.8'])('rejects non-loopback host %s without a strong token', host => {
    expect(() => assertServerBindSecurity(host)).toThrow(expect.objectContaining({ code: 'NON_LOOPBACK_AUTH_REQUIRED' }));
  });

  it('permits non-loopback binding only with a 32-byte token', () => {
    expect(() => assertServerBindSecurity('0.0.0.0', 'short')).toThrow(expect.objectContaining({ code: 'WEAK_SERVER_TOKEN' }));
    expect(() => assertServerBindSecurity('0.0.0.0', 'a'.repeat(32))).not.toThrow();
  });
});
