import type { FastifyInstance } from 'fastify';
import { createServerApp } from '../src/server/app.js';

export interface DesktopRuntimeServer {
  app: FastifyInstance;
  port: number;
  url: string;
  close(): Promise<void>;
}

export async function startDesktopRuntime(apiToken: string, webDistPath: string, workspaceRoot: string, port = 0, requireToken = true): Promise<DesktopRuntimeServer> {
  const app = await createServerApp({ webDistPath, workspaceRoot, corsOrigins: [], desktopToken: requireToken ? apiToken : undefined });
  await app.listen({ host: '127.0.0.1', port });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('桌面服务未返回 TCP 监听地址');
  const url = `http://127.0.0.1:${address.port}`;
  return { app, port: address.port, url, close: () => app.close() };
}
