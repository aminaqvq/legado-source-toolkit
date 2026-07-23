import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver, type PinnedRequestTarget } from '../src/core/secure-http-client.js';

const localResolver: DnsResolver = {
  resolve4: async hostname => hostname === 'protocol-origin.test' ? ['127.0.0.1'] : [],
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

function localOptions(port: number) {
  return { allowPrivate: true, dnsResolver: localResolver, testOnlyAllowedPorts: new Set([port]) };
}

describe('secureFetch local HTTP protocol matrix', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(stop));
  });

  it('reads Content-Length, chunked multi-chunk bodies, HEAD, and POST framing through Node HTTP', async () => {
    let postBody = '';
    const server = createServer((request, response) => {
      if (request.url === '/head') {
        response.setHeader('content-length', '7');
        response.end('ignored');
        return;
      }
      if (request.url === '/post') {
        request.setEncoding('utf8');
        request.on('data', chunk => { postBody += chunk; });
        request.on('end', () => response.end('posted'));
        return;
      }
      response.write('multi-');
      response.end('chunk');
    });
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://protocol-origin.test:${port}/chunks`, localOptions(port)))
      .resolves.toMatchObject({ status: 200, body: 'multi-chunk', error: null });
    await expect(secureFetch(`http://protocol-origin.test:${port}/head`, { ...localOptions(port), method: 'HEAD' }))
      .resolves.toMatchObject({ status: 200, body: '', error: null });
    await expect(secureFetch(`http://protocol-origin.test:${port}/post`, { ...localOptions(port), method: 'POST', body: 'request-payload' }))
      .resolves.toMatchObject({ status: 200, body: 'posted', error: null });
    expect(postBody).toBe('request-payload');
  });

  it.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ] as const)('decodes a %s response and enforces the decompressed body limit', async (encoding, compress) => {
    const decoded = 'decoded protocol response';
    const server = createServer((_request, response) => {
      response.setHeader('content-encoding', encoding);
      response.end(compress(Buffer.from(decoded)));
    });
    servers.push(server);
    const port = await start(server);

    await expect(secureFetch(`http://protocol-origin.test:${port}/compressed`, localOptions(port)))
      .resolves.toMatchObject({ status: 200, body: decoded, error: null });
    await expect(secureFetch(`http://protocol-origin.test:${port}/limited`, { ...localOptions(port), maxBodyBytes: 8 }))
      .resolves.toMatchObject({ status: 0, errorCode: 'BODY_TOO_LARGE' });
  });

  it('retries through a public resolver after a compatibility-mapped TLS failure', async () => {
    const primaryResolver: DnsResolver = {
      resolve4: async hostname => hostname === 'proxy-mapped.test' ? ['198.18.0.58'] : [],
      resolve6: async () => [],
    };
    const publicResolver: DnsResolver = {
      resolve4: async hostname => hostname === 'proxy-mapped.test' ? ['8.8.8.8'] : [],
      resolve6: async () => [],
    };
    const addresses: string[] = [];
    const result = await secureFetch('https://proxy-mapped.test/source.json', {
      dnsResolver: primaryResolver,
      publicDnsResolver: publicResolver,
      testOnlyPinnedRequest: async (target: PinnedRequestTarget) => {
        addresses.push(target.address);
        if (target.address === '198.18.0.58') throw Object.assign(new Error('TLS reset'), { code: 'ECONNRESET' });
        return { status: 200, headers: { 'content-type': 'application/json' }, body: '[]', connectMs: 1, tlsHandshakeMs: 1, firstByteMs: 1 };
      },
    });

    expect(addresses).toEqual(['198.18.0.58', '8.8.8.8']);
    expect(result).toMatchObject({ status: 200, body: '[]', error: null });
  });

  it('does not query public DNS after a failure from a normal public address', async () => {
    const primaryResolver: DnsResolver = {
      resolve4: async hostname => hostname === 'public-origin.test' ? ['8.8.8.8'] : [],
      resolve6: async () => [],
    };
    let publicDnsQueries = 0;
    const publicResolver: DnsResolver = {
      resolve4: async () => { publicDnsQueries++; return ['1.1.1.1']; },
      resolve6: async () => [],
    };
    const result = await secureFetch('https://public-origin.test/source.json', {
      dnsResolver: primaryResolver,
      publicDnsResolver: publicResolver,
      testOnlyPinnedRequest: async () => { throw Object.assign(new Error('TLS reset'), { code: 'ECONNRESET' }); },
    });

    expect(publicDnsQueries).toBe(0);
    expect(result).toMatchObject({ status: 0, errorCode: 'ECONNRESET' });
  });

  it('does not return redirect response bodies as final bodies', async () => {
    let port = 0;
    const server = createServer((request, response) => {
      if (request.url === '/redirect') {
        response.statusCode = 302;
        response.setHeader('location', `http://protocol-origin.test:${port}/final`);
        response.end('redirect-only-body');
        return;
      }
      response.end('final-body');
    });
    servers.push(server);
    port = await start(server);

    await expect(secureFetch(`http://protocol-origin.test:${port}/redirect`, localOptions(port)))
      .resolves.toMatchObject({ status: 200, body: 'final-body', redirected: true, redirectCount: 1, error: null });
  });
});
