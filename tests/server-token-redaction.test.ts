import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createServerApp } from '../src/server/app.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

describe('desktop token redaction', () => {
  it('never reflects a supplied token in unauthorized responses', async () => {
    const secret = 's'.repeat(32);
    const app = await createServerApp({ webDistPath: '__missing_test_web_dist__', desktopToken: secret });
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/api/uploads', headers: { 'x-lst-desktop-token': 'attacker-token' } });

    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain('attacker-token');
    expect(response.body).not.toContain(secret);
  });
});
