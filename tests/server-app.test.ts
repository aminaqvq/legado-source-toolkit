import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createServerApp } from '../src/server/app.js';

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('createServerApp', () => {
  it('creates an injectable local API without binding a network port', async () => {
    const app = await createServerApp({ webDistPath: '__missing_test_web_dist__' });
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, data: { status: 'ok' } });
  });

  it('requires the in-memory desktop token for non-health API calls', async () => {
    const app = await createServerApp({ webDistPath: '__missing_test_web_dist__', desktopToken: 'test-token' });
    apps.push(app);

    // Health is intentionally public so the main process can wait for readiness without exposing its token.
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/uploads' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/uploads', headers: { 'x-lst-desktop-token': 'wrong-token' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/uploads', headers: { 'x-lst-desktop-token': 'test-token' } })).statusCode).toBe(200);
  });

  it('serves a supplied web distribution directory', async () => {
    const webDistPath = await mkdtemp(join(tmpdir(), 'lst-web-dist-'));
    await writeFile(join(webDistPath, 'index.html'), '<!doctype html><div id="root">web-ui</div>');
    const app = await createServerApp({ webDistPath });
    apps.push(app);

    try {
      const response = await app.inject({ method: 'GET', url: '/' });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('<div id="root">web-ui</div>');
    } finally {
      await rm(webDistPath, { recursive: true, force: true });
    }
  });
});
