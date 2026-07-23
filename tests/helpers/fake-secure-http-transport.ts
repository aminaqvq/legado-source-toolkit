import type {
  SecureFetchOptions,
  SecureFetchResult,
  SecureHttpTransport,
} from '../../src/core/secure-http-client.js';

const timing = {
  dnsLookupMs: 0,
  connectMs: 0,
  tlsHandshakeMs: 0,
  firstByteMs: 0,
  totalMs: 0,
};

export class FakeSecureHttpTransport implements SecureHttpTransport {
  readonly calls: Array<{ url: string; options?: SecureFetchOptions }> = [];

  constructor(private readonly respond: (url: string, options?: SecureFetchOptions) => Partial<SecureFetchResult> | Promise<Partial<SecureFetchResult>>) {}

  async fetch(url: string, options?: SecureFetchOptions): Promise<SecureFetchResult> {
    this.calls.push({ url, options });
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '[]',
      requestedUrl: url,
      resolvedUrl: url,
      redirected: false,
      redirectCount: 0,
      error: null,
      timing,
      ...(await this.respond(url, options)),
    };
  }
}
