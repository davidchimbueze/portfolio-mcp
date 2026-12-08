import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { ToolRegistrar } from '../guardrails.js';
import { updateSiteSettingsSchema } from '../schemas.js';
import type { SiteSettingsDTO } from '../types.js';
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
        'Partially updates site settings. The API requires ownerName, headline, bioMd, skills, and contactLinks on every PUT, so this tool reads the current settings and merges your changes before writing. Triggers a manifest rebuild and ISR revalidation.',
      inputSchema: updateSiteSettingsSchema.partial(),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const current = await client.request<SiteSettingsDTO>('/api/admin/settings');

        const merged: z.infer<typeof updateSiteSettingsSchema> = {
          ownerName: args.ownerName ?? current.ownerName,
          headline: args.headline ?? current.headline,
          tagline: args.tagline ?? current.tagline,
          bioMd: args.bioMd ?? current.bioMd,
          location: args.location ?? current.location,
          timezone: args.timezone ?? current.timezone,
          availabilityStatus: args.availabilityStatus ?? current.availabilityStatus,
          availabilityNote: args.availabilityNote ?? current.availabilityNote,
          emailPublic: args.emailPublic ?? current.emailPublic,
          bookingUrl: args.bookingUrl ?? current.bookingUrl,
          skills: args.skills ?? current.skills,
          contactLinks: args.contactLinks ?? current.contactLinks,
          seoTitle: args.seoTitle ?? current.seoTitle,
          seoDescription: args.seoDescription ?? current.seoDescription,
          themeAccent: args.themeAccent ?? current.themeAccent,
        };
        if (args.githubInstallationId !== undefined) {
          merged.githubInstallationId = args.githubInstallationId;
        }

        const parsed = updateSiteSettingsSchema.safeParse(merged);
        if (!parsed.success) {
          throw new Error(`Merged settings are invalid: ${parsed.error.issues[0]?.message ?? 'unknown error'}`);
        }

        const updated = await client.request<SiteSettingsDTO>('/api/admin/settings', {
          method: 'PUT',
          body: parsed.data,
        });

        return {
          settings: updated,
          note: 'Settings saved. Manifest rebuilt and ISR revalidation requested.',
        };
      })
  );
}
