// The human commands on a scratch board (never the live one): help, the /riffpad skill, config (set, show, unset,
// validation, environment override), saved settings reaching the hub, start/doctor/stop.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-cli-'));
const claude = path.join(home, 'claude');   // a scratch Claude Code folder, so the real one is never touched
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RIFFPAD_')));
const run = (args, env = {}) => { const r = spawnSync(process.execPath, ['bin/riffpad.js', ...args], { cwd: root, encoding: 'utf8', env: { ...clean, RIFFPAD_HOME: home, CLAUDE_CONFIG_DIR: claude, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; };
const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
try {
  assert.match(run(['help']).out, /riffpad setup/); assert.match(run(['--version']).out, /^\d+\.\d+\.\d+/);
  const unknown = run(['nonsense']); assert.equal(unknown.code, 1); assert.match(unknown.out, /unknown command/);

  // The /riffpad command for Claude Code: install, leave an edited copy alone, update RiffPad's own copy, remove.
  const skillFile = path.join(claude, 'skills', 'riffpad', 'SKILL.md'), shipped = fs.readFileSync(path.join(root, 'skills', 'riffpad', 'SKILL.md'), 'utf8');
  assert.match(shipped, /^---\nname: riffpad\ndescription: .+\n/); assert.match(shipped, /\$ARGUMENTS/);
  assert.match(run(['skill', '--remove']).out, /not installed/);
  assert.match(run(['skill']).out, /\/riffpad installed/); assert.equal(fs.readFileSync(skillFile, 'utf8'), shipped);
  assert.match(run(['skill']).out, /up to date/);
  fs.writeFileSync(skillFile, shipped + '\nMy own note.\n');
  const kept = run(['skill']); assert.match(kept.out, /left alone/); assert.match(fs.readFileSync(skillFile, 'utf8'), /My own note/);
  assert.match(run(['skill', '--remove']).out, /left alone/); assert(fs.existsSync(skillFile));
  assert.match(run(['skill', '--force']).out, /updated/); assert.equal(fs.readFileSync(skillFile, 'utf8'), shipped);
  // A copy RiffPad wrote itself, from an older version, is updated without --force.
  const older = shipped.replace('# RiffPad session', '# RiffPad session (older)');
  fs.writeFileSync(skillFile, older);
  fs.writeFileSync(path.join(home, 'claude-skill.json'), JSON.stringify({ path: skillFile, sha256: (await import('node:crypto')).createHash('sha256').update(older).digest('hex') }));
  assert.match(run(['skill']).out, /updated/); assert.equal(fs.readFileSync(skillFile, 'utf8'), shipped);
  assert.equal(run(['skill', '--nope']).code, 1);
  assert.match(run(['skill', '--remove']).out, /removed/); assert(!fs.existsSync(skillFile));

  // config: set, show, validation, unset, environment override.
  assert.match(run(['config', 'port', String(port)]).out, /saved/); assert.equal(saved().port, port);
  assert.match(run(['config', 'https', 'off']).out, /saved/); assert.equal(saved().https, false);
  assert.match(run(['config', 'codexWake', 'off']).out, /saved/);
  const bad = run(['config', 'port', 'abc']); assert.equal(bad.code, 1); assert.match(bad.out, /needs a number/);
  assert.equal(run(['config', 'nope', '1']).code, 1);
  assert.match(run(['config']).out, /autoArchiveDays/);
  assert.match(run(['config', 'port'], { RIFFPAD_PORT: '9999' }).out, /overridden by RIFFPAD_PORT=9999/);
  run(['config', 'codexWake', '--unset']); assert.equal('codexWake' in saved(), false);
  assert(saved().token, 'the token survives config edits');

  // Saved settings reach the hub: it starts on the saved port, without HTTPS.
  assert.match(run(['start']).out, new RegExp(`running on port ${port}`));
  const status = await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { 'x-riffpad-token': saved().token } })).json();
  assert.equal(status.ok, true); assert(status.links.every((l) => !l.https), 'https: off in config.json turns HTTPS off');
  const doc = run(['doctor']); assert.equal(doc.code, 0); assert.match(doc.out, /Hub running on port/); assert.match(doc.out, /HTTPS is off/);
  assert.doesNotMatch(doc.out, /\/riffpad command installed/); run(['skill']); assert.match(run(['doctor']).out, /\/riffpad command installed for Claude Code/);
  assert.match(run(['url']).out, /Open this on the iPad|No network address/);
  assert.match(run(['stop']).out, /stopped/);
  console.log('PASS cli: help, version, the /riffpad skill (install, edited copy kept, update, remove), config set/show/unset/validation/env override, saved settings reach the hub, start, doctor, url, stop');
} finally {
  run(['stop']); fs.rmSync(home, { recursive: true, force: true });
}
