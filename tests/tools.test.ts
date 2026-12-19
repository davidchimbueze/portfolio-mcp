import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PortfolioApiError } from '../src/errors.js';
import { connectWith, makeFakeClient, readText } from './helpers.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const POST_ID = '22222222-2222-4222-8222-222222222222';
const ASSET_ID = '33333333-3333-4333-8333-333333333333';

const tempDirs: string[] = [];

async function makeTempFile(name: string, contents: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-mcp-tool-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, name);
  await writeFile(filePath, contents);
  return filePath;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function callTool(mcp: Client, name: string, args: Record<string, unknown>) {
  const result = await mcp.callTool({ name, arguments: args });
  const text = readText(result);
  const data: unknown = !result.isError && text ? JSON.parse(text) : undefined;
  return { isError: result.isError === true, text, data };
}

const currentSettings = {
  ownerName: 'Dave',
  headline: 'Old headline',
  tagline: 'Tagline',
  bioMd: 'A bio',
  location: 'Lagos',
  timezone: 'Africa/Lagos',
  availabilityStatus: 'open',
  availabilityNote: '',
  emailPublic: 'dave@example.com',
  bookingUrl: '',
  skills: ['TypeScript'],
  contactLinks: [{ label: 'GitHub', url: 'https://github.com/dave' }],
  seoTitle: '',
  seoDescription: '',
  themeAccent: '#C13822',
  avatarUrl: '',
  resumeUrl: '',
  ogImageUrl: '',
  updatedAt: '2026-01-01T00:00:00.000Z',
  githubInstallationId: 7,
};

describe('tool handlers', () => {
  it('settings_update sends a partial PATCH to /api/admin/settings', async () => {
    let patchBody: unknown;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/settings' && method === 'PATCH') {
        patchBody = options.body;
        return { ...currentSettings, ...(options.body as Record<string, unknown>) };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const { isError } = await callTool(session.mcp, 'settings_update', {
        headline: 'New headline',
        heroTitle: 'Systems built to last.',
        showBio: false,
        themeAccent: '#000000',
      });

      expect(isError).toBe(false);
      expect(patchBody).toEqual({
        headline: 'New headline',
        heroTitle: 'Systems built to last.',
        showBio: false,
        themeAccent: '#000000',
      });
    } finally {
      await session.close();
    }
  });

  it('project_delete refuses to run without a matching confirmation', async () => {
    const project = { id: PROJECT_ID, slug: 'cool-app', title: 'Cool App' };
    let deleted = false;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/projects' && method === 'GET') {
        return [project, { id: 'other-project', slug: 'other', title: 'Other' }];
      }
      if (method === 'GET' && requestPath.startsWith('/api/admin/projects/')) {
        return { project };
      }
      if (method === 'DELETE') {
        deleted = true;
        return { ok: true };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const wrong = await callTool(session.mcp, 'project_delete', {
        projectId: PROJECT_ID,
        confirm: 'wrong-slug',
      });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toContain('Confirmation mismatch');
      expect(deleted).toBe(false);

      const right = await callTool(session.mcp, 'project_delete', {
        projectId: PROJECT_ID,
        confirm: 'cool-app',
      });
      expect(right.isError).toBe(false);
      expect(deleted).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('project_import resolves the repo and derives title, slug, and branch', async () => {
    const repo = {
      id: 42,
      fullName: 'acme/cool-app',
      name: 'cool-app',
      private: false,
      defaultBranch: 'main',
      sizeKb: 12,
    };
    let createBody: Record<string, unknown> | undefined;

    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/github/repos') {
        return { installationId: 1, repos: [repo] };
      }
      if (requestPath === '/api/admin/projects' && method === 'POST') {
        createBody = options.body as Record<string, unknown>;
        return {
          id: PROJECT_ID,
          slug: 'cool-app',
          title: 'Cool App',
          status: 'shipped',
          visibility: 'private',
          publishState: 'draft',
          featured: false,
          hasCover: false,
          snapshotCount: 0,
          sectionCount: 0,
          latestSnapshot: null,
          githubFullName: 'acme/cool-app',
          updatedAt: '2026-01-01T00:00:00.000Z',
        };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const { isError } = await callTool(session.mcp, 'project_import', {
        githubFullName: 'acme/cool-app',
      });
      expect(isError).toBe(false);
      expect(createBody).toMatchObject({
        githubRepoId: 42,
        githubFullName: 'acme/cool-app',
        title: 'Cool App',
        slug: 'cool-app',
        trackedBranches: ['main'],
      });
    } finally {
      await session.close();
    }
  });

  it('project_bulk_import dryRun partitions new and existing repositories', async () => {
    const repos = [
      { id: 1, fullName: 'acme/one', name: 'one', private: false, defaultBranch: 'main', sizeKb: 1 },
      { id: 2, fullName: 'acme/two', name: 'two', private: false, defaultBranch: 'main', sizeKb: 1 },
    ];
    const { client, request } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/github/repos') return { installationId: 1, repos };
      if (requestPath === '/api/admin/projects' && method === 'GET') {
        return [{ githubRepoId: 1 }];
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const { isError, data } = await callTool(session.mcp, 'project_bulk_import', {
        repos: [{ githubFullName: 'acme/one' }, { githubFullName: 'acme/two' }],
        dryRun: true,
      });

      expect(isError).toBe(false);
      const result = data as {
        wouldCreate: Array<{ githubFullName: string }>;
        wouldSkip: Array<{ githubFullName: string }>;
      };
      expect(result.wouldCreate.map((item) => item.githubFullName)).toEqual(['acme/two']);
      expect(result.wouldSkip.map((item) => item.githubFullName)).toEqual(['acme/one']);

      const wrote = request.mock.calls.some(
        ([, options]) => (options as { method?: string } | undefined)?.method === 'POST'
      );
      expect(wrote).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('post_delete requires a matching slug or id', async () => {
    const post = {
      id: POST_ID,
      slug: 'hello-world',
      title: 'Hello World',
      summary: '',
      contentMd: '',
      tags: [],
      published: false,
      publishedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    let deleted = false;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/posts' && method === 'GET') return [post];
      if (method === 'DELETE') {
        deleted = true;
        return { ok: true };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const wrong = await callTool(session.mcp, 'post_delete', {
        postId: POST_ID,
        confirm: 'nope',
      });
      expect(wrong.isError).toBe(true);
      expect(deleted).toBe(false);

      const right = await callTool(session.mcp, 'post_delete', {
        postId: POST_ID,
        confirm: 'hello-world',
      });
      expect(right.isError).toBe(false);
      expect(deleted).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('project_media_upload_file runs presign, PUT, and confirm', async () => {
    const filePath = await makeTempFile('shot.png', Buffer.from('fake-png-bytes'));
    const { client, putToPresignedUrl } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath.endsWith('/media/presign') && method === 'POST') {
        return {
          uploadUrl: 'https://storage.example/put',
          objectKey: 'private-media/p/a1',
          assetId: ASSET_ID,
        };
      }
      if (requestPath.endsWith('/media') && method === 'POST') {
        return {
          id: ASSET_ID,
          projectId: PROJECT_ID,
          filename: 'shot.png',
          mimeType: 'image/png',
          sizeBytes: 14,
          altText: 'Alt text',
          caption: '',
          role: 'gallery',
          sortOrder: 0,
          privateObjectKey: 'private-media/p/a1',
          publicObjectKey: null,
          publicUrl: null,
          isPublicCover: false,
          createdAt: '2026-01-01T00:00:00.000Z',
        };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const { isError } = await callTool(session.mcp, 'project_media_upload_file', {
        projectId: PROJECT_ID,
        filePath,
        altText: 'Alt text',
      });

      expect(isError).toBe(false);
      expect(putToPresignedUrl).toHaveBeenCalledTimes(1);
      const [uploadUrl, data, contentType] = putToPresignedUrl.mock.calls[0]!;
      expect(uploadUrl).toBe('https://storage.example/put');
      expect(Buffer.isBuffer(data)).toBe(true);
      expect(contentType).toBe('image/png');
    } finally {
      await session.close();
    }
  });

  it('project_publish explains the visibility precondition on HTTP 400', async () => {
    const { client } = makeFakeClient(() => {
      throw new PortfolioApiError('Set the project visibility to public before publishing.', {
        status: 400,
      });
    });

    const session = await connectWith(client);
    try {
      const { isError, text } = await callTool(session.mcp, 'project_publish', {
        projectId: PROJECT_ID,
      });
      expect(isError).toBe(true);
      expect(text).toContain('visibility="public"');
    } finally {
      await session.close();
    }
  });

  it('snapshot_restore dryRun resolves latest completed snapshot by owner/repo and reads restore info', async () => {
    const failedId = '44444444-4444-4444-8444-444444444444';
    const completedId = '55555555-5555-4555-8555-555555555555';
    const { client, downloadBinary } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/snapshots' && method === 'GET') {
        return [
          {
            id: failedId,
            projectId: PROJECT_ID,
            contentHash: null,
            branchRefs: {},
            bundleObjectKey: null,
            sizeBytes: null,
            triggerSource: 'manual',
            status: 'failed',
            errorMessage: '404',
            createdAt: '2026-12-12T07:02:50.225Z',
            projectTitle: 'Personal Portfolio & Backup System',
            projectSlug: 'personal-portfolio-backup',
          },
          {
            id: completedId,
            projectId: PROJECT_ID,
            contentHash: 'abc123',
            branchRefs: { main: 'deadbeef' },
            bundleObjectKey: 'private-backups/bundle.bundle',
            sizeBytes: 1234,
            triggerSource: 'webhook',
            status: 'completed',
            errorMessage: null,
            createdAt: '2026-12-11T11:29:44.849Z',
            projectTitle: 'Personal Portfolio & Backup System',
            projectSlug: 'personal-portfolio-backup',
          },
        ];
      }
      if (requestPath === '/api/admin/projects' && method === 'GET') {
        return [
          {
            id: PROJECT_ID,
            slug: 'personal-portfolio-backup',
            title: 'Personal Portfolio & Backup System',
            githubFullName: 'davidchimbueze/personal-portfolio-backup',
          },
        ];
      }
      if (requestPath === `/api/admin/snapshots/${completedId}/download` && method === 'GET') {
        return {
          downloadUrl: 'https://storage.example/bundle?sig=123',
          filename: 'davidchimbueze-personal-portfolio-backup-20261211-1129.bundle',
          expiresInSeconds: 300,
        };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const { isError, data } = await callTool(session.mcp, 'snapshot_restore', {
        project: 'davidchimbueze/personal-portfolio-backup',
        dryRun: true,
      });

      expect(isError).toBe(false);
      expect(downloadBinary).not.toHaveBeenCalled();
      expect(data).toMatchObject({
        dryRun: true,
        snapshot: { id: completedId },
        restoreInfo: {
          filename: 'davidchimbueze-personal-portfolio-backup-20261211-1129.bundle',
          expiresInSeconds: 300,
        },
      });
    } finally {
      await session.close();
    }
  });

  it('snapshot_restore downloads, verifies, and clones a git bundle', async () => {
    const execFileAsync = promisify(execFile);
    const workRoot = await mkdtemp(path.join(os.tmpdir(), 'portfolio-restore-test-'));
    tempDirs.push(workRoot);

    const sourceRepo = path.join(workRoot, 'source');
    const bundleFile = path.join(workRoot, 'source.bundle');
    const destinationDir = path.join(workRoot, 'restored');

    await execFileAsync('git', ['init', sourceRepo]);
    await execFileAsync('git', ['-C', sourceRepo, 'config', 'user.email', 'test@example.com']);
    await execFileAsync('git', ['-C', sourceRepo, 'config', 'user.name', 'Test User']);
    await writeFile(path.join(sourceRepo, 'README.md'), '# Restored Repo\n');
    await execFileAsync('git', ['-C', sourceRepo, 'add', 'README.md']);
    await execFileAsync('git', ['-C', sourceRepo, 'commit', '-m', 'Initial commit']);
    await execFileAsync('git', ['-C', sourceRepo, 'bundle', 'create', bundleFile, '--all']);
    const bundleBytes = await readFile(bundleFile);

    const completedId = '66666666-6666-4666-8666-666666666666';
    const { client, downloadBinary } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/snapshots' && method === 'GET') {
        return [
          {
            id: completedId,
            projectId: PROJECT_ID,
            contentHash: 'def456',
            branchRefs: { master: '123456' },
            bundleObjectKey: 'private-backups/source.bundle',
            sizeBytes: bundleBytes.length,
            triggerSource: 'manual',
            status: 'completed',
            errorMessage: null,
            createdAt: '2026-12-11T11:29:44.849Z',
            projectTitle: 'Source Repo',
            projectSlug: 'source-repo',
          },
        ];
      }
      if (requestPath === `/api/admin/snapshots/${completedId}/download` && method === 'GET') {
        return {
          downloadUrl: 'https://storage.example/source.bundle',
          filename: 'source.bundle',
          expiresInSeconds: 300,
        };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });
    downloadBinary.mockResolvedValueOnce(bundleBytes);

    const session = await connectWith(client);
    try {
      const { isError, data } = await callTool(session.mcp, 'snapshot_restore', {
        snapshotId: completedId,
        destinationDir,
      });

      expect(isError).toBe(false);
      expect(downloadBinary).toHaveBeenCalledWith('https://storage.example/source.bundle');
      expect(data).toMatchObject({
        ok: true,
        bundleVerified: true,
        destinationDir,
      });
      const restoredReadme = await readFile(path.join(destinationDir, 'README.md'), 'utf8');
      expect(restoredReadme.trim()).toBe('# Restored Repo');
    } finally {
      await session.close();
    }
  });

  it('settings_layout_update patches /api/admin/settings/layout', async () => {
    let layoutBody: unknown;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/settings/layout' && method === 'PATCH') {
        layoutBody = options.body;
        return { publicLayout: options.body, updatedAt: '2026-12-19T00:00:00.000Z' };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const payload = {
      sections: [{ id: 'hero', enabled: true, heading: 'Hello' }],
      header: {
        showHeadline: true,
        showAvailability: true,
        showContactButton: true,
        contactButtonLabel: 'Contact',
        navItems: [{ id: 'work', label: 'Work', href: '#work', enabled: true }],
      },
      footer: {
        copyrightText: '© 2026',
        showBackToTop: true,
        backToTopLabel: 'Top',
        showAdminLink: true,
        adminLinkLabel: 'Console',
      },
    };

    const session = await connectWith(client);
    try {
      const { isError } = await callTool(session.mcp, 'settings_layout_update', payload);
      expect(isError).toBe(false);
      expect(layoutBody).toEqual(payload);
    } finally {
      await session.close();
    }
  });

  it('project_media_list_github and project_media_import_github call GitHub media endpoints', async () => {
    let importBody: unknown;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === `/api/admin/projects/${PROJECT_ID}/github-media` && method === 'GET') {
        return {
          branch: options.query?.branch,
          path: options.query?.path,
          entries: [{ name: 'arch.png', path: 'docs/arch.png', type: 'file' }],
        };
      }
      if (
        requestPath === `/api/admin/projects/${PROJECT_ID}/media/from-github` &&
        method === 'POST'
      ) {
        importBody = options.body;
        return { id: ASSET_ID, filename: 'arch.png', fitMode: 'contain', frameBg: 'white' };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const listed = await callTool(session.mcp, 'project_media_list_github', {
        projectId: PROJECT_ID,
        branch: 'main',
        path: 'docs',
      });
      expect(listed.isError).toBe(false);
      expect(listed.data).toMatchObject({ branch: 'main', path: 'docs' });

      const imported = await callTool(session.mcp, 'project_media_import_github', {
        projectId: PROJECT_ID,
        path: 'docs/arch.png',
        branch: 'main',
        role: 'architecture',
        fitMode: 'contain',
        frameBg: 'white',
      });
      expect(imported.isError).toBe(false);
      expect(importBody).toMatchObject({
        path: 'docs/arch.png',
        branch: 'main',
        role: 'architecture',
        fitMode: 'contain',
        frameBg: 'white',
      });
    } finally {
      await session.close();
    }
  });

  it('offsite_backup_* tools inspect, schedule, and run B2 offsite exports', async () => {
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/backups/offsite' && method === 'GET') {
        return { configured: true, scheduledEnabled: true, dayOfMonth: 1, running: false };
      }
      if (requestPath === '/api/admin/backups/offsite' && method === 'PATCH') {
        return { dayOfMonth: (options.body as { dayOfMonth: number }).dayOfMonth, cronExpression: '0 3 15 * *' };
      }
      if (requestPath === '/api/admin/backups/offsite/run' && method === 'POST') {
        return { ok: true, uploadedCount: 10 };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const status = await callTool(session.mcp, 'offsite_backup_status', {});
      expect(status.isError).toBe(false);
      expect(status.data).toMatchObject({ configured: true, dayOfMonth: 1 });

      const updated = await callTool(session.mcp, 'offsite_backup_schedule_update', {
        dayOfMonth: 15,
      });
      expect(updated.isError).toBe(false);
      expect(updated.data).toMatchObject({ dayOfMonth: 15, cronExpression: '0 3 15 * *' });

      const run = await callTool(session.mcp, 'offsite_backup_run', {});
      expect(run.isError).toBe(false);
      expect(run.data).toMatchObject({ ok: true, uploadedCount: 10 });
    } finally {
      await session.close();
    }
  });
});
