import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { ToolRegistrar } from '../guardrails.js';
import { pruneSnapshotsSchema } from '../schemas.js';
import type { AdminSnapshotRowDTO } from '../types.js';
import { clampLimit } from '../utils.js';
import { DESTRUCTIVE, MUTATING, READ_ONLY, runTool } from './shared.js';

export function registerSnapshotTools(server: ToolRegistrar, client: PortfolioClient): void {
  server.registerTool(
    'snapshot_list',
    {
      title: 'List backup snapshots',
      description:
        'Lists backup snapshots across all projects, newest first, with sizes, statuses, branch refs, and content hashes. Read-only.',
      inputSchema: z.object({
        projectId: z.string().uuid().optional(),
        status: z.enum(['pending', 'completed', 'failed']).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const snapshots = await client.request<AdminSnapshotRowDTO[]>('/api/admin/snapshots');
        const filtered = snapshots.filter((snapshot) => {
          if (args.projectId && snapshot.projectId !== args.projectId) return false;
          if (args.status && snapshot.status !== args.status) return false;
          return true;
        });
        const limited = filtered.slice(0, clampLimit(args.limit));
        return { count: limited.length, total: filtered.length, snapshots: limited };
      })
  );

  server.registerTool(
    'project_sync_now',
    {
      title: 'Queue project backup sync',
      description:
        'Queues an immediate multi-branch backup job. The API returns 202 and processes asynchronously; if the tracked branch heads already match the latest snapshot, the worker may skip creating a new snapshot. Poll snapshot_list to confirm completion.',
      inputSchema: z.object({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{ queued: boolean }>(
          `/api/admin/projects/${args.projectId}/sync`,
          { method: 'POST' }
        );
        return {
          ...result,
          note: 'Sync queued. Poll snapshot_list for this project to see when the new snapshot completes.',
        };
      })
  );

  server.registerTool(
    'snapshot_get_download_url',
    {
      title: 'Get snapshot download URL',
      description:
        'Returns a short-lived signed download URL for a backup .bundle snapshot. The URL expires in 300 seconds. Read-only.',
      inputSchema: z.object({ snapshotId: z.string().uuid() }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{ downloadUrl: string; expiresInSeconds: number }>(
          `/api/admin/snapshots/${args.snapshotId}/download`
        );
        return result;
      })
  );

  server.registerTool(
    'snapshot_delete',
    {
      title: 'Delete one backup snapshot',
      description:
        'Permanently deletes a single backup snapshot and its stored bundle. Requires confirm to equal the snapshot id or content hash unless dryRun=true. Pending snapshots cannot be deleted. Use snapshot_prune for bulk cleanup.',
      inputSchema: z.object({
        snapshotId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .optional()
          .describe('Must equal the snapshot id or content hash. Required unless dryRun=true.'),
        dryRun: z.boolean().default(false).describe('Report the snapshot without deleting it.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const snapshots = await client.request<AdminSnapshotRowDTO[]>('/api/admin/snapshots');
        const snapshot = snapshots.find((candidate) => candidate.id === args.snapshotId);
        if (!snapshot) {
          throw new Error(`Snapshot ${args.snapshotId} not found.`);
        }

        if (args.dryRun) {
          return {
            dryRun: true,
            snapshot,
            note: 'Nothing was deleted. Re-run with dryRun=false and confirm=<id|contentHash> to delete permanently.',
          };
        }

        if (args.confirm !== snapshot.id && args.confirm !== snapshot.contentHash) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${snapshot.id}" or confirm="${snapshot.contentHash ?? '<contentHash>'}" to delete this snapshot.`
          );
        }

        if (snapshot.status === 'pending') {
          throw new Error('Snapshot is still being written by the sync worker. Wait for it to finish first.');
        }

        const result = await client.request<{ ok: boolean }>(
          `/api/admin/snapshots/${snapshot.id}`,
          { method: 'DELETE' }
        );
        return {
          ...result,
          deleted: {
            id: snapshot.id,
            projectSlug: snapshot.projectSlug,
            sizeBytes: snapshot.sizeBytes,
          },
        };
      })
  );

  server.registerTool(
    'snapshot_prune',
    {
      title: 'Prune backup snapshots',
      description:
        'Bulk-deletes snapshots. Defaults to failed snapshots only with dryRun=true; deleting completed backups is irreversible. keepLatest keeps the newest N matching snapshots per project. Pending snapshots are never touched.',
      inputSchema: pruneSnapshotsSchema,
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{
          dryRun: boolean;
          matched: number;
          deletedCount: number;
          bytesReclaimed: number;
          snapshots: Array<{ id: string; projectId: string; status: string }>;
        }>('/api/admin/snapshots/prune', { method: 'POST', body: args, timeoutMs: 180_000 });
        return {
          ...result,
          note: result.dryRun
            ? 'Dry run only. Re-run with dryRun=false to delete these snapshots.'
            : `Deleted ${result.deletedCount} snapshot(s), reclaiming ${result.bytesReclaimed} bytes.`,
        };
      })
  );

  server.registerTool(
    'sync_queue_list',
    {
      title: 'Inspect the backup sync queue',
      description:
        'Shows the in-process backup queue: whether a job is running and which projects are waiting, with their trigger source and position. Read-only.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      runTool(async () => {
        const state = await client.request<{
          running: boolean;
          queued: Array<{ position: number; projectId: string; triggerSource: string }>;
        }>('/api/admin/sync/queue');
        return { ...state, queuedCount: state.queued.length };
      })
  );

  server.registerTool(
    'sync_queue_cancel',
    {
      title: 'Cancel a queued backup job',
      description:
        'Removes a project from the backup queue before it starts. A job that is already running cannot be cancelled. Returns 404 when the project is not queued.',
      inputSchema: z.object({ projectId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{ ok: boolean; projectId: string }>(
          `/api/admin/sync/queue/${args.projectId}`,
          { method: 'DELETE' }
        );
        return { ...result, note: 'Queued backup job cancelled. Running jobs are unaffected.' };
      })
  );
}
