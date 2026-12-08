import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { Config } from '../config.js';
import { PortfolioApiError } from '../errors.js';
import type { Guardrails, ToolRegistrar } from '../guardrails.js';
import { updateProjectSchema, createProjectSchema } from '../schemas.js';
import type { AdminProjectDTO, AdminProjectDetailDTO } from '../types.js';
import { clampLimit, summarizeProject } from '../utils.js';
import { DESTRUCTIVE, MUTATING, READ_ONLY, runTool } from './shared.js';

async function fetchProject(
  client: PortfolioClient,
  projectId: string
): Promise<AdminProjectDetailDTO> {
  return client.request<AdminProjectDetailDTO>(`/api/admin/projects/${projectId}`);
}

export function registerProjectTools(
  server: ToolRegistrar,
  client: PortfolioClient,
  config: Config,
  guardrails: Guardrails
): void {
  server.registerTool(
    'project_list',
    {
      title: 'List projects',
      description:
        'Lists imported projects with status, visibility, publish state, cover/section/snapshot counts, and the latest snapshot time. Read-only.',
      inputSchema: z.object({
        query: z.string().min(1).optional().describe('Case-insensitive match on title, slug, or repo name.'),
        visibility: z.enum(['private', 'public']).optional(),
        publishState: z.enum(['draft', 'published']).optional(),
        featured: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const projects = await client.request<AdminProjectDTO[]>('/api/admin/projects');
        const query = args.query?.toLowerCase();
        const filtered = projects.filter((project) => {
          if (args.visibility && project.visibility !== args.visibility) return false;
          if (args.publishState && project.publishState !== args.publishState) return false;
          if (args.featured !== undefined && project.featured !== args.featured) return false;
          if (query) {
            const haystack = [project.title, project.slug, project.githubFullName]
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(query)) return false;
          }
          return true;
        });
        const limited = filtered.slice(0, clampLimit(args.limit));
        return {
          count: limited.length,
          total: filtered.length,
          projects: limited.map(summarizeProject),
        };
      })
  );

  server.registerTool(
    'project_get',
    {
      title: 'Get project detail',
      description:
        'Returns full project state: metadata, sections, metrics, media assets, locked fields, snapshots, and repo metadata. Read-only.',
      inputSchema: z.object({ projectId: z.string().uuid() }),
      annotations: READ_ONLY,
    },
    async (args) => runTool(async () => fetchProject(client, args.projectId))
  );

  server.registerTool(
    'project_create',
    {
      title: 'Create a manual project',
      description:
        'Creates a case-study project that is not connected to GitHub, for client or private work that cannot be mirrored. Creates a private draft; use project_publish (after project_update with visibility=public) to make it live. Media uploads work normally afterwards.',
      inputSchema: createProjectSchema,
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const created = await client.request<AdminProjectDTO>('/api/admin/projects/manual', {
          method: 'POST',
          body: args,
        });
        return {
          project: summarizeProject(created),
          note: 'Manual project created as a private draft. Add media, set visibility=public, then call project_publish.',
        };
      })
  );

  server.registerTool(
    'project_update',
    {
      title: 'Update project',
      description:
        'Partially updates a project. Text and section/metric edits stay in draft until project_publish is called; media changes on a live project go live immediately. Passing sections or metrics replaces the entire array. PATCH is not idempotent.',
      inputSchema: updateProjectSchema.extend({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { projectId, ...patch } = args;
        if (Object.keys(patch).length === 0) {
          throw new Error('No fields to update. Provide at least one project field.');
        }
        const updated = await client.request<AdminProjectDTO>(`/api/admin/projects/${projectId}`, {
          method: 'PATCH',
          body: patch,
        });
        return {
          project: summarizeProject(updated),
          note:
            updated.publishState === 'published'
              ? 'Project saved. Call project_publish to push draft text changes to the live snapshot.'
              : 'Project saved as a draft. Call project_publish (after setting visibility=public) to make it live.',
        };
      })
  );

  server.registerTool(
    'project_refresh_from_github',
    {
      title: 'Refresh project from GitHub',
      description:
        'Re-runs the smart importer against GitHub, respecting lockedFields. This updates draft fields only; it does not publish. Call project_publish afterwards to make changes live. Only available for projects imported from GitHub.',
      inputSchema: z.object({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const updated = await client.request<AdminProjectDTO>(
          `/api/admin/projects/${args.projectId}/refresh`,
          { method: 'POST', timeoutMs: 180_000 }
        );
        return {
          project: summarizeProject(updated),
          note: 'GitHub refresh applied to draft fields. Call project_publish to update the live snapshot.',
        };
      })
  );

  server.registerTool(
    'project_publish',
    {
      title: 'Publish project',
      description:
        'Promotes the current draft fields and media into the live published snapshot and revalidates the site. The project must already have visibility=public; otherwise the API returns 400. Requires confirm to equal the project slug or id when PORTFOLIO_REQUIRE_PUBLISH_CONFIRM is enabled.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .optional()
          .describe('Must equal the project slug or id when publish confirmation is required.'),
      }),
      annotations: { ...MUTATING, idempotentHint: true },
    },
    async (args) =>
      runTool(async () => {
        if (config.requirePublishConfirm) {
          const detail = await fetchProject(client, args.projectId);
          const project = detail.project;
          if (args.confirm !== project.slug && args.confirm !== project.id) {
            throw new Error(
              `Publish confirmation required. Pass confirm="${project.slug}" or confirm="${project.id}" to publish this project. ` +
                'Set PORTFOLIO_REQUIRE_PUBLISH_CONFIRM=false to disable this check.'
            );
          }
        }

        try {
          const result = await client.request<{
            ok: boolean;
            project: AdminProjectDTO;
            publishedSnapshot: unknown;
          }>(`/api/admin/projects/${args.projectId}/publish`, {
            method: 'POST',
            timeoutMs: 180_000,
          });
          return {
            ok: result.ok,
            project: summarizeProject(result.project),
            note: 'Project published and the site was revalidated.',
          };
        } catch (error) {
          if (error instanceof PortfolioApiError && error.status === 400) {
            throw new Error(
              `${error.message} Use project_update with visibility="public" first, then retry project_publish.`
            );
          }
          throw error;
        }
      })
  );

  server.registerTool(
    'project_unpublish',
    {
      title: 'Unpublish project',
      description:
        'Withdraws the live snapshot and removes public media copies. Requires confirm to equal the project slug or id. Visibility is left unchanged; pass visibility=private to project_update if you also want to hide the project record. Refuses projects listed in PORTFOLIO_PROTECTED_SLUGS.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .describe('Must equal the project slug or id. Guards against accidental unpublishing.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const detail = await fetchProject(client, args.projectId);
        const project = detail.project;
        guardrails.ensureNotProtected(project.slug, 'unpublished');
        if (args.confirm !== project.slug && args.confirm !== project.id) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${project.slug}" or confirm="${project.id}" to unpublish this project.`
          );
        }
        const updated = await client.request<AdminProjectDTO>(
          `/api/admin/projects/${project.id}/unpublish`,
          { method: 'POST', timeoutMs: 180_000 }
        );
        return {
          project: summarizeProject(updated),
          note: 'Project unpublished. Its visibility setting was not changed.',
        };
      })
  );

  server.registerTool(
    'project_delete',
    {
      title: 'Delete project',
      description:
        'Permanently deletes a project plus its media, snapshots, and public copies. Requires confirm to equal the project slug or id unless dryRun=true. Refuses projects listed in PORTFOLIO_PROTECTED_SLUGS and refuses to delete the final remaining project. This cannot be undone.',
      inputSchema: z.object({
        projectId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .optional()
          .describe('Must equal the project slug or id. Required unless dryRun=true.'),
        dryRun: z
          .boolean()
          .default(false)
          .describe('Report dependent media and snapshot counts without deleting anything.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const detail = await fetchProject(client, args.projectId);
        const project = detail.project;
        guardrails.ensureNotProtected(project.slug, 'deleted');

        if (args.dryRun) {
          return {
            dryRun: true,
            project: summarizeProject(project),
            dependents: {
              mediaAssets: detail.mediaAssets.length,
              publicMediaAssets: detail.mediaAssets.filter((asset) => asset.publicObjectKey).length,
              sections: detail.sections.length,
              metrics: detail.metrics.length,
              snapshots: detail.snapshots.length,
              published: project.publishState === 'published',
            },
            note: 'Nothing was deleted. Re-run with dryRun=false and confirm=<slug> to delete permanently.',
          };
        }

        if (args.confirm !== project.slug && args.confirm !== project.id) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${project.slug}" or confirm="${project.id}" to delete this project, or dryRun=true for a preview.`
          );
        }

        const projects = await client.request<AdminProjectDTO[]>('/api/admin/projects');
        if (projects.length <= 1) {
          throw new Error(
            'Refusing to delete the final remaining project. Import or create another project first.'
          );
        }

        const result = await client.request<{ ok: boolean }>(
          `/api/admin/projects/${project.id}`,
          { method: 'DELETE', timeoutMs: 180_000 }
        );
        return {
          ...result,
          deleted: { id: project.id, slug: project.slug, title: project.title },
        };
      })
  );
}
