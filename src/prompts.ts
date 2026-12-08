import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

function userPrompt(text: string): GetPromptResult {
  return {
    messages: [
      {
        role: 'user',
        content: { type: 'text', text },
      },
    ],
  };
}

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'publish_repo_case_study',
    {
      title: 'Publish a repository as a case study',
      description:
        'Guides an agent through importing a GitHub repository, improving its case-study content, and publishing it.',
      argsSchema: {
        repoFullName: z.string().optional().describe('Repository in owner/repo format.'),
        repoId: z.string().optional().describe('GitHub repository id, if known.'),
      },
    },
    async (args) => {
      const target = args.repoFullName
        ? `repository "${args.repoFullName}"`
        : args.repoId
          ? `GitHub repository id ${args.repoId}`
          : 'a repository of my choice';
      return userPrompt(
        [
          `Turn ${target} into a polished portfolio case study.`,
          '',
          'Steps:',
          '1. Call github_list_repos (and github_list_branches if needed) to confirm the repository and its default branch.',
          '2. Check project_list to avoid importing a repository that is already connected.',
          '3. Call project_import with the repository id or full name.',
          '4. Call project_get to inspect the imported draft, including README-derived content, tech stack, and locked fields.',
          '5. Draft problem, approach, architecture, and outcome sections plus 2-4 impact metrics. Keep claims grounded in the repository.',
          '6. Show me the proposed sections, metrics, summary, and tech stack and wait for my approval.',
          '7. After approval, call project_update with the new content, then project_update with visibility="public", then project_publish.',
          '8. Finish by confirming the live URL and the published snapshot state.',
        ].join('\n')
      );
    }
  );

  server.registerPrompt(
    'draft_technical_post',
    {
      title: 'Draft a technical blog post',
      description:
        'Generates a structured Markdown post on a topic and saves it as a draft.',
      argsSchema: {
        topic: z.string().min(1).describe('What the post should be about.'),
        repoFullName: z
          .string()
          .optional()
          .describe('Optional repository to ground the post in real code.'),
      },
    },
    async (args) =>
      userPrompt(
        [
          `Write a technical blog post about: ${args.topic}.`,
          args.repoFullName
            ? `Ground it in the repository "${args.repoFullName}". Use github_list_repos and project_get if it is already imported, or inspect the repo via the available GitHub tools.`
            : '',
          '',
          'Requirements:',
          '- Produce a clear title, a one-paragraph summary, 3-6 tags, and 800-1500 words of Markdown.',
          '- Use concrete examples and avoid marketing filler.',
          '- Save it with post_create and published=false so I can review it first.',
          '- Return the post id and slug when done.',
        ]
          .filter(Boolean)
          .join('\n')
      )
  );

  server.registerPrompt(
    'portfolio_audit',
    {
      title: 'Audit the portfolio',
      description:
        'Checks projects, posts, media, and backups for completeness and produces a prioritized action list.',
    },
    async () =>
      userPrompt(
        [
          'Audit my portfolio for completeness and health.',
          '',
          'Gather data with:',
          '- portfolio_health_check',
          '- project_list and project_get for any project missing a cover, summary, sections, or metrics',
          '- media_list to find projects without a cover asset',
          '- snapshot_list to find stale or failed backups',
          '- post_list to find thin or stale drafts',
          '- settings_get to check bio, skills, contact links, and SEO fields',
          '',
          'For each issue, report: the affected project/post, why it matters, and the exact tool call that would fix it.',
          'Group the output into Critical, Recommended, and Nice-to-have. Do not change anything without asking me first.',
        ].join('\n')
      )
  );
}
