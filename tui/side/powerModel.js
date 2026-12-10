// tui/side/powerModel.js — 0503: the power column's rows, as pure functions.
//
// Two sections: the whole Mac on top, the sessions' share of it below.
//
//   SYSTEM ──────────────────────────────────  ← the whole Mac: mc's own
//                                                 reading (server/macPower.mjs),
//                                                 or Wattchdog's while fresh
//   total 14.2 W ▃▃▄▄▃▃▄▅▆▅▄▄▃▃▃▄▄▅▅▄▃▃▄▄▃
//   chip 9.5 W · rest 4.7 W
//   battery 71%  3h41m left  32°C  −14.16 W
//   health 91% · 148 cycles · −6.84 Wh
//   top apps
//   Xcode       ▂▂▂▂▂▃▆    2.65 W
//   Ghostty     ▂▂▃▃▂▂▂    1.90 W
//    └ mc sessions         ≈ 1.71 W
//
//   SESSION IMPACT ──────────────────────────  ← mc's own 10 s process scan
//   ≈ 1.71 W of 14.2 W ██░░░░░░░░░░░░░░░ 12%   ← the sessions' share
//   7 sessions · cpu 36% · mem 1.2 GB
//   session         2 min          cpu   ≈ W
//   [1] api-server   ▂▃▅▆▅▃▂▂▃▅▆▅   22%  0.77
//   [2] web-app      ▁▂▅▇█▆▄▂▁▁▂▃   14%  0.49   (selected: its programs below)
//    ├ node :5173                  9.8%  0.34
//    └ claude                      3.4%  0.12
//   5 more under 1% · 1 paused
//
//   [2] web-app  last 5 min
//   cpu ▁▁▂▂▅▇█▆▄▂▁▁▁▂▃▃▂▁▁▁▂▂▃▅▆▅▃▂▁▁  14%
//   mem ▅▅▅▅▅▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆  547 MB
//
// Every row fits `width` cells; the whole list fits `rows`. What always
// stays, and what goes first, is listed at "fit the rows" below. Names from
// Wattchdog and from the process scan are outside text: cleaned and cut.

import stringWidth from 'string-width';
import { sparkLine, trunc, humanize } from '../lib/format.js';
import { estimateWatts, findApp } from '../../server/wattchdog.mjs';

// 10 minutes of the 10 s process scan.
export const HIST_MAX = 60;
const SESSION_SPARK = 12;   // 2 minutes
const DETAIL_SPARK = 30;    // 5 minutes
const NAME_COL = 16;
const PROC_COL = 28;        // NAME_COL + SESSION_SPARK, so numbers line up

const clean = (s, n) => trunc(humanize(String(s ?? '')).replace(/\s+/g, ' ').trim(), n);
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - stringWidth(s)));
const padL = (s, n) => ' '.repeat(Math.max(0, n - stringWidth(s))) + s;
const sign = (v) => (v < 0 ? '−' : '+');
const fmtW = (w) => (w == null ? '—' : w.toFixed(2));
const fmtPct = (v) => (v >= 10 ? `${Math.round(v)}%` : `${v.toFixed(1)}%`);
function fmtMem(kb) {
  if (!Number.isFinite(kb)) return '—';
  const mb = kb / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}
function fmtMins(m) {
  if (!Number.isFinite(m) || m < 0) return null;
  const h = Math.floor(m / 60);
  return h ? `${h}h${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}
const spark = (vals, n) => padL(sparkLine(vals || [], n), n);

// sessionTotals — claude plus every process under it, from one scan.
// null when the scan has no entry for the slot (not scanned yet).
export function sessionTotals(scan, slot) {
  if (!scan || !Object.hasOwn(scan.bySlot || {}, slot)) return null;
  const self = scan.claude?.[slot];
  const kids = scan.bySlot[slot] || [];
  const procs = [
    ...(self ? [{ pid: self.pid, name: self.name || 'claude', cpu: self.cpu || 0, memKb: self.memKb || 0, ports: [] }] : []),
    ...kids.map(p => ({ pid: p.pid, name: p.name, cpu: p.cpu || 0, memKb: p.memKb || 0, ports: p.ports || [] })),
  ];
  return {
    running: !!self,
    cpu: procs.reduce((n, p) => n + p.cpu, 0),
    memKb: procs.reduce((n, p) => n + p.memKb, 0),
    procs,
  };
}

// pushPowerSample — add one scan to each session's CPU and memory history
// (keyed by session id, so a slot that gets a new session starts fresh).
// Sessions not in `agents` any more are dropped. Returns a new Map.
export function pushPowerSample(prev, scan, agents) {
  const next = new Map();
  for (const a of agents || []) {
    if (!a || a.status === 'empty') continue;
    const t = sessionTotals(scan, a.slot);
    const old = prev?.get(a.id) || { cpu: [], mem: [] };
    if (!t) { next.set(a.id, old); continue; }
    next.set(a.id, {
      cpu: [...old.cpu, t.cpu].slice(-HIST_MAX),
      mem: [...old.mem, t.memKb].slice(-HIST_MAX),
    });
  }
  return next;
}

const avgLast = (vals, n) => {
  const s = (vals || []).slice(-n);
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
};

// powerLines — the column's rows and its footer.
//   wd        parseWattchdog() data, MacPower.sample() data (source 'mc'), or null
//   wdState   'fresh' | 'stale' | 'gone'
//   agents    the fleet's agents (live ones are used)
//   selectedId  the selected session's id
//   scan      the latest ProcWatch result (or null before the first)
//   hist      pushPowerSample() Map
//   termApp   terminalAppName() — the app mc runs in, or null
//   width, rows  the space inside the column
// Returns { lines: [[{text, tone, bold?}]], footer: string }
export function powerLines({ wd, wdState, agents = [], selectedId, scan, hist, termApp, width = 42, rows = 30 }) {
  const W = Math.max(10, width | 0);
  const live = (agents || []).filter(a => a && a.status !== 'empty');
  const haveWd = !!wd && wdState !== 'gone';
  const own = haveWd && wd.source === 'mc';
  const sysW = haveWd && Number.isFinite(wd.systemWatts) ? wd.systemWatts : null;
  // 0508: mc's own reading has no per-app watts, so the sessions' ≈ watts are
  // their share of the whole Mac's CPU, applied to the whole Mac's watts.
  const app = !haveWd ? null
    : own ? (sysW != null && Number.isFinite(wd.cpuPercent) ? { name: 'Mac', watts: sysW, cpuPercent: wd.cpuPercent } : null)
    : findApp(wd, termApp);

  // A section label with a rule to the right edge.
  const rule = (label) => [
    { text: label, tone: 'white', bold: true },
    { text: ' ' + '─'.repeat(Math.max(0, W - stringWidth(label) - 1)), tone: 'faint' },
  ];

  // ===== SYSTEM: the whole Mac (Wattchdog) =====
  let sysTotal;           // always shown
  let sysChip = null;     // dropped early
  let sysBat = null;
  let sysHealth = null;   // dropped early
  if (sysW != null) {
    const w = `${sysW.toFixed(1)} W`;
    const room = Math.max(0, W - 6 - stringWidth(w) - 1);
    sysTotal = [
      { text: 'total ', tone: 'dim' }, { text: w, tone: 'green', bold: true },
      { text: ' ' + sparkLine(wd.systemHistory, room), tone: 'green' },
    ];
    if (Number.isFinite(wd.socWatts)) {
      sysChip = [{ text: `chip ${wd.socWatts.toFixed(1)} W · rest ${Math.max(0, sysW - wd.socWatts).toFixed(1)} W`, tone: 'dim' }];
    }
  } else if (haveWd) {
    sysTotal = [{ text: 'total —', tone: 'dim' }];
  } else {
    sysTotal = [{ text: 'reading the Mac\'s power…', tone: 'dim' }];
    sysChip = [{ text: "CPU and memory below are mc's own", tone: 'faint' }];
  }
  const b = haveWd ? wd.battery : null;
  if (b && Number.isFinite(b.percent)) {
    const state = wd.onBattery
      ? (fmtMins(b.minutesLeft) ? `${fmtMins(b.minutesLeft)} left` : 'on battery')
      : (b.isCharging ? 'charging' : 'on power');
    sysBat = [{ text: 'battery ', tone: 'dim' }, { text: `${Math.round(b.percent)}%`, tone: 'fg' }, { text: `  ${state}`, tone: 'dim' }];
    if (Number.isFinite(b.temperatureC)) sysBat.push({ text: `  ${Math.round(b.temperatureC)}°C`, tone: 'dim' });
    if (Number.isFinite(b.watts) && b.watts !== 0) sysBat.push({ text: `  ${sign(b.watts)}${Math.abs(b.watts).toFixed(2)} W`, tone: b.watts < 0 ? 'yellow' : 'green' });
    const extra = [];
    if (Number.isFinite(b.healthPercent)) extra.push(`health ${Math.round(b.healthPercent)}%`);
    if (Number.isFinite(b.cycleCount)) extra.push(`${b.cycleCount} cycles`);
    if (Number.isFinite(b.sessionWattHours) && b.sessionWattHours !== 0) extra.push(`${sign(b.sessionWattHours)}${Math.abs(b.sessionWattHours).toFixed(2)} Wh`);
    if (extra.length) sysHealth = [{ text: extra.join(' · '), tone: 'dim' }];
  }

  // ===== SESSION IMPACT: mc's sessions (mc's own scan) =====
  const sessionRows = [];   // { keep, parts }
  let together = null;      // the sessions' summed watts estimate
  let headline = null;      // always shown when there are sessions
  let totals = null;
  if (!scan) {
    sessionRows.push({ keep: true, parts: [{ text: 'process scan starting…', tone: 'dim' }] });
  } else if (!live.length) {
    sessionRows.push({ keep: true, parts: [{ text: 'no live sessions', tone: 'dim' }] });
  } else {
    const rowsData = live.map(a => {
      const t = sessionTotals(scan, a.slot);
      const h = hist?.get(a.id);
      const recent = h && h.cpu.length ? avgLast(h.cpu, 6) : (t ? t.cpu : 0);
      return { a, t, h, recent, est: t ? estimateWatts(app, t.cpu) : null };
    });
    const ests = rowsData.map(r => r.est).filter(v => v != null);
    together = ests.length ? Math.min(app?.watts ?? Infinity, ests.reduce((n, v) => n + v, 0)) : null;

    // The headline: the sessions' watts and their share of the Mac's. No
    // share is made up: it needs the sessions' watts and a Mac total above 0.
    if (together != null && sysW != null && sysW > 0) {
      const share = (together / sysW) * 100;
      const pct = share < 1 ? '<1%' : `${Math.round(share)}%`;
      const left = `≈ ${together.toFixed(2)} W of ${sysW.toFixed(1)} W `;
      const barW = Math.max(0, W - stringWidth(left) - stringWidth(pct) - 1);
      const fill = Math.min(barW, Math.round((barW * share) / 100));
      headline = [
        { text: '≈ ', tone: 'dim' }, { text: `${together.toFixed(2)} W`, tone: 'green', bold: true },
        { text: ` of ${sysW.toFixed(1)} W `, tone: 'dim' },
      ];
      if (barW >= 4) {
        headline.push({ text: '█'.repeat(fill), tone: 'green' }, { text: '░'.repeat(barW - fill), tone: 'faint' }, { text: ' ' });
      }
      headline.push({ text: pct, tone: 'green', bold: true });
    } else {
      headline = [{ text: '≈ — W', tone: 'faint' }, { text: '  share of the Mac unknown', tone: 'faint' }];
    }
    const scanned = rowsData.filter(r => r.t);
    const bits = [`${live.length} session${live.length === 1 ? '' : 's'}`];
    if (scanned.length) {
      bits.push(`cpu ${fmtPct(scanned.reduce((n, r) => n + r.t.cpu, 0))}`);
      bits.push(`mem ${fmtMem(scanned.reduce((n, r) => n + r.t.memKb, 0))}`);
    }
    totals = [{ text: bits.join(' · '), tone: 'dim' }];

    const shown = rowsData
      .filter(r => r.a.id === selectedId || (r.t && r.recent >= 1))
      .sort((x, y) => y.recent - x.recent);
    for (const r of shown) {
      const sel = r.a.id === selectedId;
      const label = clean(r.a.name || '—', NAME_COL - 2 - String(r.a.slot).length - 2);
      const head = `[${r.a.slot}] `;
      sessionRows.push({
        keep: sel,
        parts: [
          { text: head, tone: sel ? 'accent' : 'dim' },
          { text: pad(label, NAME_COL - stringWidth(head)), tone: sel ? 'white' : 'fg', bold: sel },
          { text: spark(r.h?.cpu.slice(-SESSION_SPARK), SESSION_SPARK), tone: 'green' },
          { text: padL(r.t ? fmtPct(r.t.cpu) : '—', 6), tone: 'fg' },
          { text: padL(fmtW(r.est), 6), tone: r.est == null ? 'faint' : 'green' },
        ],
      });
      if (sel && r.t) {
        const procs = [...r.t.procs].sort((x, y) => y.cpu - x.cpu).slice(0, 4);
        procs.forEach((p, i) => {
          const port = p.ports?.length ? ` :${p.ports[0]}` : '';
          const name = clean(`${p.name || '?'}${port}`, PROC_COL - 4);
          sessionRows.push({
            keep: true,
            parts: [
              { text: pad(` ${i === procs.length - 1 ? '└' : '├'} ${name}`, PROC_COL), tone: 'dim' },
              { text: padL(fmtPct(p.cpu), 6), tone: 'dim' },
              { text: padL(fmtW(estimateWatts(app, p.cpu)), 6), tone: 'faint' },
            ],
          });
        });
      }
    }
    const quiet = rowsData.filter(r => !shown.includes(r));
    const paused = live.filter(a => a.status === 'paused').length;
    const rest = [];
    if (quiet.length) rest.push(`${quiet.length} more under 1%`);
    if (paused) rest.push(`${paused} paused`);
    if (rest.length) sessionRows.push({ keep: false, parts: [{ text: rest.join(' · '), tone: 'dim' }] });
  }
  const colHead = [{ text: pad('session', NAME_COL) + pad('2 min', SESSION_SPARK) + padL('cpu', 6) + padL('≈ W', 6), tone: 'faint' }];
  const hasSessionTable = sessionRows.some(r => r.parts[0]?.text?.startsWith('['));

  // The selected session's graphs.
  const detail = [];
  const selAgent = live.find(a => a.id === selectedId);
  const selHist = selAgent ? hist?.get(selAgent.id) : null;
  if (selAgent && selHist && selHist.cpu.length) {
    const t = sessionTotals(scan, selAgent.slot);
    detail.push([{ text: `[${selAgent.slot}] ${clean(selAgent.name || '—', 20)}`, tone: 'dim', bold: true }, { text: '  last 5 min', tone: 'faint' }]);
    detail.push([{ text: 'cpu ', tone: 'dim' }, { text: spark(selHist.cpu.slice(-DETAIL_SPARK), DETAIL_SPARK), tone: 'green' }, { text: `  ${t ? fmtPct(t.cpu) : '—'}`, tone: 'fg' }]);
    detail.push([{ text: 'mem ', tone: 'dim' }, { text: spark(selHist.mem.slice(-DETAIL_SPARK), DETAIL_SPARK), tone: 'blue' }, { text: `  ${t ? fmtMem(t.memKb) : '—'}`, tone: 'fg' }]);
  }

  // The Mac's top apps (part of SYSTEM).
  const apps = [];
  if (haveWd && wd.topApps.length) {
    apps.push([{ text: 'top apps', tone: 'dim' }]);
    for (const a of wd.topApps.slice(0, 5)) {
      apps.push([
        { text: pad(clean(a.name, 11), 12), tone: 'fg' },
        { text: spark(a.history.slice(-8), 8), tone: 'green' },
        { text: padL(Number.isFinite(a.watts) ? `${a.watts.toFixed(2)} W` : '—', 9), tone: 'green', bold: true },
      ]);
      if (app && a === app && together != null) {
        apps.push([{ text: pad(' └ mc sessions', 20), tone: 'dim' }, { text: padL(`≈ ${together.toFixed(2)} W`, 9), tone: 'dim' }]);
      }
    }
  }

  // ===== fit the rows =====
  // Both section labels, the Mac's total, the sessions' headline and the
  // selected session (with its programs) always stay. The rest goes in this
  // order: top apps, the graphs, the chip and health lines, the other
  // sessions (quietest first), the battery, the totals, the gap, the column
  // labels.
  const blank = [{ text: '', tone: 'dim' }];
  const build = (o, sRows) => {
    const out = [rule('SYSTEM'), sysTotal];
    if (o.extra && sysChip) out.push(sysChip);
    if (o.battery && sysBat) out.push(sysBat);
    if (o.extra && sysHealth) out.push(sysHealth);
    if (o.apps && apps.length) out.push(...apps);
    if (o.blank) out.push(blank);
    out.push(rule('SESSION IMPACT'));
    if (headline) out.push(headline);
    if (o.totals && totals) out.push(totals);
    if (o.colHead && hasSessionTable) out.push(colHead);
    out.push(...sRows.map(r => r.parts));
    if (o.detail && detail.length) out.push(blank, ...detail);
    return out;
  };
  const max = Math.max(1, rows | 0);
  const o = { apps: true, detail: true, extra: true, battery: true, totals: true, blank: true, colHead: true };
  let sRows = sessionRows;
  let lines = build(o, sRows);
  for (const k of ['apps', 'detail', 'extra']) {
    if (lines.length <= max) break;
    o[k] = false;
    lines = build(o, sRows);
  }
  while (lines.length > max && sRows.some(r => !r.keep)) {
    const i = sRows.map(r => r.keep).lastIndexOf(false);
    sRows = sRows.filter((_, j) => j !== i);
    lines = build(o, sRows);
  }
  for (const k of ['battery', 'totals', 'blank', 'colHead']) {
    if (lines.length <= max) break;
    o[k] = false;
    lines = build(o, sRows);
  }
  if (lines.length > max) lines = lines.slice(0, max);

  // Every row fits the width (a last guard: cut part by part).
  lines = lines.map(parts => {
    let left = W;
    const out = [];
    for (const p of parts) {
      if (left <= 0) break;
      const t = trunc(p.text, left);
      left -= stringWidth(t);
      out.push({ ...p, text: t });
    }
    return out;
  });

  const footer = !haveWd ? 'no power reading yet'
    : own ? (sysW == null ? 'no battery gauge: watts unknown'
      : app ? "≈ W: CPU share of the Mac's watts"
      : '≈ after the second reading')
    : !termApp ? '≈ unknown: terminal app not detected'
    : !app ? `≈ unknown: ${clean(termApp, 12)} is not in the top 10`
    : `≈ an estimate: ${clean(termApp, 12)}'s watts by CPU`;
  return { lines, footer: trunc(footer, W) };
}
