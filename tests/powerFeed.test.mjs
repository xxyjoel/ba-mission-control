// tests/powerFeed.test.mjs — 0518: the readers behind the power column's
// 1 s refresh.
//
// Pins: top's stream is split into samples and parsed (names with spaces,
// MEM units, the first all-zero sample skipped); top restarts only when its
// interval changes, waits after a failure, and never starts off macOS; the
// memory numbers follow Activity Monitor (used = app + wired + compressed);
// helpers count under their app; each session gets claude and everything
// under it; the feed ticks every second, reads the battery every 5 s, runs
// top at 1 s on mains and 5 s on battery, and ends top when it stops.
//
// The top text here is made up. A real capture lists the apps installed on
// the Mac it came from, and the repo is public.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { parseMem, parseTopSample, splitSamples, TopStream, topArgs, TOP_RETRY_MS } from '../server/topStream.mjs';
import { parseVmStat, parseSysctl, memoryFrom, readMemory } from '../server/sysMemory.mjs';
import {
  topSeconds, rootOf, groupApps, scanFromTop, buckets, avgSince, PowerFeed, TOP_APPS, MAC_EVERY_MS,
} from '../server/powerFeed.mjs';

const sample = (rows, { user = 10, sys = 5, idle = 85 } = {}) => [
  'Processes: 6 total, 2 running, 4 sleeping, 40 threads ',
  '2026/12/15 10:07:48',
  'Load Avg: 4.15, 3.46, 2.83 ',
  `CPU usage: ${user}% user, ${sys}% sys, ${idle}% idle `,
  'PhysMem: 23G used (4178M wired, 9206M compressor), 107M unused.',
  '',
  'PID    PPID  %CPU MEM    POWER COMMAND         ',
  ...rows,
  '',
].join('\n');
const ROWS = [
  '4435   1     39.8 631M+  40.9  Video Call      ',
  '4493   4435  6.6  51M    6.6   videohelper     ',
  '407    1     26.6 1107M- 27.4  WindowServer    ',
  '0      0     34.2 485M-  0.0   kernel_task     ',
  '82735  1     9.8  8497K+ 9.8   someagentd      ',
  '1      0     0.1  19M    0.1   launchd         ',
];

// --- top's text ---

test('parseMem: K, M, G with + and - marks; junk is null', () => {
  assert.equal(parseMem('631M+'), 631 * 1024 ** 2);
  assert.equal(parseMem('8497K-'), 8497 * 1024);
  assert.equal(parseMem('1.5G'), 1.5 * 1024 ** 3);
  assert.equal(parseMem('0B'), 0);
  assert.equal(parseMem('12'), 12);
  for (const bad of ['', 'x', 'M', null, undefined, '1Q']) assert.equal(parseMem(bad), null, String(bad));
});

test('parseTopSample: every row, names with spaces, the CPU header; no table is null', () => {
  const s = parseTopSample(sample(ROWS));
  assert.equal(s.procs.size, 6);
  assert.deepEqual(s.procs.get(4435), { pid: 4435, ppid: 1, cpu: 39.8, memBytes: 631 * 1024 ** 2, power: 40.9, name: 'Video Call' });
  assert.equal(s.procs.get(0).name, 'kernel_task');
  assert.deepEqual(s.cpu, { user: 10, sys: 5, idle: 85 });
  assert.equal(parseTopSample('Processes: 1 total\nno table'), null);
  assert.equal(parseTopSample(''), null);
  assert.equal(parseTopSample(null), null);
});

test('parseTopSample: control characters never reach a name', () => {
  const s = parseTopSample(sample(['77 1 1.0 1M 1.0 evil\x1b]52;c;x\x07name']));
  assert.ok(!/[\x00-\x1f\x7f]/.test(s.procs.get(77).name));
});

test('splitSamples: a sample is done when the next starts, or when the stream goes quiet', () => {
  const a = sample(ROWS);
  const b = sample(ROWS.slice(0, 2));
  const one = splitSamples(a);
  assert.equal(one.samples.length, 0, 'the last sample may still be arriving');
  assert.equal(one.rest, a);
  const two = splitSamples(a + b);
  assert.equal(two.samples.length, 1);
  assert.equal(two.samples[0], a);
  assert.equal(two.rest, b);
  const flushed = splitSamples(b, true);
  assert.deepEqual(flushed, { samples: [b], rest: '' });
  assert.deepEqual(splitSamples('noise before any sample', true), { samples: [], rest: '' });
});

// --- TopStream, with a fake spawn ---

function fakeSpawn() {
  const kids = [];
  const fn = (cmd, args, opts) => {
    const c = new EventEmitter();
    c.pid = 9000 + kids.length;
    c.cmd = cmd; c.args = args; c.opts = opts;
    c.stdout = new EventEmitter();
    c.stdout.setEncoding = () => {};
    c.killed = null;
    c.kill = (sig) => { c.killed = sig; };
    kids.push(c);
    return c;
  };
  fn.kids = kids;
  return fn;
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

test('TopStream: argv form; skips the first sample; emits the rest with its own pid', async () => {
  const spawnFn = fakeSpawn();
  const t = new TopStream({ spawnFn, platform: 'darwin', now: () => 5, env: {} });
  const got = [];
  t.on('sample', s => got.push(s));
  assert.equal(t.start(1), true);
  const c = spawnFn.kids[0];
  assert.equal(c.cmd, 'top');
  assert.deepEqual(c.args, topArgs(1));
  assert.deepEqual(c.args, ['-l', '0', '-s', '1', '-stats', 'pid,ppid,cpu,mem,power,command']);
  c.stdout.emit('data', sample(ROWS));
  await wait(100);
  assert.equal(got.length, 0, 'the first sample has no CPU or POWER yet');
  c.stdout.emit('data', sample(ROWS));
  await wait(100);
  assert.equal(got.length, 1);
  assert.equal(got[0].selfPid, c.pid);
  assert.equal(got[0].sec, 1);
  assert.equal(got[0].procs.size, 6);
  // Two samples in one chunk: both arrive.
  c.stdout.emit('data', sample(ROWS) + sample(ROWS));
  await wait(100);
  assert.equal(got.length, 3);
  t.stop();
  assert.equal(c.killed, 'SIGTERM');
  assert.equal(t.running, false);
  c.stdout.emit('data', sample(ROWS) + sample(ROWS));
  await wait(100);
  assert.equal(got.length, 3, 'nothing after stop');
});

test('TopStream: same interval is a no-op; a new one restarts top; stop ends it', () => {
  const spawnFn = fakeSpawn();
  const t = new TopStream({ spawnFn, platform: 'darwin', env: {} });
  t.start(1);
  t.start(1);
  assert.equal(spawnFn.kids.length, 1);
  t.start(5);
  assert.equal(spawnFn.kids.length, 2);
  assert.equal(spawnFn.kids[0].killed, 'SIGTERM', 'the 1 s top ended');
  assert.deepEqual(spawnFn.kids[1].args.slice(0, 4), ['-l', '0', '-s', '5']);
  t.stop();
  assert.equal(spawnFn.kids[1].killed, 'SIGTERM');
});

test('TopStream: after top fails or exits it waits TOP_RETRY_MS; never starts off macOS or with MC_NO_TOP=1', () => {
  let now = 1000;
  const spawnFn = fakeSpawn();
  const t = new TopStream({ spawnFn, platform: 'darwin', now: () => now, env: {} });
  t.start(1);
  spawnFn.kids[0].emit('exit', 1);
  assert.equal(t.running, false);
  assert.equal(t.start(1), false, 'no retry right away');
  now += TOP_RETRY_MS;
  assert.equal(t.start(1), true);
  assert.equal(spawnFn.kids.length, 2);
  t.stop();
  const throws = new TopStream({ spawnFn: () => { throw new Error('ENOENT'); }, platform: 'darwin', now: () => now, env: {} });
  assert.equal(throws.start(1), false);
  const linux = new TopStream({ spawnFn, platform: 'linux' });
  assert.equal(linux.start(1), false);
  assert.equal(linux.available, false);
  const off = new TopStream({ spawnFn, platform: 'darwin', env: { MC_NO_TOP: '1' } });
  assert.equal(off.start(1), false, 'MC_NO_TOP=1 turns it off');
  assert.equal(spawnFn.kids.length, 2);
});

// --- memory ---

const VM_STAT = [
  'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages free:                                    44700.',
  'Pages active:                                 321701.',
  'Pages inactive:                               308721.',
  'Pages speculative:                             12202.',
  'Pages throttled:                                   0.',
  'Pages wired down:                             263244.',
  'Pages purgeable:                                6909.',
  '"Translation faults":                     5209364904.',
  'File-backed pages:                            220483.',
  'Anonymous pages:                              422141.',
  'Pages stored in compressor:                  1607366.',
  'Pages occupied by compressor:                 566460.',
  'Decompressions:                            758675458.',
  'Compressions:                              837344724.',
  'Swapins:                                    12750569.',
  'Swapouts:                                   13478464.',
].join('\n');
const SYSCTL = 'vm.swapusage: total = 4096.00M  used = 3744.75M  free = 351.25M  (encrypted)\nkern.memorystatus_vm_pressure_level: 1\n';

test('parseVmStat and parseSysctl read the counts; junk gives null or nulls', () => {
  const vm = parseVmStat(VM_STAT);
  assert.equal(vm.pageSize, 16384);
  assert.equal(vm.wired, 263244);
  assert.equal(vm.compressor, 566460);
  assert.equal(vm.stored, 1607366);
  assert.equal(vm.anonymous, 422141);
  assert.equal(parseVmStat('nothing'), null);
  const sc = parseSysctl(SYSCTL);
  assert.equal(sc.swapTotalBytes, 4096 * 1024 ** 2);
  assert.equal(sc.swapUsedBytes, Math.round(3744.75 * 1024 ** 2));
  assert.equal(sc.pressure, 'normal');
  assert.equal(parseSysctl('kern.memorystatus_vm_pressure_level: 2').pressure, 'warning');
  assert.equal(parseSysctl('kern.memorystatus_vm_pressure_level: 4').pressure, 'critical');
  assert.deepEqual(parseSysctl(''), { swapTotalBytes: null, swapUsedBytes: null, pressure: null });
});

test('memoryFrom: used = app + wired + compressed, the way Activity Monitor counts', () => {
  const m = memoryFrom(parseVmStat(VM_STAT), parseSysctl(SYSCTL), 24 * 1024 ** 3);
  const pg = 16384;
  assert.equal(m.appBytes, (422141 - 6909) * pg);
  assert.equal(m.wiredBytes, 263244 * pg);
  assert.equal(m.compressedBytes, 566460 * pg);
  assert.equal(m.usedBytes, m.appBytes + m.wiredBytes + m.compressedBytes);
  assert.equal(m.storedBytes, 1607366 * pg);
  assert.equal(m.cachedBytes, (220483 + 6909) * pg);
  assert.equal(m.totalBytes, 24 * 1024 ** 3);
  assert.equal(m.pressure, 'normal');
  assert.equal(memoryFrom(null, null, 1), null);
});

test('readMemory: argv-form commands; a failed sysctl still gives the memory; off macOS is null', async () => {
  const calls = [];
  const execFileFn = (cmd, args, opts, cb) => {
    calls.push([cmd, args]);
    if (cmd === 'vm_stat') cb(null, VM_STAT);
    else cb(new Error('exit 1'), 'kern.memorystatus_vm_pressure_level: 2\n');
  };
  const m = await readMemory({ execFileFn, totalmemFn: () => 8 * 1024 ** 3, platform: 'darwin' });
  assert.deepEqual(calls, [['vm_stat', []], ['sysctl', ['vm.swapusage', 'kern.memorystatus_vm_pressure_level']]]);
  assert.equal(m.pressure, 'warning');
  assert.equal(m.swapTotalBytes, null);
  assert.ok(m.usedBytes > 0);
  assert.equal(await readMemory({ execFileFn, platform: 'linux' }), null);
});

// --- grouping and sessions ---

const procs = parseTopSample(sample([
  ...ROWS,
  '622    1     2.0  300M   2.0   Terminal        ',
  '700    622   0.0  2M     0.0   login           ',
  '701    700   0.0  3M     0.0   zsh             ',
  '800    701   5.0  180M   5.0   node            ',   // mc
  '900    800   7.0  8M     7.0   top             ',   // mc's top reader
  '810    800   3.0  290M   3.6   claude          ',   // slot 2
  '811    810   9.8  195M   10.0  node            ',
  '812    811   1.0  10M    1.0   esbuild         ',
  '820    800   12.0 244M   12.4  claude          ',   // slot 3
])).procs;

test('rootOf: the last ancestor before launchd; launchd and the kernel are their own', () => {
  assert.equal(rootOf(procs, 812).pid, 622, 'esbuild → node → claude → mc → zsh → login → Terminal');
  assert.equal(rootOf(procs, 4493).pid, 4435, 'a helper → its app');
  assert.equal(rootOf(procs, 407).pid, 407);
  assert.equal(rootOf(procs, 1).pid, 1);
  assert.equal(rootOf(procs, 0).pid, 0);
  const loop = new Map([[5, { pid: 5, ppid: 6, name: 'a' }], [6, { pid: 6, ppid: 5, name: 'b' }]]);
  assert.ok(rootOf(loop, 5), 'a ppid loop ends');
});

test('groupApps: helpers under their app, top left out, the group with mc marked, by impact', () => {
  const g = groupApps(procs, { skipPids: [900], mcPid: 800 });
  const by = Object.fromEntries(g.map(x => [x.name, x]));
  assert.equal(by['Video Call'].count, 2);
  assert.equal(Math.round(by['Video Call'].power * 10) / 10, 47.5);
  assert.equal(by.Terminal.hasMc, true);
  assert.equal(Math.round(by.Terminal.power * 10) / 10, 34.0, '2 + 5 + 3.6 + 10 + 1 + 12.4, without top');
  assert.equal(by.WindowServer.hasMc, false);
  assert.equal(g[0].name, 'Video Call', 'highest impact first');
  assert.ok(g.every((x, i) => i === 0 || g[i - 1].power >= x.power));
  assert.equal(g.some(x => x.name === 'top'), false);
});

test('scanFromTop: claude and everything under it per slot, with impact; a gone claude is empty', () => {
  const sessions = [{ slot: 2, id: 'a', pid: 810 }, { slot: 3, id: 'b', pid: 820 }, { slot: 4, id: 'c', pid: 4242 }];
  const s = scanFromTop(procs, sessions, [900]);
  assert.deepEqual(s.claude[2], { pid: 810, name: 'claude', cpu: 3, memKb: 290 * 1024, power: 3.6 });
  assert.deepEqual(s.bySlot[2].map(p => [p.pid, p.depth, p.power]), [[811, 1, 10], [812, 2, 1]]);
  assert.deepEqual(s.bySlot[3], []);
  assert.deepEqual(s.bySlot[4], []);
  assert.equal(s.claude[4], undefined);
});

// --- time ---

test('topSeconds: auto is 1 s on mains and 5 s on battery; a pinned value wins', () => {
  assert.equal(topSeconds('auto', false), 1);
  assert.equal(topSeconds('auto', true), 5);
  assert.equal(topSeconds('2s', true), 2);
  assert.equal(topSeconds('5s', false), 5);
  assert.equal(topSeconds(undefined, true), 5);
  assert.equal(topSeconds('nonsense', true), 1);
});

test('buckets: fixed time per column; nothing before the first sample; a gap repeats the last', () => {
  const now = 100_000;
  // Samples at 1 s for the last 30 s.
  const ts = Array.from({ length: 30 }, (_, i) => now - (29 - i) * 1000);
  const vs = ts.map((_, i) => i);
  const b = buckets(ts, vs, now, 8, 15_000);
  assert.equal(b.length, 2, '30 s of samples fill 2 of 8 columns of 15 s');
  // A gap: samples in the 1st and 3rd 10 s column only.
  const g = buckets([now - 25_000, now - 5_000], [4, 8], now, 3, 10_000);
  assert.deepEqual(g, [4, 4, 8]);
  assert.deepEqual(buckets([], [], now, 5, 1000), []);
  assert.equal(avgSince([1, 2, 3], [10, 20, 30], 2), 25);
  assert.equal(avgSince([1], [10], 5), null);
});

// --- the feed ---

function fakeTop() {
  const t = new EventEmitter();
  t.available = true;
  t.running = false;
  t.starts = [];
  t.stops = 0;
  t.start = (sec) => { t.starts.push(sec); t.running = true; return true; };
  t.stop = () => { t.stops += 1; t.running = false; };
  return t;
}
function cpusAt(busy, idle) {
  return () => [{ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } }, { times: { user: busy, nice: 0, sys: 0, irq: 0, idle } }];
}

test('PowerFeed: ticks every second; CPU after the second tick; battery every 5 s; top by power source', async () => {
  let now = 1_000_000;
  let busy = 0, idle = 0;
  let onBattery = false;
  let macReads = 0;
  const top = fakeTop();
  const feed = new PowerFeed({
    topStream: top,
    macPower: { sample: async () => { macReads += 1; return { source: 'mc', systemWatts: 20, onBattery }; } },
    readMemoryFn: async () => ({ usedBytes: 5, totalBytes: 10 }),
    cpusFn: () => cpusAt(busy, idle)(),
    sessionsFn: () => [],
    now: () => now,
    tickMs: 5,
  });
  const snaps = [];
  feed.on('change', s => { snaps.push(s); busy += 25; idle += 75; now += 1000; });
  feed.start({ mode: 'auto' });
  await wait(80);
  assert.ok(snaps.length >= 6, `${snaps.length} ticks`);
  assert.equal(snaps[0].cpu, null, 'no CPU baseline at the first tick');
  assert.equal(snaps[1].cpu.percent, 25, 'per cent of the whole Mac');
  assert.equal(snaps[1].cpu.cores, 2);
  assert.deepEqual(snaps[1].mem, { usedBytes: 5, totalBytes: 10 });
  // The battery gauge: once per MAC_EVERY_MS (5 ticks of 1 s here).
  const expected = Math.ceil(snaps.length / (MAC_EVERY_MS / 1000));
  assert.ok(Math.abs(macReads - expected) <= 1, `${macReads} gauge reads in ${snaps.length} ticks`);
  assert.equal(top.starts[0], 1, 'on mains: top every 1 s');
  // Unplugged: the next gauge read moves top to 5 s.
  onBattery = true;
  await wait(80);
  assert.equal(top.starts[top.starts.length - 1], 5, 'on battery: top every 5 s');
  feed.stop();
  assert.ok(top.stops >= 1);
  const n = snaps.length;
  await wait(30);
  assert.equal(snaps.length, n, 'no ticks after stop');
});

test('PowerFeed: a top sample gives the apps (top 10), mc and its reader, the sessions and their history', async () => {
  const top = fakeTop();
  const feed = new PowerFeed({
    topStream: top,
    macPower: { sample: async () => ({ source: 'mc', systemWatts: 20, onBattery: false }) },
    readMemoryFn: async () => null,
    cpusFn: cpusAt(0, 0),
    sessionsFn: () => [{ slot: 2, id: 'a', name: 'x', pid: 810 }],
    mcPid: 800,
    now: () => 5_000,
    tickMs: 1000,
  });
  feed.start({ mode: '2s' });
  await wait(10);
  assert.equal(top.starts[0], 2, 'a pinned interval');
  // 14 apps: only 10 are kept.
  const many = new Map(procs);
  for (let i = 0; i < 12; i++) many.set(2000 + i, { pid: 2000 + i, ppid: 1, cpu: 0.1, memBytes: 1, power: 0.1 + i / 100, name: `svc${i}` });
  top.emit('sample', { takenAtMs: 5_000, sec: 2, procs: many, cpu: null, selfPid: 900 });
  const s = feed.snapshot();
  assert.equal(s.apps.length, TOP_APPS);
  assert.equal(s.apps[0].name, 'Video Call');
  assert.ok(s.apps.find(a => a.name === 'Terminal').hasMc);
  assert.equal(s.apps.some(a => a.name === 'top'), false);
  assert.deepEqual(s.self, { cpu: 5, memBytes: 180 * 1024 ** 2, power: 5, readerCpu: 7, readerPower: 7 });
  assert.equal(s.top.sec, 2);
  assert.ok(s.top.totalPower > 100);
  assert.equal(s.scan.claude[2].pid, 810);
  assert.equal(s.hist.get('a').t.length, 1);
  assert.equal(Math.round(s.hist.get('a').power[0] * 10) / 10, 14.6);
  feed.stop();
  const after = feed.snapshot();
  assert.equal(after.scan, null, 'no old sample is drawn as current');
  assert.deepEqual(after.apps, []);
  assert.equal(after.hist.get('a').t.length, 1, 'the history is kept');
});

test('PowerFeed: the ranking uses the recent average, so one spike does not reorder the list', async () => {
  let now = 10_000;
  const top = fakeTop();
  const feed = new PowerFeed({
    topStream: top, macPower: { sample: async () => null }, readMemoryFn: async () => null,
    cpusFn: cpusAt(0, 0), now: () => now, tickMs: 1000,
  });
  feed.start();
  await wait(5);
  const at = (a, b) => new Map([
    [10, { pid: 10, ppid: 1, cpu: 0, memBytes: 0, power: a, name: 'steady' }],
    [11, { pid: 11, ppid: 1, cpu: 0, memBytes: 0, power: b, name: 'spiky' }],
  ]);
  for (let i = 0; i < 4; i++) { top.emit('sample', { takenAtMs: now, procs: at(10, 1) }); now += 1000; }
  top.emit('sample', { takenAtMs: now, procs: at(10, 20) });
  const s = feed.snapshot();
  assert.equal(s.apps[0].name, 'steady', 'a 1 s spike (avg 4.8) stays below a steady 10');
  assert.equal(s.apps[1].power, 20, 'the row still shows the latest value');
  feed.stop();
});

test('PowerFeed.release: the clock stops at once; top stays for the grace; start() within it does not restart top', async () => {
  let now = 50_000;
  const top = fakeTop();
  const feed = new PowerFeed({
    topStream: top, macPower: { sample: async () => ({ source: 'mc', systemWatts: 10, onBattery: false }) },
    readMemoryFn: async () => null, cpusFn: cpusAt(0, 0), now: () => now, tickMs: 5,
  });
  let changes = 0;
  feed.on('change', () => { changes += 1; });
  feed.start();
  await wait(30);
  top.emit('sample', { takenAtMs: now, procs: new Map([[10, { pid: 10, ppid: 1, cpu: 1, memBytes: 1, power: 3, name: 'app' }]]) });
  // A pop-up opens: the column is hidden.
  feed.release(60);
  const seen = changes;
  await wait(30);
  assert.equal(changes, seen, 'no ticks while released');
  assert.equal(top.stops, 0, 'top still runs during the grace');
  // A sample during the grace still counts.
  top.emit('sample', { takenAtMs: now, procs: new Map([[10, { pid: 10, ppid: 1, cpu: 1, memBytes: 1, power: 4, name: 'app' }]]) });
  assert.equal(feed.snapshot().apps[0].power, 4);
  // The pop-up closes inside the grace: ticking again, the same top.
  feed.start();
  await wait(90);
  assert.equal(top.stops, 0, 'no restart of top');
  assert.ok(changes > seen, 'ticking again');
  assert.equal(feed.snapshot().apps[0].name, 'app', 'the apps were kept');
  // Hidden for longer than the grace: top ends.
  feed.release(20);
  await wait(60);
  assert.equal(top.stops, 1);
  assert.deepEqual(feed.snapshot().apps, []);
  feed.release(20);
  assert.equal(top.stops, 1, 'release when already stopped does nothing');
});
