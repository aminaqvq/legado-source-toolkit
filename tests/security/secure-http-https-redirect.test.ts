import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { afterEach, describe, expect, it } from 'vitest';
import { secureFetch, type DnsResolver } from '../../src/core/secure-http-client.js';

const certificate = readFileSync(new URL('../fixtures/tls/test-server-cert.pem', import.meta.url));
const key = readFileSync(new URL('../fixtures/tls/test-server-key.pem', import.meta.url));
const resolver: DnsResolver = {
  resolve4: async hostname => hostname.endsWith('.test') ? ['127.0.0.1'] : [],
  resolve6: async () => [],
};

async function listen(server: HttpServer | HttpsServer): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('local TLS server did not expose a TCP port');
  return address.port;
}

async function close(server: HttpServer | HttpsServer): Promise<void> {
  if (!server.listening) return;
  server.close();
  await once(server, 'close');
}

describe('secureFetch local HTTPS redirect integration', () => {
  const servers: Array<HttpServer | HttpsServer> = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map(close)); });

  it('allows HTTP to HTTPS and HTTPS to HTTPS with per-request local fixture trust', async () => {
    let httpsPort = 0;
    const target = createHttpsServer({ key, cert: certificate }, (_request, response) => response.end('secure-final'));
    const origin = createHttpServer((_request, response) => {
      response.statusCode = 302;
      response.setHeader('location', `https://tls-target.test:${httpsPort}/relative-final`);
      response.end('redirect-only');
    });
    servers.push(origin, target);
    const originPort = await listen(origin);
    httpsPort = await listen(target);

    const result = await secureFetch(`http://tls-origin.test:${originPort}/start`, {
      allowPrivate: true,
      dnsResolver: resolver,
      testOnlyAllowedPorts: new Set([originPort, httpsPort]),
      testOnlyCa: certificate,
    });

    expect(result).toMatchObject({ status: 200, body: 'secure-final', redirected: true, resolvedUrl: `https://tls-target.test:${httpsPort}/relative-final`, error: null });
  });

  it('follows HTTPS to HTTPS across origins while rebuilding Host and removing credentials', async () => {
    let targetHeaders: import('node:http').IncomingHttpHeaders | undefined;
    let targetPort = 0;
    const target = createHttpsServer({ key, cert: certificate }, (request, response) => {
      targetHeaders = request.headers;
      response.end('secure-cross-origin-final');
    });
    const origin = createHttpsServer({ key, cert: certificate }, (_request, response) => {
      response.statusCode = 308;
      response.setHeader('location', `https://tls-target.test:${targetPort}/final`);
      response.end('redirect-body-must-not-leak');
    });
    servers.push(origin, target);
    const originPort = await listen(origin);
    targetPort = await listen(target);

    await expect(secureFetch(`https://tls-origin.test:${originPort}/start`, {
      allowPrivate: true,
      dnsResolver: resolver,
      testOnlyAllowedPorts: new Set([originPort, targetPort]),
      testOnlyCa: certificate,
      method: 'POST',
      body: 'preserved-body',
      headers: { authorization: 'Bearer local-token', cookie: 'session=local', 'proxy-authorization': 'Basic local' },
    })).resolves.toMatchObject({ status: 200, body: 'secure-cross-origin-final', resolvedUrl: `https://tls-target.test:${targetPort}/final`, redirected: true, redirectCount: 1, error: null });
    expect(targetHeaders).toMatchObject({ host: `tls-target.test:${targetPort}`, 'content-length': String(Buffer.byteLength('preserved-body')) });
    expect(targetHeaders?.authorization).toBeUndefined();
    expect(targetHeaders?.cookie).toBeUndefined();
    expect(targetHeaders?.['proxy-authorization']).toBeUndefined();
  });

  it('rejects HTTPS to HTTP downgrade before the HTTP target is contacted', async () => {
    let httpHits = 0;
    let httpPort = 0;
    const target = createHttpServer((_request, response) => { httpHits++; response.end('must-not-connect'); });
    const origin = createHttpsServer({ key, cert: certificate }, (_request, response) => {
      response.statusCode = 302;
      response.setHeader('location', `http://tls-target.test:${httpPort}/downgrade`);
      response.end();
    });
    servers.push(origin, target);
    const originPort = await listen(origin);
    httpPort = await listen(target);

    await expect(secureFetch(`https://tls-origin.test:${originPort}/start`, {
      allowPrivate: true,
      dnsResolver: resolver,
      testOnlyAllowedPorts: new Set([originPort, httpPort]),
      testOnlyCa: certificate,
    })).resolves.toMatchObject({ status: 0, errorCode: 'REDIRECT_PROTOCOL_DOWNGRADE' });
    expect(httpHits).toBe(0);
  });

  it('keeps hostname verification enabled when the trusted certificate does not cover the target host', async () => {
    const server = createHttpsServer({ key, cert: certificate }, (_request, response) => response.end('must-not-succeed'));
    servers.push(server);
    const port = await listen(server);

    await expect(secureFetch(`https://untrusted-host.test:${port}/`, {
      allowPrivate: true,
      dnsResolver: resolver,
      testOnlyAllowedPorts: new Set([port]),
      testOnlyCa: certificate,
    })).resolves.toMatchObject({ status: 0, error: expect.any(String) });
  });
});
