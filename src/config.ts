import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load a local `.env` if present. Values already present in the environment
// (for example from an IDE MCP config) always win.
loadEnv({ path: path.join(packageRoot, '.env') });

const booleanFromEnv = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return /^(1|true|yes|on)$/i.test(String(value));
}, z.boolean().optional());

const envSchema = z.object({
  PORTFOLIO_API_URL: z
    .string()
    .url('PORTFOLIO_API_URL must be a valid URL')
    .default('http://localhost:4000'),
  PORTFOLIO_API_TOKEN: z
    .string()
    .min(1, 'PORTFOLIO_API_TOKEN is required (the plaintext Owner API Token)'),
  PORTFOLIO_MANIFEST_URL: z.string().url('PORTFOLIO_MANIFEST_URL must be a valid URL').optional(),
  PORTFOLIO_WEB_URL: z.string().url('PORTFOLIO_WEB_URL must be a valid URL').optional(),
  PORTFOLIO_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(45_000),
  PORTFOLIO_COLD_START_TIMEOUT_MS: z.coerce.number().int().positive().default(90_000),
  PORTFOLIO_LOG_LEVEL: z
    .enum(['debug', 'info', 'warn', 'error', 'silent'])
    .default('info'),

  // --- Safety guardrails -----------------------------------------------------
  /** Block every mutating tool. Read tools keep working. */
  PORTFOLIO_READ_ONLY: booleanFromEnv,
  /** JSONL audit log path, or "off" to disable. Defaults to ~/.portfolio-mcp/audit.jsonl. */
  PORTFOLIO_AUDIT_LOG: z.string().optional(),
  /** Comma-separated directories uploads may read from. "*" disables the check. */
  PORTFOLIO_UPLOAD_ROOTS: z.string().optional(),
  /** Comma-separated project slugs that cannot be deleted or unpublished. */
  PORTFOLIO_PROTECTED_SLUGS: z.string().optional(),
  /** Maximum mutating tool calls per rolling minute. */
  PORTFOLIO_WRITE_RATE_LIMIT: z.coerce.number().int().positive().default(30),
  /** Require confirm=<slug> on project_publish. */
  PORTFOLIO_REQUIRE_PUBLISH_CONFIRM: booleanFromEnv,
});

export interface Config {
  apiUrl: string;
  apiToken: string;
  manifestUrl?: string;
  webUrl?: string;
  requestTimeoutMs: number;
  coldStartTimeoutMs: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';

  /** Safety guardrails. */
  readOnly: boolean;
  auditLogPath: string | null;
  uploadRoots: string[];
  protectedSlugs: string[];
  writeRateLimitPerMinute: number;
  requirePublishConfirm: boolean;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function defaultAuditLogPath(): string {
  return path.join(os.homedir(), '.portfolio-mcp', 'audit.jsonl');
}

function parseAuditLogPath(raw: string | undefined): string | null {
  if (!raw) return defaultAuditLogPath();
  const value = raw.trim();
  if (!value) return defaultAuditLogPath();
  if (/^(off|none|false|disabled)$/i.test(value)) return null;
  return path.resolve(value);
}

function parseRoots(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [path.resolve(os.homedir())];
  return raw
    .split(/[;,]/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => (entry === '*' ? '*' : path.resolve(entry)));
}

function parseSlugs(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[;,]/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Rejects plaintext HTTP for a non-loopback API URL. The Bearer token is sent on
 * every request, so sending it over the network in the clear is never allowed.
 */
function assertSecureApiUrl(apiUrl: string): void {
  const parsed = new URL(apiUrl);
  if (parsed.protocol === 'https:') return;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return;
  throw new Error(
    `PORTFOLIO_API_URL must use https:// (got ${parsed.protocol}//${parsed.host}). ` +
      'Plain HTTP is only allowed for localhost so the Bearer token is never sent in the clear.'
  );
}

/** Validates environment variables and returns a normalized config object. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid Portfolio MCP configuration:\n${issues}`);
  }

  const apiUrl = parsed.data.PORTFOLIO_API_URL.replace(/\/+$/, '');
  assertSecureApiUrl(apiUrl);

  return {
    apiUrl,
    apiToken: parsed.data.PORTFOLIO_API_TOKEN,
    manifestUrl: parsed.data.PORTFOLIO_MANIFEST_URL,
    webUrl: parsed.data.PORTFOLIO_WEB_URL,
    requestTimeoutMs: parsed.data.PORTFOLIO_REQUEST_TIMEOUT_MS,
    coldStartTimeoutMs: parsed.data.PORTFOLIO_COLD_START_TIMEOUT_MS,
    logLevel: parsed.data.PORTFOLIO_LOG_LEVEL,

    readOnly: parsed.data.PORTFOLIO_READ_ONLY ?? false,
    auditLogPath: parseAuditLogPath(parsed.data.PORTFOLIO_AUDIT_LOG),
    uploadRoots: parseRoots(parsed.data.PORTFOLIO_UPLOAD_ROOTS),
    protectedSlugs: parseSlugs(parsed.data.PORTFOLIO_PROTECTED_SLUGS),
    writeRateLimitPerMinute: parsed.data.PORTFOLIO_WRITE_RATE_LIMIT,
    requirePublishConfirm: parsed.data.PORTFOLIO_REQUIRE_PUBLISH_CONFIRM ?? true,
  };
}
