import { z } from 'zod';

/**
 * These schemas mirror `packages/shared/src/schemas.ts` from the Portfolio
 * project. The MCP is a standalone package, so the contract is vendored here
 * rather than imported across repositories. `tests/schemas.test.ts` guards the
 * important shapes; update both places together if the API changes.
 */

export const ALLOWED_MEDIA_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/svg+xml',
  'video/mp4',
  'application/pdf',
] as const;

export const MAX_MEDIA_SIZE_BYTES = 52_428_800; // 50 MB
export const MAX_SITE_IMAGE_SIZE_BYTES = 8_388_608; // 8 MB
export const MAX_SITE_RESUME_SIZE_BYTES = 10_485_760; // 10 MB

export const gitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i, 'Invalid Git commit SHA (expected 40 or 64 hex chars)');

export const branchRefsSchema = z.record(z.string().min(1), gitShaSchema);

export const slugSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase alphanumeric with hyphens');

export const repoFullNameSchema = z
  .string()
  .regex(/^[^/\s]+\/[^/\s]+$/, 'Expected owner/repo format');

export const contactLinkSchema = z.object({
  label: z.string().min(1).max(60),
  url: z.string().url(),
});

export const updateSiteSettingsSchema = z.object({
  ownerName: z.string().min(1).max(120),
  headline: z.string().min(1).max(200),
  tagline: z.string().max(300).optional(),
  bioMd: z.string().max(10_000),
  location: z.string().max(120).optional(),
  timezone: z.string().max(80).optional(),
  availabilityStatus: z.enum(['open', 'limited', 'unavailable']).optional(),
  availabilityNote: z.string().max(200).optional(),
  emailPublic: z.string().max(160).optional(),
  bookingUrl: z.string().max(300).optional(),
  skills: z.array(z.string().min(1).max(60)).max(50),
  contactLinks: z.array(contactLinkSchema).max(20),
  seoTitle: z.string().max(160).optional(),
  seoDescription: z.string().max(300).optional(),
  themeAccent: z.string().max(32).optional(),
  githubInstallationId: z.number().int().positive().nullable().optional(),
});

export const connectProjectSchema = z.object({
  githubRepoId: z.number().int().positive(),
  githubFullName: repoFullNameSchema,
  title: z.string().min(1).max(160),
  slug: slugSchema,
  trackedBranches: z.array(z.string().min(1).max(200)).min(1).max(20),
  importContent: z.boolean().optional(),
});

export const projectSectionInputSchema = z.object({
  id: z.string().uuid().optional(),
  kind: z.enum(['problem', 'approach', 'architecture', 'outcome', 'custom']),
  title: z.string().min(1).max(120),
  bodyMd: z.string().max(50_000),
  sortOrder: z.number().int().min(0).default(0),
});

export const projectMetricInputSchema = z.object({
  id: z.string().uuid().optional(),
  label: z.string().min(1).max(80),
  value: z.string().min(1).max(60),
  sortOrder: z.number().int().min(0).default(0),
});

export const updateProjectSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  tagline: z.string().max(240).optional(),
  summary: z.string().max(500).optional(),
  contentMd: z.string().max(50_000).optional(),
  category: z.string().max(80).optional(),
  status: z.enum(['shipped', 'in_progress', 'paused', 'archived']).optional(),
  role: z.string().max(120).optional(),
  teamSize: z.string().max(40).optional(),
  startedOn: z.string().max(40).optional(),
  endedOn: z.string().max(40).optional(),
  featured: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  techStack: z.array(z.string().min(1).max(60)).max(30).optional(),
  liveUrl: z.string().max(300).optional(),
  demoVideoUrl: z.string().max(300).optional(),
  docsUrl: z.string().max(300).optional(),
  showRepoLink: z.boolean().optional(),
  seoTitle: z.string().max(160).optional(),
  seoDescription: z.string().max(300).optional(),
  lockedFields: z.array(z.string().min(1).max(60)).optional(),
  visibility: z.enum(['private', 'public']).optional(),
  trackedBranches: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
  retentionLimit: z.number().int().min(1).max(50).optional(),
  sections: z.array(projectSectionInputSchema).max(20).optional(),
  metrics: z.array(projectMetricInputSchema).max(20).optional(),
});

/**
 * Creates a portfolio case study without connecting a GitHub repository.
 * Manual projects have no backup source.
 */
export const createProjectSchema = z.object({
  slug: slugSchema,
  title: z.string().min(1).max(160),
  tagline: z.string().max(240).default(''),
  summary: z.string().max(500).default(''),
  contentMd: z.string().max(50_000).default(''),
  category: z.string().max(80).default('Engineering'),
  status: z.enum(['shipped', 'in_progress', 'paused', 'archived']).default('shipped'),
  role: z.string().max(120).default(''),
  teamSize: z.string().max(40).default(''),
  startedOn: z.string().max(40).default(''),
  endedOn: z.string().max(40).default(''),
  featured: z.boolean().default(false),
  sortOrder: z.number().int().min(0).default(0),
  techStack: z.array(z.string().min(1).max(60)).max(30).default([]),
  liveUrl: z.string().max(300).default(''),
  demoVideoUrl: z.string().max(300).default(''),
  docsUrl: z.string().max(300).default(''),
  seoTitle: z.string().max(160).default(''),
  seoDescription: z.string().max(300).default(''),
  lockedFields: z.array(z.string().min(1).max(60)).max(30).default([]),
  visibility: z.enum(['private', 'public']).default('private'),
  sections: z.array(projectSectionInputSchema).max(20).default([]),
  metrics: z.array(projectMetricInputSchema).max(20).default([]),
});

export const createProjectSectionSchema = z.object({
  kind: z.enum(['problem', 'approach', 'architecture', 'outcome', 'custom']),
  title: z.string().min(1).max(120),
  bodyMd: z.string().max(50_000),
  sortOrder: z.number().int().min(0).optional(),
});

export const updateProjectSectionSchema = createProjectSectionSchema.partial();

export const createProjectMetricSchema = z.object({
  label: z.string().min(1).max(80),
  value: z.string().min(1).max(60),
  sortOrder: z.number().int().min(0).optional(),
});

export const updateProjectMetricSchema = createProjectMetricSchema.partial();

export const createPostSchema = z.object({
  slug: slugSchema,
  title: z.string().min(1).max(180),
  summary: z.string().max(500).default(''),
  contentMd: z.string().max(100_000).default(''),
  tags: z.array(z.string().min(1).max(40)).max(15).default([]),
  published: z.boolean().default(false),
});

export const updatePostSchema = createPostSchema.partial();

export const mediaRoleSchema = z.enum([
  'cover',
  'gallery',
  'architecture',
  'avatar',
  'resume',
  'og',
]);

export const presignMediaSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.enum(ALLOWED_MEDIA_MIME_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_MEDIA_SIZE_BYTES),
  altText: z.string().max(300).default(''),
  caption: z.string().max(300).default(''),
  role: mediaRoleSchema.default('gallery'),
  isPublicCover: z.boolean().default(false),
});

export const confirmMediaSchema = presignMediaSchema.extend({
  assetId: z.string().uuid(),
  objectKey: z.string().min(1),
});

/** Project media roles: site identity roles are not valid for project assets. */
export const projectMediaRoleSchema = z.enum(['cover', 'gallery', 'architecture']);

export const updateMediaSchema = z.object({
  filename: z.string().min(1).max(255).optional(),
  altText: z.string().max(300).optional(),
  caption: z.string().max(300).optional(),
  role: projectMediaRoleSchema.optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  isPublicCover: z.boolean().optional(),
});

export const reorderMediaSchema = z.object({
  assetIds: z.array(z.string().uuid()).min(1).max(200),
});

export const siteMediaKindSchema = z.enum(['avatar', 'resume', 'og']);

const siteMediaBaseSchema = z.object({
  kind: siteMediaKindSchema,
  filename: z.string().min(1).max(255),
  mimeType: z.enum(ALLOWED_MEDIA_MIME_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_MEDIA_SIZE_BYTES),
});

function refineSiteMedia(
  value: z.infer<typeof siteMediaBaseSchema>,
  ctx: z.RefinementCtx
): void {
  const limit =
    value.kind === 'resume' ? MAX_SITE_RESUME_SIZE_BYTES : MAX_SITE_IMAGE_SIZE_BYTES;
  if (value.sizeBytes > limit) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['sizeBytes'],
      message: `The ${value.kind === 'resume' ? 'résumé' : 'image'} limit is ${Math.round(
        limit / (1024 * 1024)
      )} MB.`,
    });
  }
  if (value.kind === 'resume' && value.mimeType !== 'application/pdf') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['mimeType'],
      message: 'A résumé must be uploaded as a PDF.',
    });
  }
  if (value.kind !== 'resume' && !value.mimeType.startsWith('image/')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['mimeType'],
      message: 'Portrait and social preview must be images.',
    });
  }
}

export const presignSiteMediaSchema = siteMediaBaseSchema.superRefine(refineSiteMedia);

export const confirmSiteMediaSchema = siteMediaBaseSchema
  .extend({ objectKey: z.string().min(1) })
  .superRefine(refineSiteMedia);

export const pruneSnapshotsSchema = z.object({
  projectId: z.string().uuid().optional(),
  status: z.enum(['failed', 'completed', 'all']).default('failed'),
  keepLatest: z.number().int().min(0).max(100).default(0),
  olderThanDays: z.number().int().min(0).max(3650).optional(),
  dryRun: z.boolean().default(true),
});

export const revalidateTargetsSchema = z.object({
  slugs: z.array(slugSchema).max(100).default([]),
  paths: z
    .array(
      z
        .string()
        .min(1)
        .max(300)
        .refine((value) => value.startsWith('/') && !value.startsWith('//'), {
          message: 'Paths must start with a single "/"',
        })
    )
    .max(100)
    .default([]),
  tags: z.array(z.string().min(1).max(100).regex(/^[a-zA-Z0-9:_.-]+$/)).max(50).default([]),
});

export type SiteMediaKind = z.infer<typeof siteMediaKindSchema>;
