import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver } from '../src/core/secure-http-client.js';

const resolver: DnsResolver = {
  resolve4: async hostname => hostname === 'framing-origin.test' ? ['127.0.0.1'] : [],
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

function rawResponse(payload: string): Server {
  return createServer((socket: Socket) => {
    socket.once('data', () => socket.end(payload));
  });
}

describe('secureFetch local HTTP framing security', () => {
  const servers: Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map(stop)); });

  it.each([
    ['Content-Length plus Transfer-Encoding', 'HTTP/1.1 200 OK\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n4\r\ntest\r\n0\r\n\r\n'],
    ['conflicting Content-Length values', 'HTTP/1.1 200 OK\r\nContent-Length: 4\r\nContent-Length: 5\r\n\r\ntest'],
    ['malformed chunk size', 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nnot-hex\r\ntest\r\n0\r\n\r\n'],
    ['truncated Content-Length body', 'HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort'],
    ['malformed status line', 'HTTP/not-http 200 OK\r\nContent-Length: 0\r\n\r\n'],
  ])('fails closed for %s', async (_name, payload) => {
    const server = rawResponse(payload);
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://framing-origin.test:${port}/`, {
      allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]), timeout: 500,
    })).resolves.toMatchObject({ status: 0, body: '', error: expect.any(String) });
  });

  it('fails closed when response headers exceed the transport limit', async () => {
    const server = rawResponse(`HTTP/1.1 200 OK\r\nX-Large: ${'a'.repeat(17 * 1024)}\r\nContent-Length: 0\r\n\r\n`);
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://framing-origin.test:${port}/headers`, {
      allowPrivate: true, dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]), timeout: 500,
    })).resolves.toMatchObject({ status: 0, body: '', error: expect.any(String) });
  });
});
