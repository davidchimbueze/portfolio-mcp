import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clampLimit,
  formatRepoTitle,
  resolveUpload,
  slugify,
  summarizePost,
  summarizeProject,
} from '../src/utils.js';
import type { AdminPostDTO, AdminProjectDTO } from '../src/types.js';

const tempDirs: string[] = [];

async function makeTempFile(name: string, contents: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portfolio-mcp-test-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, name);
  await writeFile(filePath, contents);
  return filePath;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('utils', () => {
  it('formats repository titles like the API importer', () => {
    expect(formatRepoTitle('acme/cool_app-name')).toBe('Cool App Name');
    expect(formatRepoTitle('acme/single')).toBe('Single');
  });

  it('slugifies names safely', () => {
    expect(slugify('Cool App!!')).toBe('cool-app');
    expect(slugify('---')).toBe('project');
    expect(slugify('A'.repeat(200)).length).toBeLessThanOrEqual(100);
  });

  it('clamps list limits', () => {
    expect(clampLimit(undefined)).toBe(50);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(10_000)).toBe(200);
    expect(clampLimit(25, 50, 100)).toBe(25);
  });

  it('resolves a local upload and infers its MIME type', async () => {
    const filePath = await makeTempFile('screenshot.png', Buffer.from('not-really-a-png'));
    const upload = await resolveUpload(filePath);

    expect(upload.filename).toBe('screenshot.png');
    expect(upload.mimeType).toBe('image/png');
    expect(upload.sizeBytes).toBeGreaterThan(0);
    expect(upload.data).toBeInstanceOf(Buffer);
  });

  it('rejects missing and unsupported files', async () => {
    await expect(resolveUpload(path.join(os.tmpdir(), 'does-not-exist.png'))).rejects.toThrow(
      'File not found'
    );

    const filePath = await makeTempFile('notes.txt', Buffer.from('hello'));
    await expect(resolveUpload(filePath)).rejects.toThrow('Cannot infer a MIME type');
  });

  it('summarizes projects and posts compactly', () => {
    const project = {
      id: 'p1',
      slug: 'cool-app',
      title: 'Cool App',
      status: 'shipped',
      visibility: 'public',
      publishState: 'published',
      featured: true,
      hasCover: true,
      snapshotCount: 3,
      sectionCount: 4,
      latestSnapshot: { createdAt: '2026-01-01T00:00:00.000Z' },
      githubFullName: 'acme/cool-app',
      updatedAt: '2026-01-02T00:00:00.000Z',
    } as unknown as AdminProjectDTO;

    expect(summarizeProject(project)).toEqual({
      id: 'p1',
      slug: 'cool-app',
      title: 'Cool App',
      status: 'shipped',
      visibility: 'public',
      publishState: 'published',
      featured: true,
      hasCover: true,
      snapshotCount: 3,
      sectionCount: 4,
      latestSnapshotAt: '2026-01-01T00:00:00.000Z',
      githubFullName: 'acme/cool-app',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    const post = {
      id: 'post1',
      slug: 'hello',
      title: 'Hello',
      summary: 'Summary',
      contentMd: '# Body',
      tags: ['x'],
      published: false,
      publishedAt: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as AdminPostDTO;

    expect(summarizePost(post)).not.toHaveProperty('contentMd');
    expect(summarizePost(post, true)).toHaveProperty('contentMd', '# Body');
  });
});
