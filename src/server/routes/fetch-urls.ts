/**
 * fetch-urls.ts — POST /api/fetch-urls route
 *
 * Accepts an array of URLs, fetches each independently, merges
 * successfully retrieved book sources, and returns structured results.
 *
 * HTTP semantics:
 * - 400 — invalid request body
 * - 200 — all URLs processed (partialSuccess if any failed)
 * - 500 — internal server error
 *
 * When merged sources are non-empty, they are persisted as a JSON file
 * under uploads/remote-batch-<uuid>.json. The response includes an
 * `inputArtifact` field referencing this file. mergedSources is NOT
 * returned in the response to avoid sending MiB-sized JSON to the client.
 */

import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  batchFetchUrlItems,
  mergeFromItems,
  composeFetchUrlsResponse,
  validateUrls,
  validateConcurrency,
  validateTimeout,
} from '../services/fetch-urls-service.js';
import type { UploadStore } from '../services/upload-store.js';
import { resolveMaxMergedOutputBytes } from '../../constants/defaults.js';

export function registerFetchUrlsRoutes(app: FastifyInstance, uploadStore: UploadStore): void {
  app.post('/api/fetch-urls', async (request, reply) => {
    const body = request.body as {
      urls?: unknown;
      concurrency?: unknown;
      timeout?: unknown;
    };

    // ── Validate input ──
    const urlValidation = validateUrls(body.urls);
    if (!urlValidation.valid) {
      return reply.status(400).type('application/json; charset=utf-8').send({
        success: false,
        error: { code: 'INVALID_URLS', message: urlValidation.error },
      });
    }

    const concurrency = validateConcurrency(body.concurrency);
    const timeoutMs = validateTimeout(body.timeout);

    // ── Execute ──
    try {
      const { items, rawSources } = await batchFetchUrlItems(
        urlValidation.dedupedUrls,
        { timeoutMs, concurrency },
      );

      const fusionResult = await mergeFromItems(rawSources);
      let inputArtifact: {
        uploadId: string;
        path: string;
        name: string;
        size: number;
        sourceCount: number;
      } | undefined;

      // Persist merged sources as a file under uploads/remote-batch-<uuid>.json
      if (fusionResult.mergedSources.length > 0) {
        const maxBytes = resolveMaxMergedOutputBytes();
        const serialized = JSON.stringify(fusionResult.mergedSources);
        const dataBytes = Buffer.byteLength(serialized, 'utf-8');

        if (dataBytes > maxBytes) {
          return reply.status(413).type('application/json; charset=utf-8').send({
            success: false,
            error: {
              code: 'MERGED_INPUT_TOO_LARGE',
              message: `融合结果超过大小限制：${(dataBytes / 1024 / 1024).toFixed(1)} MiB，上限 ${(maxBytes / 1024 / 1024).toFixed(0)} MiB`,
              details: { actualBytes: dataBytes, maxBytes },
            },
          });
        }

        const filename = `remote-batch-${randomUUID()}.json`;
        const meta = await uploadStore.saveBuffer(filename, Buffer.from(serialized, 'utf-8'));
        inputArtifact = {
          uploadId: meta.uploadId,
          path: meta.relPath,
          name: meta.fileName,
          size: meta.size,
          sourceCount: fusionResult.mergedSources.length,
        };
      }

      const response = composeFetchUrlsResponse(
        urlValidation.dedupedUrls,
        items,
        fusionResult,
        inputArtifact,
      );

      return reply.status(200).type('application/json; charset=utf-8').send({
        success: true,
        data: response,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '获取远程书源失败';
      return reply.status(500).type('application/json; charset=utf-8').send({
        success: false,
        error: { code: 'FETCH_ERROR', message },
      });
    }
  });
}
