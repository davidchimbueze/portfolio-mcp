import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from './config.js';
import { describeError } from './errors.js';
import { logger } from './logger.js';
import { errorResult } from './tools/shared.js';

/** Raised when a safety guardrail blocks a tool call before any API request. */
export class GuardrailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardrailError';
  }
}

export type AuditPhase = 'ok' | 'error' | 'blocked';

export interface AuditEntry {
  timestamp: string;
  tool: string;
  phase: AuditPhase;
  durationMs: number;
  args: unknown;
  error?: string;
}

const MAX_ARG_PREVIEW_CHARS = 2_000;
const MAX_ERROR_CHARS = 500;
const REDACTED_ARG_KEYS = new Set(['contentMd', 'bodyMd', 'bioMd', 'readmeMd']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Removes long-form content and truncates oversized argument payloads. */
export function redactArgs(args: Record<string, unknown>): unknown {
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (REDACTED_ARG_KEYS.has(key)) {
      redacted[key] = typeof value === 'string' ? `[omitted ${value.length} chars]` : '[omitted]';
    } else if (typeof value === 'string' && value.length > 200) {
      redacted[key] = `${value.slice(0, 200)}…`;
    } else {
      redacted[key] = value;
    }
  }

  const serialized = JSON.stringify(redacted);
  if (serialized.length > MAX_ARG_PREVIEW_CHARS) {
    return {
      note: `Arguments truncated at ${MAX_ARG_PREVIEW_CHARS} characters`,
      preview: serialized.slice(0, MAX_ARG_PREVIEW_CHARS),
    };
  }
  return redacted;
}

/**
 * Returns true when `absolutePath` is the root itself or lives underneath it.
 * Both arguments must already be absolute and normalized (use `realpath` where
 * possible so symlinks cannot escape the allowlist).
 */
export function isPathWithinRoots(absolutePath: string, roots: string[]): boolean {
  if (roots.includes('*')) return true;
  const normalize = (value: string) =>
    process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  const target = normalize(absolutePath);

  return roots.some((root) => {
    const base = normalize(root);
    const relative = path.relative(base, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
}

/**
 * Central safety layer. Every registered tool passes through `createToolRegistrar`,
 * so read-only mode, rate limiting, and auditing cannot be bypassed by a single
 * handler forgetting to call them.
 */
export class Guardrails {
  private writeTimestamps: number[] = [];
  private auditChain: Promise<void> = Promise.resolve();
  private auditDirReady: Promise<void> | null = null;

  constructor(
    private readonly config: Config,
    private readonly now: () => number = Date.now
  ) {}

  get readOnly(): boolean {
    return this.config.readOnly;
  }

  get protectedSlugs(): string[] {
    return this.config.protectedSlugs;
  }

  get uploadRoots(): string[] {
    return this.config.uploadRoots;
  }

  /** Blocks mutations in read-only mode. */
  ensureWritable(toolName: string): void {
    if (this.config.readOnly) {
      throw new GuardrailError(
        `Read-only mode is enabled (PORTFOLIO_READ_ONLY=true), so "${toolName}" was not run. ` +
          'Read tools still work. Unset the flag to allow writes.'
      );
    }
  }

  /** Enforces a rolling one-minute cap on mutating calls. */
  ensureRateLimit(toolName: string): void {
    const limit = this.config.writeRateLimitPerMinute;
    const current = this.now();
    const windowStart = current - 60_000;
    this.writeTimestamps = this.writeTimestamps.filter((at) => at > windowStart);

    if (this.writeTimestamps.length >= limit) {
      const oldest = this.writeTimestamps[0] ?? current;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - current) / 1000));
      throw new GuardrailError(
        `Write rate limit reached (${limit} mutations per minute). "${toolName}" was not run. ` +
          `Try again in ${retryAfterSeconds}s, or raise PORTFOLIO_WRITE_RATE_LIMIT.`
      );
    }

    this.writeTimestamps.push(current);
  }

  /** Blocks destructive actions on configured flagship projects. */
  ensureNotProtected(slug: string, action: string): void {
    const normalized = slug.toLowerCase();
    if (this.config.protectedSlugs.includes(normalized)) {
      throw new GuardrailError(
        `Project "${slug}" is protected by PORTFOLIO_PROTECTED_SLUGS and cannot be ${action}. ` +
          'Remove it from the guardrail list first if this is intentional.'
      );
    }
  }

  /** Appends one JSONL audit record. Never throws into the tool call. */
  record(entry: Omit<AuditEntry, 'timestamp'>): Promise<void> {
    const timestamp = new Date().toISOString();
    const record: AuditEntry = {
      timestamp,
      tool: entry.tool,
      phase: entry.phase,
      durationMs: entry.durationMs,
      args: entry.args,
      ...(entry.error ? { error: entry.error.slice(0, MAX_ERROR_CHARS) } : {}),
    };
    const line = `${JSON.stringify(record)}\n`;

    this.auditChain = this.auditChain.then(async () => {
      const target = this.config.auditLogPath;
      if (!target) return;
      await this.ensureAuditDir(target);
      await appendFile(target, line, 'utf8');
    });

    // Swallow audit failures: a broken log must not break a tool call.
    this.auditChain = this.auditChain.catch((error: unknown) => {
      logger.warn(`Audit log write failed: ${describeError(error)}`);
    });

    return this.auditChain;
  }

  /** Waits for pending audit writes. Used by tests and graceful shutdown. */
  async flush(): Promise<void> {
    await this.auditChain;
  }

  private ensureAuditDir(target: string): Promise<void> {
    if (!this.auditDirReady) {
      this.auditDirReady = mkdir(path.dirname(target), { recursive: true }).then(() => undefined);
    }
    return this.auditDirReady;
  }
}

// --- Registration wrapper ----------------------------------------------------

type RegistrarConfig = { annotations?: { readOnlyHint?: boolean } };
type RegistrarHandler = (args: unknown, extra: unknown) => unknown;
type RegistrarResult = CallToolResult | undefined;

export interface ToolRegistrar {
  registerTool: McpServer['registerTool'];
}

function firstText(result: RegistrarResult): string | undefined {
  const content = result?.content;
  if (!Array.isArray(content)) return undefined;
  const item = content.find(
    (candidate): candidate is { type: 'text'; text: string } =>
      typeof candidate === 'object' &&
      candidate !== null &&
      (candidate as { type?: unknown }).type === 'text' &&
      typeof (candidate as { text?: unknown }).text === 'string'
  );
  return item?.text;
}

/**
 * Wraps `server.registerTool` so every tool inherits the same guardrails:
 * read-only mode, write rate limiting, and an append-only JSONL audit trail.
 * Tool annotations determine whether a call counts as a mutation.
 */
export function createToolRegistrar(server: McpServer, guardrails: Guardrails): ToolRegistrar {
  const registerTool = (name: string, config: RegistrarConfig, handler: RegistrarHandler) => {
    const readOnly = config.annotations?.readOnlyHint === true;

    const wrapped = async (args: unknown, extra: unknown): Promise<RegistrarResult> => {
      const startedAt = Date.now();
      const toolArgs = isRecord(args) ? args : {};

      try {
        if (!readOnly) {
          guardrails.ensureWritable(name);
          guardrails.ensureRateLimit(name);
        }

        const result = (await handler(args, extra)) as RegistrarResult;
        if (result?.isError) {
          await guardrails.record({
            tool: name,
            phase: 'error',
            durationMs: Date.now() - startedAt,
            args: redactArgs(toolArgs),
            error: firstText(result) ?? 'Tool returned an error result',
          });
        } else {
          await guardrails.record({
            tool: name,
            phase: 'ok',
            durationMs: Date.now() - startedAt,
            args: redactArgs(toolArgs),
          });
        }
        return result;
      } catch (error) {
        await guardrails.record({
          tool: name,
          phase: error instanceof GuardrailError ? 'blocked' : 'error',
          durationMs: Date.now() - startedAt,
          args: redactArgs(toolArgs),
          error: describeError(error),
        });
        return errorResult(error);
      }
    };

    return server.registerTool(name, config as never, wrapped as never);
  };

  return { registerTool: registerTool as McpServer['registerTool'] };
}
