import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver } from '../src/core/secure-http-client.js';

const resolver: DnsResolver = {
  resolve4: async hostname => hostname === 'compression-origin.test' ? ['127.0.0.1'] : [],
  resolve6: async () => [],
};
async function start(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('test server did not expose a TCP port');
  return address.port;
}
async function stop(server: Server): Promise<void> { if (server.listening) { server.close(); await once(server, 'close'); } }

describe('secureFetch local compression failures', () => {
  const servers: Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map(stop)); });

  it('rejects an invalid gzip stream without returning partial data', async () => {
    const server = createServer((_request, response) => {
      response.setHeader('content-encoding', 'gzip');
      response.end(Buffer.from('not-a-gzip-stream'));
    });
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://compression-origin.test:${port}/bad-gzip`, {
      allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]),
    })).resolves.toMatchObject({ status: 0, body: '', errorCode: 'INVALID_RESPONSE' });
  });

  it('returns no body for 204 and 304 responses', async () => {
    const server = createServer((request, response) => {
      response.statusCode = request.url === '/not-modified' ? 304 : 204;
      response.end();
    });
    servers.push(server);
    const port = await start(server);
    const options = { allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]) };

    await expect(secureFetch(`http://compression-origin.test:${port}/empty`, options)).resolves.toMatchObject({ status: 204, body: '', error: null });
    await expect(secureFetch(`http://compression-origin.test:${port}/not-modified`, options)).resolves.toMatchObject({ status: 304, body: '', error: null });
  });
});
