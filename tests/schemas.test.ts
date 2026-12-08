import { describe, expect, it } from 'vitest';
import {
  confirmMediaSchema,
  createPostSchema,
  presignSiteMediaSchema,
  repoFullNameSchema,
  updateProjectSchema,
  updateSiteSettingsSchema,
} from '../src/schemas.js';

describe('vendored API schemas', () => {
  it('applies post defaults', () => {
    const parsed = createPostSchema.parse({ slug: 'hello-world', title: 'Hello' });
    expect(parsed).toEqual({
      slug: 'hello-world',
      title: 'Hello',
      summary: '',
      contentMd: '',
      tags: [],
      published: false,
    });
  });

  it('requires the fields the settings PUT expects', () => {
    const parsed = updateSiteSettingsSchema.safeParse({ headline: 'Only a headline' });
    expect(parsed.success).toBe(false);
  });

  it('defaults section and metric sort order', () => {
    const parsed = updateProjectSchema.parse({
      sections: [{ kind: 'problem', title: 'Problem', bodyMd: 'Body' }],
      metrics: [{ label: 'Users', value: '10k' }],
    });
    expect(parsed.sections?.[0]?.sortOrder).toBe(0);
    expect(parsed.metrics?.[0]?.sortOrder).toBe(0);
  });

  it('enforces site media kind rules', () => {
    expect(
      presignSiteMediaSchema.safeParse({
        kind: 'resume',
        filename: 'cv.png',
        mimeType: 'image/png',
        sizeBytes: 100,
      }).success
    ).toBe(false);

    expect(
      presignSiteMediaSchema.safeParse({
        kind: 'resume',
        filename: 'cv.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 100,
      }).success
    ).toBe(true);

    expect(
      presignSiteMediaSchema.safeParse({
        kind: 'avatar',
        filename: 'me.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 100,
      }).success
    ).toBe(false);
  });

  it('requires assetId and objectKey to confirm project media', () => {
    const base = {
      filename: 'shot.png',
      mimeType: 'image/png' as const,
      sizeBytes: 100,
      altText: '',
      caption: '',
      role: 'gallery' as const,
      isPublicCover: false,
    };
    expect(confirmMediaSchema.safeParse(base).success).toBe(false);
    expect(
      confirmMediaSchema.safeParse({
        ...base,
        assetId: '11111111-1111-4111-8111-111111111111',
        objectKey: 'private-media/p/a',
      }).success
    ).toBe(true);
  });

  it('validates owner/repo names', () => {
    expect(repoFullNameSchema.safeParse('acme/cool-app').success).toBe(true);
    expect(repoFullNameSchema.safeParse('acme').success).toBe(false);
    expect(repoFullNameSchema.safeParse('acme/').success).toBe(false);
  });
});
