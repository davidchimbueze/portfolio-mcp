import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { PortfolioClient } from './client.js';
import type { Config } from './config.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import { registerTools } from './tools/index.js';

export const SERVER_NAME = 'portfolio-mcp';
export const SERVER_VERSION = '0.1.0';

/** Builds a fully registered MCP server without connecting a transport. */
export function createServer(client: PortfolioClient, config: Config): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerTools(server, client, config);
  registerResources(server, client, config);
  registerPrompts(server);
  return server;
}
