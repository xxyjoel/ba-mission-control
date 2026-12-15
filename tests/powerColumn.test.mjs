// tests/powerColumn.test.mjs — 0503: the power column.
//
// Pins: the Wattchdog reader keeps the power numbers and drops accessory
// names; it reads the file only when it changed; the watts estimate is a
// capped CPU share of the terminal app and "—" when it cannot be made; every
// row fits the column at every height; the selected session is never dropped.
// 0518: the Mac's CPU, memory and compression; the top 10 apps by energy
// impact; each session's ≈ W as its share of the Mac's energy impact; what
// goes first when the column is short.

import test from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import {
  parseWattchdog, readWattchdog, wattchdogState, terminalAppName, findApp, estimateWatts,
  WATTCHDOG_STALE_MS, WATTCHDOG_GONE_MS,
} from '../server/wattchdog.mjs';
import { powerLines, pushPowerSample, sessionTotals, HIST_MS } from '../tui/side/powerModel.js';
import { ProcWatch } from '../server/procTree.mjs';

const NOW = Date.parse('2026-12-08T18:00:00Z');
const snapshot = (over = {}) => JSON.stringify({
  takenAt: new Date(NOW - 2000).toISOString(),
  systemWatts: 14.2,
  socWatts: 9.5,
  systemHistory: [10, 12, 14, 13, 15],
  onBattery: true,
  batteryPercent: 71,
  battery: { percent: 71, isCharging: false, externalConnected: false, minutesLeft: 221, watts: -14.16, temperatureC: 32.4, cycleCount: 148, healthPercent: 91, sessionWattHours: -6.84 },
  topApps: [
    { name: 'Xcode', watts: 2.65, cpuPercent: 40, history: [1, 2, 3], services: [{ name: 'secret-service', count: 1, cpuPercent: 1, watts: 0.1 }] },
    { name: 'Ghostty', watts: 1.8, cpuPercent: 50, history: [1, 1, 2] },
    { name: 'Evil\x1b]52;c;ZXZpbA==\x07App', watts: 0.5, cpuPercent: 3, history: [] },
  ],
  accessories: [{ name: "Someone's AirPods", batteryPercent: 80 }],
  ...over,
});

test('parseWattchdog keeps the power numbers and drops accessories and services', () => {
  const d = parseWattchdog(snapshot());
  assert.equal(d.systemWatts, 14.2);
  assert.equal(d.socWatts, 9.5);
  assert.equal(d.battery.minutesLeft, 221);
  assert.equal(d.topApps.length, 3);
  assert.equal(d.takenAtMs, NOW - 2000);
  const text = JSON.stringify(d);
  assert.doesNotMatch(text, /AirPods|accessor/i, 'accessory names never kept');
  assert.doesNotMatch(text, /secret-service|services/, 'per-app services not kept');
  assert.ok(!/[\x00-\x1f\x7f]/.test(d.topApps[2].name), 'app names cleaned');
});

test('parseWattchdog: bad or foreign text gives null, never a throw', () => {
  for (const t of ['', 'nope', '[]', 'null', '{"x":1}', '{"systemWatts":"9"}']) {
    assert.equal(parseWattchdog(t), null, t);
  }
});

test('readWattchdog reads the file only when its mtime moved', async () => {
  let reads = 0;
  let mtimeMs = 1;
  const opts = { statFn: async () => ({ mtimeMs }), readFn: async () => { reads++; return snapshot(); } };
  const a = await readWattchdog(null, opts);
  const b = await readWattchdog(a, opts);
  assert.equal(b, a, 'same object when unchanged');
  assert.equal(reads, 1);
  mtimeMs = 2;
  const c = await readWattchdog(b, opts);
  assert.equal(reads, 2);
  assert.notEqual(c, b);
  const gone = await readWattchdog(c, { statFn: async () => { throw new Error('ENOENT'); } });
  assert.equal(gone.data, null);
  // Still missing: the same object, so App skips the render (no redraw every
  // 5 s on a Mac without Wattchdog).
  const still = await readWattchdog(gone, { statFn: async () => { throw new Error('ENOENT'); } });
  assert.equal(still, gone);
  const unreadable = await readWattchdog(gone, { statFn: async () => ({ mtimeMs: 9 }), readFn: async () => { throw new Error('EACCES'); } });
  assert.equal(unreadable, gone);
});

test('wattchdogState: fresh, stale, gone from the snapshot clock', () => {
  const d = parseWattchdog(snapshot());
  assert.equal(wattchdogState(d, NOW), 'fresh');
  assert.equal(wattchdogState(d, NOW - 2000 + WATTCHDOG_STALE_MS), 'stale');
  assert.equal(wattchdogState(d, NOW - 2000 + WATTCHDOG_GONE_MS), 'gone');
  assert.equal(wattchdogState(null, NOW), 'gone');
});

test('terminalAppName maps TERM_PROGRAM to the app name Wattchdog uses', () => {
  assert.equal(terminalAppName({ TERM_PROGRAM: 'ghostty' }), 'Ghostty');
  assert.equal(terminalAppName({ TERM_PROGRAM: 'Apple_Terminal' }), 'Terminal');
  assert.equal(terminalAppName({ TERM_PROGRAM: 'iTerm.app' }), 'iTerm2');
  assert.equal(terminalAppName({ TERM_PROGRAM: 'tmux' }), null);
  assert.equal(terminalAppName({}), null);
});

test('estimateWatts: a CPU share of the app, capped at the app, null when unknown', () => {
  const app = findApp(parseWattchdog(snapshot()), 'ghostty');
  assert.equal(app.name, 'Ghostty');
  assert.equal(estimateWatts(app, 25), 0.9);
  assert.equal(estimateWatts(app, 500), 1.8, 'share capped at 1');
  assert.equal(estimateWatts(null, 25), null);
  assert.equal(estimateWatts({ ...app, cpuPercent: 0 }, 25), null);
  assert.equal(estimateWatts(app, NaN), null);
});

// --- the process scan and the history ---

const agents = [
  { id: 'a1', slot: 2, name: 'api-server', status: 'working' },
  { id: 'a2', slot: 3, name: 'web-app', status: 'idle' },
  { id: 'a3', slot: 4, name: 'quiet', status: 'paused' },
  { id: 'e', slot: 5, status: 'empty' },
];
// ProcWatch's 10 s scan (ps + lsof): ports, and the sessions when top has none.
const scan = {
  bySlot: {
    2: [{ pid: 21, name: 'node', cpu: 9.8, memKb: 200_000, ports: [5173], depth: 1 }, { pid: 22, name: 'esbuild', cpu: 1, memKb: 10_000, ports: [], depth: 2 }],
    3: [],
    4: [],
  },
  claude: {
    2: { pid: 20, name: 'claude', cpu: 3.4, memKb: 300_000 },
    3: { pid: 30, name: 'claude', cpu: 12, memKb: 250_000 },
    4: { pid: 40, name: 'claude', cpu: 0, memKb: 100_000 },
  },
  ports: {},
  orphans: [],
};

test('ProcWatch reports claude itself per slot, apart from its descendants', () => {
  const procs = new Map([
    [20, { pid: 20, ppid: 1, cpu: 3.4, memKb: 300, name: 'claude' }],
    [21, { pid: 21, ppid: 20, cpu: 9.8, memKb: 200, name: 'node' }],
  ]);
  const r = new ProcWatch().apply(procs, new Map(), [{ slot: 2, id: 'a1', name: 'x', pid: 20 }, { slot: 3, id: 'a2', name: 'y', pid: 99 }]);
  assert.deepEqual(r.claude[2], { pid: 20, name: 'claude', cpu: 3.4, memKb: 300 });
  assert.equal(r.claude[3], undefined, 'no claude entry when its process is gone');
  assert.deepEqual(r.bySlot[2].map(p => p.pid), [21]);
});

test('sessionTotals adds claude and everything under it; energy only when the scan has it', () => {
  const t = sessionTotals(scan, 2);
  assert.equal(Math.round(t.cpu * 10) / 10, 14.2);
  assert.equal(t.memKb, 510_000);
  assert.equal(t.procs.length, 3);
  assert.equal(t.power, null, "ProcWatch's scan has no energy");
  assert.equal(sessionTotals(topScan, 2).power, 14.6);
  assert.equal(sessionTotals(scan, 9), null, 'not scanned');
  assert.equal(sessionTotals(null, 2), null);
});

test('pushPowerSample keeps HIST_MS of samples per session id and drops ended sessions', () => {
  let h = new Map();
  // 7 minutes of 1 s samples: only the last 5 minutes stay.
  for (let i = 0; i < 420; i++) h = pushPowerSample(h, scan, agents, NOW - (419 - i) * 1000);
  const a1 = h.get('a1');
  assert.equal(a1.t.length, HIST_MS / 1000 + 1);
  assert.ok(a1.t[0] >= NOW - HIST_MS);
  assert.equal(a1.cpu.length, a1.t.length);
  assert.equal(a1.mem.length, a1.t.length);
  assert.equal(h.has('e'), false, 'empty slots get no history');
  h = pushPowerSample(h, scan, agents.filter(a => a.id !== 'a2'), NOW + 1000);
  assert.equal(h.has('a2'), false, 'an ended session is dropped');
  // A new session in the same slot starts fresh (keyed by id, not slot).
  h = pushPowerSample(h, scan, [{ id: 'new', slot: 2, name: 'n', status: 'idle' }], NOW + 2000);
  assert.equal(h.get('new').cpu.length, 1);
});

// --- the rows ---

// 0518: the feed's snapshot. top's 1 s scan with energy impact per process,
// the Mac's CPU and memory, and the top 10 apps. The Mac's total energy
// impact is 100, so a session's ≈ W is its impact % of the Mac's 20 W.
const topScan = {
  bySlot: {
    2: [{ pid: 21, name: 'node', cpu: 9.8, memKb: 200_000, power: 10, ports: [], depth: 1 }, { pid: 22, name: 'esbuild', cpu: 1, memKb: 10_000, power: 1, ports: [], depth: 2 }],
    3: [],
    4: [],
  },
  claude: {
    2: { pid: 20, name: 'claude', cpu: 3.4, memKb: 300_000, power: 3.6 },
    3: { pid: 30, name: 'claude', cpu: 12, memKb: 250_000, power: 12.4 },
    4: { pid: 40, name: 'claude', cpu: 0, memKb: 100_000, power: 0 },
  },
};
const APP_NAMES = ['WindowServer', 'Terminal', 'Google Chrome', 'Mail', 'Spotlight', 'coreaudiod', 'bluetoothd', 'Finder', 'Music', 'Notes'];
const feedApps = () => APP_NAMES.map((name, i) => ({
  name, power: 30 - i * 3, avgPower: 30 - i * 3, cpu: 29 - i * 3, memBytes: 100 * 2 ** 20, count: 1,
  hasMc: name === 'Terminal', t: [NOW - 2000, NOW - 1000, NOW], series: [20, 25, 30 - i * 3],
}));
const GiB = 1024 ** 3;
const feedMem = (over = {}) => ({
  totalBytes: 24 * GiB, usedBytes: 19.3 * GiB, appBytes: 8.4 * GiB, wiredBytes: 3.1 * GiB,
  compressedBytes: 7.8 * GiB, storedBytes: 23.4 * GiB, cachedBytes: 3.8 * GiB,
  swapTotalBytes: 4 * GiB, swapUsedBytes: 3.6 * GiB, pressure: 'normal', ...over,
});
function feedSnap(over = {}) {
  let hist = new Map();
  for (let i = 0; i < 30; i++) hist = pushPowerSample(hist, topScan, agents, NOW - (29 - i) * 1000);
  return {
    takenAtMs: NOW, mode: 'auto', mac: null,
    cpu: { percent: 26, cores: 14, series: [10, 20, 26] },
    mem: feedMem(),
    top: { available: true, running: true, sec: 1, takenAtMs: NOW, totalPower: 100 },
    self: { cpu: 0.4, memBytes: 18 * 2 ** 20, power: 0.4, readerCpu: 7.3, readerPower: 7.3 },
    apps: feedApps(), scan: topScan, hist, ...over,
  };
}

const text = (parts) => parts.map(p => p.text).join('');
function lines(over = {}) {
  let hist = new Map();
  for (let i = 0; i < 20; i++) hist = pushPowerSample(hist, scan, agents, NOW - (19 - i) * 10_000);
  const wd = parseWattchdog(snapshot());
  return powerLines({
    wd, wdState: 'fresh', agents, selectedId: 'a1', scan, hist, termApp: 'Ghostty', width: 42, rows: 40, now: NOW, ...over,
  });
}
const at = (over) => lines(over).lines.map(text).join('\n');

// 0508: mc's own reading (server/macPower.mjs): the Mac's watts and battery,
// no chip or per-app watts.
const ownReading = (over = {}) => ({
  source: 'mc', takenAtMs: NOW, systemWatts: 20, socWatts: null, systemHistory: [18, 19, 20],
  onBattery: true, batteryPercent: 37,
  battery: { percent: 37, isCharging: false, externalConnected: false, minutesLeft: 32, watts: -20, temperatureC: 34, cycleCount: 227, healthPercent: 82, sessionWattHours: -0.5 },
  topApps: [], cpuPercent: 200, ...over,
});
// mc's own reading with top's sample: what this Mac shows without Wattchdog.
const mine = (over = {}) => lines({ wd: ownReading(), wdState: 'fresh', feed: feedSnap(), rows: 60, ...over });
const mineAt = (over) => mine(over).lines.map(text).join('\n');

test("0518 mc's own reading with top: SYSTEM, APPS & SERVICES, SESSION IMPACT, in that order", () => {
  const { lines: ls, footer } = mine();
  const all = ls.map(text).join('\n');
  assert.match(text(ls[0]), /^SYSTEM ─+$/);
  assert.match(all, /^SYSTEM ─+\ntotal 20\.0 W[^\n]*\ncpu 26% [^\n]* 14 cores\nmem 19\.3 of 24\.0 GB · pressure normal\ncompressed 7\.8 GB, 3\.0× · swap 3\.6\/4\.0 GB\nbattery 37%/m);
  const iSys = all.indexOf('SYSTEM'), iApps = all.indexOf('APPS & SERVICES'), iImp = all.indexOf('SESSION IMPACT');
  assert.ok(iSys < iApps && iApps < iImp, 'the Mac, then its apps, then the sessions');
  // The top 10, by energy impact, each with ≈ W = its share of 100 × 20 W.
  assert.match(all, /APPS & SERVICES ─+\nby energy impact +cpu +impact +≈ W\nWindowServer +\S+ +29% +30\.0 +6\.00\n/);
  for (const n of APP_NAMES) assert.match(all, new RegExp(`^${n}`, 'm'), `${n} listed`);
  // mc runs inside Terminal: its sessions' share sits under it.
  assert.match(all, /^Terminal .*\n └ mc sessions +26% +27\.0 +5\.40$/m);
  // The sessions: 14.6 + 12.4 + 0 = 27 of 100 → 27% of 20 W = 5.40 W.
  assert.match(all, /SESSION IMPACT ─+\n≈ 5\.40 W of 20\.0 W █+░+ 27%\n3 sessions · cpu 26% · mem 840 MB\nmc itself: cpu 0\.4% · 18 MB · reader 7\.3%\nsession +2 min +cpu +mem +≈ W\n/);
  assert.match(all, /^\[2\] api-server .* 14% +498M +2\.92$/m);
  assert.match(all, /^\[3\] web-app .* 12% +244M +2\.48$/m);
  // Ports still come from ProcWatch's scan, matched by pid.
  assert.match(all, /├ node :5173 +9\.8% +195M +2\.00/);
  assert.match(all, /1 more under 1% · 1 paused/);
  assert.match(all, /\[2\] api-server {2}last 5 min\ncpu .* 14%\nmem .* 498M/);
  assert.equal(footer, "≈ W: share of the Mac's energy impact");
  assert.doesNotMatch(all + footer, /Wattchdog|NaN|undefined|null|Infinity/);
});

test('0518 memory pressure and a nearly full swap are coloured; no memory reading draws no memory rows', () => {
  const tone = (ls, re) => ls.find(l => re.test(text(l)));
  const warn = mine({ feed: feedSnap({ mem: feedMem({ pressure: 'warning' }) }) }).lines;
  assert.equal(tone(warn, /^mem /).find(p => p.text === 'warning').tone, 'yellow');
  const crit = mine({ feed: feedSnap({ mem: feedMem({ pressure: 'critical' }) }) }).lines;
  assert.equal(tone(crit, /^mem /).find(p => p.text === 'critical').tone, 'red');
  assert.equal(tone(crit, /^compressed /).find(p => /GB$/.test(p.text) && p.text.includes('/')).tone, 'yellow', '3.6 of 4 GB swap is 90%');
  const none = mineAt({ feed: feedSnap({ mem: null, cpu: null }) });
  assert.doesNotMatch(none, /^(mem \d|compressed|cpu \d)/m);
});

test('0518 top has no sample yet: a waiting line for the apps; the sessions use the 10 s scan', () => {
  const { lines: ls, footer } = mine({ feed: feedSnap({ scan: null, apps: [], hist: new Map(), self: null, top: { available: true, running: true, sec: null, takenAtMs: null, totalPower: null } }) });
  const all = ls.map(text).join('\n');
  assert.match(all, /APPS & SERVICES ─+\nreading every app's energy… \(5 s\)|APPS & SERVICES ─+\nreading every app's energy… \(1 s\)/);
  // ProcWatch's scan, ≈ W by CPU share (0508): 14% of 200% × 20 W.
  assert.match(all, /^\[2\] api-server .* 14% +498M +1\.42$/m);
  assert.doesNotMatch(all, /mc itself/);
  assert.equal(footer, "≈ W: CPU share of the Mac's watts");
});

test('0518 no top (not a Mac): no apps section, the rest as before', () => {
  const all = mineAt({ feed: feedSnap({ scan: null, apps: [], hist: new Map(), self: null, top: { available: false, running: false } }) });
  assert.doesNotMatch(all, /APPS & SERVICES|reading every app/);
  assert.match(all, /SESSION IMPACT/);
});

test('0518 no battery gauge (a desktop Mac): impact scores, no watts made up', () => {
  const { lines: ls, footer } = mine({ wd: ownReading({ systemWatts: null, battery: null, onBattery: false }) });
  const all = ls.map(text).join('\n');
  assert.match(all, /^SYSTEM ─+\ntotal —/);
  assert.match(all, /by energy impact +cpu +impact\nWindowServer +\S+ +29% +30\.0\n/, 'no ≈ W column');
  assert.match(all, /SESSION IMPACT ─+\nimpact 27\.0 of 100 █+░+ 27%/);
  assert.match(all, /^\[2\] api-server .* 14% +498M +—$/m);
  assert.equal(footer, 'no battery gauge: impact only, no watts');
});

test('0518 Wattchdog fresh: its per-app watts win; sessions still refresh from top', () => {
  const { lines: ls, footer } = lines({ feed: feedSnap(), rows: 60 });
  const all = ls.map(text).join('\n');
  assert.match(all, /APPS & SERVICES ─+\nby watts \(Wattchdog\) +W\nXcode +\S+ +40% +2\.65 W\nGhostty .*\n └ mc sessions +≈ \d\.\d\d W/);
  assert.doesNotMatch(all, /WindowServer/, "top's apps are not mixed in");
  assert.match(all, /chip 9\.5 W · rest 4\.7 W/);
  // ≈ W stays Ghostty's watts shared by CPU; the CPU is top's.
  assert.match(all, /^\[2\] api-server .* 14% +498M +0\.51$/m);
  assert.match(footer, /an estimate: Ghostty's watts by CPU/);
});

test('every row fits the width and the list fits the rows, at every size', () => {
  const kinds = {
    wattchdog: (o) => lines(o),
    mine: (o) => mine(o),
    nothing: (o) => lines({ wd: null, wdState: 'gone', ...o }),
  };
  for (const [kind, make] of Object.entries(kinds)) {
    for (const width of [10, 20, 30, 42, 60]) {
      for (let rows = 1; rows <= 60; rows++) {
        const { lines: ls, footer } = make({ width, rows });
        const tag = `${kind} w${width} r${rows}`;
        assert.ok(ls.length <= rows, `${tag}: ${ls.length} rows`);
        for (const l of ls) assert.ok(stringWidth(text(l)) <= width, `${tag}: ${JSON.stringify(text(l))}`);
        assert.ok(stringWidth(footer) <= width);
        const all = ls.map(text).join('\n');
        if (rows >= 4) {
          assert.match(text(ls[0]), /^SYSTEM/, tag);
          assert.match(all, /\nSESSION/, `both sections kept: ${tag}`);
          assert.match(all, /\n(≈ |impact )/, `the headline kept: ${tag}`);
        }
        if (rows >= 5) assert.match(all, /\[2\]/, `selected kept: ${tag}`);
      }
    }
  }
});

test('0518 short: what goes first, in order; the sections and the selected session stay', () => {
  // goneAt: the tallest column (rows) at which `re` no longer shows.
  const goneAt = (re) => {
    for (let rows = 60; rows >= 1; rows--) if (!re.test(mineAt({ rows }))) return rows;
    return 0;
  };
  const order = [
    ['the graphs', /last 5 min/],
    ['the health line', /cycles/],
    ["mc's own line", /mc itself/],
    ['the apps past the 5th', /^coreaudiod/m],
    ['the other sessions', /\[3\] web-app/],
    ['the battery', /^battery/m],
    ['the totals', /3 sessions · cpu/],
    ['the gaps', /\n\n/],
    ['the column labels', /^session +2 min/m],
    ['the apps past the 3rd', /^Mail/m],
    ['the apps section', /APPS & SERVICES/],
    ['the compression line', /^compressed/m],
    ['the memory line', /^mem /m],
    ['the CPU line', /^cpu /m],
  ];
  const at_ = order.map(([name, re]) => [name, goneAt(re)]);
  for (let i = 1; i < at_.length; i++) {
    assert.ok(at_[i][1] <= at_[i - 1][1], `${at_[i][0]} (gone at ${at_[i][1]}) goes after ${at_[i - 1][0]} (gone at ${at_[i - 1][1]})`);
  }
  assert.ok(at_[0][1] > at_[at_.length - 1][1], 'the order is not all at one height');
  // The top 3 apps outlast the 4th and 5th.
  assert.ok(goneAt(/^Google Chrome/m) < goneAt(/^Mail/m));
  // At 9 rows only the musts are left.
  const r9 = mineAt({ rows: 9 }).split('\n');
  assert.match(r9[0], /^SYSTEM/);
  assert.match(r9[1], /^total 20\.0 W/);
  assert.ok(r9.some(l => /^SESSION IMPACT/.test(l)));
  assert.ok(r9.some(l => /^\[2\] api-serv/.test(l)));
  assert.ok(r9.some(l => /└ esbuild/.test(l)), "the selected session's programs stay");
});

test('no power reading yet: never blames Wattchdog, still shows CPU; watts and the share are "—"', () => {
  const { lines: ls, footer } = lines({ wd: null, wdState: 'gone' });
  const all = ls.map(text).join('\n');
  assert.match(all, /^SYSTEM ─+\nreading the Mac's power…/);
  assert.doesNotMatch(all + footer, /Wattchdog/);
  assert.match(all, /SESSION IMPACT ─+\n≈ — W {2}share of the Mac unknown\n3 sessions · cpu 26% · mem 840 MB/);
  assert.match(all, /\[2\] api-server .*14% +498M +—/);
  assert.doesNotMatch(all, /APPS & SERVICES|mc sessions/);
  assert.match(footer, /no power reading yet/);
});

test("mc's own reading without top: the Mac's watts and battery, ≈ W by CPU share", () => {
  const { lines: ls, footer } = lines({ wd: ownReading(), wdState: 'fresh' });
  const all = ls.map(text).join('\n');
  assert.match(all, /^SYSTEM ─+\ntotal 20\.0 W/);
  assert.match(all, /battery 37% {2}32m left {2}34°C {2}−20\.00 W/);
  assert.doesNotMatch(all, /chip|APPS & SERVICES|mc sessions/);
  // api-server: 14% of the Mac's 200% ≈ 0.071 × 20 W = 1.42 W.
  assert.match(all, /\[2\] api-server .*14% +498M +1\.42/);
  assert.match(footer, /^≈ W: CPU share of the Mac's watts$/);
  assert.doesNotMatch(all + footer, /Wattchdog/);
});

test("mc's own reading: no CPU baseline yet, or no battery gauge, says so", () => {
  const first = lines({ wd: ownReading({ cpuPercent: null }), wdState: 'fresh' });
  assert.match(first.lines.map(text).join('\n'), /\[2\] api-server .*14% +498M +—/);
  assert.match(first.footer, /after the second reading/);
  const desktop = lines({ wd: ownReading({ systemWatts: null, battery: null, onBattery: false }), wdState: 'fresh' });
  assert.match(desktop.lines.map(text).join('\n'), /^SYSTEM ─+\ntotal —/);
  assert.match(desktop.footer, /no battery gauge/);
});

test('terminal app not in the top 10, or unknown: watts and the share are "—", the footer says why', () => {
  const notTop = lines({ termApp: 'WezTerm' });
  const all = notTop.lines.map(text).join('\n');
  assert.match(all, /\[2\] api-server .*14% +498M +—/);
  assert.match(all, /≈ — W {2}share of the Mac unknown/);
  assert.match(all, /total 14\.2 W/, 'the Mac total still shows');
  assert.match(notTop.footer, /WezTerm is not in the top 10/);
  assert.match(lines({ termApp: null }).footer, /terminal app not detected/);
});

test('the Mac total is 0 or missing: no share is made up', () => {
  for (const systemWatts of [0, null, undefined, 'x']) {
    const wd = parseWattchdog(snapshot({ systemWatts }));
    const all = at({ wd });
    assert.match(all, /≈ — W {2}share of the Mac unknown/, `systemWatts ${systemWatts}`);
    assert.doesNotMatch(all, /NaN|Infinity|undefined/);
  }
});

test('the share bar fills by the share and has no bar when the row is too narrow', () => {
  const wd = parseWattchdog(snapshot({ systemWatts: 2 }));
  const head = at({ wd }).split('\n').find(l => l.startsWith('≈ '));
  assert.match(head, /^≈ 0\.94 W of 2\.0 W (█+)(░+) 47%$/);
  const [, fill, empty] = head.match(/(█+)(░+)/);
  assert.equal(fill.length, Math.round((fill.length + empty.length) * 0.47));
  const narrow = at({ wd, width: 20 }).split('\n').find(l => l.startsWith('≈ '));
  assert.doesNotMatch(narrow, /[█░]/);
});

test('no live sessions: one line under SESSION IMPACT says so', () => {
  const all = at({ agents: [{ id: 'e', slot: 1, status: 'empty' }] });
  assert.match(all, /SESSION IMPACT ─+\nno live sessions/);
});

test('a charging battery shows its watts and watt-hours with a plus sign', () => {
  const wd = parseWattchdog(snapshot({ onBattery: false, battery: { percent: 80, isCharging: true, watts: 12.5, sessionWattHours: 25.71 } }));
  const all = at({ wd });
  assert.match(all, /battery 80% {2}charging {2}\+12\.50 W/);
  assert.match(all, /\+25\.71 Wh/);
});

test('before the first scan: a waiting line, no numbers made up', () => {
  const all = at({ scan: null, hist: new Map() });
  assert.match(all, /SESSION IMPACT ─+\nprocess scan starting/);
  assert.doesNotMatch(all, /\[2\]/);
});
