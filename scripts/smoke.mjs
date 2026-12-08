import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiUrl = process.env.SMOKE_API_URL ?? 'http://127.0.0.1:4000';
const apiToken = process.env.SMOKE_API_TOKEN ?? 'smoke-token';
const callApi = process.env.SMOKE_CALL_API === '1';

const env = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => typeof value === 'string')
);
env.PORTFOLIO_API_URL = apiUrl;
env.PORTFOLIO_API_TOKEN = apiToken;
env.PORTFOLIO_LOG_LEVEL = 'silent';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, 'dist', 'index.js')],
  env,
  stderr: 'inherit',
});

const client = new Client({ name: 'portfolio-mcp-smoke', version: '0.0.0' });

try {
  await client.connect(transport);

  const tools = await client.listTools();
  const resources = await client.listResources();
  const templates = await client.listResourceTemplates();
  const prompts = await client.listPrompts();

  console.log(
    `registered: tools=${tools.tools.length} resources=${resources.resources.length} templates=${templates.resourceTemplates.length} prompts=${prompts.prompts.length}`
  );

  if (callApi) {
    const readOnlyCalls = [
      ['portfolio_health_check', {}],
      ['settings_get', {}],
      ['project_list', {}],
      ['post_list', {}],
      ['snapshot_list', {}],
      ['media_list', {}],
    ];

    for (const [name, args] of readOnlyCalls) {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content?.find((item) => item.type === 'text')?.text ?? '';

      if (result.isError) {
        console.error(`FAIL ${name}: ${text}`);
        process.exitCode = 1;
        continue;
      }

      let summary = 'ok';
      try {
        const data = JSON.parse(text);
        if (typeof data.count === 'number') summary = `count=${data.count}`;
        else if (typeof data.ownerName === 'string') summary = `owner=${data.ownerName}`;
        else if (typeof data.api === 'string') summary = `api=${data.api} auth=${data.auth}`;
      } catch {
        summary = text.slice(0, 120);
      }
      console.log(`OK ${name}: ${summary}`);
    }
  }
} finally {
  await client.close();
}
