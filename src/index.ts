#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PortfolioClient } from './client.js';
import { loadConfig } from './config.js';
import { logger, setLogLevel } from './logger.js';
import { SERVER_VERSION, createServer } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);

  const client = new PortfolioClient(config);
  const server = createServer(client, config);
  const transport = new StdioServerTransport();

  await server.connect(transport);
  logger.info(
    `portfolio-mcp ${SERVER_VERSION} connected over stdio (API: ${config.apiUrl})`
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // stdout belongs to the MCP protocol; failures must go to stderr.
  process.stderr.write(`[portfolio-mcp] ERROR ${message}\n`);
  process.exit(1);
});
