import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { Config } from '../config.js';
import { PortfolioApiError } from '../errors.js';
import type { Guardrails, ToolRegistrar } from '../guardrails.js';
import type { SiteSettingsDTO } from '../types.js';
import { revalidateTargetsSchema } from '../schemas.js';
import { READ_ONLY, MUTATING, runTool } from './shared.js';

export function registerSystemTools(
  server: ToolRegistrar,
  client: PortfolioClient,
  config: Config,
  guardrails: Guardrails
): void {
  server.registerTool(
    'portfolio_health_check',
    {
      title: 'Portfolio health check',
      description:
        'Wakes the Render API, verifies connectivity, and confirms the Owner API Token is valid. Read-only.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      runTool(async () => {
        const startedAt = Date.now();
        const health = await client.request<{ ok: boolean }>('/health', { retries: 1 });

        let auth: 'ok' | 'unauthorized' = 'ok';
        let settings: unknown;
        try {
          const current = await client.request<SiteSettingsDTO>('/api/admin/settings');
          settings = {
            ownerName: current.ownerName,
            headline: current.headline,
            availabilityStatus: current.availabilityStatus,
            updatedAt: current.updatedAt,
          };
        } catch (error) {
          if (error instanceof PortfolioApiError && error.status === 401) {
            auth = 'unauthorized';
          } else {
            throw error;
          }
        }

        return {
          api: health.ok ? 'ok' : 'unhealthy',
          auth,
          apiUrl: config.apiUrl,
          latencyMs: Date.now() - startedAt,
          settings,
          guardrails: {
            readOnly: guardrails.readOnly,
            writeRateLimitPerMinute: config.writeRateLimitPerMinute,
            requirePublishConfirm: config.requirePublishConfirm,
            protectedSlugs: guardrails.protectedSlugs,
            uploadRootCount: guardrails.uploadRoots.length,
            auditLog: config.auditLogPath ?? 'disabled',
          },
          ...(auth === 'unauthorized'
            ? {
                hint: 'The API is reachable but rejected the token. Check PORTFOLIO_API_TOKEN and ADMIN_API_TOKEN_HASH.',
              }
            : {}),
        };
      })
  );

  server.registerTool(
    'portfolio_revalidate',
    {
      title: 'Rebuild manifest and revalidate ISR',
      description:
        'With no arguments, rebuilds manifest.json and purges the shared Next.js caches. Pass slugs, paths, or tags for a selective purge (no manifest rebuild). Idempotent.',
      inputSchema: revalidateTargetsSchema,
      annotations: { ...MUTATING, idempotentHint: true },
    },
    async (args) =>
      runTool(async () => {
        const selective =
          args.slugs.length > 0 || args.paths.length > 0 || args.tags.length > 0;
        const result = await client.request<{
          ok: boolean;
          selective: boolean;
          revalidated: { slugs: string[]; paths: string[]; tags: string[] };
        }>('/api/admin/revalidate', {
          method: 'POST',
          body: args,
        });
        return {
          ...result,
          note: selective
            ? 'Selective ISR purge requested for the listed slugs, paths, and tags.'
            : 'Manifest rebuilt and Next.js ISR revalidation requested.',
        };
      })
  );
}
