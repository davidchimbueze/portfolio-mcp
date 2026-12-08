import { z } from 'zod';
import type { PortfolioClient } from '../client.js';
import type { ToolRegistrar } from '../guardrails.js';
import { createPostSchema, updatePostSchema } from '../schemas.js';
import type { AdminPostDTO } from '../types.js';
import { clampLimit, summarizePost } from '../utils.js';
import { DESTRUCTIVE, MUTATING, READ_ONLY, runTool } from './shared.js';

export function registerPostTools(server: ToolRegistrar, client: PortfolioClient): void {
  server.registerTool(
    'post_list',
    {
      title: 'List blog posts',
      description:
        'Lists draft and published blog posts, newest first. Content is omitted unless includeContent is true. Read-only.',
      inputSchema: z.object({
        status: z.enum(['all', 'draft', 'published']).default('all'),
        query: z.string().min(1).optional().describe('Case-insensitive match on title, slug, summary, or tags.'),
        includeContent: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: READ_ONLY,
    },
    async (args) =>
      runTool(async () => {
        const posts = await client.request<AdminPostDTO[]>('/api/admin/posts');
        const query = args.query?.toLowerCase();
        const filtered = posts.filter((post) => {
          if (args.status === 'draft' && post.published) return false;
          if (args.status === 'published' && !post.published) return false;
          if (query) {
            const haystack = [post.title, post.slug, post.summary, ...post.tags]
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(query)) return false;
          }
          return true;
        });
        const limited = filtered.slice(0, clampLimit(args.limit));
        return {
          count: limited.length,
          total: filtered.length,
          posts: limited.map((post) => summarizePost(post, args.includeContent)),
        };
      })
  );

  server.registerTool(
    'post_create',
    {
      title: 'Create blog post',
      description:
        'Creates a blog post. Defaults to a draft (published=false). Setting published=true publishes immediately and revalidates the site.',
      inputSchema: createPostSchema,
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const created = await client.request<AdminPostDTO>('/api/admin/posts', {
          method: 'POST',
          body: args,
        });
        return {
          post: summarizePost(created, true),
          note: created.published
            ? 'Post published and the site was revalidated.'
            : 'Draft created. Set published=true (post_update) to publish it.',
        };
      })
  );

  server.registerTool(
    'post_update',
    {
      title: 'Update blog post',
      description:
        'Partially updates a blog post, including its slug, content, tags, and published flag. Publishing or changing a published post revalidates the site.',
      inputSchema: updatePostSchema.extend({ postId: z.string().uuid() }),
      annotations: MUTATING,
    },
    async (args) =>
      runTool(async () => {
        const { postId, ...patch } = args;
        if (Object.keys(patch).length === 0) {
          throw new Error('No fields to update. Provide at least one post field.');
        }
        const updated = await client.request<AdminPostDTO>(`/api/admin/posts/${postId}`, {
          method: 'PATCH',
          body: patch,
        });
        return { post: summarizePost(updated, true) };
      })
  );

  server.registerTool(
    'post_delete',
    {
      title: 'Delete blog post',
      description:
        'Permanently deletes a blog post. Requires confirm to equal the post slug or id unless dryRun=true. Deleting a published post revalidates the site.',
      inputSchema: z.object({
        postId: z.string().uuid(),
        confirm: z
          .string()
          .min(1)
          .optional()
          .describe('Must equal the post slug or id. Required unless dryRun=true.'),
        dryRun: z.boolean().default(false).describe('Report the post without deleting it.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      runTool(async () => {
        const posts = await client.request<AdminPostDTO[]>('/api/admin/posts');
        const post = posts.find((candidate) => candidate.id === args.postId);
        if (!post) {
          throw new Error(`Post ${args.postId} not found.`);
        }

        if (args.dryRun) {
          return {
            dryRun: true,
            post: summarizePost(post),
            note: 'Nothing was deleted. Re-run with dryRun=false and confirm=<slug|id> to delete permanently.',
          };
        }

        if (args.confirm !== post.slug && args.confirm !== post.id) {
          throw new Error(
            `Confirmation mismatch. Pass confirm="${post.slug}" or confirm="${post.id}" to delete this post, or dryRun=true for a preview.`
          );
        }
        const result = await client.request<{ ok: boolean }>(`/api/admin/posts/${post.id}`, {
          method: 'DELETE',
        });
        return { ...result, deleted: { id: post.id, slug: post.slug, title: post.title } };
      })
  );
}
