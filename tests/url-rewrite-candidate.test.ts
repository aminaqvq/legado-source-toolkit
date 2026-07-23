import { describe, expect, it } from 'vitest';
import { generateConservativeUrlRewriteCandidate } from '../src/core/url-rewrite.js';

describe('safe URL rewrite candidate generation', () => {
  it('creates only conservative candidates and never mutates the input', () => {
    const original = ' HTTP://EXAMPLE.COM:80?token=Keep#fragment ';
    const result = generateConservativeUrlRewriteCandidate(original);

    expect(original).toBe(' HTTP://EXAMPLE.COM:80?token=Keep#fragment ');
    expect(result.candidateUrl).toBe('http://example.com/?token=Keep');
    expect(result.reasonCode).toBe('CANDIDATE_READY');
  });

  it.each([
    ['does not invent a candidate for already canonical HTTP', 'http://example.com/path', undefined],
    ['does not invent a candidate for already canonical HTTPS', 'https://example.com/path', undefined],
    ['preserves path case', 'https://EXAMPLE.COM/Case/Path', 'https://example.com/Case/Path'],
    ['preserves query ordering', 'https://EXAMPLE.COM/p?b=2&a=1', 'https://example.com/p?b=2&a=1'],
    ['preserves www', 'https://WWW.example.com/p', 'https://www.example.com/p'],
  ])('%s', (_name, original, expected) => {
    expect(generateConservativeUrlRewriteCandidate(original).candidateUrl).toBe(expected);
  });

  it.each([
    'HTTP://EXAMPLE.COM:80/a/../private?token=Keep#fragment',
    'HTTP://EXAMPLE.COM:80/%2e%2e/private?token=Keep#fragment',
  ])('does not serialize paths whose dot segments or percent encoding could change meaning: %s', original => {
    const result = generateConservativeUrlRewriteCandidate(original);

    expect(result.candidateUrl).toBeUndefined();
    expect(result.status).toBe('unchanged');
  });

  it.each(['file:///etc/passwd', 'data:text/plain,x', 'javascript:alert(1)', 'https://user:pass@example.com/', 'not a url'])('rejects unsafe or invalid input: %s', original => {
    const result = generateConservativeUrlRewriteCandidate(original);
    expect(result.candidateUrl).toBeUndefined();
    expect(result.reasonCode).toMatch(/UNSUPPORTED_PROTOCOL|HAS_CREDENTIALS|INVALID_URL/);
  });
});
