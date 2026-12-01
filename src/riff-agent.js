// Dedicated riff agents: one small Claude Code session per board item, owned by the hub.
//
// Why: a round through the user's main chat is slow because that chat carries a huge
// context and other work. A riff agent has a short brief, only the RiffPad tools plus
// the project folder, and it is already running when the user taps Send:
//   Send -> the hub writes one line to the agent's stdin -> it reads the Send and works.
// Its text streams to the iPad's Agent panel as it is produced.
//
// Runtime: `claude -p --input-format stream-json --output-format stream-json`, one
// long-lived process per item, resumed with --resume after a hub restart or idle stop.
// The Claude account is the hub machine's: set `claudeConfigDir` in ~/.riffpad/config.json
// (or RIFFPAD_CLAUDE_CONFIG_DIR) to use a specific Claude config directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'riffpad.js');
const IDLE_STOP_MS = 30 * 60 * 1000;
export const RIFF_MODES = ['auto', 'acceptEdits', 'plan'];
export const RIFF_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const systemPrompt = (item, brief) => `You are the riff agent for ONE item on the user's RiffPad board: "${item.title || item.id}" (item ${item.id}).
The user is on their iPad with an Apple Pencil, waiting. Each message tells you they tapped Send. Be fast.

Every round:
1. Call riffpad_read_feedback with the feedback_id you were given. Look at the annotated image, the note, the marks and (for 3D) the camera.
2. Say in ONE short sentence what you will change. That sentence shows on the iPad at once.
3. Make the smallest change that does it, then put the result on the board: riffpad_update_model for changed parts of a GLB, otherwise riffpad_show_image / riffpad_show_model with a versioned title ("…, v2").
4. End with one short sentence: what changed, and anything you could not do.

Rules: RiffPad is a black box. Do not read its source, test it or check that it rendered; tool results are the confirmation. Do not call riffpad_wait_for_feedback or riffpad_get_feedback: Sends are delivered to you. Do not start unrelated work or long investigations. If the request is unclear, ask one short question as your final sentence instead of guessing. Your text is shown to the user as plain text: no markdown tables or code blocks unless needed.

Brief from the user's main agent:
${brief}`;

export function createRiffAgents({ state, save, publish, activity, home, port, claudeConfigDir, env = process.env, clock = Date.now }) {
  const procs = new Map(); // itemId -> runtime
  const now = () => new Date(clock()).toISOString();
  const bindingOf = (item) => item?.riffAgent || null;
  // Every version of the item shares the agent, so they share its status.
  const setStatus = (item, status, extra = {}) => {
    if (!item.riffAgent) return;
    for (const it of state.items) if (it.riffAgent?.sessionId === item.riffAgent.sessionId) Object.assign(it.riffAgent, { status, updatedAt: now(), ...extra });
    save(); publish();
  };

  function mcpConfig(item) {
    // Pin the agent's RiffPad tools to THIS hub, and tell the bridge which item it serves
    // so new versions it shows stay with the same riff agent.
    return JSON.stringify({ mcpServers: { riffpad: { command: process.execPath, args: [BIN],
      env: { RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_RIFF_SESSION: item.riffAgent.sessionId } } } });
  }

  function ensure(item) {
    const b = item.riffAgent; if (!b) throw Error('No riff agent on this item');
    let rt = procs.get(b.sessionId);
    if (rt && !rt.dead) return rt;
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', b.model, '--permission-mode', b.permissionMode, '--strict-mcp-config', '--mcp-config', mcpConfig(item),
      '--allowedTools', 'mcp__riffpad', '--append-system-prompt', systemPrompt(item, b.brief),
      ...(b.effort ? ['--effort', b.effort] : []), ...(b.started ? ['--resume', b.sessionId] : ['--session-id', b.sessionId])];
    const child = spawn(env.RIFFPAD_CLAUDE_BIN || 'claude', args, { cwd: b.cwd, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, ...(claudeConfigDir ? { CLAUDE_CONFIG_DIR: claudeConfigDir } : {}) } });
    rt = { child, dead: false, turn: 0, text: '', tool: '', lastPost: 0, timer: null, idle: null, err: '', sessionId: b.sessionId };
    procs.set(b.sessionId, rt);
    child.stderr.on('data', (d) => { rt.err = (rt.err + d).slice(-2000); });
    child.on('error', (e) => { rt.dead = true; fail(rt, e.code === 'ENOENT' ? 'Claude Code CLI is not installed on the hub machine.' : e.message); });
    child.on('exit', (code) => {
      rt.dead = true; clearTimeout(rt.idle);
      if (rt.stopping) return;
      if (rt.working) fail(rt, `The riff agent stopped unexpectedly (exit ${code}). ${rt.err.trim().split('\n').pop() || ''}`.trim());
    });
    readline.createInterface({ input: child.stdout }).on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; } onEvent(rt, m); });
    return rt;
  }

  // The current item for a session: the newest item bound to it (versions inherit the binding).
  // Progress for a turn stays on the item the Send came from, even after a new version appears.
  const itemOf = (rt) => state.items.find((i) => i.id === rt.itemId && i.riffAgent) || state.items.find((i) => i.riffAgent?.sessionId === rt.sessionId);

  function post(rt, status, force) {
    const item = itemOf(rt); if (!item) return;
    const body = [rt.text.trim(), rt.tool && status === 'working' ? `⏵ ${rt.tool}` : ''].filter(Boolean).join('\n\n') || 'Working…';
    const send = () => { rt.lastPost = clock(); rt.timer = null; activity({ agent: 'Riff agent', status, itemId: item.id, updateId: rt.updateId, message: body.slice(-6000) }); };
    clearTimeout(rt.timer);
    if (force || clock() - rt.lastPost > 350) send(); else rt.timer = setTimeout(send, 350);
  }
  function fail(rt, message) {
    const item = itemOf(rt); rt.working = false;
    if (!item) return;
    activity({ agent: 'Riff agent', status: 'error', itemId: item.id, updateId: rt.updateId, message: message.slice(0, 1500) });
    setStatus(item, 'error', { error: message.slice(0, 500) });
  }

  const TOOL_LABEL = (name, input) => {
    if (name?.startsWith('mcp__riffpad__')) return ({ riffpad_read_feedback: 'Reading your Send', riffpad_update_model: 'Updating the model on your iPad', riffpad_show_image: 'Putting the image on your iPad', riffpad_show_model: 'Putting the model on your iPad' })[name.slice(14)] || name.slice(14).replaceAll('_', ' ');
    if (name === 'Bash') return `Running: ${String(input?.description || input?.command || '').slice(0, 90)}`;
    if (['Edit', 'Write', 'Read', 'MultiEdit'].includes(name)) return `${name === 'Read' ? 'Reading' : 'Editing'} ${path.basename(String(input?.file_path || ''))}`;
    return name || '';
  };

  function onEvent(rt, m) {
    const item = itemOf(rt);
    if (m.type === 'system' && m.subtype === 'init') {
      if (item?.riffAgent && !item.riffAgent.started) { item.riffAgent.started = true; save(); }
    } else if (m.type === 'stream_event') {
      const e = m.event || {};
      if (e.type === 'message_start') { if (rt.text && !rt.text.endsWith('\n')) rt.text += '\n\n'; }
      else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') { rt.text += e.delta.text; rt.tool = ''; post(rt, 'working'); }
    } else if (m.type === 'assistant') {
      for (const c of m.message?.content || []) if (c.type === 'tool_use') { rt.tool = TOOL_LABEL(c.name, c.input); post(rt, 'working'); }
    } else if (m.type === 'result') {
      rt.working = false; rt.tool = '';
      if (!rt.text.trim() && m.result) rt.text = String(m.result);
      if (rt.interrupted) rt.text = (rt.text.trim() ? rt.text.trim() + '\n\n' : '') + 'Stopped. Nothing more will change until your next Send.';
      else if (m.is_error && !rt.text.trim()) rt.text = 'The riff agent hit an error.';
      post(rt, rt.interrupted ? 'waiting' : m.is_error ? 'error' : 'done', true);
      rt.interrupted = false;
      if (item) setStatus(item, 'idle', { lastTurnMs: m.duration_ms, turns: (item.riffAgent.turns || 0) + 1, error: undefined });
      if (rt.queue?.length) next(rt);
      else { clearTimeout(rt.idle); rt.idle = setTimeout(() => stopProcess(rt), IDLE_STOP_MS); rt.idle.unref?.(); }
    }
  }

  function next(rt) {
    const job = rt.queue.shift(); if (!job) return;
    const { text } = job; rt.itemId = job.itemId;
    rt.turn++; rt.updateId = `riff-${rt.sessionId.slice(0, 8)}-${Date.now().toString(36)}-${rt.turn}`;   // unique across process restarts
    rt.text = ''; rt.tool = ''; rt.working = true; clearTimeout(rt.idle);
    rt.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n');
  }
  function stopProcess(rt) { rt.stopping = true; try { rt.child.stdin.end(); rt.child.kill(); } catch {} rt.dead = true; }

  // ---------- public ----------
  function start(item, { cwd, brief, model = 'sonnet', effort, permissionMode = 'auto' }) {
    if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw Error('cwd must be an existing absolute folder on the hub machine');
    if (typeof brief !== 'string' || brief.trim().length < 20 || brief.length > 8000) throw Error('brief must be 20–8000 characters: what the item is, which files or commands produce it, and how to change it');
    if (!RIFF_MODES.includes(permissionMode)) throw Error(`permission_mode must be one of ${RIFF_MODES.join(', ')}`);
    if (effort && !RIFF_EFFORTS.includes(effort)) throw Error(`effort must be one of ${RIFF_EFFORTS.join(', ')}`);
    if (!/^[\w.[\]-]{1,80}$/.test(model)) throw Error('invalid model name');
    if (item.agentConnection) throw Error('This item delivers to a Codex chat. Disconnect it before starting a riff agent.');
    if (item.riffAgent) stop(item);
    item.riffAgent = { provider: 'claude', sessionId: crypto.randomUUID(), cwd, brief: brief.trim(), model, ...(effort ? { effort } : {}), permissionMode, status: 'idle', startedAt: now(), turns: 0 };
    save(); publish();
    ensure(item); // warm: the process is up before the first Send
    return item.riffAgent;
  }
  function stop(item) {
    const b = item.riffAgent; if (!b) return;
    const rt = procs.get(b.sessionId); if (rt) { stopProcess(rt); procs.delete(b.sessionId); }
    for (const it of state.items) if (it.riffAgent?.sessionId === b.sessionId) delete it.riffAgent;
    save(); publish();
  }
  function interrupt(item) {
    const b = item.riffAgent; const rt = b && procs.get(b.sessionId);
    if (!rt || rt.dead || !rt.working) return false;
    rt.interrupted = true; rt.queue = [];
    rt.child.stdin.write(JSON.stringify({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } }) + '\n');
    return true;
  }
  // A Send on a bound item. Returns the delivery record for the receipt.
  function received(feedback, item) {
    const rt = ensure(item);
    const busy = rt.working;
    (rt.queue ||= []).push({ itemId: item.id, text: [
      `The user tapped Send on "${item.title || item.id}" (item ${item.id}). Feedback ID: ${feedback.id}.`,
      `Call riffpad_read_feedback with feedback_id ${JSON.stringify(feedback.id)}, then do the round.`,
      feedback.note ? `Their note: ${String(feedback.note).slice(0, 4000)}` : 'They sent marks or a voice note without typed text.',
    ].join('\n') });
    feedback.delivery = { provider: 'riff', status: 'queued', wake: busy ? 'busy' : 'started', queuedAt: now(), wakeAt: now(), updatedAt: now() };
    if (!busy) {
      next(rt);
      // Instant acknowledgement, before the model has produced anything.
      activity({ agent: 'Riff agent', status: 'working', itemId: item.id, updateId: rt.updateId, message: 'Got your Send. Reading it now…' });
      setStatus(item, 'working');
    } else save();
    return feedback.delivery;
  }
  // A new version shown by the riff agent itself keeps the same agent.
  function inherit(newItem, sessionId) {
    const src = state.items.find((i) => i.id !== newItem.id && i.riffAgent?.sessionId === sessionId);
    if (src) newItem.riffAgent = { ...src.riffAgent };
  }
  function stopAll() { for (const rt of procs.values()) stopProcess(rt); procs.clear(); }
  return { start, stop, interrupt, received, inherit, bindingOf, stopAll, has: (item) => !!item?.riffAgent };
}
