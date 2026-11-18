// Smoke test: drive the MCP server over stdio like an agent would.
// usage: node test/smoke.mjs <image> <model>   (set RIFFPAD_HOME / RIFFPAD_PORT to isolate)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/riffpad.js');
const [img, model] = process.argv.slice(2);
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: process.env }));
const show = (r) => r.content.map((c) => c.type === 'text' ? c.text : `[${c.type} ${c.mimeType} ${c.data.length}b64]`).join('\n');
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
console.log(show(await client.callTool({ name: 'riffpad_connect', arguments: {} })));
if (img) console.log(show(await client.callTool({ name: 'riffpad_show_image', arguments: { path: img, title: 'Concept A', message: 'Circle what you like, cross out what you do not.', marks: [{ type: 'arrow', from: [0.15, 0.8], to: [0.42, 0.55], label: 'this glow?' }, { type: 'circle', center: [0.5, 0.5], radius: 0.14 }] } })));
if (model) console.log(show(await client.callTool({ name: 'riffpad_show_model', arguments: { path: model, title: 'Model', message: 'Draw on the parts to change.', marks: [{ type: 'pin', position: [0, 0, 0], label: 'origin' }] } })));
console.log(show(await client.callTool({ name: 'riffpad_list_items', arguments: {} })));
if (process.env.WAIT) console.log(show(await client.callTool({ name: 'riffpad_wait_for_feedback', arguments: { timeout_seconds: Number(process.env.WAIT) } }, undefined, { timeout: 3_700_000 })));
await client.close();
