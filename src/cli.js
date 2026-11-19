// The human-facing commands: setup, start, stop, restart, url, doctor, config.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, reachableAddresses, STATE_DIR, SETTINGS, CONFIG_PATH, parseSetting, writeSetting } from './config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'riffpad.js');
const tty = process.stdout.isTTY, paint = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => paint(1, s), dim = (s) => paint(2, s), green = (s) => paint(32, s), yellow = (s) => paint(33, s), red = (s) => paint(31, s);

export function which(name) {
  if (!name) return null;
  if (name.includes(path.sep)) return fs.existsSync(name) ? name : null;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']) { const p = path.join(dir, name + ext); try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {} }
  }
  return null;
}
// How to launch riffpad from another program: the short name when it is on PATH, the full path otherwise.
export function launchCommand() {
  const onPath = which('riffpad');
  try { if (onPath && fs.realpathSync(onPath) === fs.realpathSync(BIN)) return { command: 'riffpad', args: [] }; } catch {}
  return { command: 'node', args: [BIN] };
}

async function status(cfg) {
  try { const r = await fetch(`http://127.0.0.1:${cfg.port}/api/status`, { headers: { 'x-riffpad-token': cfg.token }, signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; }
}
export async function start({ quiet = false } = {}) {
  const cfg = loadConfig(); let s = await status(cfg);
  if (!s) {
    const log = fs.openSync(path.join(STATE_DIR, 'hub.log'), 'a');
    spawn(process.execPath, [BIN, 'serve'], { detached: true, stdio: ['ignore', log, log], env: process.env }).unref();
    for (let i = 0; i < 40 && !s; i++) { await new Promise((r) => setTimeout(r, 150)); s = await status(cfg); }
    if (!s) throw new Error(`The hub did not start. Look at ${path.join(STATE_DIR, 'hub.log')}`);
    if (!quiet) console.log(green('✓') + ` riffpad is running on port ${cfg.port}`);
  } else if (!quiet) console.log(green('✓') + ` riffpad is already running on port ${cfg.port}`);
  return { cfg, status: s };
}
export async function stop() {
  const cfg = loadConfig();
  try { await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: 'POST', headers: { 'x-riffpad-token': cfg.token } }); } catch { console.log('not running'); return false; }
  // Wait until the port is free, so a start (or a test) right after this never meets the old hub.
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${cfg.port}/api/status`, { signal: AbortSignal.timeout(300) }); } catch { break; } await new Promise((r) => setTimeout(r, 100)); }
  console.log('stopped'); return true;
}
export async function restart() { await stop(); await start(); }

export async function url() {
  const cfg = loadConfig(), s = await status(cfg), QR = (await import('qrcode')).default;
  const links = reachableAddresses(cfg.port).map((a) => ({ ...a, url: `${a.url}/?t=${cfg.token}` }));
  if (!links.length) { console.log('No network address found. Connect this computer to Wi-Fi or Tailscale first.'); return; }
  if (!s) console.log(yellow('!') + ' The hub is not running yet. Start it with: riffpad start\n');
  console.log(bold('Open this on the iPad') + dim(' (same Wi-Fi, or Tailscale):'));
  for (const u of links) console.log(`  ${u.iface.padEnd(12)} ${u.url}`);
  console.log(await QR.toString(links[0].url, { type: 'terminal', small: true }));
  console.log(dim('The link holds your access token. Treat it like a password.'));
  const app = s?.links?.find((l) => l.app)?.app;
  console.log(dim(app ? 'Using the riffpad iPad app? Run `riffpad pair` for a code, or open this link on the iPad:' : 'Using the riffpad iPad app? Run `riffpad pair` for a code.'));
  if (app) console.log(dim(`  ${app}`));
}

// A one-time code for the riffpad iPad app: it finds this computer by itself, the user types the code.
export async function pair() {
  const { cfg } = await start({ quiet: true });
  const r = await fetch(`http://127.0.0.1:${cfg.port}/api/pair/start`, { method: 'POST', headers: { 'x-riffpad-token': cfg.token } });
  if (!r.ok) throw new Error(`the hub refused (${r.status}). Is this an old hub? Run: riffpad restart`);
  const { code, ttlSec, name } = await r.json();
  console.log(bold('\nPair the riffpad iPad app\n'));
  console.log(`  1. Open riffpad on the iPad and pick ${bold(name)}.`);
  console.log(`  2. Enter this code:   ${bold(code.slice(0, 3) + ' ' + code.slice(3))}\n`);
  console.log(dim(`The code works once and expires in ${Math.round(ttlSec / 60)} minutes. The iPad must be on the same network.`));
}

export async function doctor() {
  const cfg = loadConfig(), s = await status(cfg), rows = [];
  const add = (state, what, note) => rows.push({ state, what, note });
  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 20 ? 'ok' : 'bad', `Node.js ${process.versions.node}`, major >= 20 ? '' : 'riffpad needs Node.js 20 or newer');
  add(s ? 'ok' : 'warn', s ? `Hub running on port ${cfg.port}` : 'Hub not running', s ? '' : 'riffpad start');
  if (s) add(s.clients ? 'ok' : 'warn', s.clients ? `${s.clients} iPad connected` : 'No iPad connected', s.clients ? '' : 'riffpad url   then open the link on the iPad');
  const https = !process.env.RIFFPAD_NO_HTTPS, openssl = which(process.env.RIFFPAD_OPENSSL || 'openssl');
  add(!https ? 'warn' : openssl ? 'ok' : 'warn', !https ? 'HTTPS is off' : openssl ? 'HTTPS ready (openssl found)' : 'openssl not found', https && openssl ? '' : 'The iPad microphone needs HTTPS. Without it, everything but voice notes works.');
  const shapes = fs.existsSync(path.join(ROOT, 'dist', 'shapes'));
  add(shapes ? 'ok' : 'warn', shapes ? 'Shape snapping bundle built' : 'Shape snapping bundle missing', shapes ? '' : 'npm run build:shapes   (optional: hold the Pencil still to snap a stroke)');
  const voz = which(process.env.RIFFPAD_DESERTANT || 'desertant'), voice = process.env.RIFFPAD_VOICE || 'auto';
  const inBrowser = fs.existsSync(path.join(ROOT, 'node_modules', '@desert-ant-labs', 'voz')) && fs.existsSync(path.join(ROOT, 'node_modules', 'onnxruntime-web'));
  if (voice === 'off') add('info', 'Voice notes are turned off', 'riffpad config voice auto');
  else if (inBrowser && voice !== 'hub') add('ok', 'Voice notes ready: transcribed on the iPad', voice === 'auto' && voz ? 'This computer steps in if the iPad cannot (desertant found).' : voice === 'auto' ? 'The iPad downloads a 350 MB voice model the first time. Optional: install the Desert Ant CLI (https://desertant.com) as a backup for iPads that cannot run it.' : '');
  else if (voz) add('ok', 'Voice notes ready: transcribed on this computer (desertant found)', '');
  else add('info', 'Voice notes off', 'Run npm install to get the in-browser voice model, or install the Desert Ant CLI (https://desertant.com).');
  const claude = which(process.env.RIFFPAD_CLAUDE_BIN || 'claude'), codex = which(process.env.RIFFPAD_CODEX_BIN || 'codex');
  add(claude ? 'ok' : 'info', claude ? 'Claude Code found' : 'Claude Code not found', claude ? '' : 'Optional. Needed only for riff agents.');
  add(codex ? 'ok' : 'info', codex ? 'Codex found' : 'Codex not found', codex ? '' : 'Optional. Needed only to deliver Sends into Codex chats.');
  const mark = { ok: green('✓'), warn: yellow('!'), bad: red('✗'), info: dim('·') };
  for (const r of rows) console.log(`${mark[r.state]} ${r.what}${r.note ? dim('\n    ' + r.note) : ''}`);
  console.log(dim(`\nSettings and board data: ${STATE_DIR}`));
  return !rows.some((r) => r.state === 'bad');
}

export function config(args) {
  const [key, ...rest] = args; loadConfig();
  let saved = {}; try { saved = JSON.parse(fs.readFileSync(CONFIG_PATH(), 'utf8')); } catch {}
  const show = (k) => { const d = SETTINGS[k], env = process.env[d.env]; const v = saved[k] !== undefined ? JSON.stringify(saved[k]) : dim(`${d.default ?? 'not set'} (default)`); return `  ${bold(k.padEnd(16))} ${v}${env !== undefined ? yellow(`   overridden by ${d.env}=${env}`) : ''}\n  ${' '.repeat(16)} ${dim(d.help)}`; };
  if (!key) { console.log(Object.keys(SETTINGS).map(show).join('\n')); console.log(dim(`\nChange one:  riffpad config <name> <value>      Back to default:  riffpad config <name> --unset\nFile: ${CONFIG_PATH()}`)); return; }
  if (!SETTINGS[key]) throw new Error(`Unknown setting "${key}". Run "riffpad config" to see them all.`);
  if (!rest.length) { console.log(show(key)); return; }
  writeSetting(key, rest[0] === '--unset' ? undefined : parseSetting(key, rest.join(' ')));
  console.log(green('✓') + ` ${key} ${rest[0] === '--unset' ? 'is back to its default' : 'saved'}. Run "riffpad restart" to apply it.`);
}

export async function setup() {
  console.log(bold('\nriffpad setup\n'));
  await start();
  const { command, args } = launchCommand(), line = [command, ...args].join(' ');
  console.log('\n' + bold('1. Connect your agent') + dim('  (once per agent)'));
  console.log(`   Claude Code   claude mcp add riffpad -s user -- ${line}`);
  console.log(`   Codex         add to ~/.codex/config.toml:\n                 [mcp_servers.riffpad]\n                 command = ${JSON.stringify(command)}\n                 args = ${JSON.stringify(args)}`);
  console.log(`   Others        command ${JSON.stringify(command)}, args ${JSON.stringify(args)}`);
  console.log('\n' + bold('2. Open riffpad on the iPad'));
  await url();
  console.log(dim('   With the riffpad iPad app, run `riffpad pair` and type the code instead.\n'));
  console.log(bold('3. Try it'));
  console.log('   Ask your agent: "Show me a blank canvas on riffpad and wait for my sketch."\n');
  console.log(bold('Optional extras'));
  await doctor();
  console.log(dim('\nVoice notes need a one-time certificate step on the iPad: see "Voice notes" in the README.'));
}

export const HELP = `riffpad: a shared Apple Pencil whiteboard between you and your AI agent

  riffpad setup      start riffpad and show how to connect your agent and your iPad
  riffpad url        show the iPad link and QR code again
  riffpad pair       show a code to pair the riffpad iPad app
  riffpad doctor     check what works on this computer
  riffpad config     show or change settings
  riffpad start | stop | restart
  riffpad serve      run the hub in this terminal (logs on screen)
  riffpad            the MCP server itself: this is what your agent launches

Docs: README.md, docs/CONFIGURATION.md, docs/AGENT-GUIDE.md`;
