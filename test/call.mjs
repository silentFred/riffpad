// Compatibility helper; the packaged command is riffpad call <tool> '<json>'.
import { callTool } from '../src/call.js';
await callTool(...process.argv.slice(2));
