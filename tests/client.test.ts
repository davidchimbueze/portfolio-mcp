import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PortfolioClient } from '../src/client.js';
import type { Config } from '../src/config.js';
import { PortfolioApiError } from '../src/errors.js';
import { setLogLevel } from '../src/logger.js';

setLogLevel('silent');

const config: Config = {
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('PortfolioClient', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('wakes /health once and sends a Bearer token', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ hello: 'world' }));

    const client = new PortfolioClient(config);
    const data = await client.request<{ hello: string }>('/api/admin/settings');

    expect(data).toEqual({ hello: 'world' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [healthUrl] = fetchMock.mock.calls[0]!;
    expect(healthUrl).toBe('http://localhost:4000/health');

    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe('http://localhost:4000/api/admin/settings');
    expect((init as RequestInit).headers).toMatchObject({
      authorization: 'Bearer test-token',
    });
  });

  it('does not wake again for subsequent requests', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockImplementation(async () => jsonResponse({ ok: true }));

    const client = new PortfolioClient(config);
    await client.request('/a');
    await client.request('/b');

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('maps API error envelopes to PortfolioApiError', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Unauthorized' }, 401));

    const client = new PortfolioClient(config);
    await expect(client.request('/api/admin/settings')).rejects.toMatchObject({
      status: 401,
      message: 'Unauthorized',
      endpoint: '/api/admin/settings',
    });
  });

  it('serializes Zod-style error objects', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(
        jsonResponse({ error: { formErrors: [], fieldErrors: { title: ['Required'] } } }, 400)
      );

    const client = new PortfolioClient(config);
    const error = await client.request('/api/admin/posts').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PortfolioApiError);
    expect((error as PortfolioApiError).message).toContain('title');
  });

  it('retries GET requests on transient 503 responses', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ error: 'cold' }, 503))
      .mockResolvedValueOnce(jsonResponse({ ok: 1 }));

    const client = new PortfolioClient(config);
    const data = await client.request<{ ok: number }>('/slow', { retries: 1 });

    expect(data).toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never retries mutations automatically', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ error: 'cold' }, 503));

    const client = new PortfolioClient(config);
    await expect(client.request('/mutate', { method: 'POST' })).rejects.toMatchObject({
      status: 503,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails with a helpful error when the API is unreachable', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const client = new PortfolioClient(config);
    await expect(client.request('/anything')).rejects.toMatchObject({
      endpoint: '/health',
    });
  });

  it('builds query strings and skips empty values', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ branches: [] }));

    const client = new PortfolioClient(config);
    await client.request('/api/admin/github/branches', {
      query: { repoFullName: 'acme/app', skip: undefined, empty: '' },
    });

    const [url] = fetchMock.mock.calls[1]!;
    expect(url).toBe(
      'http://localhost:4000/api/admin/github/branches?repoFullName=acme%2Fapp'
    );
  });

  it('uploads bytes to a presigned URL without the API token', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    const client = new PortfolioClient(config);
    await client.putToPresignedUrl(
      'https://storage.example/upload',
      Buffer.from('abc'),
      'image/png'
    );

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://storage.example/upload');
    expect((init as RequestInit).method).toBe('PUT');
    expect((init as RequestInit).headers).toEqual({ 'content-type': 'image/png' });
    expect((init as RequestInit).body).toBeInstanceOf(Uint8Array);
  });
});
