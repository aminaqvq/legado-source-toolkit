import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl, isTrustedAppUrl } from '../desktop/security.js';

describe('desktop navigation policy', () => {
  it('permits only the exact local application origin', () => {
    const origin = 'http://127.0.0.1:43210';
    expect(isTrustedAppUrl('http://127.0.0.1:43210/#process', origin)).toBe(true);
    expect(isTrustedAppUrl('http://127.0.0.1:43211/', origin)).toBe(false);
    expect(isTrustedAppUrl('https://example.com/', origin)).toBe(false);
  });

  it('allows only credentials-free HTTPS external URLs', () => {
    expect(isSafeExternalUrl('https://example.com/docs')).toBe(true);
    expect(isSafeExternalUrl('http://example.com/')).toBe(false);
    expect(isSafeExternalUrl('https://user:pass@example.com/')).toBe(false);
  });
});
