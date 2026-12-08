import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { ToolRegistrar } from '../guardrails.js';
import { repoFullNameSchema } from '../schemas.js';
import type {
  AdminProjectDTO,
  GitHubBranchesResponse,
  GitHubRepoDTO,
  GitHubReposResponse,
} from '../types.js';
import { formatRepoTitle, slugify, summarizeProject } from '../utils.js';
import { MUTATING, READ_ONLY, runTool } from './shared.js';

const MAX_BULK_REPOS = 25;

const bulkItemSchema = z.object({
  githubFullName: repoFullNameSchema,
  githubRepoId: z.number().int().positive().optional(),
  defaultBranch: z.string().min(1).optional(),
  mode: z.enum(['showcase', 'backup_only']).default('backup_only'),
});

async function listRepos(client: PortfolioClient): Promise<GitHubReposResponse> {
  return client.request<GitHubReposResponse>('/api/admin/github/repos', {
    timeoutMs: 60_000,
  });
}

function resolveRepo(
  repos: GitHubRepoDTO[],
  input: { githubRepoId?: number; githubFullName?: string }
): GitHubRepoDTO {
  const repo = input.githubRepoId
    ? repos.find((candidate) => candidate.id === input.githubRepoId)
    : repos.find(
        (candidate) =>
          candidate.fullName.toLowerCase() === (input.githubFullName ?? '').toLowerCase()
      );
  if (!repo) {
    const label = input.githubRepoId
      ? `id ${input.githubRepoId}`
      : (input.githubFullName ?? '(missing)');
    throw new Error(
      `Repository ${label} was not found in the GitHub App installation. Call github_list_repos to see available repositories.`
    );
  }
  return repo;
}

export function registerGitHubTools(server: ToolRegistrar, client: PortfolioClient): void {
  server.registerTool(
    'github_list_repos',
    {
      title: 'List GitHub repositories',
      description:
        'Lists repositories accessible to the configured GitHub App installation. Read-only.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      runTool(async () => {
        const data = await listRepos(client);
        return {
          installationId: data.installationId,
          count: data.repos.length,
          repos: data.repos,
        };
      })
  );

  server.registerTool(
    'github_list_branches',
    {
      title: 'List repository branches',
      description:
        'Lists branches and the default branch for one repository in owner/repo format. Read-only.',
      inputSchema: z.object({ repoFullName: repoFullNameSchema }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const data = await client.request<GitHubBranchesResponse>('/api/admin/github/branches', {
          query: { repoFullName: args.repoFullName },
          timeoutMs: 60_000,
        });
        return data;
      })
  );

  server.registerTool(
    'project_import',
    {
      title: 'Import a GitHub repository',
      description:
        'Connects one repository and runs the smart importer (title, stack, README, images). Resolves the repository through github_list_repos, deriving title, slug, and tracked branch when omitted. This creates a private draft project and queues a backup; use project_publish to make it live.',
      inputSchema: z
        .object({
          githubRepoId: z.number().int().positive().optional(),
          githubFullName: repoFullNameSchema.optional(),
          title: z.string().min(1).max(160).optional(),
          slug: z
            .string()
            .min(1)
            .max(100)
            .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
            .optional(),
          trackedBranches: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
          importContent: z.boolean().optional(),
        })
        .refine((value) => value.githubRepoId !== undefined || value.githubFullName !== undefined, {
          message: 'Provide githubRepoId or githubFullName.',
        }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { repos } = await listRepos(client);
        const repo = resolveRepo(repos, args);

        const created = await client.request<AdminProjectDTO>('/api/admin/projects', {
          method: 'POST',
          body: {
            githubRepoId: repo.id,
            githubFullName: repo.fullName,
            title: args.title ?? formatRepoTitle(repo.fullName),
            slug: args.slug ?? slugify(repo.name),
            trackedBranches: args.trackedBranches ?? [repo.defaultBranch],
            importContent: args.importContent,
          },
          timeoutMs: 180_000,
        });

        return {
          project: summarizeProject(created),
          note: 'Repository imported as a private draft and a backup job was queued. Review the project, set visibility=public, then call project_publish.',
        };
      })
  );

  server.registerTool(
    'project_bulk_import',
    {
      title: 'Bulk import GitHub repositories',
      description:
        `Connects up to ${MAX_BULK_REPOS} repositories in one call. Supports dryRun to preview what would be created. The API silently skips repositories that are already connected; this tool compares the request with the response so skipped repositories are reported. Showcase mode runs the smart importer; backup_only only connects and backs up.`,
      inputSchema: z.object({
        repos: z.array(bulkItemSchema).min(1).max(MAX_BULK_REPOS),
        dryRun: z.boolean().default(false),
      }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { repos: available } = await listRepos(client);
        const resolved = args.repos.map((item) => {
          const repo = resolveRepo(available, {
            githubRepoId: item.githubRepoId,
            githubFullName: item.githubFullName,
          });
          return {
            githubRepoId: repo.id,
            githubFullName: repo.fullName,
            defaultBranch: item.defaultBranch ?? repo.defaultBranch,
            mode: item.mode,
            title: formatRepoTitle(repo.fullName),
            slug: slugify(repo.name),
          };
        });

        const existing = await client.request<AdminProjectDTO[]>('/api/admin/projects');
        const existingIds = new Set(existing.map((project) => project.githubRepoId));
        const seen = new Set<number>();
        const wouldCreate: typeof resolved = [];
        const wouldSkip: Array<{ githubRepoId: number; githubFullName: string; reason: string }> = [];

        for (const item of resolved) {
          if (existingIds.has(item.githubRepoId)) {
            wouldSkip.push({
              githubRepoId: item.githubRepoId,
              githubFullName: item.githubFullName,
              reason: 'already connected',
            });
          } else if (seen.has(item.githubRepoId)) {
            wouldSkip.push({
              githubRepoId: item.githubRepoId,
              githubFullName: item.githubFullName,
              reason: 'duplicate in request',
            });
          } else {
            seen.add(item.githubRepoId);
            wouldCreate.push(item);
          }
        }

        if (args.dryRun) {
          return {
            dryRun: true,
            requested: resolved.length,
            wouldCreate: wouldCreate.map((item) => ({
              githubRepoId: item.githubRepoId,
              githubFullName: item.githubFullName,
              title: item.title,
              slug: item.slug,
              mode: item.mode,
            })),
            wouldSkip,
          };
        }

        if (wouldCreate.length === 0) {
          return { created: 0, skipped: wouldSkip, projects: [] };
        }

        const response = await client.request<{ connected: AdminProjectDTO[] }>(
          '/api/admin/projects/bulk',
          {
            method: 'POST',
            body: {
              repos: wouldCreate.map((item) => ({
                githubRepoId: item.githubRepoId,
                githubFullName: item.githubFullName,
                defaultBranch: item.defaultBranch,
                mode: item.mode,
              })),
            },
            timeoutMs: 300_000,
          }
        );

        const connectedIds = new Set(response.connected.map((project) => project.githubRepoId));
        const notCreated = wouldCreate.filter((item) => !connectedIds.has(item.githubRepoId));

        return {
          created: response.connected.length,
          projects: response.connected.map(summarizeProject),
          skipped: [
            ...wouldSkip,
            ...notCreated.map((item) => ({
              githubRepoId: item.githubRepoId,
              githubFullName: item.githubFullName,
              reason: 'not returned by the API (likely already connected)',
            })),
          ],
        };
      })
  );
}
