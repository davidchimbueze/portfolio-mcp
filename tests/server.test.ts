import { afterEach, describe, expect, it } from 'vitest';
import { connectWith, makeFakeClient } from './helpers.js';

const EXPECTED_TOOLS = [
  // system
  'portfolio_health_check',
  'portfolio_revalidate',
  // github
  'github_list_repos',
  'github_list_branches',
  'project_import',
  'project_bulk_import',
  // projects
  'project_list',
  'project_get',
  'project_create',
  'project_update',
  'project_refresh_from_github',
  'project_publish',
  'project_unpublish',
  'project_delete',
  // sections and metrics
  'project_section_create',
  'project_section_update',
  'project_section_delete',
  'project_metric_create',
  'project_metric_update',
  'project_metric_delete',
  // media
  'media_list',
  'project_media_upload_file',
  'project_media_list_github',
  'project_media_import_github',
  'project_media_update',
  'project_media_reorder',
  'project_media_delete',
  'site_media_upload_file',
  'site_media_delete',
  // posts
  'post_list',
  'post_create',
  'post_update',
  'post_delete',
  // snapshots and sync queue
  'snapshot_list',
  'project_sync_now',
  'snapshot_get_download_url',
  'snapshot_restore',
  'snapshot_delete',
  'snapshot_prune',
  'sync_queue_list',
  'sync_queue_cancel',
  'offsite_backup_status',
  'offsite_backup_schedule_update',
  'offsite_backup_run',
  // settings
  'settings_get',
  'settings_update',
  'settings_layout_update',
];

const DESTRUCTIVE_TOOLS = [
  'project_unpublish',
  'project_delete',
  'project_section_delete',
  'project_metric_delete',
  'project_media_delete',
  'site_media_delete',
  'post_delete',
  'snapshot_delete',
  'snapshot_prune',
];

const READ_ONLY_TOOLS = [
  'portfolio_health_check',
  'github_list_repos',
  'github_list_branches',
  'project_list',
  'project_get',
  'media_list',
  'project_media_list_github',
  'post_list',
  'snapshot_list',
  'snapshot_get_download_url',
  'sync_queue_list',
  'offsite_backup_status',
  'settings_get',
];

describe('MCP registration', () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('registers all 47 tools', async () => {
    const { client } = makeFakeClient(() => {
      throw new Error('No API calls expected during registration');
    });
    const session = await connectWith(client);
    close = session.close;

    const { tools } = await session.mcp.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
    expect(tools).toHaveLength(47);
  });

  it('marks destructive tools and read-only tools correctly', async () => {
    const { client } = makeFakeClient(() => {
      throw new Error('No API calls expected during registration');
    });
    const session = await connectWith(client);
    close = session.close;

    const { tools } = await session.mcp.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    for (const name of DESTRUCTIVE_TOOLS) {
      expect(byName.get(name)?.annotations?.destructiveHint, name).toBe(true);
      expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(false);
    }

    for (const name of READ_ONLY_TOOLS) {
      expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(true);
      expect(byName.get(name)?.annotations?.destructiveHint, name).toBe(false);
    }
  });

  it('exposes the six portfolio resources', async () => {
    const { client } = makeFakeClient(() => {
      throw new Error('No API calls expected during registration');
    });
    const session = await connectWith(client);
    close = session.close;

    const { resources } = await session.mcp.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual(
      [
        'portfolio://manifest',
        'portfolio://settings',
        'portfolio://projects',
        'portfolio://posts',
        'portfolio://snapshots',
      ].sort()
    );

    const { resourceTemplates } = await session.mcp.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate)).toContain(
      'portfolio://projects/{id}'
    );
  });

  it('exposes the three workflow prompts', async () => {
    const { client } = makeFakeClient(() => {
      throw new Error('No API calls expected during registration');
    });
    const session = await connectWith(client);
    close = session.close;

    const { prompts } = await session.mcp.listPrompts();
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual(
      ['draft_technical_post', 'portfolio_audit', 'publish_repo_case_study'].sort()
    );
  });
});
