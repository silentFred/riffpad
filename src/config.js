// Shared config: state dir, token, port. Used by the hub and the MCP bridge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const STATE_DIR = process.env.RIFFPAD_HOME || path.join(os.homedir(), '.riffpad');
export const FILES_DIR = path.join(STATE_DIR, 'files');
const CONFIG_FILE = path.join(STATE_DIR, 'config.json');

// Every setting, in one place. Each can live in config.json (`riffpad config <key> <value>`) or come
// from its environment variable, which wins. Paths to other programs are only needed when they are
// not on PATH.
export const SETTINGS = {
  port: { env: 'RIFFPAD_PORT', type: 'number', default: 7420, help: 'HTTP port of the hub' },
  host: { env: 'RIFFPAD_HOST', type: 'string', default: '0.0.0.0', help: 'Address to listen on (127.0.0.1 keeps it on this computer)' },
  https: { env: 'RIFFPAD_NO_HTTPS', type: 'boolean', default: true, invert: true, help: 'Serve HTTPS with a local certificate (needed for the iPad microphone)' },
  httpsPort: { env: 'RIFFPAD_HTTPS_PORT', type: 'number', default: 'port + 23', help: 'HTTPS port' },
  autoArchiveDays: { env: 'RIFFPAD_AUTO_ARCHIVE_DAYS', type: 'number', default: 7, help: 'Archive untouched items after this many days (0 = never)' },
  compressModels: { env: 'RIFFPAD_NO_COMPRESS', type: 'boolean', default: true, invert: true, help: 'Compress large GLB models before they go to the iPad' },
  bonjour: { env: 'RIFFPAD_NO_BONJOUR', type: 'boolean', default: true, invert: true, help: 'Announce the hub on the local network so the RiffPad iPad app finds it' },
  codexWake: { env: 'RIFFPAD_CODEX_WAKE', type: 'boolean', default: true, help: 'Wake an idle Codex chat when a Send is queued for it' },
  voice: { env: 'RIFFPAD_VOICE', type: 'string', default: 'auto', choices: ['auto', 'hub', 'browser', 'off'], help: 'Where voice notes are transcribed: auto (on the iPad; this computer steps in if the iPad cannot), browser, hub or off' },
  claudeConfigDir: { env: 'RIFFPAD_CLAUDE_CONFIG_DIR', type: 'string', default: null, help: 'Claude Code config folder for riff agents (to pick an account)' },
  claudeBin: { env: 'RIFFPAD_CLAUDE_BIN', type: 'string', default: 'claude', help: 'Claude Code CLI, for riff agents' },
  codexBin: { env: 'RIFFPAD_CODEX_BIN', type: 'string', default: 'codex', help: 'Codex CLI, for delivery into Codex chats' },
  desertAntKey: { env: 'RIFFPAD_DAL_API_KEY', type: 'string', default: null, help: 'Desert Ant API key (free, platform.desertant.com) for shapes and voice on the iPad' },
  desertantBin: { env: 'RIFFPAD_DESERTANT', type: 'string', default: 'desertant', help: 'Desert Ant CLI, for voice notes' },
  opensslBin: { env: 'RIFFPAD_OPENSSL', type: 'string', default: 'openssl', help: 'openssl, for the local HTTPS certificate' },
};
export const CONFIG_PATH = () => CONFIG_FILE;
export function parseSetting(key, raw) {
  const def = SETTINGS[key]; if (!def) throw new Error(`Unknown setting "${key}". Run "riffpad config" to see them all.`);
  if (def.type === 'number') { const n = Number(raw); if (!Number.isFinite(n) || n < 0) throw new Error(`${key} needs a number`); return n; }
  if (def.type === 'boolean') { if (/^(1|true|on|yes)$/i.test(raw)) return true; if (/^(0|false|off|no)$/i.test(raw)) return false; throw new Error(`${key} needs on or off`); }
  if (def.choices && !def.choices.includes(String(raw))) throw new Error(`${key} needs one of: ${def.choices.join(', ')}`);
  return String(raw);
}
export function writeSetting(key, value) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
  if (value === undefined) delete cfg[key]; else cfg[key] = value;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

export function loadConfig() {
  fs.mkdirSync(FILES_DIR, { recursive: true });
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
  let changed = false;
  if (!cfg.token) { cfg.token = crypto.randomBytes(18).toString('base64url'); changed = true; }
  if (!cfg.port) { cfg.port = 7420; changed = true; }
  if (changed) fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  // Settings saved in config.json reach the code that reads environment variables. A real
  // environment variable always wins.
  for (const [key, def] of Object.entries(SETTINGS)) {
    if (['port', 'host', 'httpsPort', 'autoArchiveDays', 'claudeConfigDir'].includes(key) || cfg[key] === undefined || process.env[def.env] !== undefined) continue;
    if (def.type !== 'boolean') process.env[def.env] = String(cfg[key]);
    else if (def.invert) { if (cfg[key] === false) process.env[def.env] = '1'; }
    else process.env[def.env] = cfg[key] ? '1' : '0';
  }
  if (process.env.RIFFPAD_PORT) cfg.port = Number(process.env.RIFFPAD_PORT);
  cfg.host = process.env.RIFFPAD_HOST || cfg.host || '0.0.0.0';
  return cfg;
}

// Addresses the iPad can use to reach this machine (LAN, Tailscale, etc).
export function reachableAddresses(port) {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (/^(docker|br-|veth|virbr|lo)/.test(name)) continue;
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ iface: name, url: `http://${a.address}:${port}` });
    }
  }
  return out;
}
