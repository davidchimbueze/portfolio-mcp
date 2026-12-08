import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { connectWith, makeFakeClient, readText, testConfig } from './helpers.js';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-mcp-guard-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function configWith(overrides: Partial<Config>): Config {
  return { ...testConfig, ...overrides };
}

const projectSummary = {
  id: PROJECT_ID,
  slug: 'cool-app',
  title: 'Cool App',
  status: 'shipped',
  visibility: 'public',
  publishState: 'published',
  featured: true,
  hasCover: false,
  snapshotCount: 0,
  sectionCount: 0,
  latestSnapshot: null,
  githubFullName: 'acme/cool-app',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function projectDetail() {
  return {
    project: projectSummary,
    snapshots: [],
    mediaAssets: [
      {
        id: 'asset-1',
        filename: 'shot.png',
        publicObjectKey: 'public-media/p/asset-1',
      },
    ],
    sections: [],
    metrics: [],
    repoMetadata: null,
  };
}

async function callTool(mcp: Client, name: string, args: Record<string, unknown>) {
  const result = await mcp.callTool({ name, arguments: args });
  return { isError: result.isError === true, text: readText(result) };
}

describe('guardrails', () => {
  it('blocks mutating tools in read-only mode while reads still work', async () => {
    const { client, request } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/projects' && method === 'GET') return [projectSummary];
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client, configWith({ readOnly: true }));
    try {
      const blocked = await callTool(session.mcp, 'project_update', {
        projectId: PROJECT_ID,
        title: 'Nope',
      });
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain('Read-only mode');

      const read = await callTool(session.mcp, 'project_list', {});
      expect(read.isError).toBe(false);

      const mutationCalls = request.mock.calls.filter(
        ([, options]) => ((options as { method?: string })?.method ?? 'GET') !== 'GET'
      );
      expect(mutationCalls).toHaveLength(0);
    } finally {
      await session.close();
    }
  });

  it('caps mutating calls with the rolling write rate limit', async () => {
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath.startsWith('/api/admin/projects/') && method === 'PATCH') {
        return projectSummary;
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client, configWith({ writeRateLimitPerMinute: 2 }));
    try {
      const first = await callTool(session.mcp, 'project_update', { projectId: PROJECT_ID, title: 'A' });
      const second = await callTool(session.mcp, 'project_update', { projectId: PROJECT_ID, title: 'B' });
      const third = await callTool(session.mcp, 'project_update', { projectId: PROJECT_ID, title: 'C' });

      expect(first.isError).toBe(false);
      expect(second.isError).toBe(false);
      expect(third.isError).toBe(true);
      expect(third.text).toContain('Write rate limit reached');
    } finally {
      await session.close();
    }
  });

  it('refuses to unpublish a protected project', async () => {
    const { client, request } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (method === 'GET' && requestPath.startsWith('/api/admin/projects/')) {
        return projectDetail();
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client, configWith({ protectedSlugs: ['cool-app'] }));
    try {
      const result = await callTool(session.mcp, 'project_unpublish', {
        projectId: PROJECT_ID,
        confirm: 'cool-app',
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('protected');

      const posts = request.mock.calls.filter(
        ([, options]) => (options as { method?: string })?.method === 'POST'
      );
      expect(posts).toHaveLength(0);
    } finally {
      await session.close();
    }
  });

  it('rejects uploads outside the configured roots before calling the API', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'shot.png');
    await writeFile(filePath, Buffer.from('png'));
    const allowedRoot = path.join(dir, 'allowed');

    const { client, request } = makeFakeClient(() => {
      throw new Error('No API calls expected for a blocked upload');
    });

    const session = await connectWith(client, configWith({ uploadRoots: [allowedRoot] }));
    try {
      const result = await callTool(session.mcp, 'project_media_upload_file', {
        projectId: PROJECT_ID,
        filePath,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('outside the allowed roots');
      expect(request).not.toHaveBeenCalled();
    } finally {
      await session.close();
    }
  });

  it('writes redacted JSONL audit records for every call', async () => {
    const dir = await makeTempDir();
    const auditLogPath = path.join(dir, 'audit.jsonl');

    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath.startsWith('/api/admin/projects/') && method === 'PATCH') {
        return projectSummary;
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client, configWith({ auditLogPath }));
    try {
      const result = await callTool(session.mcp, 'project_update', {
        projectId: PROJECT_ID,
        contentMd: 'x'.repeat(500),
      });
      expect(result.isError).toBe(false);
    } finally {
      await session.close();
    }

    const lines = (await readFile(auditLogPath, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '') as {
      tool: string;
      phase: string;
      args: Record<string, unknown>;
    };
    expect(entry.tool).toBe('project_update');
    expect(entry.phase).toBe('ok');
    expect(entry.args.contentMd).toBe('[omitted 500 chars]');
    expect(entry.args.projectId).toBe(PROJECT_ID);
  });

  it('requires a matching confirm value to publish', async () => {
    let published = false;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (method === 'GET' && requestPath.startsWith('/api/admin/projects/')) {
        return projectDetail();
      }
      if (requestPath.endsWith('/publish') && method === 'POST') {
        published = true;
        return { ok: true, project: projectSummary, publishedSnapshot: {} };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client, configWith({ requirePublishConfirm: true }));
    try {
      const blocked = await callTool(session.mcp, 'project_publish', { projectId: PROJECT_ID });
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain('Publish confirmation required');
      expect(published).toBe(false);

      const allowed = await callTool(session.mcp, 'project_publish', {
        projectId: PROJECT_ID,
        confirm: 'cool-app',
      });
      expect(allowed.isError).toBe(false);
      expect(published).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('previews project deletion with dryRun and never deletes', async () => {
    let deleted = false;
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (method === 'GET' && requestPath.startsWith('/api/admin/projects/')) {
        return projectDetail();
      }
      if (method === 'DELETE') {
        deleted = true;
        return { ok: true };
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const result = await callTool(session.mcp, 'project_delete', {
        projectId: PROJECT_ID,
        dryRun: true,
      });
      expect(result.isError).toBe(false);
      expect(result.text).toContain('"mediaAssets": 1');
      expect(deleted).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('refuses to delete the final remaining project', async () => {
    const { client } = makeFakeClient(({ path: requestPath, options }) => {
      const method = options.method ?? 'GET';
      if (requestPath === '/api/admin/projects' && method === 'GET') return [projectSummary];
      if (method === 'GET' && requestPath.startsWith('/api/admin/projects/')) {
        return projectDetail();
      }
      throw new Error(`Unexpected ${method} ${requestPath}`);
    });

    const session = await connectWith(client);
    try {
      const result = await callTool(session.mcp, 'project_delete', {
        projectId: PROJECT_ID,
        confirm: 'cool-app',
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('final remaining project');
    } finally {
      await session.close();
    }
  });
});

describe('config guardrails', () => {
  it('rejects plaintext HTTP API URLs for non-loopback hosts', () => {
    expect(() =>
      loadConfig({
        PORTFOLIO_API_URL: 'http://api.example.com',
        PORTFOLIO_API_TOKEN: 'token',
      })
    ).toThrow(/must use https/);
  });

  it('allows HTTPS and loopback HTTP API URLs', () => {
    const secure = loadConfig({
      PORTFOLIO_API_URL: 'https://api.example.com',
      PORTFOLIO_API_TOKEN: 'token',
    });
    expect(secure.apiUrl).toBe('https://api.example.com');

    const local = loadConfig({
      PORTFOLIO_API_URL: 'http://127.0.0.1:4000',
      PORTFOLIO_API_TOKEN: 'token',
    });
    expect(local.apiUrl).toBe('http://127.0.0.1:4000');
  });

  it('parses guardrail env vars and applies safe defaults', () => {
    const config = loadConfig({
      PORTFOLIO_API_URL: 'https://api.example.com',
      PORTFOLIO_API_TOKEN: 'token',
      PORTFOLIO_READ_ONLY: 'true',
      PORTFOLIO_PROTECTED_SLUGS: 'Flagship, another',
      PORTFOLIO_WRITE_RATE_LIMIT: '5',
      PORTFOLIO_UPLOAD_ROOTS: 'C:\\one;C:\\two',
      PORTFOLIO_AUDIT_LOG: 'off',
      PORTFOLIO_REQUIRE_PUBLISH_CONFIRM: 'false',
    });

    expect(config.readOnly).toBe(true);
    expect(config.protectedSlugs).toEqual(['flagship', 'another']);
    expect(config.writeRateLimitPerMinute).toBe(5);
    expect(config.uploadRoots).toHaveLength(2);
    expect(config.auditLogPath).toBeNull();
    expect(config.requirePublishConfirm).toBe(false);
  });
});
