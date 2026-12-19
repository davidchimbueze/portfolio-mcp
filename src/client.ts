import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from './config.js';
import { PortfolioApiError } from './errors.js';
import { logger } from './logger.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface RequestOptions {
  method?: HttpMethod;
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  timeoutMs?: number;
  /** Override the retry count. Only GET requests are retried by default. */
  retries?: number;
}

function isTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** Extracts a readable message from the API's error envelope. */
function extractApiMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') {
    return typeof payload === 'string' && payload.trim() ? payload.trim() : null;
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error.trim()) {
    return record.error.trim();
  }
  if (record.error && typeof record.error === 'object') {
    return JSON.stringify(record.error);
  }
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  return null;
}

export class PortfolioClient {
  private readonly baseUrl: string;
  private wakePromise: Promise<void> | null = null;

  constructor(private readonly config: Config) {
    this.baseUrl = config.apiUrl.replace(/\/+$/, '');
  }

  get apiUrl(): string {
    return this.baseUrl;
  }

  /**
   * Pings `/health` once per process to wake a cold Render instance. Called
   * automatically before the first authenticated request.
   */
  async ensureAwake(): Promise<void> {
    if (!this.wakePromise) {
      this.wakePromise = this.wake();
    }
    try {
      await this.wakePromise;
    } catch (error) {
      this.wakePromise = null;
      throw error;
    }
  }

  private async wake(): Promise<void> {
    const startedAt = Date.now();
    try {
      const response = await this.fetchWithTimeout(
        `${this.baseUrl}/health`,
        { method: 'GET', headers: { accept: 'application/json' } },
        this.config.coldStartTimeoutMs
      );
      if (!response.ok) {
        throw new PortfolioApiError(
          `The Portfolio API health check returned HTTP ${response.status}.`,
          { status: response.status, endpoint: '/health' }
        );
      }
      logger.debug(`Portfolio API awake in ${Date.now() - startedAt}ms`);
    } catch (error) {
      if (error instanceof PortfolioApiError) throw error;
      throw new PortfolioApiError(
        `Cannot reach the Portfolio API at ${this.baseUrl}. Start it locally or check PORTFOLIO_API_URL.`,
        { endpoint: '/health', cause: error }
      );
    }
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    await this.ensureAwake();

    // Only GETs are safe to retry automatically. A timed-out mutation may have
    // succeeded server-side, so the agent must inspect state before retrying.
    const maxRetries = options.retries ?? (method === 'GET' ? 2 : 0);

    let attempt = 0;
    for (;;) {
      try {
        return await this.requestOnce<T>(path, method, options);
      } catch (error) {
        const transient =
          error instanceof PortfolioApiError &&
          (error.status === undefined || isTransientStatus(error.status));
        if (method === 'GET' && transient && attempt < maxRetries) {
          attempt += 1;
          logger.warn(`Retrying GET ${path} (attempt ${attempt}/${maxRetries})`);
          await sleep(500 * attempt);
          continue;
        }
        throw error;
      }
    }
  }

  private async requestOnce<T>(
    path: string,
    method: HttpMethod,
    options: RequestOptions
  ): Promise<T> {
    const url = this.buildUrl(path, options.query);
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.config.apiToken}`,
    };

    let body: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await this.fetchWithTimeout(
        url,
        { method, headers, body },
        options.timeoutMs ?? this.config.requestTimeoutMs
      );
    } catch (error) {
      throw new PortfolioApiError(`Network error calling ${method} ${path}.`, {
        endpoint: path,
        cause: error,
      });
    }

    const text = await response.text();
    let payload: unknown;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }

    if (!response.ok) {
      const message =
        extractApiMessage(payload) ?? `${method} ${path} failed with HTTP ${response.status}.`;
      throw new PortfolioApiError(message, {
        status: response.status,
        endpoint: path,
        details: payload,
      });
    }

    return payload as T;
  }

  /** Uploads bytes to a presigned storage URL. Never sends the API token. */
  async putToPresignedUrl(
    uploadUrl: string,
    data: Buffer,
    contentType: string,
    timeoutMs = 120_000
  ): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchWithTimeout(
        uploadUrl,
        {
          method: 'PUT',
          headers: { 'content-type': contentType },
          body: new Uint8Array(data),
        },
        timeoutMs
      );
    } catch (error) {
      throw new PortfolioApiError('Network error while uploading to object storage.', {
        cause: error,
      });
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new PortfolioApiError(
        `Object storage rejected the upload with HTTP ${response.status}.`,
        { status: response.status, details: detail }
      );
    }
  }

  /** Fetches public JSON (for example the CDN manifest) without auth headers. */
  async fetchPublicJson<T>(url: string, timeoutMs = this.config.requestTimeoutMs): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchWithTimeout(
        url,
        { method: 'GET', headers: { accept: 'application/json' } },
        timeoutMs
      );
    } catch (error) {
      throw new PortfolioApiError(`Network error fetching ${url}.`, { cause: error });
    }
    if (!response.ok) {
      throw new PortfolioApiError(`Fetching ${url} returned HTTP ${response.status}.`, {
        status: response.status,
        endpoint: url,
      });
    }
    return (await response.json()) as T;
  }

  /** Downloads raw bytes from a presigned object-storage URL without auth headers. */
  async downloadBinary(url: string, timeoutMs = 180_000): Promise<Buffer> {
    let response: Response;
    try {
      response = await this.fetchWithTimeout(url, { method: 'GET' }, timeoutMs);
    } catch (error) {
      throw new PortfolioApiError('Network error while downloading from object storage.', {
        cause: error,
      });
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new PortfolioApiError(
        `Object storage rejected the download with HTTP ${response.status}.`,
        { status: response.status, details: detail }
      );
    }
    return Buffer.from(await response.arrayBuffer());
  }

  private buildUrl(
    path: string,
    query?: Record<string, string | number | boolean | null | undefined>
  ): string {
    const url = new URL(path.startsWith('http') ? path : `${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}
