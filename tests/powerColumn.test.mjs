// tests/powerColumn.test.mjs — 0503: the power column.
//
// Pins: the Wattchdog reader keeps the power numbers and drops accessory
// names; it reads the file only when it changed; the watts estimate is a
// capped CPU share of the terminal app and "—" when it cannot be made; every
// row fits the column at every height; the selected session is never dropped.

import test from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import {
  parseWattchdog, readWattchdog, wattchdogState, terminalAppName, findApp, estimateWatts,
  WATTCHDOG_STALE_MS, WATTCHDOG_GONE_MS,
} from '../server/wattchdog.mjs';
import { powerLines, pushPowerSample, sessionTotals, HIST_MAX } from '../tui/side/powerModel.js';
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

test('sessionTotals adds claude and everything under it', () => {
  const t = sessionTotals(scan, 2);
  assert.equal(Math.round(t.cpu * 10) / 10, 14.2);
  assert.equal(t.memKb, 510_000);
  assert.equal(t.procs.length, 3);
  assert.equal(sessionTotals(scan, 9), null, 'not scanned');
  assert.equal(sessionTotals(null, 2), null);
});

test('pushPowerSample keeps HIST_MAX samples per session id and drops ended sessions', () => {
  let h = new Map();
  for (let i = 0; i < HIST_MAX + 5; i++) h = pushPowerSample(h, scan, agents);
  assert.equal(h.get('a1').cpu.length, HIST_MAX);
  assert.equal(h.has('e'), false, 'empty slots get no history');
  h = pushPowerSample(h, scan, agents.filter(a => a.id !== 'a2'));
  assert.equal(h.has('a2'), false, 'an ended session is dropped');
  // A new session in the same slot starts fresh (keyed by id, not slot).
  h = pushPowerSample(h, scan, [{ id: 'new', slot: 2, name: 'n', status: 'idle' }]);
  assert.equal(h.get('new').cpu.length, 1);
});

// --- the rows ---

const text = (parts) => parts.map(p => p.text).join('');
function lines(over = {}) {
  let hist = new Map();
  for (let i = 0; i < 20; i++) hist = pushPowerSample(hist, scan, agents);
  const wd = parseWattchdog(snapshot());
  return powerLines({
    wd, wdState: 'fresh', agents, selectedId: 'a1', scan, hist, termApp: 'Ghostty', width: 42, rows: 40, ...over,
  });
}

const at = (over) => lines(over).lines.map(text).join('\n');

test('wide and tall: SYSTEM on top, SESSION IMPACT below it', () => {
  const { lines: ls, footer } = lines();
  const all = ls.map(text).join('\n');
  assert.match(text(ls[0]), /^SYSTEM ─+$/, 'SYSTEM is the first row');
  assert.match(all, /total 14\.2 W/);
  assert.match(all, /chip 9\.5 W · rest 4\.7 W/);
  assert.match(all, /battery 71% {2}3h41m left {2}32°C {2}−14\.16 W/);
  assert.match(all, /health 91% · 148 cycles · −6\.84 Wh/);
  assert.match(all, /top apps/);
  assert.match(all, /└ mc sessions +≈ 0\.\d\d W/);
  // The order: the Mac's rows, then the sessions' rows.
  const iSys = all.indexOf('SYSTEM'), iApps = all.indexOf('top apps'), iImp = all.indexOf('SESSION IMPACT');
  assert.ok(iSys < iApps && iApps < iImp, 'top apps sit in SYSTEM, above SESSION IMPACT');
  // The headline: the sessions' watts, the Mac's watts, a bar, the share.
  assert.match(all, /SESSION IMPACT ─+\n≈ 0\.94 W of 14\.2 W █░+ 7%\n3 sessions · cpu 26% · mem 840 MB/);
  assert.match(all, /\[2\] api-server/);
  assert.match(all, /\[3\] web-app/);
  assert.match(all, /├ node :5173/, 'the selected session shows its programs');
  assert.match(all, /1 more under 1% · 1 paused/);
  assert.match(all, /^cpu .* 14%$/m);
  assert.match(all, /^mem .* 498 MB$/m);
  assert.match(footer, /an estimate: Ghostty's watts by CPU/);
  assert.doesNotMatch(all, /NaN|undefined|null|Infinity/);
});

test('every row fits the width and the list fits the rows, at every size', () => {
  for (const width of [10, 20, 30, 42, 60]) {
    for (let rows = 1; rows <= 45; rows++) {
      for (const wdState of ['fresh', 'stale', 'gone']) {
        const { lines: ls, footer } = lines({ width, rows, wdState });
        assert.ok(ls.length <= rows, `w${width} r${rows}: ${ls.length} rows`);
        for (const l of ls) assert.ok(stringWidth(text(l)) <= width, `w${width} r${rows}: ${JSON.stringify(text(l))}`);
        assert.ok(stringWidth(footer) <= width);
        const all = ls.map(text).join('\n');
        if (rows >= 4) {
          assert.match(text(ls[0]), /^SYSTEM/, `w${width} r${rows} ${wdState}`);
          assert.match(all, /\nSESSION/, `both sections kept at w${width} r${rows} ${wdState}`);
          assert.match(all, /\n≈ /, `the headline kept at w${width} r${rows} ${wdState}`);
        }
        if (rows >= 5) assert.match(all, /\[2\]/, `selected kept at w${width} r${rows} ${wdState}`);
      }
    }
  }
});

test('short: what goes first, in order; the two sections and the selected session stay', () => {
  // Everything is 25 rows here: SYSTEM 10, gap 1, SESSION IMPACT 10, graphs 4.
  const r = (rows) => at({ rows });
  assert.match(r(25), /top apps/);
  assert.doesNotMatch(r(24), /top apps/, 'the top apps go first');
  assert.match(r(20), /^mem /m);
  assert.doesNotMatch(r(19), /^mem /m, 'then the graphs');
  assert.match(r(16), /chip .*\n[^]*health/);
  assert.doesNotMatch(r(15), /chip|health/, 'then the chip and health lines');
  assert.match(r(14), /more under 1%/);
  assert.doesNotMatch(r(13), /more under 1%/, 'then the other sessions, quietest first');
  assert.match(r(13), /\[3\] web-app/);
  assert.doesNotMatch(r(12), /\[3\] web-app/);
  assert.match(r(12), /battery/);
  assert.doesNotMatch(r(11), /battery/, 'then the battery');
  assert.match(r(11), /3 sessions · cpu/);
  assert.doesNotMatch(r(10), /3 sessions · cpu/, 'then the totals');
  assert.match(r(10), /\n\nSESSION IMPACT/);
  assert.doesNotMatch(r(9), /\n\n/, 'then the gap');
  assert.match(r(9), /\nsession +2 min/);
  assert.doesNotMatch(r(9).replace(/\nsession +2 min[^\n]*/, ''), /2 min/);
  assert.doesNotMatch(r(8), /2 min/, 'then the column labels');
  assert.equal(r(8), [
    r(8).split('\n')[0], r(8).split('\n')[1], r(8).split('\n')[2], r(8).split('\n')[3],
    '[2] api-server  ████████████   14%  0.51',
    ' ├ node :5173                 9.8%  0.35',
    ' ├ claude                     3.4%  0.12',
    ' └ esbuild                    1.0%  0.04',
  ].join('\n'), "the selected session's programs stay");
  assert.match(r(8), /^SYSTEM ─+\ntotal 14\.2 W[^\n]*\nSESSION IMPACT ─+\n≈ 0\.94 W of 14\.2 W/);
});

test('no power reading yet: never blames Wattchdog, still shows CPU; watts and the share are "—"', () => {
  const { lines: ls, footer } = lines({ wd: null, wdState: 'gone' });
  const all = ls.map(text).join('\n');
  assert.match(all, /^SYSTEM ─+\nreading the Mac's power…/);
  assert.doesNotMatch(all + footer, /Wattchdog/);
  assert.match(all, /SESSION IMPACT ─+\n≈ — W {2}share of the Mac unknown\n3 sessions · cpu 26% · mem 840 MB/);
  assert.match(all, /\[2\] api-server .*14% +—/);
  assert.doesNotMatch(all, /top apps|mc sessions/);
  assert.match(footer, /no power reading yet/);
});

// 0508: mc's own reading (server/macPower.mjs): the Mac's watts and battery,
// no chip or per-app watts; each session's ≈ W is its share of the Mac's CPU.
const ownReading = (over = {}) => ({
  source: 'mc', takenAtMs: NOW, systemWatts: 20, socWatts: null, systemHistory: [18, 19, 20],
  onBattery: true, batteryPercent: 37,
  battery: { percent: 37, isCharging: false, externalConnected: false, minutesLeft: 32, watts: -20, temperatureC: 34, cycleCount: 227, healthPercent: 82, sessionWattHours: -0.5 },
  topApps: [], cpuPercent: 200, ...over,
});

test("mc's own reading: the Mac's watts and battery, ≈ W by CPU share, no Wattchdog text", () => {
  const { lines: ls, footer } = lines({ wd: ownReading(), wdState: 'fresh' });
  const all = ls.map(text).join('\n');
  assert.match(all, /^SYSTEM ─+\ntotal 20\.0 W/);
  assert.match(all, /battery 37% {2}32m left {2}34°C {2}−20\.00 W/);
  assert.doesNotMatch(all, /chip|top apps|mc sessions/);
  // api-server: 14% of the Mac's 200% ≈ 0.071 × 20 W = 1.42 W.
  assert.match(all, /\[2\] api-server .*14% +1\.42/);
  assert.match(footer, /^≈ W: CPU share of the Mac's watts$/);
  assert.doesNotMatch(all + footer, /Wattchdog/);
});

test("mc's own reading: no CPU baseline yet, or no battery gauge, says so", () => {
  const first = lines({ wd: ownReading({ cpuPercent: null }), wdState: 'fresh' });
  assert.match(first.lines.map(text).join('\n'), /\[2\] api-server .*14% +—/);
  assert.match(first.footer, /after the second reading/);
  const desktop = lines({ wd: ownReading({ systemWatts: null, battery: null, onBattery: false }), wdState: 'fresh' });
  assert.match(desktop.lines.map(text).join('\n'), /^SYSTEM ─+\ntotal —/);
  assert.match(desktop.footer, /no battery gauge/);
});

test('terminal app not in the top 10, or unknown: watts and the share are "—", the footer says why', () => {
  const notTop = lines({ termApp: 'WezTerm' });
  const all = notTop.lines.map(text).join('\n');
  assert.match(all, /\[2\] api-server .*14% +—/);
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
  // The sessions' watts are capped at Ghostty's 1.80 W: 90% of 2 W.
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
