import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { DesktopRuntimeServer } from '../desktop/runtime-server.js';
import { startDesktopRuntime } from '../desktop/runtime-server.js';

const servers: DesktopRuntimeServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

describe('desktop runtime server', () => {
  it('binds an OS-assigned loopback port and enforces its token', async () => {
    const token = randomBytes(32).toString('base64url');
    const server = await startDesktopRuntime(token, '__missing_test_web_dist__');
    servers.push(server);

    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${server.url}/api/health`)).status).toBe(200);
    expect((await fetch(`${server.url}/api/uploads`)).status).toBe(401);
    expect((await fetch(`${server.url}/api/uploads`, { headers: { 'x-lst-desktop-token': token } })).status).toBe(200);
  });
});
