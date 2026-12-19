import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { Config } from '../config.js';
import type { ToolRegistrar } from '../guardrails.js';
import { pruneSnapshotsSchema, restoreSnapshotSchema, updateOffsiteBackupSchema } from '../schemas.js';
import type { AdminProjectDTO, AdminSnapshotRowDTO, OffsiteBackupStatusDTO } from '../types.js';
import { clampLimit, resolveRestoreDestination } from '../utils.js';
import { DESTRUCTIVE, MUTATING, READ_ONLY, runTool } from './shared.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { timeout: 120_000 });
  return stdout.trim();
}

export function registerSnapshotTools(
  server: ToolRegistrar,
  client: PortfolioClient,
  config: Config
): void {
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

  server.registerTool(
    'snapshot_restore',
    {
      title: 'Restore a repository from a backup snapshot',
      description:
        'Reads the snapshot restore info from the Portfolio API (/api/admin/snapshots/:id/download — the same info shown in the website Restore dialog), downloads the .bundle file, verifies it with `git bundle verify`, clones it to destinationDir, and optionally configures/pushes to a new remote origin.',
      inputSchema: restoreSnapshotSchema,
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        if (!args.snapshotId && !args.project) {
          throw new Error('Provide either snapshotId or project (UUID, slug, or owner/repo).');
        }
        if (args.push && !args.remoteUrl) {
          throw new Error('remoteUrl is required when push=true.');
        }

        const snapshots = await client.request<AdminSnapshotRowDTO[]>('/api/admin/snapshots');
        let matchedProject: AdminProjectDTO | undefined;
        let snapshot: AdminSnapshotRowDTO | undefined;

        if (args.snapshotId) {
          snapshot = snapshots.find((candidate) => candidate.id === args.snapshotId);
          if (!snapshot) {
            throw new Error(`Snapshot ${args.snapshotId} not found.`);
          }
          if (snapshot.status !== 'completed' || !snapshot.bundleObjectKey) {
            throw new Error(
              `Snapshot ${snapshot.id} is not completed (status: ${snapshot.status}). Only completed snapshots can be restored.`
            );
          }
        } else if (args.project) {
          const needle = args.project.trim().toLowerCase();
          const projects = await client.request<AdminProjectDTO[]>('/api/admin/projects');
          matchedProject = projects.find(
            (candidate) =>
              candidate.id.toLowerCase() === needle ||
              candidate.slug.toLowerCase() === needle ||
              candidate.githubFullName?.toLowerCase() === needle
          );

          const matching = snapshots
            .filter((candidate) => {
              if (candidate.status !== 'completed' || !candidate.bundleObjectKey) return false;
              if (matchedProject) return candidate.projectId === matchedProject.id;
              return (
                candidate.projectId.toLowerCase() === needle ||
                candidate.projectSlug.toLowerCase() === needle
              );
            })
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

          snapshot = matching[0];
          if (!snapshot) {
            throw new Error(`No completed backup snapshot found for "${args.project}".`);
          }
        }

        if (!snapshot) {
          throw new Error('Could not resolve a completed snapshot to restore.');
        }

        const restoreInfo = await client.request<{
          downloadUrl: string;
          filename: string;
          expiresInSeconds: number;
        }>(`/api/admin/snapshots/${snapshot.id}/download`);

        const safeFilename = path.basename(restoreInfo.filename || `${snapshot.projectSlug}.bundle`);
        const folder = (
          matchedProject?.githubFullName ??
          matchedProject?.slug ??
          snapshot.projectSlug
        ).replace(/[^a-zA-Z0-9._-]+/g, '-');

        const rawDestination =
          args.destinationDir ??
          path.join(os.tmpdir(), 'portfolio-restore', `${folder}-${snapshot.id.slice(0, 8)}`);
        const destinationDir = await resolveRestoreDestination(rawDestination, config.uploadRoots);

        const plannedBundlePath = args.keepBundle
          ? path.join(path.dirname(destinationDir), safeFilename)
          : path.join(os.tmpdir(), safeFilename);

        const commands = [
          `git bundle verify "${plannedBundlePath}"`,
          `git clone "${plannedBundlePath}" "${destinationDir}"`,
          ...(args.remoteUrl
            ? [`git -C "${destinationDir}" remote set-url origin "${args.remoteUrl}"`]
            : []),
          ...(args.remoteUrl && args.push
            ? [
                `git -C "${destinationDir}" push origin --all`,
                `git -C "${destinationDir}" push origin --tags`,
              ]
            : []),
        ];

        const projectSummary = {
          id: snapshot.projectId,
          slug: snapshot.projectSlug,
          title: snapshot.projectTitle,
          githubFullName: matchedProject?.githubFullName ?? null,
        };
        const snapshotSummary = {
          id: snapshot.id,
          createdAt: snapshot.createdAt,
          sizeBytes: snapshot.sizeBytes,
          contentHash: snapshot.contentHash,
          branchRefs: snapshot.branchRefs,
        };
        const restoreMeta = {
          filename: safeFilename,
          expiresInSeconds: restoreInfo.expiresInSeconds,
          ...(config.webUrl
            ? { webRestoreUrl: `${config.webUrl.replace(/\/+$/, '')}/admin/snapshots` }
            : {}),
        };

        if (args.dryRun) {
          return {
            dryRun: true,
            project: projectSummary,
            snapshot: snapshotSummary,
            restoreInfo: restoreMeta,
            destinationDir,
            commands,
            note: 'Dry run only. Re-run with dryRun=false to download, verify, and clone the bundle.',
          };
        }

        const bundleDir = args.keepBundle
          ? path.dirname(destinationDir)
          : await mkdtemp(path.join(os.tmpdir(), 'portfolio-bundle-'));
        const bundlePath = path.join(bundleDir, safeFilename);
        const commandsExecuted: string[] = [];

        try {
          await mkdir(bundleDir, { recursive: true });
          const bundleBytes = await client.downloadBinary(restoreInfo.downloadUrl);
          await writeFile(bundlePath, bundleBytes);

          await runGit(['bundle', 'verify', bundlePath]);
          commandsExecuted.push(`git bundle verify "${bundlePath}"`);

          await mkdir(path.dirname(destinationDir), { recursive: true });
          await runGit(['clone', bundlePath, destinationDir]);
          commandsExecuted.push(`git clone "${bundlePath}" "${destinationDir}"`);

          if (args.remoteUrl) {
            await runGit(['-C', destinationDir, 'remote', 'set-url', 'origin', args.remoteUrl]);
            commandsExecuted.push(
              `git -C "${destinationDir}" remote set-url origin "${args.remoteUrl}"`
            );
            if (args.push) {
              await runGit(['-C', destinationDir, 'push', 'origin', '--all']);
              commandsExecuted.push(`git -C "${destinationDir}" push origin --all`);
              await runGit(['-C', destinationDir, 'push', 'origin', '--tags']);
              commandsExecuted.push(`git -C "${destinationDir}" push origin --tags`);
            }
          }

          const headCommit = await runGit(['-C', destinationDir, 'log', '-1', '--oneline']).catch(
            () => null
          );
          const branchesRaw = await runGit(['-C', destinationDir, 'branch', '-a']).catch(() => '');
          const branches = branchesRaw
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);

          return {
            ok: true,
            project: projectSummary,
            snapshot: snapshotSummary,
            restoreInfo: restoreMeta,
            destinationDir,
            bundleVerified: true,
            headCommit,
            branches,
            commandsExecuted,
            ...(args.keepBundle ? { bundlePath } : {}),
          };
        } finally {
          if (!args.keepBundle) {
            await rm(bundleDir, { recursive: true, force: true }).catch(() => undefined);
          }
        }
      })
  );

  server.registerTool(
    'offsite_backup_status',
    {
      title: 'Inspect offsite Backblaze B2 backup status',
      description:
        'Reads the secondary offsite Backblaze B2 backup configuration, monthly cron schedule, retention settings, whether an export is currently running, and the last export result/error. Read-only.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      runTool(async () => {
        const status = await client.request<OffsiteBackupStatusDTO>('/api/admin/backups/offsite');
        return status;
      })
  );

  server.registerTool(
    'offsite_backup_schedule_update',
    {
      title: 'Update offsite Backblaze B2 backup schedule',
      description:
        'Configures the monthly dayOfMonth (1-28) when the automated Backblaze B2 offsite backup export runs and reschedules the server cron job.',
      inputSchema: updateOffsiteBackupSchema,
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const result = await client.request<{ dayOfMonth: number; cronExpression: string }>(
          '/api/admin/backups/offsite',
          { method: 'PATCH', body: { dayOfMonth: args.dayOfMonth } }
        );
        return {
          ...result,
          note: 'Offsite backup schedule updated and cron rescheduled.',
        };
      })
  );

  server.registerTool(
    'offsite_backup_run',
    {
      title: 'Trigger manual offsite Backblaze B2 backup export',
      description:
        'Runs an immediate offsite Backblaze B2 backup export of the latest snapshots and metadata. Returns 400 if B2 is not configured or 409 if an export is already running.',
      inputSchema: z.object({}),
      annotations: MUTATING,
    },
    async () =>
      runTool(async () => {
        const result = await client.request<unknown>('/api/admin/backups/offsite/run', {
          method: 'POST',
          timeoutMs: 180_000,
        });
        return result;
      })
  );
}
