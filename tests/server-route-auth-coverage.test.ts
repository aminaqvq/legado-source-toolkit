import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createServerApp } from '../src/server/app.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const SENSITIVE_ROUTES = [
  '/api/debug', '/api/fetch-urls', '/api/upload', '/api/uploads', '/api/uploads/preview', '/api/download',
  '/api/inspect', '/api/process', '/api/validate', '/api/jobs/test', '/api/jobs/test/cancel',
  '/api/results', '/api/results/test', '/api/results/test/reexports', '/api/results/test/dedupe-groups',
  '/api/results/test/name-decisions', '/api/results/test/dedupe-decisions',
] as const;

describe('desktop API authentication coverage', () => {
  it('requires the desktop token for each sensitive API surface', async () => {
    const app = await createServerApp({ webDistPath: '__missing_test_web_dist__', desktopToken: 't'.repeat(32) });
    apps.push(app);

    for (const url of SENSITIVE_ROUTES) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(401);
    }
  });
});
