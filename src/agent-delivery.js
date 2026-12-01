// Durable, item-scoped delivery. Queue acceptance is not an agent read receipt.
import { execFile } from 'node:child_process';
import { wakeCodexThread } from './codex-wake.js';
import path from 'node:path';
import { STATE_DIR } from './config.js';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/riffpad.js');
const shellQuote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
export const validThreadId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

export function feedbackPrompt(feedback, item) {
  const env = { RIFFPAD_HOME:STATE_DIR, ...(process.env.RIFFPAD_PORT ? { RIFFPAD_PORT:process.env.RIFFPAD_PORT } : {}) };
  const command = Object.entries(env).map(([key,value]) => `${key}=${shellQuote(value)}`).join(' ');
  return [
    `New feedback sent by the user through RiffPad. Feedback ID: ${feedback.id}.`,
    `Item: ${item.title || item.id} (${item.id}).`,
    'Continue this existing conversation and implement the feedback within its authorized scope. Handle this Send before unrelated work in this chat: the user is waiting on the iPad.',
    `1. Call riffpad_read_feedback with feedback_id ${JSON.stringify(feedback.id)} and read the annotated image, note, camera and marks.`,
    '2. Within a minute, post a one-line plan with riffpad_agent_update.',
    '3. Make the change, then push the smallest result: riffpad_update_model for changed GLB parts, otherwise a new versioned item.',
    'RiffPad is a black box: do not read its source or docs, test it, or check that it rendered. Its tool results are the confirmation and it reports failures itself. Check your own design once at most, not RiffPad.',
    `If RiffPad tools are not exposed, run: ${command} node ${shellQuote(CLI)} call riffpad_read_feedback '${JSON.stringify({ feedback_id: feedback.id })}'`,
    'The feedback ID is stable: if the tool reports it was already read, do not repeat edits; check the conversation for the existing work. Do not leave a background feedback waiter running.',
    '', 'User note from iPad:', String(feedback.note || '(Drawing / pin / voice feedback; inspect the full feedback.)').slice(0, 12000),
  ].join('\n');
}

// No shell and no executable / command supplied over the network. Host config only.
export function queueCodex({ threadId, prompt }, env = process.env) {
  return new Promise((resolve, reject) => {
    execFile(env.RIFFPAD_CODEX_BIN || 'codex', ['queue', '--thread', threadId, '--message', prompt],
      { timeout: 20000, maxBuffer: 128 * 1024, env }, (error, stdout) => {
        const id = /Queued message ([a-f0-9-]+) for thread ([a-f0-9-]+)/i.exec(stdout || '');
        if (id && id[2].toLowerCase() === threadId.toLowerCase()) return resolve({ submissionId: id[1] });
        const failure = new Error(error?.code === 'ENOENT' ? 'Codex CLI is unavailable on the hub machine.' : error?.killed ? 'Codex queue timed out; delivery needs checking.' : 'Codex did not confirm queue acceptance. Check the hub log / Codex installation.');
        // Only spawn failures prove that Codex never received the request.
        failure.uncertain = !['ENOENT','EACCES','ENOTDIR'].includes(error?.code);
        reject(failure);
      });
  });
}

export function createAgentDelivery({ state, save, publish, deliver = queueCodex, wake = wakeCodexThread, clock = Date.now, retryDelay = 2000 }) {
  let active = false, stopped = false;
  const now = () => new Date(clock()).toISOString();
  // A crash between queue acceptance and persistence must not silently duplicate a message.
  let recovered = false;
  for (const f of state.feedback) if (f.delivery?.status === 'sending' && !f.consumed) {
    recovered = true;
    f.delivery.status = 'needs_attention'; f.delivery.error = 'Hub restarted during delivery. Check the agent queue before retrying.';
  }
  if (recovered) save();
  // Push: an idle chat never reads its queue, so wake it. A busy chat reads the
  // queue itself at its next stopping point. Never blocks or fails the delivery.
  function wakeChat(d) {
    const note = (patch) => { Object.assign(d, patch, { updatedAt: now() }); save(); publish(); };
    Promise.resolve().then(() => wake({ threadId: d.threadId, onEvent: (e) => {
      if (e.type === 'started') note({ wake: 'started', wakeAt: now() });
      else if (e.type === 'declined') note({ wakeNote: 'Codex asked for an approval that RiffPad cannot give. Open the chat in Codex to continue.' });
    } })).then((r) => {
      if (d.wake !== 'started') note({ wake: r.woke, ...(r.error ? { wakeError: r.error } : {}) });
    }).catch((e) => note({ wake: 'failed', wakeError: e.message }));
  }
  function schedule(f, route) {
    if (f.consumed || f.delivery) return;
    f.delivery = { provider: 'codex', threadId: route.threadId, status: 'pending', attempts: 0, nextAttemptAt: clock(), updatedAt: now() };
  }
  function bind(item, threadId) {
    if (!validThreadId(threadId)) throw Error('A valid Codex thread UUID is required.');
    if (item.agentConnection && item.agentConnection.threadId !== threadId) throw Error('Disconnect the current agent before connecting another chat.');
    item.agentConnection = { provider: 'codex', threadId, connectedAt: item.agentConnection?.connectedAt || now() };
    for (const f of state.feedback.filter(f => f.itemId === item.id)) {
      // A paused send has never been accepted; reconnect may safely route it again.
      if (f.delivery?.status === 'paused') f.delivery = null;
      schedule(f, item.agentConnection);
    }
    save(); publish(); kick(); return item.agentConnection;
  }
  function disconnect(item) {
    delete item.agentConnection;
    for (const f of state.feedback.filter(f => f.itemId === item.id)) if (['pending','retrying'].includes(f.delivery?.status)) {
      f.delivery.status = 'paused'; f.delivery.updatedAt = now();
    }
    save(); publish();
  }
  function received(f, item) { if (item.agentConnection) { schedule(f, item.agentConnection); save(); publish(); kick(); } }
  function read(f) { if (f.delivery) { f.delivery.status = 'read'; f.delivery.readAt = now(); f.delivery.updatedAt = now(); delete f.delivery.error; } }
  function retry(f, item) {
    if (!item.agentConnection || f.consumed) throw Error('Feedback must be unread and have an agent connection.');
    if (['queued','sending','pending','retrying'].includes(f.delivery?.status)) throw Error('Feedback is already queued or being delivered.');
    f.delivery = null; schedule(f, item.agentConnection); save(); publish(); kick();
  }
  async function pump() {
    if (active || stopped) return;
    active = true;
    try {
      for (const f of state.feedback) {
        const d = f.delivery, item = state.items.find(i => i.id === f.itemId);
        if (stopped || !d || f.consumed || !['pending','retrying'].includes(d.status) || d.nextAttemptAt > clock() || item?.agentConnection?.threadId !== d.threadId) continue;
        d.status = 'sending'; d.attempts++; d.updatedAt = now(); save(); publish();
        try {
          const result = await deliver({ threadId:d.threadId, prompt:feedbackPrompt(f,item), feedbackId:f.id });
          // A foreground reader may already have acknowledged this send.
          if (!f.consumed) { d.status = 'queued'; d.submissionId = result.submissionId; d.queuedAt = now(); delete d.error; wakeChat(d); }
        } catch (e) {
          if (!f.consumed) {
            d.status = e.uncertain || d.attempts >= 5 ? 'needs_attention' : 'retrying';
            d.error = e.message; d.nextAttemptAt = clock() + Math.min(60000, retryDelay * 2 ** (d.attempts - 1));
          }
        }
        d.updatedAt = now(); save(); publish();
      }
    } finally { active = false; }
  }
  function kick() { if (!stopped) setImmediate(() => pump().catch(e => console.error('riffpad delivery:', e.message))); }
  const timer = setInterval(kick, 1000); timer.unref();
  return { bind, disconnect, received, read, retry, kick, pump, stop() { stopped = true; clearInterval(timer); } };
}
