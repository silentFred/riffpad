// One-shot MCP client, also available when installed from npm.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
export async function callTool(tool, args = '{}') {
  if (!tool) throw Error('Usage: riffpad call <tool> <json-arguments>');
  const client = new Client({ name:'riffpad-cli', version:'0.1.0' });
  try {
    await client.connect(new StdioClientTransport({ command:process.execPath, args:[fileURLToPath(new URL('../bin/riffpad.js',import.meta.url))], env:process.env }));
    const result = await client.callTool({ name:tool, arguments:JSON.parse(args) }, undefined, { timeout:3_700_000 });
    for (const c of result.content) console.log(c.type === 'text' ? c.text : `[${c.type} ${c.mimeType}]`);
    if (result.isError) process.exitCode = 1;
  } finally { await client.close(); }
}
