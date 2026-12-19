import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { PortfolioClient } from '../client.js';
import type { Config } from '../config.js';
import { createToolRegistrar, Guardrails, type ToolRegistrar } from '../guardrails.js';
import { registerGitHubTools } from './github.js';
import { registerMediaTools } from './media.js';
import { registerPostTools } from './posts.js';
import { registerProjectTools } from './projects.js';
import { registerSectionTools } from './sections.js';
import { registerSettingsTools } from './settings.js';
import { registerSnapshotTools } from './snapshots.js';
import { registerSystemTools } from './system.js';

export function registerTools(
  server: McpServer,
  client: PortfolioClient,
  config: Config
): void {
  const guardrails = new Guardrails(config);
  const registrar: ToolRegistrar = createToolRegistrar(server, guardrails);

  registerSystemTools(registrar, client, config, guardrails);
  registerGitHubTools(registrar, client);
  registerProjectTools(registrar, client, config, guardrails);
  registerSectionTools(registrar, client);
  registerMediaTools(registrar, client, config);
  registerPostTools(registrar, client);
  registerSnapshotTools(registrar, client, config);
  registerSettingsTools(registrar, client);
}
