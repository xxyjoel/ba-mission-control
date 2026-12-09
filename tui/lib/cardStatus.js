// tui/lib/cardStatus.js — the status rules every card shares: the glyph, the
// color, and whether a waiting slot is waiting on a tool approval. Moved out of
// Card.jsx (0499) so the side panel's compact card cannot drift from the grid
// card.

export const STATUS_GLYPH = { working: '●', waiting: '◉', idle: '○', paused: '⏸', error: '✕', empty: '+' };

export function statusColor(status, theme, isApproval) {
  if (isApproval)           return theme.red;
  if (status === 'working') return theme.accent;
  if (status === 'waiting') return theme.yellow;
  if (status === 'error')   return theme.red;
  return theme.dim;
}

// Look back through the recent tail for an approval-kind awaiting prompt.
// A separate kind ('approval') exists alongside binary / single-select /
// multi-select because permission requests have a different visual
// urgency: silently dead-ending an approval breaks the user's workflow,
// so the card surfaces a louder red `APPROVE?` marker so the slot is
// findable even when the user is zoomed into another agent.
export function pendingApproval(agent) {
  if (agent.status !== 'waiting') return null;
  // 0490: when the status came from claude's own file, approval comes only
  // from the permission hook, never from reading claude's text.
  if (agent.statusExact) return agent.approvalWaiting ? { kind: 'approval' } : null;
  const tail = agent.tail || [];
  for (let i = tail.length - 1; i >= 0; i--) {
    const l = tail[i];
    if (l && l.awaitingPrompt && l.awaitingPrompt.kind === 'approval') return l.awaitingPrompt;
    if (l && l.awaitingPrompt) return null; // newer prompt of a different kind wins
  }
  return null;
}
