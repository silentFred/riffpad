// A queued Send that the chat has not read after this long is probably stuck:
// Codex reads queued messages only between turns, and an idle chat does not wake.
export const STALL_MS = 2 * 60 * 1000;

export function deliveryReceipt(feedback, now = Date.now()) {
  if (!feedback) return null;
  let status = feedback.consumed ? 'read' : feedback.delivery?.status || 'saved';
  const queuedAt = Date.parse(feedback.delivery?.queuedAt || '');
  const wake = feedback.delivery?.wake;
  if (feedback.delivery?.provider === 'riff' && status !== 'read') {
    if (status === 'needs_attention') return { id:feedback.id, status, label:'Riff agent could not start', detail: feedback.delivery.error || '' };
    return { id:feedback.id, status:'queued', label: wake === 'busy' ? 'Queued for the riff agent' : 'Riff agent started',
      detail: wake === 'busy' ? 'It is finishing the previous Send and takes this one next.' : 'This item\'s own agent is working on it. Watch its progress here.' };
  }
  if (status === 'queued' && wake === 'started' && !(queuedAt && now - queuedAt > 3 * STALL_MS)) {
    return { id:feedback.id, status:'queued', label:'Agent started',
      detail: feedback.delivery.wakeNote || 'RiffPad woke your Codex chat and it is working. The turn runs in the background: reopen the chat in Codex to see it there.' };
  }
  if (status === 'queued' && wake === 'busy' && !(queuedAt && now - queuedAt > 3 * STALL_MS)) {
    return { id:feedback.id, status:'queued', label:'Queued in Codex', detail:'Your chat is mid-task. It reads this Send at its next stopping point.' };
  }
  if (status === 'queued' && queuedAt && now - queuedAt > STALL_MS) {
    const min = Math.round((now - queuedAt) / 60000);
    return { id:feedback.id, status:'stalled', label:'Not picked up yet',
      detail:`Your Codex chat has not read this Send for ${min} min. Codex reads queued messages only between turns, and an idle chat does not wake by itself. Open the chat in Codex, or finish its current task.` };
  }
  const labels = { saved:'Saved on board', pending:'Delivering to agent', sending:'Delivering to agent', retrying:'Retrying delivery', queued:'Queued in Codex', read:'Read by agent', paused:'Delivery paused', needs_attention:'Delivery needs attention' };
  const detail = status === 'queued' ? 'Saved in your chat. Waiting for the agent to read it.' : status === 'saved' ? 'No automatic delivery is connected for this send.' : feedback.delivery?.error || '';
  return { id:feedback.id, status, label:labels[status] || 'Saved on board', detail };
}
