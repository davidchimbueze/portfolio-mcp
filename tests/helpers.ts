import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { vi } from 'vitest';
import { PortfolioClient, type RequestOptions } from '../src/client.js';
import type { Config } from '../src/config.js';
import { createServer } from '../src/server.js';

export const testConfig: Config = {
  apiUrl: 'http://localhost:4000',
  apiToken: 'test-token',
  requestTimeoutMs: 1_000,
  coldStartTimeoutMs: 1_000,
  logLevel: 'silent',
  readOnly: false,
  auditLogPath: null,
  uploadRoots: ['*'],
  protectedSlugs: [],
  writeRateLimitPerMinute: 1_000,
  requirePublishConfirm: false,
};

export interface RecordedCall {
  path: string;
  options: RequestOptions;
}

export function makeFakeClient(handler: (call: RecordedCall) => unknown) {
  const request = vi.fn(async (path: string, options: RequestOptions = {}) =>
    handler({ path, options })
  );
  const putToPresignedUrl = vi.fn(
    async (_url: string, _data: Buffer, _contentType: string) => undefined
  );
  const fetchPublicJson = vi.fn(async () => ({}));
  const downloadBinary = vi.fn(async (_url: string) => Buffer.alloc(0));

  const client = {
    request,
    putToPresignedUrl,
    fetchPublicJson,
    downloadBinary,
    ensureAwake: vi.fn(async () => undefined),
    apiUrl: testConfig.apiUrl,
  } as unknown as PortfolioClient;

  return { client, request, putToPresignedUrl, fetchPublicJson, downloadBinary };
}

export async function connectWith(client: PortfolioClient, config: Config = testConfig) {
  const server = createServer(client, config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'test-client', version: '0.0.0' });

  await Promise.all([server.connect(serverTransport), mcp.connect(clientTransport)]);

  return {
    mcp,
    close: async () => {
      await mcp.close();
      await server.close();
    },
  };
}

export function readText(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const textItem = content.find(
    (item): item is { type: string; text?: string } =>
      typeof item === 'object' &&
      item !== null &&
      (item as { type?: unknown }).type === 'text'
  );
  return textItem?.text ?? '';
}
