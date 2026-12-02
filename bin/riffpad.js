#!/usr/bin/env node
// riffpad            -> MCP server over stdio (what agents launch)
// riffpad serve      -> run the hub in the foreground
// riffpad setup | url | pair | skill | doctor | config | start | stop | restart   (see `riffpad help`)

const cmd = process.argv[2] || 'mcp';

if (cmd === 'serve') {
  const { startHub } = await import('../src/hub.js');
  startHub();
} else if (cmd === 'call') {
  const { callTool } = await import('../src/call.js');
  await callTool(...process.argv.slice(3));
} else if (['setup', 'start', 'stop', 'restart', 'url', 'pair', 'skill', 'doctor', 'config', 'help', '--help', '-h', 'version', '--version', '-v'].includes(cmd)) {
  const cli = await import('../src/cli.js');
  try {
    if (cmd === 'setup') await cli.setup();
    else if (cmd === 'start') await cli.start();
    else if (cmd === 'stop') await cli.stop();
    else if (cmd === 'restart') await cli.restart();
    else if (cmd === 'url') await cli.url();
    else if (cmd === 'pair') await cli.pair();
    else if (cmd === 'skill') cli.skill(process.argv.slice(3));
    else if (cmd === 'doctor') process.exitCode = (await cli.doctor()) ? 0 : 1;
    else if (cmd === 'config') cli.config(process.argv.slice(3));
    else if (cmd.includes('v') && cmd !== 'help' && cmd !== '--help') console.log((await import('node:module')).createRequire(import.meta.url)('../package.json').version);
    else console.log(cli.HELP);
  } catch (e) { console.error('riffpad: ' + e.message); process.exit(1); }
} else if (cmd === 'mcp') {
  const { startMcp } = await import('../src/mcp.js');
  await startMcp();
} else {
  console.error(`riffpad: unknown command "${cmd}"\n`); console.error((await import('../src/cli.js')).HELP);
  process.exit(1);
}
