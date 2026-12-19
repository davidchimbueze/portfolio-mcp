import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { Config } from '../config.js';
import type { ToolRegistrar } from '../guardrails.js';
import {
  ALLOWED_MEDIA_MIME_TYPES,
  importGitHubMediaSchema,
  mediaFitModeSchema,
  mediaFrameBgSchema,
  mediaRoleSchema,
  presignSiteMediaSchema,
  projectMediaRoleSchema,
  reorderMediaSchema,
  siteMediaKindSchema,
  updateMediaSchema,
} from '../schemas.js';
import type { AdminMediaRowDTO, MediaAssetDTO, SiteSettingsDTO } from '../types.js';
import { clampLimit, resolveUpload } from '../utils.js';
import { DESTRUCTIVE, MUTATING, READ_ONLY, runTool } from './shared.js';

export function registerMediaTools(
  server: ToolRegistrar,
  client: PortfolioClient,
  config: Config
): void {
  server.registerTool(
    'media_list',
    {
      title: 'List project media',
      description:
        'Lists uploaded project media assets across all projects, with public URLs, roles, and owning project labels. Read-only.',
      inputSchema: z.object({
        projectId: z.string().uuid().optional(),
        role: mediaRoleSchema.optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const assets = await client.request<AdminMediaRowDTO[]>('/api/admin/media');
        const filtered = assets.filter((asset) => {
          if (args.projectId && asset.projectId !== args.projectId) return false;
          if (args.role && asset.role !== args.role) return false;
          return true;
        });
        const limited = filtered.slice(0, clampLimit(args.limit, 100, 500));
        return { count: limited.length, total: filtered.length, assets: limited };
      })
  );

  server.registerTool(
    'project_media_update',
    {
      title: 'Update project media metadata',
      description:
        'Edits a project media asset after upload: filename, alt text, caption, role, cover flag, or sort order. Metadata-only changes on a published public project refresh the live snapshot immediately. Use isPublicCover=true to make this the cover; other assets are unset automatically.',
      inputSchema: updateMediaSchema.extend({
        projectId: z.string().uuid(),
        assetId: z.string().uuid(),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, assetId, ...patch } = args;
        if (Object.keys(patch).length === 0) {
          throw new Error('No fields to update. Provide at least one media field.');
        }
        const asset = await client.request<MediaAssetDTO>(
          `/api/admin/projects/${projectId}/media/${assetId}`,
          { method: 'PATCH', body: patch }
        );
        return {
          asset,
          note: 'Media metadata saved. If the project is live, the public snapshot was refreshed.',
        };
      })
  );

  server.registerTool(
    'project_media_reorder',
    {
      title: 'Reorder project media',
      description:
        'Rewrites the gallery order for a project. assetIds must list every asset of the project exactly once, in the desired order. Reordering media on a published public project refreshes the live snapshot immediately.',
      inputSchema: reorderMediaSchema.extend({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{ ok: boolean; order: string[] }>(
          `/api/admin/projects/${args.projectId}/media/order`,
          { method: 'PUT', body: { assetIds: args.assetIds } }
        );
        return {
          ...result,
          note: 'Media order saved. If the project is live, the public snapshot was refreshed.',
        };
      })
  );

  server.registerTool(
    'project_media_upload_file',
    {
      title: 'Upload project media from a local file',
      description:
        'Reads a local image/video/PDF, presigns an upload through the API, PUTs the bytes to object storage, then confirms registration. Uploading to a published public project refreshes the live snapshot and revalidates the site immediately. The file must live under PORTFOLIO_UPLOAD_ROOTS.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        filePath: z.string().min(1).describe('Absolute or working-directory-relative path to the local file.'),
        altText: z.string().max(300).default(''),
        caption: z.string().max(300).default(''),
        role: projectMediaRoleSchema.default('gallery'),
        isPublicCover: z.boolean().default(false),
        fitMode: mediaFitModeSchema.default('auto'),
        frameBg: mediaFrameBgSchema.default('auto'),
        filename: z.string().min(1).max(255).optional(),
        mimeType: z.enum(ALLOWED_MEDIA_MIME_TYPES).optional(),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const upload = await resolveUpload(args.filePath, {
          filename: args.filename,
          mimeType: args.mimeType,
          allowedRoots: config.uploadRoots,
        });

        const base = {
          filename: upload.filename,
          mimeType: upload.mimeType,
          sizeBytes: upload.sizeBytes,
          altText: args.altText,
          caption: args.caption,
          role: args.role,
          isPublicCover: args.isPublicCover,
          fitMode: args.fitMode,
          frameBg: args.frameBg,
        };

        const presigned = await client.request<{
          uploadUrl: string;
          objectKey: string;
          assetId: string;
        }>(`/api/admin/projects/${args.projectId}/media/presign`, {
          method: 'POST',
          body: base,
          timeoutMs: 60_000,
        });

        await client.putToPresignedUrl(presigned.uploadUrl, upload.data, upload.mimeType);

        const asset = await client.request<MediaAssetDTO>(
          `/api/admin/projects/${args.projectId}/media`,
          {
            method: 'POST',
            body: { ...base, assetId: presigned.assetId, objectKey: presigned.objectKey },
            timeoutMs: 120_000,
          }
        );

        return {
          asset,
          uploadedFrom: upload.absolutePath,
          note: 'Media registered. If the project is published and public, the live snapshot was refreshed automatically.',
        };
      })
  );

  server.registerTool(
    'project_media_list_github',
    {
      title: 'Browse GitHub repository media files',
      description:
        'Lists directories and files inside a project’s linked GitHub repository (via GET /api/admin/projects/:id/github-media) so you can pick an image to import with project_media_import_github. Read-only.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        branch: z.string().min(1).max(200).optional(),
        path: z.string().max(500).optional().describe('Repository subfolder path (empty for root).'),
      }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<unknown>(
          `/api/admin/projects/${args.projectId}/github-media`,
          {
            query: {
              branch: args.branch,
              path: args.path,
            },
          }
        );
        return result;
      })
  );

  server.registerTool(
    'project_media_import_github',
    {
      title: 'Import project media from GitHub repository',
      description:
        'Downloads an image directly from the project’s linked GitHub repository, normalizes it, stores it in object storage, and registers it as a project media asset (POST /api/admin/projects/:id/media/from-github).',
      inputSchema: importGitHubMediaSchema.extend({
        projectId: z.string().uuid(),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, ...body } = args;
        const asset = await client.request<MediaAssetDTO>(
          `/api/admin/projects/${projectId}/media/from-github`,
          { method: 'POST', body, timeoutMs: 120_000 }
        );
        return {
          asset,
          note: 'GitHub media imported. If the project is published and public, the live snapshot was refreshed automatically.',
        };
      })
  );

  server.registerTool(
    'project_media_delete',
    {
      title: 'Delete project media',
      description:
        'Permanently deletes one project media asset and its public copy. Requires confirm to equal the asset id or filename unless dryRun=true. Deleting media from a published public project refreshes the live snapshot.',
      inputSchema: z.object({
        assetId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .optional()
          .describe('Must equal the asset id or filename. Required unless dryRun=true.'),
        dryRun: z.boolean().default(false).describe('Report the asset without deleting it.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const assets = await client.request<AdminMediaRowDTO[]>('/api/admin/media');
        const asset = assets.find((candidate) => candidate.id === args.assetId);
        if (!asset) {
          throw new Error(`Media asset ${args.assetId} not found.`);
        }

        if (args.dryRun) {
          return {
            dryRun: true,
            asset,
            note: 'Nothing was deleted. Re-run with dryRun=false and confirm=<id|filename> to delete permanently.',
          };
        }

        if (args.confirm !== asset.id && args.confirm !== asset.filename) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${asset.id}" or confirm="${asset.filename}" to delete this asset, or dryRun=true for a preview.`
          );
        }
        const result = await client.request<{ ok: boolean }>(`/api/admin/media/${asset.id}`, {
          method: 'DELETE',
          timeoutMs: 120_000,
        });
        return {
          ...result,
          deleted: { id: asset.id, filename: asset.filename, projectSlug: asset.projectSlug },
        };
      })
  );

  server.registerTool(
    'site_media_upload_file',
    {
      title: 'Upload site identity asset from a local file',
      description:
        'Uploads a local file as a site identity asset: avatar (image), og (image), or resume (PDF). Presigns through the API, PUTs to storage, then confirms. Rebuilds the manifest and revalidates the site. The file must live under PORTFOLIO_UPLOAD_ROOTS.',
      inputSchema: z.object({
        kind: siteMediaKindSchema,
        filePath: z.string().min(1).describe('Absolute or working-directory-relative path to the local file.'),
        filename: z.string().min(1).max(255).optional(),
        mimeType: z.enum(ALLOWED_MEDIA_MIME_TYPES).optional(),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const upload = await resolveUpload(args.filePath, {
          filename: args.filename,
          mimeType: args.mimeType,
          allowedRoots: config.uploadRoots,
        });

        const candidate = {
          kind: args.kind,
          filename: upload.filename,
          mimeType: upload.mimeType,
          sizeBytes: upload.sizeBytes,
        };
        const parsed = presignSiteMediaSchema.safeParse(candidate);
        if (!parsed.success) {
          throw new Error(
            `Invalid ${args.kind} asset: ${parsed.error.issues[0]?.message ?? 'unknown error'}`
          );
        }

        const presigned = await client.request<{ uploadUrl: string; objectKey: string }>(
          '/api/admin/site-media/presign',
          { method: 'POST', body: parsed.data, timeoutMs: 60_000 }
        );

        await client.putToPresignedUrl(presigned.uploadUrl, upload.data, upload.mimeType);

        const confirmed = await client.request<{ kind: string; url: string; updatedAt: string }>(
          '/api/admin/site-media',
          {
            method: 'POST',
            body: { ...parsed.data, objectKey: presigned.objectKey },
            timeoutMs: 120_000,
          }
        );

        return {
          ...confirmed,
          uploadedFrom: upload.absolutePath,
          note: 'Identity asset updated. Manifest rebuilt and ISR revalidation requested.',
        };
      })
  );

  server.registerTool(
    'site_media_delete',
    {
      title: 'Delete site identity asset',
      description:
        'Removes the avatar, og image, or resume from site settings and deletes the stored object. Requires confirm to equal the kind unless dryRun=true. Rebuilds the manifest and revalidates the site.',
      inputSchema: z.object({
        kind: siteMediaKindSchema,
        confirm: z
          .string()
          .min(1)
          .optional()
          .describe('Must equal the kind (avatar, og, or resume). Required unless dryRun=true.'),
        dryRun: z.boolean().default(false).describe('Report whether the asset is set without deleting it.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        if (args.dryRun) {
          const settings = await client.request<SiteSettingsDTO>('/api/admin/settings');
          const url =
            args.kind === 'avatar'
              ? settings.avatarUrl
              : args.kind === 'resume'
                ? settings.resumeUrl
                : settings.ogImageUrl;
          return {
            dryRun: true,
            kind: args.kind,
            currentlySet: Boolean(url),
            url: url || null,
            note: 'Nothing was deleted. Re-run with dryRun=false and confirm=<kind> to remove the asset.',
          };
        }

        if (args.confirm !== args.kind) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${args.kind}" to delete the ${args.kind} asset, or dryRun=true for a preview.`
          );
        }
        const result = await client.request<{ ok: boolean; kind: string; updatedAt: string }>(
          `/api/admin/site-media/${args.kind}`,
          { method: 'DELETE', timeoutMs: 120_000 }
        );
        return result;
      })
  );
}
