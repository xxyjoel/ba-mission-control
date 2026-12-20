// tui/side/detailsLines.js — 0499/0500: the details tab, as lines of parts.
//
// Sections, in order:
//   CHANGES          0505: a summary of the session's code edits and the
//                    folder's git state; the changes tab has the diff
//   COST             0520: the session's cost since it started, and this plan
//                    week's share recounted from claude's saved conversations
//                    (by model, advisor calls, tokens). Moved here from the card.
//   PROCESSES        what runs under this session's claude: pid, program,
//                    cpu, memory, listening ports. Program NAMES only — never
//                    arguments or command lines.
//   ORPHAN PORTS     a port still listening after its session's claude ended
//   MCP SERVERS      from claude's own transcript records (transcriptFacts)
//   PLUGINS AND SKILLS
//   BACKGROUND       shells and agents still running
//
// Pure, so it is unit-testable; DetailsTab.jsx draws the first N lines. Every
// name here (server, skill, program, error text) comes from outside mc, so it
// goes through humanize() + trunc() before it can reach the terminal.

import { fmtMem, trunc, humanize, fmtDurShort, fmtK, fmtMoney, fmtMoneyMeasured } from '../lib/format.js';
import { resolveAgentModel } from '../lib/models.js';
import { summaryParts, gitParts } from './changesLines.js';

const T = (text, tone = 'fg') => ({ text, tone });
const MAX_NAME = 28;

function clean(s, n = MAX_NAME) { return trunc(humanize(String(s ?? '')), n); }

// Pack short items into lines no wider than `width`, joined by `sep`.
function pack(items, width, indent = '  ', sep = ' · ') {
  const lines = [];
  let cur = indent;
  for (const it of items) {
    const add = cur === indent ? it : sep + it;
    if (cur.length + add.length > width && cur !== indent) {
      lines.push(cur);
      cur = indent + it;
    } else cur += add;
  }
  if (cur !== indent) lines.push(cur);
  return lines;
}

// role — what a child process is, from facts mc already has (never from its
// arguments): an MCP server claude started, a dev server (it listens), or a
// background shell.
function roleOf(p) {
  if (p.mcp) return `MCP server${p.mcp === true ? '' : `: ${clean(p.mcp, 20)}`}`;
  if (p.ports && p.ports.length) return 'listening';
  return p.depth > 1 ? 'child process' : 'process';
}

// orphanConfirmParts — the one-row question before x stops an orphan port.
// The keys come first, so a narrow terminal can never cut them off; the whole
// row fits 113 cells (115 columns less the status bar's padding) at the
// longest names it allows. Names come from ps and the user: cleaned and cut.
export const ORPHAN_CONFIRM_MAX = 113;
export function orphanConfirmParts(o) {
  return [
    T(' CONFIRM ', 'badge'),
    T(' y', 'accent'), T(' stop · ', 'dim'), T('n/Esc', 'accent'), T(' cancel · ', 'dim'),
    T(`Stop ${clean(o?.name, 12)} pid ${String(o?.pid ?? '?').slice(0, 7)} on :${String(o?.port ?? '?').slice(0, 5)}?`, 'fg'),
    T(` From [${String(o?.slot ?? '?').slice(0, 2)}] ${clean(o?.sessionName || 'a session', 12)}, claude ended.`, 'dim'),
  ];
}

// costLines — 0520. `cost` is { week: costLedger.sessionSummary(), ready }.
// "since start" is the session's own running figure (agent.costSession);
// "this week" is the recount for the plan week. Both at API prices.
const shortModel = (m) => String(m || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1');
export function costLines(agent, cost, width = 80) {
  const out = [];
  const est = agent?.costSession != null && resolveAgentModel(agent)?.estimatedPricing ? '~' : '';
  out.push([T('  since start  ', 'dim'), T(`${est}${fmtMoneyMeasured(agent?.costSession ?? 0)}`, 'fg')]);
  const w = cost?.week;
  if (!cost || !cost.ready) {
    out.push([T('  this week    ', 'dim'), T('counting…', 'faint')]);
    return out;
  }
  if (!w || !w.messages) {
    out.push([T('  this week    ', 'dim'), T('$0.00', 'fg'), T('  no replies this plan week', 'faint')]);
    return out;
  }
  const adv = w.advisorUsd > 0.005 ? [T(` · advisor ${fmtMoney(w.advisorUsd)}`, 'dim')] : [];
  out.push([T('  this week    ', 'dim'), T(fmtMoney(w.usd), 'fg'), T(` · ${w.messages} replies`, 'dim'), ...adv]);
  const models = Object.entries(w.byModel || {}).sort((a, b) => b[1] - a[1])
    .map(([m, usd]) => `${clean(shortModel(m), 16)} ${fmtMoney(usd)}`);
  if (models.length) {
    const packed = pack(models, Math.max(20, width - 15), '', ' · ');
    packed.forEach((l, i) => out.push([T(i ? '               ' : '  by model     ', 'dim'), T(l, 'fg')]));
  }
  out.push([T('  tokens       ', 'dim'), T(`in ${fmtK(w.tokIn)} · out ${fmtK(w.tokOut)} · cache read ${fmtK(w.tokCacheRead)}`, 'dim')]);
  return out;
}

export function detailsLines({ agent, proc = null, orphans = [], git = null, cost = null, width = 80, now = Date.now() }) {
  const W = Math.max(30, width | 0);
  const out = [];
  const head = (title, note) => {
    if (out.length) out.push([T('')]);
    out.push([T(title, 'accent'), ...(note ? [T(`  ${note}`, 'faint')] : [])]);
  };

  // ── CHANGES (0505) ──
  head('CHANGES', 'Tab → the changes tab');
  out.push([T('  '), ...summaryParts(agent, now)]);
  out.push([T('  '), ...gitParts(git)]);

  // ── COST (0520) ──
  head('COST', 'at API prices');
  out.push(...costLines(agent, cost, W));

  // ── PROCESSES ──
  head('PROCESSES', proc ? 'program names only, never arguments' : null);
  if (!proc) {
    out.push([T('  process scan starts with the side panel · every 10 s', 'dim')]);
  } else if (proc.running === false) {
    out.push([T('  claude is not running in this slot', 'dim')]);
  } else if (!proc.processes.length) {
    out.push([T('  nothing runs under this session\'s claude', 'dim')]);
  } else {
    out.push([T('  pid     program           cpu   mem    ports         role', 'faint')]);
    for (const p of proc.processes.slice(0, 12)) {
      const ports = (p.ports || []).map(x => `:${x}`).join(' ');
      out.push([
        T(`  ${String(p.pid).padEnd(7)} `, 'dim'),
        T(clean(p.name, 16).padEnd(17), 'fg'),
        T(`${String(Math.round(p.cpu || 0)).padStart(3)}%  `, 'dim'),
        T(`${fmtMem(p.memKb || 0).padStart(5)}  `, 'dim'),
        T(trunc(ports || '—', 13).padEnd(14), ports ? 'blue' : 'faint'),
        T(roleOf(p), 'dim'),
      ]);
    }
    if (proc.processes.length > 12) out.push([T(`  … ${proc.processes.length - 12} more`, 'faint')]);
  }

  // ── ORPHAN PORTS ──
  if (orphans.length) {
    head('ORPHAN PORTS', 'still listening after their session\'s claude ended');
    orphans.slice(0, 6).forEach((o, i) => {
      const ago = Number.isFinite(o.endedAt) ? ` · ended ${fmtDurShort(now - o.endedAt)} ago` : '';
      out.push([
        T('  ⚠ ', 'yellow'),
        T(`:${o.port} `, 'yellow'),
        T(`${clean(o.name, 16)} pid ${o.pid}`, 'fg'),
        T(` from [${o.slot}] ${clean(o.sessionName, 16)}${ago}`, 'dim'),
        // x acts on the first one; after a stop the next moves up.
        ...(i === 0 ? [T('   x stop…', 'accent')] : []),
      ]);
    });
  }

  // ── MCP SERVERS ──
  const mcp = agent?.mcp;
  head('MCP SERVERS', 'from claude\'s transcript');
  if (mcp == null) {
    out.push([T('  not read yet', 'dim')]);
  } else if (!mcp.length) {
    out.push([T('  none listed for this session', 'dim')]);
  } else {
    for (const s of mcp.filter(s => s.state !== 'connected')) {
      if (s.state === 'failed') {
        const code = s.code ? ` · error ${clean(s.code, 12)}` : '';
        const retry = s.willRetry ? ' · retries on next use' : '';
        out.push([T('  ✗ ', 'red'), T(clean(s.name), 'fg'), T(`  failed${code}${retry}`, 'red')]);
      } else if (s.state === 'auth') {
        out.push([T('  … ', 'yellow'), T(clean(s.name), 'fg'), T('  needs sign-in', 'yellow')]);
      } else {
        out.push([T('  ◌ ', 'dim'), T(clean(s.name), 'fg'), T('  starting', 'dim')]);
      }
    }
    const ok = mcp.filter(s => s.state === 'connected');
    if (ok.length) {
      const items = ok.map(s => `${clean(s.name, 24)} ${s.tools}`);
      const lines = pack(items, W - 4, '    ');
      out.push([T('  ✓ ', 'green'), T(`${ok.length} connected`, 'fg'), T('  (tools each)', 'faint')]);
      for (const l of lines) out.push([T(l, 'dim')]);
    }
  }

  // ── PLUGINS AND SKILLS ──
  const skills = agent?.skills;
  head('PLUGINS AND SKILLS');
  if (skills == null) {
    out.push([T('  not read yet', 'dim')]);
  } else if (!skills.length) {
    out.push([T('  none listed for this session', 'dim')]);
  } else {
    const items = skills.map(g => `${g.plugin ? clean(g.plugin, 24) : 'own'} ${g.names.length}`);
    for (const l of pack(items, W - 2)) out.push([T(l, 'dim')]);
  }

  // ── BACKGROUND ──
  head('BACKGROUND');
  const jobs = Array.isArray(agent?.shellJobs) ? agent.shellJobs.length : 0;
  const subs = Array.isArray(agent?.activeSubagents) ? agent.activeSubagents.length : 0;
  out.push([T(`  ${jobs} shell${jobs === 1 ? '' : 's'} running · ${subs} agent${subs === 1 ? '' : 's'}`, 'dim')]);

  return out;
}
