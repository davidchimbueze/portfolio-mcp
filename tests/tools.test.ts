import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
  it('settings_update merges the current settings before PUT', async () => {
    let putBody: unknown;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/settings' && method === 'GET') return currentSettings;
      if (requestPath === '/api/admin/settings' && method === 'PUT') {
        putBody = options.body;
        return { ...currentSettings, ...(options.body as Record<string, unknown>) };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const { isError } = await callTool(session.mcp, 'settings_update', {
        headline: 'New headline',
        themeAccent: '#000000',
      });

      expect(isError).toBe(false);
      expect(putBody).toMatchObject({
        ownerName: 'Dave',
        headline: 'New headline',
        bioMd: 'A bio',
        skills: ['TypeScript'],
        contactLinks: [{ label: 'GitHub', url: 'https://github.com/dave' }],
        themeAccent: '#000000',
      });
      expect(putBody).not.toHaveProperty('githubInstallationId');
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
});
