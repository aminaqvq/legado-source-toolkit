import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver } from '../../src/core/secure-http-client.js';

const testResolver: DnsResolver = {
  resolve4: async hostname => hostname.endsWith('.test') ? ['127.0.0.1'] : [],
  resolve6: async () => [],
};

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('local test server did not expose a TCP port');
  return address.port;
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  server.close();
  await once(server, 'close');
}

describe('secureFetch local redirect integration', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(close));
  });

  it('removes sensitive headers and rebuilds Host after a cross-origin redirect', async () => {
    let targetHeaders: IncomingHttpHeaders | undefined;
    let targetUrl: string | undefined;
    const originB = createServer((request, response) => {
      targetHeaders = request.headers;
      targetUrl = request.url;
      response.setHeader('content-type', 'application/json');
      response.end('{"ok":true}');
    });
    let originBPort = 0;
    const originA = createServer((_request, response) => {
      response.statusCode = 302;
      response.setHeader('location', `http://origin-b.test:${originBPort}/final#fragment-not-sent`);
      response.end('redirect response must not be returned');
    });
    servers.push(originA, originB);
    originBPort = await listen(originB);
    const originAPort = await listen(originA);

    const result = await secureFetch(`http://origin-a.test:${originAPort}/start`, {
      dnsResolver: testResolver,
      allowPrivate: true,
      testOnlyAllowedPorts: new Set([originAPort, originBPort]),
      headers: {
        authorization: 'Bearer local-test-token',
        cookie: 'session=local-test-cookie',
        'proxy-authorization': 'Basic local-test-proxy',
        'x-contract-header': 'preserved',
      },
    });

    expect(result).toMatchObject({
      status: 200,
      body: '{"ok":true}',
      redirected: true,
      redirectCount: 1,
      resolvedUrl: `http://origin-b.test:${originBPort}/final#fragment-not-sent`,
      error: null,
    });
    expect(targetHeaders).toMatchObject({
      host: `origin-b.test:${originBPort}`,
      'x-contract-header': 'preserved',
    });
    expect(targetHeaders?.authorization).toBeUndefined();
    expect(targetHeaders?.cookie).toBeUndefined();
    expect(targetHeaders?.['proxy-authorization']).toBeUndefined();
    expect(targetHeaders?.['content-length']).toBeUndefined();
    expect(targetUrl).toBe('/final');
  });

  it('rejects redirect loops and invalid userinfo targets, while production rejects a private target', async () => {
    let port = 0;
    let reclassifyCalls = 0;
    const resolver: DnsResolver = {
      resolve4: async hostname => {
        if (hostname === 'private-target.test') return ['10.0.0.1'];
        reclassifyCalls++;
        return ['127.0.0.1'];
      },
      resolve6: async () => [],
    };
    const origin = createServer((request, response) => {
      if (request.url === '/loop') response.setHeader('location', '/loop');
      else if (request.url === '/userinfo') response.setHeader('location', `http://user:pass@origin-a.test:${port}/final`);
      else if (request.url === '/private') response.setHeader('location', `http://private-target.test:${port}/final`);
      else response.end('final');
      if (request.url !== '/final') { response.statusCode = 302; response.end('redirect'); }
    });
    servers.push(origin);
    port = await listen(origin);
    const options = { dnsResolver: resolver, allowPrivate: true, testOnlyAllowedPorts: new Set([port]) };

    await expect(secureFetch(`http://origin-a.test:${port}/loop`, { ...options, maxRedirects: 1 }))
      .resolves.toMatchObject({ status: 0, errorCode: 'REDIRECT_LIMIT_EXCEEDED', redirectCount: 1 });
    await expect(secureFetch(`http://origin-a.test:${port}/userinfo`, options))
      .resolves.toMatchObject({ status: 0, errorCode: 'UNSAFE_URL' });
    await expect(secureFetch(`http://private-target.test:${port}/final`, { dnsResolver: resolver, testOnlyAllowedPorts: new Set([port]) }))
      .resolves.toMatchObject({ status: 0, errorCode: 'PRIVATE_ADDRESS_FORBIDDEN', redirectCount: 0 });
    expect(reclassifyCalls).toBeGreaterThanOrEqual(3);
  });

  it('retains credentials on same-origin redirects and applies the documented method semantics', async () => {
    const received: Array<{ path: string; method: string; body: string; authorization?: string }> = [];
    const origin = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        received.push({
          path: request.url ?? '',
          method: request.method ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
          authorization: request.headers.authorization,
        });
        const target = request.url === '/start-307' ? '/final-307' : '/final-302';
        if (request.url === '/start-307' || request.url === '/start-302') {
          response.statusCode = request.url === '/start-307' ? 307 : 302;
          response.setHeader('location', target);
          response.end();
          return;
        }
        response.end('ok');
      });
    });
    servers.push(origin);
    const port = await listen(origin);
    const common = {
      dnsResolver: testResolver,
      allowPrivate: true,
      testOnlyAllowedPorts: new Set([port]),
      method: 'POST',
      body: 'request-body',
      headers: { authorization: 'Bearer same-origin' },
    } as const;

    await expect(secureFetch(`http://origin-a.test:${port}/start-302`, common)).resolves.toMatchObject({ status: 200, error: null });
    await expect(secureFetch(`http://origin-a.test:${port}/start-307`, common)).resolves.toMatchObject({ status: 200, error: null });

    expect(received).toEqual([
      { path: '/start-302', method: 'POST', body: 'request-body', authorization: 'Bearer same-origin' },
      { path: '/final-302', method: 'GET', body: '', authorization: 'Bearer same-origin' },
      { path: '/start-307', method: 'POST', body: 'request-body', authorization: 'Bearer same-origin' },
      { path: '/final-307', method: 'POST', body: 'request-body', authorization: 'Bearer same-origin' },
    ]);
  });
});
