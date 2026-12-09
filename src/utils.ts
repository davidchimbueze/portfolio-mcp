import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isPathWithinRoots } from './guardrails.js';
import {
  ALLOWED_MEDIA_MIME_TYPES,
  MAX_MEDIA_SIZE_BYTES,
} from './schemas.js';
import type { AdminPostDTO, AdminProjectDTO } from './types.js';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
};

/** Mirrors `formatRepoTitle` from the API importer for consistent titles. */
export function formatRepoTitle(repoFullName: string): string {
  const name = repoFullName.split('/')[1] ?? repoFullName;
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Turns a repository name into a valid portfolio slug. */
export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return slug || 'project';
}

export interface ResolvedUpload {
  data: Buffer;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  absolutePath: string;
}

/**
 * Reads a local file and resolves its filename, MIME type, and size for the
 * presigned-upload flow. Fails before any network call when the file, path, or
 * type is invalid. `allowedRoots` enforces the upload allowlist with symlinks
 * resolved, so a link cannot point outside an approved directory.
 */
export async function resolveUpload(
  filePath: string,
  options: { filename?: string; mimeType?: string; allowedRoots?: string[] } = {}
): Promise<ResolvedUpload> {
  const absolutePath = path.resolve(filePath);

  let fileStat;
  try {
    fileStat = await stat(absolutePath);
  } catch {
    throw new Error(`File not found: ${absolutePath}`);
  }
  if (!fileStat.isFile()) {
    throw new Error(`Not a regular file: ${absolutePath}`);
  }

  if (options.allowedRoots && options.allowedRoots.length > 0) {
    const realFile = await realpath(absolutePath);
    const realRoots = await Promise.all(
      options.allowedRoots
        .filter((root) => root !== '*')
        .map((root) => realpath(root).catch(() => path.resolve(root)))
    );
    const roots = options.allowedRoots.includes('*') ? ['*'] : realRoots;
    if (!isPathWithinRoots(realFile, roots)) {
      throw new Error(
        `Upload path ${absolutePath} is outside the allowed roots (${options.allowedRoots.join(', ')}). ` +
          'Set PORTFOLIO_UPLOAD_ROOTS to include its directory, or use "*" to disable the allowlist.'
      );
    }
  }

  if (fileStat.size === 0) {
    throw new Error(`File is empty: ${absolutePath}`);
  }
  if (fileStat.size > MAX_MEDIA_SIZE_BYTES) {
    throw new Error(
      `File is ${fileStat.size} bytes, above the ${MAX_MEDIA_SIZE_BYTES}-byte (50 MB) limit.`
    );
  }

  const filename = options.filename ?? path.basename(absolutePath);
  const mimeType =
    options.mimeType ?? MIME_BY_EXTENSION[path.extname(absolutePath).toLowerCase()];

  if (!mimeType) {
    throw new Error(
      `Cannot infer a MIME type for ${filename}. Pass mimeType explicitly (one of: ${ALLOWED_MEDIA_MIME_TYPES.join(', ')}).`
    );
  }
  if (!(ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(mimeType)) {
    throw new Error(
      `Unsupported MIME type "${mimeType}". Allowed: ${ALLOWED_MEDIA_MIME_TYPES.join(', ')}.`
    );
  }

  const data = await readFile(absolutePath);
  return { data, filename, mimeType, sizeBytes: data.byteLength, absolutePath };
}

/** Compact project representation for list responses. */
export function summarizeProject(project: AdminProjectDTO) {
  return {
    id: project.id,
    slug: project.slug,
    title: project.title,
    status: project.status,
    visibility: project.visibility,
    publishState: project.publishState,
    featured: project.featured,
    hasCover: project.hasCover,
    snapshotCount: project.snapshotCount,
    sectionCount: project.sectionCount,
    latestSnapshotAt: project.latestSnapshot?.createdAt ?? null,
    source: project.source,
    githubFullName: project.githubFullName,
    updatedAt: project.updatedAt,
  };
}

/** Compact post representation; optionally includes the Markdown body. */
export function summarizePost(post: AdminPostDTO, includeContent = false) {
  const base = {
    id: post.id,
    slug: post.slug,
    title: post.title,
    summary: post.summary,
    tags: post.tags,
    published: post.published,
    publishedAt: post.publishedAt,
    updatedAt: post.updatedAt,
  };
  return includeContent ? { ...base, contentMd: post.contentMd } : base;
}

/** Clamps an optional limit to a safe range for list tools. */
export function clampLimit(limit: number | undefined, fallback = 50, max = 200): number {
  if (limit === undefined) return fallback;
  return Math.min(Math.max(1, Math.trunc(limit)), max);
}
