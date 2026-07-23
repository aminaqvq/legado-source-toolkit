#!/usr/bin/env node
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { timingSafeEqual } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerInspectRoutes } from './routes/inspect.js';
import { registerValidateRoutes } from './routes/validate.js';
import { registerProcessRoutes } from './routes/process.js';
import { registerFilesRoutes } from './routes/files.js';
import { registerJobsRoutes } from './routes/jobs.js';
import { registerResultsRoutes } from './routes/results.js';
import { registerDebugRoutes } from './routes/debug.js';
import { registerFetchUrlsRoutes } from './routes/fetch-urls.js';
import { VERSION } from '../constants/version.js';
import { DESKTOP_TOKEN_HEADER } from './desktop-auth.js';
import type { UrlRewriteValidationRunner } from '../core/url-rewrite.js';
import { JobStore } from './services/job-store.js';
import { UploadStore } from './services/upload-store.js';
import { ArtifactRepository } from './services/artifact-repository.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 5178;
const LOOPBACK_HOST = '127.0.0.1';

export interface ServerAppOptions {
  /** Built React assets served by the same local Fastify origin. */
  webDistPath?: string;
  /** Browser development uses the Vite origin; packaged desktop keeps same-origin requests. */
  corsOrigins?: string[];
  /** Desktop runtime supplies an in-memory bearer token; undefined retains browser development behavior. */
  desktopToken?: string;
  /** Root for uploads and generated outputs. Defaults to the caller's working directory. */
  workspaceRoot?: string;
  /** Test-only full-chain validator seam; production callers leave this undefined. */
  urlRewriteValidator?: UrlRewriteValidationRunner;
  /** Optional app-local job state for integration tests; defaults to a workspace-scoped store. */
  jobStore?: JobStore;
  /** Optional app-local artifact state for integration tests; defaults to a workspace-scoped repository. */
  artifactRepository?: ArtifactRepository;
}

declare module 'fastify' {
  interface FastifyInstance {
    workspaceRoot: string;
  }
}

function hasDesktopToken(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '::1' || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

export function assertServerBindSecurity(host: string, token?: string): void {
  if (isLoopbackBindHost(host)) return;
  if (!token) throw Object.assign(new Error('Non-loopback server binding requires an authentication token'), { code: 'NON_LOOPBACK_AUTH_REQUIRED' });
  if (Buffer.byteLength(token) < 32) throw Object.assign(new Error('Server authentication token must contain at least 32 bytes'), { code: 'WEAK_SERVER_TOKEN' });
}

/**
 * Creates the local HTTP application without binding a port.
 * Desktop runtime imports this function and chooses an OS-assigned loopback port.
 */
export async function createServerApp(options: ServerAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });
  app.decorate('workspaceRoot', path.resolve(options.workspaceRoot ?? process.cwd()));
  const jobStore = options.jobStore ?? new JobStore(app.workspaceRoot);
  const uploadStore = new UploadStore(app.workspaceRoot);
  const artifactRepository = options.artifactRepository ?? new ArtifactRepository(app.workspaceRoot);
  const corsOrigins = options.corsOrigins ?? [
    'http://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1:5178',
    'http://localhost:5178',
  ];

  await app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
    errorResponseBuilder: (_request, context) => ({
      success: false,
      error: { code: 'RATE_LIMIT', message: `请求过于频繁，请稍后再试 (限制: ${context.max}/分钟)` },
    }),
  });

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (reply.sent) return;
    const status = error.statusCode ?? 500;
    reply.code(status).type('application/json; charset=utf-8').send({
      success: false,
      error: { code: error.code ?? 'INTERNAL_ERROR', message: status >= 500 ? '服务器处理请求失败' : error.message },
    });
  });

  await app.register(cors, { origin: corsOrigins });
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });

  if (options.desktopToken) {
    app.addHook('onRequest', async (request, reply) => {
      if (!request.url.startsWith('/api/') || request.url === '/api/health') return;
      const supplied = request.headers[DESKTOP_TOKEN_HEADER];
      if (typeof supplied !== 'string' || !hasDesktopToken(supplied, options.desktopToken!)) {
        return reply.code(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: '桌面会话认证失败' } });
      }
    });
  }

  app.get('/api/health', async () => ({ success: true, data: { status: 'ok', version: VERSION } }));
  registerInspectRoutes(app);
  registerValidateRoutes(app);
  registerProcessRoutes(app, jobStore, artifactRepository);
  registerFilesRoutes(app, uploadStore, artifactRepository);
  registerJobsRoutes(app, jobStore, artifactRepository);
  registerResultsRoutes(app, { urlRewriteValidator: options.urlRewriteValidator, artifactRepository });
  registerDebugRoutes(app);
  registerFetchUrlsRoutes(app, uploadStore);

  const webDistPath = options.webDistPath ?? path.resolve(__dirname, '../../dist-web');
  try {
    await stat(path.join(webDistPath, 'index.html'));
    await app.register(fastifyStatic, { root: webDistPath, prefix: '/', wildcard: false });
  } catch {
    app.get('/', async (_request, reply) => {
      reply.type('text/html; charset=utf-8').send('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Legado Source Toolkit</title><body><h1>Legado Source Toolkit</h1><p>Web UI 尚未构建。运行 <code>pnpm web:build</code> 后重试。</p></body></html>');
    });
  }

  return app;
}

export async function startServer(options: ServerAppOptions = {}): Promise<FastifyInstance> {
  const port = Number.parseInt(process.env.PORT ?? String(DEFAULT_PORT), 10);
  const host = process.env.HOST ?? LOOPBACK_HOST;
  assertServerBindSecurity(host, options.desktopToken);
  const app = await createServerApp(options);
  await app.listen({ port, host });
  console.log(`\n  🚀 Legado Source Toolkit GUI\n  ─────────────────────────────\n  Local:   http://${host}:${port}\n  API:     http://${host}:${port}/api/health\n`);
  return app;
}

const launchedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (launchedDirectly) {
  startServer().catch((error: unknown) => {
    console.error('Failed to start server:', error);
    process.exitCode = 1;
  });
}
