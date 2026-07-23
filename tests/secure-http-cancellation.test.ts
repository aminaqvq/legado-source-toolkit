import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver } from '../src/core/secure-http-client.js';

const resolver: DnsResolver = {
  resolve4: async hostname => hostname === 'cancel-origin.test' ? ['127.0.0.1'] : [],
  resolve6: async () => [],
};

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('local cancellation server did not expose a TCP port');
  return address.port;
}
async function close(server: Server): Promise<void> { if (server.listening) { server.close(); await once(server, 'close'); } }

describe('secureFetch cancellation', () => {
  const servers: Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map(close)); });

  it('returns REQUEST_ABORTED before DNS or socket activity and preserves the reason', async () => {
    const controller = new AbortController();
    controller.abort(new Error('caller-cancelled'));
    let dnsCalls = 0;
    const result = await secureFetch('http://cancel-origin.test:8080/', {
      signal: controller.signal,
      dnsResolver: { resolve4: async () => { dnsCalls++; return ['127.0.0.1']; }, resolve6: async () => [] },
      allowPrivate: true,
      testOnlyAllowedPorts: new Set([8080]),
    });
    expect(result).toMatchObject({ status: 0, errorCode: 'REQUEST_ABORTED', error: 'caller-cancelled' });
    expect(dnsCalls).toBe(0);
  });

  it('cancels while DNS resolution is pending without waiting for the resolver', async () => {
    const controller = new AbortController();
    const result = secureFetch('http://cancel-origin.test:8080/', {
      signal: controller.signal,
      allowPrivate: true,
      testOnlyAllowedPorts: new Set([8080]),
      dnsResolver: {
        resolve4: async () => {
          await new Promise(resolve => setTimeout(resolve, 250));
          return ['127.0.0.1'];
        },
        resolve6: async () => [],
      },
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const startedAt = Date.now();
    controller.abort('cancel during DNS');

    await expect(result).resolves.toMatchObject({ status: 0, errorCode: 'REQUEST_ABORTED', error: 'cancel during DNS' });
    expect(Date.now() - startedAt).toBeLessThan(150);
  });

  it('destroys an active response on abort, allows the server to close, and leaves a later request usable', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/slow') {
        response.write('first');
        setTimeout(() => response.end('late'), 250);
        return;
      }
      response.end('healthy');
    });
    servers.push(server);
    const port = await listen(server);
    const controller = new AbortController();
    const pending = secureFetch(`http://cancel-origin.test:${port}/slow`, {
      signal: controller.signal,
      allowPrivate: true,
      dnsResolver: resolver,
      testOnlyAllowedPorts: new Set([port]),
      timeout: 1_000,
      idleTimeout: 1_000,
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    controller.abort('operator cancelled active body');

    await expect(pending).resolves.toMatchObject({ status: 0, body: '', errorCode: 'REQUEST_ABORTED', error: 'operator cancelled active body' });
    await expect(secureFetch(`http://cancel-origin.test:${port}/healthy`, {
      allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]),
    })).resolves.toMatchObject({ status: 200, body: 'healthy', error: null });
  });
});
