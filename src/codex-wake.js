// Wake an idle Codex chat so a queued Send starts at once.
//
// `codex queue` only stores the message: a chat that is mid-turn reads it at its
// next stopping point, but an idle chat never wakes. Measured: resuming the thread
// in an app-server makes Codex drain its own queue and run the turn. So after a
// Send is queued, the hub resumes an IDLE thread in a short-lived `codex app-server`
// of its own. Codex still owns the message, so nothing is delivered twice.
//
// A thread that is mid-turn is left alone: its own client drains the queue.
// Approval requests in a woken turn are declined (nobody is there to answer) and
// reported, never auto-approved.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const codexHome = (env) => env.CODEX_HOME || path.join(os.homedir(), '.codex');
const BUSY_WINDOW_MS = 15 * 60 * 1000;   // an unfinished turn older than this counts as abandoned
const NO_TURN_MS = 25 * 1000;            // resume drained nothing: stop waiting
const MAX_LIFE_MS = 60 * 60 * 1000;

// Find the thread's rollout file: sessions/YYYY/MM/DD/rollout-...-<threadId>.jsonl
export function rolloutFile(threadId, env = process.env) {
  const root = path.join(codexHome(env), 'sessions');
  const found = [];
  const walk = (dir, depth) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.isDirectory() && depth < 3) walk(path.join(dir, e.name), depth + 1);
      else if (e.isFile() && e.name.endsWith(`${threadId}.jsonl`)) found.push(path.join(dir, e.name));
    }
  };
  walk(root, 0);
  return found.sort().at(-1) || null;
}

// 'busy' (a turn is running), 'idle', or 'unknown' (no rollout: do not touch it).
export function threadState(threadId, env = process.env, now = Date.now()) {
  const file = rolloutFile(threadId, env);
  if (!file) return 'unknown';
  const st = fs.statSync(file), len = Math.min(st.size, 512 * 1024), buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r'); fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
  const text = buf.toString('utf8');
  const started = text.lastIndexOf('"type":"task_started"'), done = Math.max(text.lastIndexOf('"type":"task_complete"'), text.lastIndexOf('"type":"turn_aborted"'));
  if (started > done && now - st.mtimeMs < BUSY_WINDOW_MS) return 'busy';
  return 'idle';
}

const DECLINE = {
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  execCommandApproval: { decision: 'denied' },
  applyPatchApproval: { decision: 'denied' },
};

const running = new Map(); // threadId -> wake in progress

// Resume the thread so Codex drains its queue. Resolves with what happened:
// { woke: 'busy' | 'unknown' | 'running' | 'started' | 'nothing' | 'failed', turns, declined, error }.
// onEvent gets { type: 'started' | 'declined' | 'done', ... } as it goes.
export function wakeCodexThread({ threadId, onEvent = () => {} }, env = process.env) {
  if (env.RIFFPAD_CODEX_WAKE === '0') return Promise.resolve({ woke: 'off' });
  if (running.has(threadId)) return Promise.resolve({ woke: 'running' }); // that turn drains the queue
  const state = threadState(threadId, env);
  if (state !== 'idle') return Promise.resolve({ woke: state });

  const job = new Promise((resolve) => {
    let child;
    try { child = spawn(env.RIFFPAD_CODEX_BIN || 'codex', ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch (e) { return resolve({ woke: 'failed', error: e.message }); }
    let seq = 0, turns = 0, active = false, declined = 0, settled = false, firstEvent = false;
    const pending = new Map();
    const write = (o) => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch {} };
    const call = (method, params) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); write({ id, method, params }); });
    const finish = (r) => {
      if (settled) return; settled = true;
      clearTimeout(noTurn); clearTimeout(life);
      try { child.stdin.end(); child.kill(); } catch {}
      const out = { turns, declined, ...r };
      if (firstEvent) onEvent({ type: 'done', ...out });
      resolve(out);
    };
    const noTurn = setTimeout(() => { if (!turns && !active) finish({ woke: 'nothing' }); }, NO_TURN_MS);
    const life = setTimeout(() => finish({ woke: 'started', error: 'still running after an hour; left to Codex' }), MAX_LIFE_MS);
    noTurn.unref?.(); life.unref?.();
    child.on('error', (e) => finish({ woke: 'failed', error: e.code === 'ENOENT' ? 'Codex CLI is unavailable on the hub machine.' : e.message }));
    child.on('exit', () => finish(turns ? { woke: 'started' } : { woke: 'failed', error: 'Codex app-server exited before a turn started.' }));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.id !== undefined && !m.method) {             // response to our call
        const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
        return m.error ? p.rej(new Error(m.error.message || 'Codex error')) : p.res(m.result);
      }
      if (m.id !== undefined && m.method) {              // server asks us something
        if (DECLINE[m.method]) { declined++; write({ id: m.id, result: DECLINE[m.method] }); onEvent({ type: 'declined', method: m.method }); }
        else write({ id: m.id, error: { code: -32601, message: 'riffpad wake client cannot answer this request' } });
        return;
      }
      if (m.params?.threadId && m.params.threadId !== threadId) return;
      if (m.method === 'turn/started') { active = true; if (!firstEvent) { firstEvent = true; onEvent({ type: 'started', turnId: m.params?.turn?.id }); } }
      else if (m.method === 'turn/completed') {
        // Codex reports the thread idle BEFORE turn/completed, so decide here.
        active = false; turns++;
        setTimeout(() => { if (!active) finish({ woke: 'started' }); }, 1500); // a queued follow-up may start
      }
    });
    (async () => {
      try {
        await call('initialize', { clientInfo: { name: 'riffpad', title: 'riffpad', version: '0.1.0' } });
        write({ method: 'initialized' });
        await call('thread/resume', { threadId, excludeTurns: true });
      } catch (e) { finish({ woke: 'failed', error: e.message }); }
    })();
  }).finally(() => running.delete(threadId));
  running.set(threadId, job);
  return job;
}
