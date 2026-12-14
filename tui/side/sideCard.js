// tui/side/sideCard.js — 0499: the side panel's compact card, as data.
//
//   [2] web-app                     ◉ INPUT?      ← who, and claude's state
//   ▸ approve Edit · src/app.tsx →                ← the next step (the verdict)
//   ●78↑ ctx ██▌····· 31% ⧗6h12m ⇄:5173           ← health, then the vitals
//
// Pure: everything comes from the snapshot and the process scan, so the line
// budgets are unit-testable. Every part is cut to the card's inner width —
// a row that wraps pushes the column past the terminal (0459). The status and
// verdict rules are the grid card's own (cardStatus.js, cardVerdict.js).
//
// Tones are names, not colors: the component maps them to the theme.
//   red | yellow | green | cyan | accent | blue | dim | faint | fg | white
//
// 0515: the vitals row shows the session's health (●78↑, scored by mc from the
// session's own transcript) where the MCP chip (mcp 3✓ 1✗) used to be. The
// details tab lists the MCP servers. 0517: the health chip leads the row, at
// the card's bottom-left corner.

import { resolveAgentModel } from '../lib/models.js';
import { barCells, fmtDurShort, workedTimeMs, trunc, humanize, UNKNOWN } from '../lib/format.js';
import { triageVerdict, backgroundRowText } from '../lib/cardVerdict.js';
import { STATUS_GLYPH, pendingApproval } from '../lib/cardStatus.js';
import { healthChipText, healthTone } from '../lib/healthView.js';

const CTX_BAR_W = 8;

function statusTone(status, approval) {
  if (approval) return 'red';
  if (status === 'working') return 'accent';
  if (status === 'waiting') return 'yellow';
  if (status === 'error') return 'red';
  return 'dim';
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

  // ── Row 3: vitals, cut lowest priority first: ports, health, then the bar ──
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
  // No chip until the session has a scored turn (agent.health is null).
  const health = agent.health || null;

  const fixed = 'ctx '.length + 1 + pctText.length + workedText.length;
  let room = W - fixed;
  let barW = Math.min(CTX_BAR_W, room);
  const wantBar = ctxKnown && ctxMeasured;
  // Optional parts, in priority order. Each is kept only if the bar keeps at
  // least 4 cells (below that it is too short to read). Each takes one space
  // to set it apart.
  const fits = (len) => {
    if (room - len >= 4 || (!wantBar && room - len >= 0)) { room -= len; return true; }
    return false;
  };
  const healthText = health ? healthChipText(health) : '';
  const showHealth = !!healthText && fits(1 + [...healthText].length);
  const showPorts = !!pText && fits(1 + pText.length);
  barW = Math.min(CTX_BAR_W, room);
  const vitals = [];
  if (showHealth) vitals.push({ text: healthText, tone: healthTone(health) }, { text: ' ', tone: 'dim' });
  vitals.push({ text: 'ctx ', tone: 'dim' });
  if (wantBar && barW >= 4) {
    for (const c of barCells({ value: pct, width: barW })) {
      vitals.push({ text: c.char, tone: c.kind === 'empty' ? 'faint' : barTone });
    }
  } else if (barW > 0) {
    vitals.push({ text: ' '.repeat(Math.max(0, barW)), tone: 'dim' });
  }
  vitals.push({ text: ` ${pctText}`, tone: over ? 'red' : near ? 'yellow' : 'dim' });
  vitals.push({ text: workedText, tone: 'dim' });
  if (showPorts) vitals.push({ text: ` ${pText}`, tone: 'blue' });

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
