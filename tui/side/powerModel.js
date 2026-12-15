// tui/side/powerModel.js — 0503: the power column's rows, as pure functions.
//
// Three sections: the whole Mac, the apps drawing the most, and the sessions.
//
//   SYSTEM ──────────────────────────────────  ← the whole Mac
//   total 14.2 W ▃▃▄▄▃▃▄▅▆▅▄▄▃▃▃▄▄▅▅▄▃▃▄▄▃      battery gauge, every 5 s
//   chip 9.5 W · rest 4.7 W                    (Wattchdog only)
//   cpu 26% ▂▃▅▆▅▃▂▂▃▅▆▅▃▂▂▃▅▆▅▃▂ 14 cores     0518: every 1 s
//   mem 19.3 of 24.0 GB · pressure normal      0518: every 1 s
//   compressed 7.8 GB, 3.0× · swap 3.6/4.0 GB  0518: every 1 s
//   battery 71%  3h41m left  32°C  −14.16 W
//   health 91% · 148 cycles · −6.84 Wh
//
//   APPS & SERVICES ─────────────────────────  ← 0518: top 10 by energy
//   by energy impact         cpu impact   ≈ W    impact (top's POWER), every
//   WindowServer ▂▃▅▆▅▃▂▂  37.7%   38.3  4.07     1 s on mains, 5 s on battery
//   Terminal     ▂▂▃▃▂▂▂▃  19.2%   19.3  2.05
//    └ mc sessions          12.0%   12.1  1.29
//
//   SESSION IMPACT ──────────────────────────  ← mc's sessions
//   ≈ 1.29 W of 14.2 W ██░░░░░░░░░░░░░░░░ 9%   ← the sessions' share
//   7 sessions · cpu 36% · mem 1.2 GB
//   mc itself: cpu 0.4% · 18 MB · reader 2.5%  ← mc, and the top it runs
//   session        2 min     cpu   mem   ≈ W
//   [1] api-server ▂▃▅▆▅▃▂▂  22%  547M  0.77
//   [2] web-app    ▁▂▅▇█▆▄▂  14%  320M  0.49   (selected: its programs below)
//    ├ node :5173            9.8%  200M  0.34
//    └ claude                3.4%  120M  0.12
//   5 more under 1% · 1 paused
//
//   [2] web-app  last 5 min
//   cpu ▁▁▂▂▅▇█▆▄▂▁▁▁▂▃▃▂▁▁▁▂▂▃▅▆▅▃▂▁▁  14%
//   mem ▅▅▅▅▅▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆  320M
//
// ≈ W, in order of preference:
//   Wattchdog fresh   the terminal app's watts, shared out by CPU
//   top running       the Mac's watts × (energy impact / the Mac's total)
//   mc's reading      the Mac's watts × (CPU / the Mac's CPU)
//   otherwise         "—"; nothing is made up
//
// Every row fits `width` cells; the whole list fits `rows`. What always
// stays, and what goes first, is listed at "fit the rows" below. Names from
// Wattchdog, top and the process scan are outside text: cleaned and cut.

import stringWidth from 'string-width';
import { sparkLine, trunc, humanize } from '../lib/format.js';
import { estimateWatts, findApp } from '../../server/wattchdog.mjs';
import { sessionTotals, pushPowerSample, buckets, avgSince, HIST_MS } from '../../server/powerFeed.mjs';

export { sessionTotals, pushPowerSample, HIST_MS };

const SESSION_SPARK = 8;    // 2 minutes: 15 s a column
const SESSION_COL_MS = 15_000;
const DETAIL_SPARK = 30;    // 5 minutes: 10 s a column
const DETAIL_COL_MS = 10_000;
const APP_SPARK = 6;        // 30 seconds: 5 s a column
const APP_COL_MS = 5_000;
const NAME_COL = 15;
const PROC_COL = NAME_COL + SESSION_SPARK;   // so the numbers line up
const APP_NAME = 15;
const RECENT_MS = 60_000;

const GB = 1024 ** 3;
const clean = (s, n) => trunc(humanize(String(s ?? '')).replace(/\s+/g, ' ').trim(), n);
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - stringWidth(s)));
const padL = (s, n) => ' '.repeat(Math.max(0, n - stringWidth(s))) + s;
const sign = (v) => (v < 0 ? '−' : '+');
const fmtW = (w) => (w == null ? '—' : w.toFixed(2));
const fmtPct = (v) => (v >= 10 ? `${Math.round(v)}%` : `${v.toFixed(1)}%`);
const fmtImpact = (v) => (v == null ? '—' : v >= 100 ? String(Math.round(v)) : v.toFixed(1));
function fmtMem(kb) {
  if (!Number.isFinite(kb)) return '—';
  const mb = kb / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}
// "547M", "1.2G": fits a 6-cell column.
function fmtMemShort(kb) {
  if (!Number.isFinite(kb)) return '—';
  const mb = kb / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)}G`;
  return `${Math.round(mb)}M`;
}
const fmtGB = (b) => (b >= 100 * GB ? (b / GB).toFixed(0) : (b / GB).toFixed(1));
function fmtMins(m) {
  if (!Number.isFinite(m) || m < 0) return null;
  const h = Math.floor(m / 60);
  return h ? `${h}h${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}
const spark = (vals, n) => padL(sparkLine(vals || [], n), n);

// powerLines — the column's rows and its footer.
//   wd        parseWattchdog() data, MacPower.sample() data (source 'mc'), or null
//   wdState   'fresh' | 'stale' | 'gone'
//   feed      PowerFeed.snapshot() (0518), or null: CPU, memory, top's apps,
//             and the sessions' 1 s scan and history
//   agents    the fleet's agents (live ones are used)
//   selectedId  the selected session's id
//   scan      the latest ProcWatch result (10 s): ports, and the sessions
//             when top has no sample
//   hist      pushPowerSample() Map built from `scan` (used with it)
//   termApp   terminalAppName() — the app mc runs in, or null
//   width, rows  the space inside the column
//   now       for the graphs' time buckets
// Returns { lines: [[{text, tone, bold?}]], footer: string }
export function powerLines({
  wd, wdState, feed = null, agents = [], selectedId, scan, hist, termApp, width = 42, rows = 30, now = Date.now(),
}) {
  const W = Math.max(10, width | 0);
  const live = (agents || []).filter(a => a && a.status !== 'empty');
  const haveWd = !!wd && wdState !== 'gone';
  const own = haveWd && wd.source === 'mc';
  const sysW = haveWd && Number.isFinite(wd.systemWatts) ? wd.systemWatts : null;

  // 0518: the sessions come from top's sample when there is one (1 s, with
  // energy impact); ProcWatch's 10 s scan otherwise. Ports always come from
  // ProcWatch (lsof).
  const useTop = !!feed?.scan;
  const sScan = useTop ? feed.scan : scan;
  const sHist = useTop ? feed.hist : hist;
  const totalPower = useTop && Number.isFinite(feed.top?.totalPower) && feed.top.totalPower > 0 ? feed.top.totalPower : null;
  const portsByPid = new Map();
  for (const list of Object.values(scan?.bySlot || {})) for (const p of list || []) if (p?.ports?.length) portsByPid.set(p.pid, p.ports);

  // ≈ W for a session or a program: { cpu, power }.
  const wdApp = haveWd && !own ? findApp(wd, termApp) : null;
  const ownCpuApp = own && sysW != null && Number.isFinite(wd.cpuPercent) ? { name: 'Mac', watts: sysW, cpuPercent: wd.cpuPercent } : null;
  const byImpact = !wdApp && !(haveWd && !own) && useTop && sysW != null && totalPower != null;
  const estFor = (t) => {
    if (!t) return null;
    if (haveWd && !own) return estimateWatts(wdApp, t.cpu);
    if (byImpact && Number.isFinite(t.power)) return sysW * Math.min(1, t.power / totalPower);
    if (ownCpuApp && !useTop) return estimateWatts(ownCpuApp, t.cpu);
    return null;
  };
  const capW = haveWd && !own ? wdApp?.watts : sysW;

  // A section label with a rule to the right edge.
  const rule = (label) => [
    { text: label, tone: 'white', bold: true },
    { text: ' ' + '─'.repeat(Math.max(0, W - stringWidth(label) - 1)), tone: 'faint' },
  ];

  // ===== SYSTEM: the whole Mac =====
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
    if (!feed?.cpu) sysChip = [{ text: "CPU and memory below are mc's own", tone: 'faint' }];
  }

  // 0518: the Mac's CPU, memory and compression (the feed, every 1 s).
  let sysCpu = null;
  const fc = feed?.cpu;
  if (fc && Number.isFinite(fc.percent)) {
    const pct = `${Math.round(fc.percent)}%`;
    const cores = fc.cores ? ` ${fc.cores} cores` : '';
    const room = Math.max(0, W - 4 - stringWidth(pct) - 1 - stringWidth(cores));
    sysCpu = [
      { text: 'cpu ', tone: 'dim' }, { text: pct, tone: fc.percent >= 80 ? 'yellow' : 'fg', bold: true },
      { text: ' ' + spark(fc.series, room), tone: 'green' },
      { text: cores, tone: 'faint' },
    ];
  }
  let sysMem = null;
  let sysComp = null;
  const m = feed?.mem;
  if (m && Number.isFinite(m.usedBytes)) {
    sysMem = [{ text: 'mem ', tone: 'dim' }, { text: fmtGB(m.usedBytes), tone: 'fg', bold: true }];
    if (Number.isFinite(m.totalBytes)) sysMem.push({ text: ` of ${fmtGB(m.totalBytes)} GB`, tone: 'dim' });
    else sysMem.push({ text: ' GB', tone: 'dim' });
    if (m.pressure) {
      sysMem.push({ text: ' · pressure ', tone: 'dim' },
        { text: m.pressure, tone: m.pressure === 'normal' ? 'green' : m.pressure === 'warning' ? 'yellow' : 'red' });
    }
    if (Number.isFinite(m.compressedBytes)) {
      const ratio = Number.isFinite(m.storedBytes) && m.compressedBytes > 0 ? m.storedBytes / m.compressedBytes : null;
      sysComp = [{ text: 'compressed ', tone: 'dim' }, { text: `${fmtGB(m.compressedBytes)} GB`, tone: 'fg' }];
      if (ratio != null && ratio >= 1) sysComp.push({ text: `, ${ratio.toFixed(1)}×`, tone: 'dim' });
      if (Number.isFinite(m.swapUsedBytes) && Number.isFinite(m.swapTotalBytes) && m.swapTotalBytes > 0) {
        const full = m.swapUsedBytes / m.swapTotalBytes;
        sysComp.push({ text: ' · swap ', tone: 'dim' },
          { text: `${fmtGB(m.swapUsedBytes)}/${fmtGB(m.swapTotalBytes)} GB`, tone: full >= 0.9 ? 'yellow' : 'dim' });
      }
    }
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

  // ===== SESSION IMPACT: mc's sessions =====
  const sessionRows = [];   // { keep, parts }
  let together = null;      // the sessions' summed watts estimate
  let togetherCpu = 0;
  let togetherPower = null;
  let headline = null;      // always shown when there are sessions
  let totals = null;
  if (!sScan) {
    sessionRows.push({ keep: true, parts: [{ text: 'process scan starting…', tone: 'dim' }] });
  } else if (!live.length) {
    sessionRows.push({ keep: true, parts: [{ text: 'no live sessions', tone: 'dim' }] });
  } else {
    const rowsData = live.map(a => {
      const t = sessionTotals(sScan, a.slot);
      const h = sHist?.get(a.id);
      const avg = h ? avgSince(h.t, h.cpu, now - RECENT_MS) : null;
      const recent = avg ?? (t ? t.cpu : 0);
      return { a, t, h, recent, est: estFor(t) };
    });
    const scanned = rowsData.filter(r => r.t);
    togetherCpu = scanned.reduce((n, r) => n + r.t.cpu, 0);
    if (scanned.some(r => r.t.power != null)) togetherPower = scanned.reduce((n, r) => n + (r.t.power || 0), 0);
    const ests = rowsData.map(r => r.est).filter(v => v != null);
    together = ests.length ? Math.min(capW ?? Infinity, ests.reduce((n, v) => n + v, 0)) : null;

    // The headline: the sessions' watts and their share of the Mac's. No
    // share is made up: it needs the sessions' watts and a Mac total above 0.
    // 0518: with no watts but top's scores, the share of the Mac's energy impact.
    const bar = (left, share) => {
      const pct = share < 1 ? '<1%' : `${Math.round(share)}%`;
      const barW = Math.max(0, W - stringWidth(left) - stringWidth(pct) - 1);
      const fill = Math.min(barW, Math.round((barW * share) / 100));
      const out = [];
      if (barW >= 4) out.push({ text: '█'.repeat(fill), tone: 'green' }, { text: '░'.repeat(barW - fill), tone: 'faint' }, { text: ' ' });
      out.push({ text: pct, tone: 'green', bold: true });
      return out;
    };
    if (together != null && sysW != null && sysW > 0) {
      const share = (together / sysW) * 100;
      headline = [
        { text: '≈ ', tone: 'dim' }, { text: `${together.toFixed(2)} W`, tone: 'green', bold: true },
        { text: ` of ${sysW.toFixed(1)} W `, tone: 'dim' },
        ...bar(`≈ ${together.toFixed(2)} W of ${sysW.toFixed(1)} W `, share),
      ];
    } else if (togetherPower != null && totalPower != null && !(haveWd && !own)) {
      const share = Math.min(100, (togetherPower / totalPower) * 100);
      const left = `impact ${fmtImpact(togetherPower)} of ${fmtImpact(totalPower)} `;
      headline = [
        { text: 'impact ', tone: 'dim' }, { text: fmtImpact(togetherPower), tone: 'green', bold: true },
        { text: ` of ${fmtImpact(totalPower)} `, tone: 'dim' },
        ...bar(left, share),
      ];
    } else {
      headline = [{ text: '≈ — W', tone: 'faint' }, { text: '  share of the Mac unknown', tone: 'faint' }];
    }
    const bits = [`${live.length} session${live.length === 1 ? '' : 's'}`];
    if (scanned.length) {
      bits.push(`cpu ${fmtPct(togetherCpu)}`);
      bits.push(`mem ${fmtMem(scanned.reduce((n, r) => n + r.t.memKb, 0))}`);
    }
    totals = [{ text: bits.join(' · '), tone: 'dim' }];

    const shown = rowsData
      .filter(r => r.a.id === selectedId || (r.t && r.recent >= 1))
      .sort((x, y) => y.recent - x.recent);
    for (const r of shown) {
      const sel = r.a.id === selectedId;
      const head = `[${r.a.slot}] `;
      const label = clean(r.a.name || '—', Math.max(1, NAME_COL - stringWidth(head) - 1));
      sessionRows.push({
        keep: sel,
        parts: [
          { text: head, tone: sel ? 'accent' : 'dim' },
          { text: pad(label, NAME_COL - stringWidth(head)), tone: sel ? 'white' : 'fg', bold: sel },
          { text: spark(r.h ? buckets(r.h.t, r.h.cpu, now, SESSION_SPARK, SESSION_COL_MS) : [], SESSION_SPARK), tone: 'green' },
          { text: padL(r.t ? fmtPct(r.t.cpu) : '—', 6), tone: 'fg' },
          { text: padL(r.t ? fmtMemShort(r.t.memKb) : '—', 6), tone: 'blue' },
          { text: padL(fmtW(r.est), 6), tone: r.est == null ? 'faint' : 'green' },
        ],
      });
      if (sel && r.t) {
        const procs = [...r.t.procs].sort((x, y) => y.cpu - x.cpu).slice(0, 4);
        procs.forEach((p, i) => {
          const ports = p.ports?.length ? p.ports : (portsByPid.get(p.pid) || []);
          const port = ports.length ? ` :${ports[0]}` : '';
          const name = clean(`${p.name || '?'}${port}`, PROC_COL - 4);
          sessionRows.push({
            keep: true,
            parts: [
              { text: pad(` ${i === procs.length - 1 ? '└' : '├'} ${name}`, PROC_COL), tone: 'dim' },
              { text: padL(fmtPct(p.cpu), 6), tone: 'dim' },
              { text: padL(fmtMemShort(p.memKb), 6), tone: 'dim' },
              { text: padL(fmtW(estFor(p)), 6), tone: 'faint' },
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
  const colHead = [{ text: pad('session', NAME_COL) + pad('2 min', SESSION_SPARK) + padL('cpu', 6) + padL('mem', 6) + padL('≈ W', 6), tone: 'faint' }];
  const hasSessionTable = sessionRows.some(r => r.parts[0]?.text?.startsWith('['));

  // 0518: mc's own cost, and the top it runs to read the apps.
  let mcSelf = null;
  const s = feed?.self;
  if (useTop && s && Number.isFinite(s.cpu)) {
    const bits = [`cpu ${fmtPct(s.cpu)}`];
    if (Number.isFinite(s.memBytes)) bits.push(fmtMem(s.memBytes / 1024));
    if (Number.isFinite(s.readerCpu)) bits.push(`reader ${fmtPct(s.readerCpu)}`);
    mcSelf = [{ text: 'mc itself: ', tone: 'faint' }, { text: bits.join(' · '), tone: 'faint' }];
  }

  // The selected session's graphs.
  const detail = [];
  const selAgent = live.find(a => a.id === selectedId);
  const selHist = selAgent ? sHist?.get(selAgent.id) : null;
  if (selAgent && selHist && selHist.cpu.length) {
    const t = sessionTotals(sScan, selAgent.slot);
    detail.push([{ text: `[${selAgent.slot}] ${clean(selAgent.name || '—', 20)}`, tone: 'dim', bold: true }, { text: '  last 5 min', tone: 'faint' }]);
    detail.push([{ text: 'cpu ', tone: 'dim' }, { text: spark(buckets(selHist.t, selHist.cpu, now, DETAIL_SPARK, DETAIL_COL_MS), DETAIL_SPARK), tone: 'green' }, { text: `  ${t ? fmtPct(t.cpu) : '—'}`, tone: 'fg' }]);
    detail.push([{ text: 'mem ', tone: 'dim' }, { text: spark(buckets(selHist.t, selHist.mem, now, DETAIL_SPARK, DETAIL_COL_MS), DETAIL_SPARK), tone: 'blue' }, { text: `  ${t ? fmtMemShort(t.memKb) : '—'}`, tone: 'fg' }]);
  }

  // ===== APPS & SERVICES: the Mac's top 10 =====
  const appRows = [];       // the app rows, best first (trimmed from the end)
  let appHead = null;       // the column labels
  let appNote = null;       // one line instead of rows (waiting / none)
  if (haveWd && !own && wd.topApps.length) {
    // Wattchdog: real watts per app (the kernel's coalitions).
    appHead = [{ text: pad('by watts (Wattchdog)', APP_NAME + APP_SPARK + 6) + padL('W', 9), tone: 'faint' }];
    for (const a of wd.topApps.slice(0, 10)) {
      const rowsOut = [[
        { text: pad(clean(a.name, APP_NAME - 1), APP_NAME), tone: 'fg' },
        { text: spark(a.history.slice(-APP_SPARK), APP_SPARK), tone: 'green' },
        { text: padL(Number.isFinite(a.cpuPercent) ? fmtPct(a.cpuPercent) : '', 6), tone: 'dim' },
        { text: padL(Number.isFinite(a.watts) ? `${a.watts.toFixed(2)} W` : '—', 9), tone: 'green', bold: true },
      ]];
      if (wdApp && a === wdApp && together != null) {
        rowsOut.push([{ text: pad(' └ mc sessions', APP_NAME + APP_SPARK + 6), tone: 'dim' }, { text: padL(`≈ ${together.toFixed(2)} W`, 9), tone: 'dim' }]);
      }
      appRows.push(rowsOut);
    }
  } else if (feed?.apps?.length) {
    const showW = sysW != null && totalPower != null;
    appHead = [{ text: pad('by energy impact', APP_NAME + APP_SPARK) + padL('cpu', 6) + padL('impact', 7) + (showW ? padL('≈ W', 6) : ''), tone: 'faint' }];
    for (const a of feed.apps) {
      // The 5 s average: the number the list is ranked on, so the shown
      // numbers and the order agree.
      const imp = Number.isFinite(a.avgPower) ? a.avgPower : (a.power || 0);
      const w = showW ? sysW * Math.min(1, imp / totalPower) : null;
      const rowsOut = [[
        { text: pad(clean(a.name, APP_NAME - 1), APP_NAME), tone: a.hasMc ? 'white' : 'fg' },
        { text: spark(buckets(a.t, a.series, now, APP_SPARK, APP_COL_MS), APP_SPARK), tone: 'green' },
        { text: padL(fmtPct(a.cpu || 0), 6), tone: 'dim' },
        { text: padL(fmtImpact(imp), 7), tone: 'green', bold: true },
        ...(showW ? [{ text: padL(fmtW(w), 6), tone: 'green' }] : []),
      ]];
      if (a.hasMc && useTop && togetherPower != null && live.length) {
        rowsOut.push([
          { text: pad(' └ mc sessions', APP_NAME + APP_SPARK), tone: 'dim' },
          { text: padL(fmtPct(togetherCpu), 6), tone: 'dim' },
          { text: padL(fmtImpact(togetherPower), 7), tone: 'dim' },
          ...(showW ? [{ text: padL(fmtW(together), 6), tone: 'dim' }] : []),
        ]);
      }
      appRows.push(rowsOut);
    }
  } else if (feed?.top?.available) {
    const sec = feed.top.sec || (feed.mac?.onBattery ? 5 : 1);
    appNote = [{ text: `reading every app's energy… (${sec} s)`, tone: 'faint' }];
  }
  const haveApps = appRows.length > 0 || !!appNote;

  // ===== fit the rows =====
  // Always stay: the section labels, the Mac's total, the sessions' headline
  // and the selected session (with its programs). The rest goes in this
  // order: the selected session's graphs, the chip and health lines, mc's own
  // line, the apps past the 5th, the other sessions (quietest first), the
  // battery, the totals, the gaps, the column labels, the apps past the 3rd,
  // the apps section, then the compression, memory and CPU lines.
  const blank = [{ text: '', tone: 'dim' }];
  const build = (o, sRows) => {
    const out = [rule('SYSTEM'), sysTotal];
    if (o.extra && sysChip) out.push(sysChip);
    if (o.cpu && sysCpu) out.push(sysCpu);
    if (o.mem && sysMem) out.push(sysMem);
    if (o.comp && sysComp) out.push(sysComp);
    if (o.battery && sysBat) out.push(sysBat);
    if (o.extra && sysHealth) out.push(sysHealth);
    if (o.apps > 0 && haveApps) {
      if (o.blank) out.push(blank);
      out.push(rule('APPS & SERVICES'));
      if (appNote) out.push(appNote);
      else {
        if (o.colHead && appHead) out.push(appHead);
        for (const group of appRows.slice(0, o.apps)) out.push(...group);
      }
    }
    if (o.blank) out.push(blank);
    out.push(rule('SESSION IMPACT'));
    if (headline) out.push(headline);
    if (o.totals && totals) out.push(totals);
    if (o.self && mcSelf) out.push(mcSelf);
    if (o.colHead && hasSessionTable) out.push(colHead);
    out.push(...sRows.map(r => r.parts));
    if (o.detail && detail.length) out.push(blank, ...detail);
    return out;
  };
  const max = Math.max(1, rows | 0);
  const o = { apps: 10, detail: true, extra: true, self: true, cpu: true, mem: true, comp: true, battery: true, totals: true, blank: true, colHead: true };
  let sRows = sessionRows;
  let lines = build(o, sRows);
  const step = (fn) => { if (lines.length > max) { fn(); lines = build(o, sRows); } };
  step(() => { o.detail = false; });
  step(() => { o.extra = false; });
  step(() => { o.self = false; });
  while (lines.length > max && o.apps > 5 && appRows.length > 5) { o.apps -= 1; lines = build(o, sRows); }
  while (lines.length > max && sRows.some(r => !r.keep)) {
    const i = sRows.map(r => r.keep).lastIndexOf(false);
    sRows = sRows.filter((_, j) => j !== i);
    lines = build(o, sRows);
  }
  for (const k of ['battery', 'totals', 'blank', 'colHead']) step(() => { o[k] = false; });
  while (lines.length > max && o.apps > 3 && appRows.length > 3) { o.apps -= 1; lines = build(o, sRows); }
  step(() => { o.apps = 0; });
  for (const k of ['comp', 'mem', 'cpu']) step(() => { o[k] = false; });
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

  const footer = !haveWd ? (useTop ? 'no watts yet: impact is top\'s energy score' : 'no power reading yet')
    : own ? (sysW == null ? (useTop ? 'no battery gauge: impact only, no watts' : 'no battery gauge: watts unknown')
      : byImpact ? "≈ W: share of the Mac's energy impact"
      : ownCpuApp && !useTop ? "≈ W: CPU share of the Mac's watts"
      : '≈ after the second reading')
    : !termApp ? '≈ unknown: terminal app not detected'
    : !wdApp ? `≈ unknown: ${clean(termApp, 12)} is not in the top 10`
    : `≈ an estimate: ${clean(termApp, 12)}'s watts by CPU`;
  return { lines, footer: trunc(footer, W) };
}
