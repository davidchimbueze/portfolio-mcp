import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { ToolRegistrar } from '../guardrails.js';
import { publicLayoutSchema, updateSiteSettingsSchema } from '../schemas.js';
import type { PublicLayoutConfig, SiteSettingsDTO } from '../types.js';
import { MUTATING, READ_ONLY, runTool } from './shared.js';

export function registerSettingsTools(server: ToolRegistrar, client: PortfolioClient): void {
  server.registerTool(
    'settings_get',
    {
      title: 'Get site settings',
      description:
        'Reads the owner profile, headline, bio, availability, skills, contact links, SEO fields, accent color, and identity asset URLs. Read-only.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      runTool(async () => {
        const settings = await client.request<SiteSettingsDTO>('/api/admin/settings');
        return settings;
      })
  );

  server.registerTool(
    'settings_update',
    {
      title: 'Update site settings',
      description:
        'Partially updates site settings (owner profile, heroTitle, tagline, bioMd, showBio, availability, skills, contactLinks, SEO, themeAccent, publicLayout, githubInstallationId) via PATCH /api/admin/settings. Triggers a manifest rebuild and ISR revalidation.',
      inputSchema: updateSiteSettingsSchema.partial(),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        if (Object.keys(args).length === 0) {
          throw new Error('Provide at least one setting to update.');
        }

        const updated = await client.request<SiteSettingsDTO>('/api/admin/settings', {
          method: 'PATCH',
          body: args,
        });

        return {
          settings: updated,
          note: 'Settings saved. Manifest rebuilt and ISR revalidation requested.',
        };
      })
  );

  server.registerTool(
    'settings_layout_update',
    {
      title: 'Update public layout configuration',
      description:
        'Updates the public portfolio layout skeleton (home sections, header navigation, footer copy/admin link, and writing page header) via PATCH /api/admin/settings/layout. Triggers a manifest rebuild and ISR revalidation.',
      inputSchema: publicLayoutSchema,
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{
          publicLayout: PublicLayoutConfig;
          updatedAt: string;
        }>('/api/admin/settings/layout', {
          method: 'PATCH',
          body: args,
        });

        return {
          ...result,
          note: 'Public layout saved. Manifest rebuilt and ISR revalidation requested.',
        };
      })
  );
}
