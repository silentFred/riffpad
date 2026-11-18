import { deliveryReceipt } from './delivery.js';
// One quiet place for the current review request and public agent progress.
export function createAgentPanel(getContext) {
  const $ = id => document.getElementById(id);
  const panel = $('activity-panel'), toggle = $('activity-toggle'), list = $('activity-list');
  const readKey = 'riffpad.agent.seen.v1';
  let seen = {}, scope = null, signature = '', latestAnnouncement = '';
  try { const saved = JSON.parse(localStorage.getItem(readKey) || '{}'); if (saved && !Array.isArray(saved) && typeof saved === 'object') seen = saved; } catch {}
  const title = item => item?.title || item?.message?.split('\n')[0] || (item?.kind === 'model' ? '3D model' : 'Sketch');
  const stamp = entry => entry ? `${entry.id}:${entry.updatedAt}` : '';
  const labels = { working: 'Working', waiting: 'Ready for review', done: 'Done', error: 'Needs attention', idle: 'No updates' };
  const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  function context() {
    const { item, activity, waiting } = getContext();
    const entries = activity.filter(entry => !entry.itemId || entry.itemId === item?.id);
    const latest = entries.at(-1) || null;
    const listening = waiting.includes('*') || (!!item && waiting.includes(item.id));
    const status = latest?.status === 'error' ? 'error' : listening ? 'waiting' : latest?.status || (item?.message && item.from !== 'user' ? 'waiting' : 'idle');
    const feedback = item?.feedback || [];
    const unread = feedback.filter(f => !f.consumed);
    const flagged = unread.find(f => ['needs_attention','stalled'].includes(deliveryReceipt(f)?.status));
    const receipt = deliveryReceipt(flagged || unread[0] || feedback.at(-1));
    return { item, entries, latest, listening, status, receipt, pending:unread.length };
  }
  function markRead() {
    if (!signature || !scope) return;
    // Bound local history as the board grows; updates do not mark other items read.
    delete seen[scope]; seen[scope] = signature;
    seen = Object.fromEntries(Object.entries(seen).slice(-100));
    try { localStorage.setItem(readKey, JSON.stringify(seen)); } catch {}
    $('activity-count').hidden = true;
    toggle.setAttribute('aria-label', `Agent, ${$('activity-preview').textContent}`);
  }
  function setOpen(show, focus = false) {
    panel.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
    render();
    if (show) { list.scrollTop = list.scrollHeight; markRead(); }
    if (focus) (show ? $('activity-close') : toggle).focus();
  }
  function render() {
    const { item, entries, latest, listening, status, receipt, pending } = context();
    const nextScope = item?.id || 'board', changedScope = scope !== nextScope;
    const follow = changedScope || atBottom(), previousScroll = list.scrollTop;
    scope = nextScope;
    signature = item?.message || latest ? JSON.stringify([item?.message || '', stamp(latest)]) : '';
    toggle.dataset.status = ['needs_attention','stalled'].includes(receipt?.status) ? 'error' : receipt && receipt.status !== 'read' ? 'waiting' : status;
    const preview = receipt && receipt.status !== 'read' ? receipt.label : labels[status];
    $('activity-preview').textContent = preview;
    const receiptNode = $('agent-delivery');
    receiptNode.hidden = !receipt && !item?.agentConnection;
    receiptNode.dataset.status = receipt?.status || 'connected';
    $('agent-delivery-label').textContent = receipt?.label || 'Automatic delivery connected';
    $('agent-delivery-detail').textContent = (pending > 1 ? `${pending} sends awaiting a read. ` : '') + (receipt?.detail || (item?.agentConnection ? 'Sends go to the connected Codex chat.' : ''));
    $('agent-delivery-retry').hidden = !item?.agentConnection || !['needs_attention','paused'].includes(receipt?.status);
    const riff = item?.riffAgent;
    $('agent-context').textContent = (item ? title(item) : 'Board') + (riff ? ` · riff agent (${riff.model})` : '');
    $('riff-stop').hidden = riff?.status !== 'working';
    if (riff && !receipt) { receiptNode.hidden = false; receiptNode.dataset.status = 'connected'; $('agent-delivery-label').textContent = 'Riff agent ready'; $('agent-delivery-detail').textContent = 'Each Send goes straight to this item\'s own agent.'; }
    if (riff?.status === 'working') toggle.dataset.status = 'working';
    $('agent-request').hidden = !item?.message;
    $('agent-request-heading').textContent = item?.from === 'user' ? 'Your brief' : 'Review request';
    // No HTML from agent messages or item titles is interpreted.
    $('msg-text').textContent = item?.message || '';
    $('agent-listening').hidden = !listening;
    $('activity-empty').hidden = !!entries.length;
    $('activity-empty').textContent = item?.message ? 'Progress for this item will appear here.' : 'Review requests and progress will appear here when your agent shares them.';
    list.replaceChildren();
    for (const entry of entries) {
      const li = document.createElement('li'); li.dataset.status = entry.status;
      const meta = document.createElement('div'); meta.className = 'activity-meta';
      const name = document.createElement('strong'); name.textContent = entry.agent;
      const state = document.createElement('span'); state.textContent = labels[entry.status];
      const time = document.createElement('time'); time.dateTime = entry.updatedAt;
      time.textContent = new Date(entry.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      meta.append(name, state, time); li.append(meta);
      if (!entry.itemId && item) { const label = document.createElement('small'); label.className = 'activity-item'; label.textContent = 'Board update'; li.append(label); }
      const text = document.createElement('p'); text.textContent = entry.message; li.append(text); list.append(li);
    }
    list.scrollTop = follow ? list.scrollHeight : previousScroll;
    if (!panel.hidden && follow) markRead();
    const unread = !!signature && seen[scope] !== signature;
    $('activity-count').hidden = !unread;
    toggle.setAttribute('aria-label', `Agent, ${preview}${unread ? ', new message' : ''}`);
    toggle.title = item?.message || latest?.message || 'Open Agent';
    // Announce relevant updates without opening the panel or moving keyboard focus.
    const announcement = `${scope}:${signature}`;
    if (signature && announcement !== latestAnnouncement) {
      $('activity-announcement').textContent = latest ? `${latest.agent}: ${latest.message}` : `Review request: ${item.message}`;
      latestAnnouncement = announcement;
    }
  }
  $('riff-stop').onclick = async () => {
    const { item } = context(); if (!item) return;
    $('riff-stop').disabled = true;
    try { await fetch(`/api/items/${encodeURIComponent(item.id)}/riff/interrupt`, { method: 'POST' }); } catch {}
    finally { $('riff-stop').disabled = false; }
  };
  $('agent-delivery-retry').onclick = async () => {
    const { receipt } = context();
    if (!receipt) return;
    const button = $('agent-delivery-retry'); button.disabled = true;
    try {
      const r = await fetch(`/api/feedback/${encodeURIComponent(receipt.id)}/retry`, { method:'POST' });
      if (!r.ok) throw Error((await r.json()).error || 'Retry failed');
    } catch (e) { $('agent-delivery-detail').textContent = e.message; }
    finally { button.disabled = false; }
  };
  // Re-check receipts so a Send that sits unread turns into a visible warning.
  setInterval(render, 15000);
  toggle.onclick = () => setOpen(panel.hidden, true);
  $('activity-close').onclick = () => setOpen(false, true);
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false, true); } });
  list.addEventListener('scroll', () => { if (!panel.hidden && atBottom()) markRead(); }, { passive: true });
  // Keep the popover above the composer, including when it wraps or grows.
  const measure = () => {
    const main = $('main').getBoundingClientRect(), nav = $('navbar').getBoundingClientRect();
    const dock = [...document.querySelectorAll('#dock > :not([hidden])')].map(el => el.getBoundingClientRect().top);
    panel.style.setProperty('--agent-top', `${nav.bottom - main.top + 8}px`);
    panel.style.setProperty('--agent-bottom', `${dock.length ? main.bottom - Math.min(...dock) + 12 : 16}px`);
  };
  const observer = new ResizeObserver(measure);
  for (const id of ['main', 'navbar', 'dock']) observer.observe($(id));
  return {
    render, setOpen,
    state: () => {
      const { item, entries, latest, listening, status, receipt, pending } = context();
      return { connection:item?.agentConnection || null, receipt, pending, open: !panel.hidden, itemId: item?.id || null, count: entries.length, latest, status, listening, unread: !$('activity-count').hidden, request: item?.message || null };
    },
  };
}
