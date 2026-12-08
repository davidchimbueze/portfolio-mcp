import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import type { PortfolioClient } from './client.js';
import type { Config } from './config.js';

const JSON_MIME = 'application/json';

function jsonContents(uri: URL, data: unknown): ReadResourceResult {
  return {
    contents: [
      {
        uri: uri.href,
        mimeType: JSON_MIME,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function registerResources(
  server: McpServer,
  client: PortfolioClient,
  config: Config
): void {
  server.registerResource(
    'manifest',
    'portfolio://manifest',
    {
      title: 'Public site manifest',
      description:
        'The published public manifest (site, projects, posts, recent activity), read from the object storage URL in PORTFOLIO_MANIFEST_URL.',
      mimeType: JSON_MIME,
    },
    async (uri) => {
      if (!config.manifestUrl) {
        throw new Error(
          'PORTFOLIO_MANIFEST_URL is not configured. Set it to the public storage URL ending in public-media/public-projects.json.'
        );
      }
      const manifest = await client.fetchPublicJson(config.manifestUrl);
      return jsonContents(uri, manifest);
    }
  );

  server.registerResource(
    'settings',
    'portfolio://settings',
    {
      title: 'Site settings',
      description: 'Current owner profile, bio, availability, skills, contact links, and SEO fields.',
      mimeType: JSON_MIME,
    },
    async (uri) => jsonContents(uri, await client.request('/api/admin/settings'))
  );

  server.registerResource(
    'projects',
    'portfolio://projects',
    {
      title: 'Project list',
      description: 'All imported projects with publish state, visibility, and snapshot summaries.',
      mimeType: JSON_MIME,
    },
    async (uri) => jsonContents(uri, await client.request('/api/admin/projects'))
  );

  server.registerResource(
    'project',
    new ResourceTemplate('portfolio://projects/{id}', { list: undefined }),
    {
      title: 'Project detail',
      description: 'Full state for one project, including sections, metrics, media, and snapshots.',
      mimeType: JSON_MIME,
    },
    async (uri, variables) => {
      const id = String(variables.id);
      const detail = await client.request(`/api/admin/projects/${encodeURIComponent(id)}`);
      return jsonContents(uri, detail);
    }
  );

  server.registerResource(
    'posts',
    'portfolio://posts',
    {
      title: 'Blog posts',
      description: 'All draft and published blog posts with full content.',
      mimeType: JSON_MIME,
    },
    async (uri) => jsonContents(uri, await client.request('/api/admin/posts'))
  );

  server.registerResource(
    'snapshots',
    'portfolio://snapshots',
    {
      title: 'Backup snapshot ledger',
      description: 'Recent backup snapshots across all projects, newest first.',
      mimeType: JSON_MIME,
    },
    async (uri) => jsonContents(uri, await client.request('/api/admin/snapshots'))
  );
}
