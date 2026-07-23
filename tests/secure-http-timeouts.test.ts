import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver } from '../src/core/secure-http-client.js';

const resolver: DnsResolver = {
  resolve4: async hostname => hostname === 'timeout-origin.test' ? ['127.0.0.1'] : [],
  resolve6: async () => [],
};

async function start(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('test server did not expose a TCP port');
  return address.port;
}
async function stop(server: Server): Promise<void> {
  if (!server.listening) return;
  server.close();
  await once(server, 'close');
}

describe('secureFetch local timeouts', () => {
  const servers: Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map(stop)); });

  it('rejects a delayed first byte with the stable total-timeout code', async () => {
    const server = createServer((_request, response) => { setTimeout(() => response.end('late'), 80); });
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://timeout-origin.test:${port}/total`, {
      allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]), timeout: 20, connectTimeout: 20,
    })).resolves.toMatchObject({ status: 0, errorCode: 'TOTAL_TIMEOUT' });
  });

  it('rejects an idle response body with the stable body-timeout code and no partial payload', async () => {
    const server = createServer((_request, response) => {
      response.write('partial');
      setTimeout(() => response.end('late'), 80);
    });
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://timeout-origin.test:${port}/idle`, {
      allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]), timeout: 200, connectTimeout: 50, idleTimeout: 20,
    })).resolves.toMatchObject({ status: 0, body: '', errorCode: 'BODY_TIMEOUT' });
  });
});
