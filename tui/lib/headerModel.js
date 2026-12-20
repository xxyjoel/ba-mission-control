// tui/lib/headerModel.js — 0502: the one-line header.
//
//   ▶ bluearch-mc  █ 7 live  work 1  wait 0  idle 6  err 0  ⚠ 1 orphan port · x
//                                  plan 5h 18% ↻2h · 7d 44% ↻3d  cost·week ≈$345/$500  CST 15:43
//
// It replaces two rows (three with Cursor): the old header and the Aggregate
// row. What left the header moved to the dashboard (D): version, session
// time, sign-in and plan name, tokens in and out, session cost, the activity
// graph, the background count, the over-context count and the status word.
//
// Always exactly ONE row, for every provider set — the frame budgets one row
// (sideLayout FRAME_FIXED_ROWS, gridLayout HEADER_H). The old Aggregate drew
// one row per provider while the budgets counted one, so with Cursor on the
// frame ran a row past the terminal.
//
// Pure: headerModel(input, width) picks what fits. When the row is too wide
// it first shortens segments that have a short form, then drops the least
// important segment, until the row fits `width` cells.

import stringWidth from 'string-width';
import { fmtMoney, fmtMoneyMeasured, trunc, humanize } from './format.js';
import { usageAgeText } from './usage.js';

// 0520: the week's total and its budget. The budget is the weeklyBudgetUSD
// setting (0 hides it); the total is planRate.weekFigure:
//   kind 'est' → `≈$345` an estimate for the whole account (planRate.js)
//   kind 'mac' → `$241 Mac` this Mac's Claude Code only (no rate yet)
export function budgetTone(usd, budget) {
  if (!(budget > 0)) return 'fg';
  const r = usd / budget;
  if (r >= 1) return 'red';
  if (r >= 0.8) return 'yellow';
  return 'fg';
}
// The week's total as plain text, for the dashboard and zoom.
export function fmtWeek(usd, kind = 'mac') {
  const v = Number.isFinite(usd) ? usd : 0;
  return kind === 'est' ? `≈$${Math.round(v)}` : `${fmtMoney(v)} Mac`;
}
export function weekCostParts({ usd = 0, kind = 'mac', budget = 0 } = {}) {
  const v = Number.isFinite(usd) ? usd : 0;
  // An estimate shows whole dollars: its cents would be false precision.
  const money = kind === 'est' ? `≈$${Math.round(v)}` : fmtMoney(v);
  const tone = budgetTone(v, budget);
  const mac = kind === 'est' ? [] : [{ text: ' Mac', tone: 'dim' }];
  const cap = budget > 0 ? [{ text: `/$${Math.round(budget)}`, tone: 'dim' }] : [];
  return {
    full: [{ text: 'cost·week ', tone: 'dim' }, { text: money, tone }, ...mac, ...cap],
    short: [{ text: 'wk ', tone: 'dim' }, { text: money, tone }],
  };
}
const SEP = 2;            // cells between segments
const MIN_SPLIT = 2;      // cells between the left and right groups

const width = (parts) => parts.reduce((n, p) => n + stringWidth(p.text), 0);

function pctTone(pct) {
  if (pct >= 85) return 'red';
  if (pct >= 60) return 'yellow';
  return 'accent';
}

function sumMeasured(list, key) {
  let sum = null;
  for (const a of list) {
    const v = a[key];
    if (v == null || !Number.isFinite(v)) continue;
    sum = (sum ?? 0) + v;
  }
  return sum;
}

// planParts — Claude's 5h and 7d plan use. Full form carries the reset
// times; the short form drops them. null when there is nothing to show.
function planParts(usage, fmtReset, now) {
  if (!usage) return null;
  const five = usage.fiveHour?.usedPct;
  const seven = usage.sevenDay?.usedPct;
  const hasFive = five != null && Number.isFinite(five);
  const hasSeven = seven != null && Number.isFinite(seven);
  if (!hasFive && !hasSeven) return { full: [{ text: 'plan —', tone: 'faint' }], short: null };
  const reset = (r) => (typeof fmtReset === 'function' ? fmtReset(r) : null) || '?';
  const build = (withReset) => {
    const out = [{ text: 'plan ', tone: 'dim' }];
    if (hasFive) {
      out.push({ text: `5h ${five.toFixed(0)}%`, tone: pctTone(five) });
      if (withReset) out.push({ text: ` ↻${reset(usage.fiveHour.resetsAt)}`, tone: 'faint' });
    }
    if (hasFive && hasSeven) out.push({ text: ' · ', tone: 'faint' });
    if (hasSeven) {
      out.push({ text: `7d ${seven.toFixed(0)}%`, tone: pctTone(seven) });
      if (withReset) out.push({ text: ` ↻${reset(usage.sevenDay.resetsAt)}`, tone: 'faint' });
    }
    // 0499: the file only changes when a status line runs; say when it is old.
    const age = usageAgeText(usage.updatedAt, now);
    if (age) out.push({ text: ` · ${age}`, tone: 'yellow' });
    return out;
  };
  return { full: build(true), short: build(false) };
}

// headerModel — the segments that fit, split into the left and right groups.
//   input: { agents, orphanPorts, usage, fmtReset, weekCost, providers,
//            zone, nowStr, now }
//   width: cells available (the terminal width minus the row's padding)
// Returns { left: [{key, parts}], right: [{key, parts}], width } where width
// is the drawn row's width with the minimum gap between the groups.
export function headerModel(input, cells) {
  const {
    agents = [], orphanPorts = 0, usage = null, fmtReset = null, weekCost = 0,
    weekKind = 'mac', weekBudget = 0,
    providers = null, zone = '', nowStr = '', now = Date.now(),
  } = input || {};
  const live = agents.filter(a => a && a.status !== 'empty');
  const count = (s) => live.filter(a => a.status === s).length;
  const working = count('working');
  const waiting = count('waiting');
  const paused = count('paused');
  const idle = count('idle');
  const errors = count('error');
  const RECENT_API_MS = 5 * 60 * 1000;
  const apiRetrying = live.filter(a => a.lastApiErrorTs && (now - a.lastApiErrorTs) < RECENT_API_MS).length;

  // prio: lower stays longer. side: which group. short: an optional narrower form.
  const segs = [];
  const add = (key, side, prio, parts, short = null) => segs.push({ key, side, prio, parts, short });

  add('brand', 'left', 0, [{ text: '▶ bluearch-mc', tone: 'accent', bold: true }]);
  add('live', 'left', 1, [{ text: '█ ', tone: 'green' }, { text: `${live.length} live`, tone: 'fg' }]);
  add('work', 'left', 2, [{ text: 'work ', tone: 'dim' }, { text: String(working), tone: 'accent' }]);
  add('wait', 'left', 2, [{ text: 'wait ', tone: 'dim' }, { text: String(waiting), tone: 'yellow' }]);
  if (paused > 0) add('paused', 'left', 5, [{ text: 'paused ', tone: 'dim' }, { text: String(paused), tone: 'fg' }]);
  if (idle > 0) add('idle', 'left', 5, [{ text: 'idle ', tone: 'dim' }, { text: String(idle), tone: 'fg' }]);
  add('err', 'left', 2, [{ text: 'err ', tone: 'dim' }, { text: String(errors), tone: 'red' }]);
  if (orphanPorts > 0) {
    add('orphans', 'left', 1,
      [{ text: `⚠ ${orphanPorts} orphan port${orphanPorts === 1 ? '' : 's'} · x`, tone: 'yellow' }],
      [{ text: `⚠ ${orphanPorts} port${orphanPorts === 1 ? '' : 's'}`, tone: 'yellow' }]);
  }
  if (apiRetrying > 0) {
    add('api', 'left', 1,
      [{ text: `⚠ ${apiRetrying} api retrying`, tone: 'yellow' }],
      [{ text: `⚠ api ${apiRetrying}`, tone: 'yellow' }]);
  }

  const plan = planParts(usage, fmtReset, now);
  if (plan) add('plan', 'right', 3, plan.full, plan.short);
  const wk = weekCostParts({ usd: weekCost || 0, kind: weekKind, budget: weekBudget });
  add('week', 'right', 4, wk.full, wk.short);
  // Cursor: one short cell, only when it is signed in. Never summed with
  // Claude's numbers (their baselines differ; 0420).
  const cursor = Array.isArray(providers) ? providers.find(p => p && p.id === 'cursor') : null;
  if (cursor && cursor.ok) {
    const cur = sumMeasured(live.filter(a => (a.provider || 'claude') === 'cursor'), 'costSession');
    add('cursor', 'right', 6, [{ text: 'cursor ', tone: 'dim' }, { text: fmtMoneyMeasured(cur), tone: 'fg' }]);
  }
  if (nowStr) {
    add('clock', 'right', 1,
      [{ text: `${trunc(humanize(String(zone || '')), 8)} `, tone: 'dim' }, { text: String(nowStr), tone: 'fg' }],
      [{ text: String(nowStr), tone: 'fg' }]);
  }

  const total = () => {
    const sideW = (side) => {
      const list = segs.filter(s => s.side === side);
      if (!list.length) return 0;
      return list.reduce((n, s) => n + width(s.parts), 0) + SEP * (list.length - 1);
    };
    const l = sideW('left');
    const r = sideW('right');
    return l + r + (l && r ? MIN_SPLIT : 0);
  };

  const max = Math.max(0, cells | 0);
  while (segs.length && total() > max) {
    // 1) shorten the least important segment that has a short form
    const shortable = segs.filter(s => s.short).sort((a, b) => b.prio - a.prio)[0];
    if (shortable) { shortable.parts = shortable.short; shortable.short = null; continue; }
    // 2) drop the least important segment (the brand goes last)
    const victim = [...segs].sort((a, b) => b.prio - a.prio)[0];
    segs.splice(segs.indexOf(victim), 1);
  }
  // A single segment still too wide (a 10-cell terminal): cut its text.
  if (segs.length === 1 && total() > max) {
    let left = max;
    segs[0].parts = segs[0].parts.map(p => {
      const t = trunc(p.text, Math.max(0, left));
      left -= stringWidth(t);
      return { ...p, text: t };
    }).filter(p => p.text);
  }
  const pick = (side) => segs.filter(s => s.side === side).map(({ key, parts }) => ({ key, parts }));
  return { left: pick('left'), right: pick('right'), width: total() };
}
