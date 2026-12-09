// tui/side/sideCard.js — 0499: the side panel's compact card, as data.
//
//   [2] web-app                     ◉ INPUT?      ← who, and claude's state
//   ▸ approve Edit · src/app.tsx →                ← the next step (the verdict)
//   ctx ██▌····· 31% ⧗6h12m ⇄:5173 mcp 3✓ 1✗      ← vitals
//
// Pure: everything comes from the snapshot and the process scan, so the line
// budgets are unit-testable. Every part is cut to the card's inner width —
// a row that wraps pushes the column past the terminal (0459). The status and
// verdict rules are the grid card's own (cardStatus.js, cardVerdict.js).
//
// Tones are names, not colors: the component maps them to the theme.
//   red | yellow | green | accent | blue | dim | faint | fg | white

import { resolveAgentModel } from '../lib/models.js';
import { barCells, fmtDurShort, workedTimeMs, trunc, humanize, UNKNOWN } from '../lib/format.js';
import { triageVerdict, backgroundRowText } from '../lib/cardVerdict.js';
import { STATUS_GLYPH, pendingApproval } from '../lib/cardStatus.js';

const CTX_BAR_W = 8;

function statusTone(status, approval) {
  if (approval) return 'red';
  if (status === 'working') return 'accent';
  if (status === 'waiting') return 'yellow';
  if (status === 'error') return 'red';
  return 'dim';
}

// mcpCounts — connected vs not (failed, or needs sign-in). null when the
// transcript has not been read, or the session has no MCP servers.
export function mcpCounts(mcp) {
  if (!Array.isArray(mcp) || mcp.length === 0) return null;
  let ok = 0, bad = 0;
  for (const s of mcp) {
    if (s.state === 'connected') ok++;
    else if (s.state === 'failed' || s.state === 'auth') bad++;
  }
  return { ok, bad };
}

// portsText — "⇄:5173", or "⇄:5173+2" when the session listens on more.
export function portsText(ports) {
  if (!Array.isArray(ports) || ports.length === 0) return '';
  const sorted = [...new Set(ports.map(p => p.port))].filter(Number.isInteger).sort((a, b) => a - b);
  if (!sorted.length) return '';
  return `⇄:${sorted[0]}${sorted.length > 1 ? `+${sorted.length - 1}` : ''}`;
}

export function sideCardModel(agent, {
  innerW = 42, threshold = 160000, warnPct = 85, now = Date.now(), ports = [],
} = {}) {
  const W = Math.max(16, innerW | 0);

  // ── Row 1: slot, name, status ──
  const approval = pendingApproval(agent);
  const word = approval ? 'APPROVE?'
    : agent.status === 'waiting' ? 'INPUT?'
    : String(agent.status || '').toUpperCase();
  const stuck = agent.stuckMin > 0 ? ` STUCK ${agent.stuckMin}m` : '';
  let statusText = `${STATUS_GLYPH[agent.status] || '·'} ${word}`;
  const slotText = `[${agent.slot}] `;
  if (stuck && slotText.length + statusText.length + stuck.length + 4 <= W) statusText += stuck;
  const nameRoom = Math.max(0, W - slotText.length - statusText.length - 1);
  const name = nameRoom > 0 ? trunc(humanize(agent.name || '—'), nameRoom) : '';

  // ── Row 2: the next step ──
  const todos = Array.isArray(agent.todos) ? agent.todos : [];
  const shellJobs = Array.isArray(agent.shellJobs) ? agent.shellJobs : [];
  const activeSubagents = Array.isArray(agent.activeSubagents) ? agent.activeSubagents : [];
  const bgLive = !!agent.bgStatus || agent.bgCount > 0;
  const verdict = triageVerdict({
    status: agent.status, approval: !!approval, stuckMin: agent.stuckMin || 0,
    bgLive, jobCount: shellJobs.length,
    todoTotal: todos.length, todoDone: todos.filter(t => t.status === 'completed').length,
    unread: !!agent.unread, runningTool: agent.runningTool || null,
  });
  let nextText = verdict.action;
  let nextTone = verdict.tone;
  if (!nextText) {
    // No verdict (working, no plan): say what is running instead.
    const bg = backgroundRowText({
      agents: activeSubagents,
      agentCount: activeSubagents.length > 0 ? activeSubagents.length : (bgLive ? null : 0),
      bgLive, jobs: shellJobs, humanize: (t) => humanize(t),
    });
    const active = todos.find(t => t.status === 'in_progress');
    nextText = bg
      || (active ? humanize(active.activeForm || active.content || '') : '')
      || (agent.activity ? humanize(agent.activity) : '')
      || '—';
    nextTone = 'dim';
  }
  nextText = trunc(`▸ ${nextText}`, W);

  // ── Row 3: vitals, cut lowest priority first: mcp, ports, then the bar ──
  const model = resolveAgentModel(agent);
  const ctxKnown = !!(model && Number.isFinite(model.maxCtx) && model.maxCtx > 0);
  const ctxMeasured = agent.context != null;
  const pct = ctxKnown ? (agent.context || 0) / model.maxCtx : 0;
  const pctText = ctxKnown && ctxMeasured ? `${String(Math.round(pct * 100)).padStart(2)}%` : `${UNKNOWN}%`;
  const over = (agent.context || 0) >= threshold;
  const near = (agent.context || 0) >= threshold * (warnPct / 100);
  const barTone = over ? 'red' : near ? 'yellow' : 'green';
  const worked = workedTimeMs(agent, now);
  const workedText = ` ⧗${worked != null ? fmtDurShort(worked) : UNKNOWN}`;
  const pText = portsText(ports);
  const counts = mcpCounts(agent.mcp);

  const fixed = 'ctx '.length + 1 + pctText.length + workedText.length;
  let room = W - fixed;
  let barW = Math.min(CTX_BAR_W, room);
  const wantBar = ctxKnown && ctxMeasured;
  // Optional parts, in priority order. Each is kept only if the bar keeps at
  // least 4 cells (below that it is too short to read).
  const parts = [];
  const tryAdd = (len, make) => {
    if (room - len >= 4 || (!wantBar && room - len >= 0)) { room -= len; parts.push(make()); return true; }
    return false;
  };
  if (pText) tryAdd(1 + pText.length, () => [{ text: ` ${pText}`, tone: 'blue' }]);
  if (counts) {
    const okT = `${counts.ok}✓`;
    const badT = counts.bad > 0 ? ` ${counts.bad}✗` : '';
    tryAdd(' mcp '.length + okT.length + badT.length, () => [
      { text: ' mcp ', tone: 'dim' },
      { text: okT, tone: 'green' },
      ...(badT ? [{ text: badT, tone: 'red' }] : []),
    ]);
  }
  barW = Math.min(CTX_BAR_W, room);
  const vitals = [{ text: 'ctx ', tone: 'dim' }];
  if (wantBar && barW >= 4) {
    for (const c of barCells({ value: pct, width: barW })) {
      vitals.push({ text: c.char, tone: c.kind === 'empty' ? 'faint' : barTone });
    }
  } else if (barW > 0) {
    vitals.push({ text: ' '.repeat(Math.max(0, barW)), tone: 'dim' });
  }
  vitals.push({ text: ` ${pctText}`, tone: over ? 'red' : near ? 'yellow' : 'dim' });
  vitals.push({ text: workedText, tone: 'dim' });
  for (const p of parts) vitals.push(...p);

  return {
    slotText, name, statusText, statusTone: statusTone(agent.status, approval),
    nextText, nextTone,
    vitals: fitParts(vitals, W),
  };
}

// fitParts — cut a row of parts to `width` cells. The fixed parts can still
// overflow a very narrow card (a 400-day worked time); the row must not wrap.
function fitParts(parts, width) {
  const out = [];
  let left = width;
  for (const p of parts) {
    if (left <= 0) break;
    const chars = [...p.text];
    out.push(chars.length <= left ? p : { ...p, text: chars.slice(0, left).join('') });
    left -= Math.min(chars.length, left);
  }
  return out;
}
