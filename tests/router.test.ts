/**
 * router.test.ts — Hash router unit tests
 */

import { describe, it, expect } from 'vitest';
import { parsePageHash, pageToHash, PAGES } from '../web/router';

describe('PAGES', () => {
  it('should include all known pages', () => {
    expect(PAGES).toContain('dashboard');
    expect(PAGES).toContain('upload');
    expect(PAGES).toContain('inspect');
    expect(PAGES).toContain('process');
    expect(PAGES).toContain('results');
    expect(PAGES).toContain('sources');
    expect(PAGES).toContain('duplicates');
    expect(PAGES).toContain('namecleaning');
    expect(PAGES).toContain('urlnormalization');
    expect(PAGES).toContain('consistency');
    expect(PAGES).toContain('audit');
    expect(PAGES).toContain('debug');
  });
});

describe('parsePageHash', () => {
  it('should parse #results → results', () => {
    expect(parsePageHash('#results')).toBe('results');
  });

  it('should parse #dashboard → dashboard', () => {
    expect(parsePageHash('#dashboard')).toBe('dashboard');
  });

  it('should return dashboard for empty hash', () => {
    expect(parsePageHash('')).toBe('dashboard');
  });

  it('should return dashboard for unknown hash', () => {
    expect(parsePageHash('#unknown')).toBe('dashboard');
  });

  it('should return dashboard for null-like hash', () => {
    expect(parsePageHash('')).toBe('dashboard');
  });

  it('should return dashboard for non-existent page', () => {
    expect(parsePageHash('#nonexistent123')).toBe('dashboard');
  });

  it('should trim whitespace', () => {
    expect(parsePageHash('  #results  ')).toBe('results');
  });

  it('should be case-sensitive — #Results returns dashboard', () => {
    expect(parsePageHash('#Results')).toBe('dashboard');
  });

  it('should handle hash without # prefix', () => {
    expect(parsePageHash('results')).toBe('results');
  });

  it('should handle unknown without # prefix', () => {
    expect(parsePageHash('totallyfake')).toBe('dashboard');
  });

  // Verify all known pages roundtrip correctly
  for (const page of PAGES) {
    it(`should roundtrip ${page}`, () => {
      const hash = pageToHash(page); // e.g. "#results"
      expect(parsePageHash(hash)).toBe(page);
    });
  }
});

describe('pageToHash', () => {
  it('should convert dashboard to #dashboard', () => {
    expect(pageToHash('dashboard')).toBe('#dashboard');
  });

  it('should convert results to #results', () => {
    expect(pageToHash('results')).toBe('#results');
  });

  it('should convert audit to #audit', () => {
    expect(pageToHash('audit')).toBe('#audit');
  });
});
