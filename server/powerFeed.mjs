// server/powerFeed.mjs — 0518: everything the power column draws, in one
// place, on one clock.
//
//   every 1 s   the Mac's CPU (os.cpus ticks, in process: free)
//               memory, compression, swap, pressure (server/sysMemory.mjs)
//   every 5 s   the battery gauge's watts (server/macPower.mjs; the gauge
//               itself refreshes every few seconds to a minute: 12 reads 1 s
//               apart on 2026-12-15 all gave the same SystemLoad)
//   top's own   every process's CPU, memory and energy impact
//   interval    (server/topStream.mjs): 1 s on mains power, 5 s on battery
//               ('auto'), or the interval the setting pins
//
// Costs, measured on an M4 Pro on 2026-12-15: top is the big one, about
// 12% of one core at 1 s and 2.5% at 5 s. The feed's own reads (vm_stat,
// sysctl, the gauge, parsing top) about 0.7%. That is why 'auto' slows top
// on battery and nothing else.
//
// The feed emits one 'change' per tick (once a second), never one per top
// sample, so the column draws at most once a second. It runs only between
// start() and release()/stop(); App starts it while the power column is
// drawn and releases it when the column is hidden.
//
// What it builds from each top sample:
//   apps   processes grouped by app or service, top 10 by energy impact.
//          A process belongs to the last ancestor before launchd: Chrome's
//          helpers count under Google Chrome, a terminal's shells (and mc,
//          and mc's sessions) under the terminal. A launchd job is its own row.
//          The ranking uses the average of the last RANK_MS, so rows do not
//          swap places every second.
//   scan   per session: claude and every process under it, in the shape of
//          ProcWatch's scan (procTree.mjs), plus each one's energy impact.
//   hist   per session: CPU, memory and energy over the last HIST_MS.
// top itself is left out of the apps and shown on mc's own line instead.

import { EventEmitter } from 'node:events';
import { cpus } from 'node:os';
import { TopStream } from './topStream.mjs';
import { MacPower, cpuTicks, cpuPercentBetween } from './macPower.mjs';
import { readMemory } from './sysMemory.mjs';
import { descendants } from './procTree.mjs';

export const FEED_TICK_MS = 1_000;
export const MAC_EVERY_MS = 5_000;
export const HIST_MS = 5 * 60_000;     // session graphs: 5 minutes
export const APP_HIST_MS = 60_000;     // app sparks: 1 minute
export const RANK_MS = 5_000;          // apps ranked on this average
export const CPU_HIST = 60;            // the Mac's CPU: 60 ticks
export const TOP_APPS = 10;
// release() keeps top this long after the column is hidden. A pop-up
// (Settings, New Session, :repos, !) hides it for a few seconds; restarting
// top costs about 1.5 s of CPU and leaves the apps blank for one or two
// samples. Keeping top at 1 s costs about 0.12 s of CPU a second, so 15 s
// is about what one restart costs.
export const RELEASE_GRACE_MS = 15_000;
export const POWER_REFRESH = ['auto', '1s', '2s', '5s'];

// topSeconds — top's interval for a refresh setting and the power source.
export function topSeconds(mode, onBattery) {
  const m = String(mode || 'auto');
  if (m === 'auto') return onBattery ? 5 : 1;
  const n = parseInt(m, 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(60, n) : 1;
}

// rootOf — the last ancestor of pid before launchd (pid 1) or the kernel.
export function rootOf(procs, pid, cache = new Map()) {
  const path = [];
  let cur = procs.get(pid);
  let out = cur;
  for (let i = 0; cur && i < 64; i++) {
    if (cache.has(cur.pid)) { out = cache.get(cur.pid); break; }
    path.push(cur.pid);
    out = cur;
    if (cur.ppid <= 1 || cur.ppid === cur.pid) break;
    const up = procs.get(cur.ppid);
    if (!up) break;
    cur = up;
  }
  for (const p of path) cache.set(p, out);
  return out;
}

// groupApps — every process into its app or service (by the root's name),
// skipping skipPids. Sorted by energy impact, highest first.
// Returns [{ name, power, cpu, memBytes, count, hasMc }].
export function groupApps(procs, { skipPids = [], mcPid = null } = {}) {
  const skip = new Set(skipPids);
  const cache = new Map();
  const groups = new Map();
  for (const p of procs.values()) {
    if (skip.has(p.pid)) continue;
    const root = rootOf(procs, p.pid, cache);
    const name = root?.name || p.name || '?';
    let g = groups.get(name);
    if (!g) { g = { name, power: 0, cpu: 0, memBytes: 0, count: 0, hasMc: false }; groups.set(name, g); }
    g.power += p.power || 0;
    g.cpu += p.cpu || 0;
    g.memBytes += p.memBytes || 0;
    g.count += 1;
    if (mcPid != null && p.pid === mcPid) g.hasMc = true;
  }
  return [...groups.values()].sort((a, b) => b.power - a.power || b.cpu - a.cpu);
}

// scanFromTop — per session, claude and every process under it, from one
// top sample. Same shape as ProcWatch.scan's bySlot / claude (procTree.mjs),
// with memKb from top's MEM and each process's energy impact (`power`).
// Ports are not in it: they come from ProcWatch's 10 s scan.
export function scanFromTop(procs, sessions, skipPids = []) {
  const skip = new Set(skipPids);
  const bySlot = {};
  const claude = {};
  const kb = (b) => (Number.isFinite(b) ? b / 1024 : 0);
  for (const s of sessions || []) {
    const self = Number.isInteger(s?.pid) ? procs.get(s.pid) : null;
    if (!self) { bySlot[s.slot] = []; continue; }
    claude[s.slot] = { pid: self.pid, name: self.name, cpu: self.cpu, memKb: kb(self.memBytes), power: self.power };
    bySlot[s.slot] = descendants(procs, s.pid)
      .filter(p => !skip.has(p.pid))
      .map(p => ({ pid: p.pid, ppid: p.ppid, name: p.name, cpu: p.cpu, memKb: kb(p.memBytes), power: p.power, depth: p.depth, ports: [] }));
  }
  return { bySlot, claude };
}

// sessionTotals — claude plus every process under it, from one scan (top's
// or ProcWatch's). null when the scan has no entry for the slot.
export function sessionTotals(scan, slot) {
  if (!scan || !Object.hasOwn(scan.bySlot || {}, slot)) return null;
  const self = scan.claude?.[slot];
  const kids = scan.bySlot[slot] || [];
  const procs = [
    ...(self ? [{ pid: self.pid, name: self.name || 'claude', cpu: self.cpu || 0, memKb: self.memKb || 0, power: self.power ?? null, ports: [] }] : []),
    ...kids.map(p => ({ pid: p.pid, name: p.name, cpu: p.cpu || 0, memKb: p.memKb || 0, power: p.power ?? null, ports: p.ports || [] })),
  ];
  const hasPower = procs.some(p => p.power != null);
  return {
    running: !!self,
    cpu: procs.reduce((n, p) => n + p.cpu, 0),
    memKb: procs.reduce((n, p) => n + p.memKb, 0),
    power: hasPower ? procs.reduce((n, p) => n + (p.power || 0), 0) : null,
    procs,
  };
}

// pushPowerSample — add one scan to each session's history (keyed by session
// id, so a slot that gets a new session starts fresh). Keeps HIST_MS of
// samples; sessions not in `agents` any more are dropped. Returns a new Map
// of id → { t: [ms], cpu: [%], mem: [KB], power: [score] }.
export function pushPowerSample(prev, scan, agents, now = Date.now()) {
  const next = new Map();
  const from = now - HIST_MS;
  for (const a of agents || []) {
    if (!a || a.status === 'empty') continue;
    const t = sessionTotals(scan, a.slot);
    const old = prev?.get(a.id) || { t: [], cpu: [], mem: [], power: [] };
    if (!t) { next.set(a.id, old); continue; }
    let i = 0;
    while (i < old.t.length && old.t[i] < from) i++;
    next.set(a.id, {
      t: [...old.t.slice(i), now],
      cpu: [...old.cpu.slice(i), t.cpu],
      mem: [...old.mem.slice(i), t.memKb],
      power: [...old.power.slice(i), t.power ?? 0],
    });
  }
  return next;
}

// buckets — a time series as up to `cols` averages of `colMs` each, the
// last one ending at `now`. For the sparks: each column keeps the same length
// of time whatever top's interval is. Buckets before the first sample are
// left out (the spark is shorter, padded with blanks); an empty bucket after
// it repeats the one before (a late sample is not a drop to zero).
export function buckets(ts, vals, now, cols, colMs) {
  const n = Math.max(0, cols | 0);
  const sum = new Array(n).fill(0);
  const cnt = new Array(n).fill(0);
  const start = now - n * colMs;
  for (let i = 0; i < (ts || []).length; i++) {
    const t = ts[i];
    if (!(t > start) || t > now) continue;
    const k = Math.min(n - 1, Math.floor((t - start) / colMs));
    sum[k] += Number(vals[i]) || 0;
    cnt[k] += 1;
  }
  const first = cnt.findIndex(c => c > 0);
  if (first < 0) return [];
  const out = [];
  let prev = 0;
  for (let k = first; k < n; k++) {
    prev = cnt[k] ? sum[k] / cnt[k] : prev;
    out.push(prev);
  }
  return out;
}

// avgSince — the average of the series' values at or after `from`, or null.
export function avgSince(ts, vals, from) {
  let s = 0;
  let n = 0;
  for (let i = 0; i < (ts || []).length; i++) if (ts[i] >= from) { s += Number(vals[i]) || 0; n += 1; }
  return n ? s / n : null;
}

// PowerFeed — one per mc. start({ mode }) begins the 1 s clock; stop() ends
// it and top. snapshot() is what the column draws.
export class PowerFeed extends EventEmitter {
  constructor({
    topStream = new TopStream(),
    macPower = new MacPower(),
    readMemoryFn = readMemory,
    cpusFn = cpus,
    sessionsFn = () => [],
    mcPid = process.pid,
    now = () => Date.now(),
    tickMs = FEED_TICK_MS,
  } = {}) {
    super();
    this.top = topStream;
    this.macPower = macPower;
    this.readMemoryFn = readMemoryFn;
    this.cpusFn = cpusFn;
    this.sessionsFn = sessionsFn;
    this.mcPid = mcPid;
    this.now = now;
    this.tickMs = tickMs;
    this.mode = 'auto';
    this.timer = null;
    this.on_ = false;
    this.held = false;          // released: no ticks, top kept for the grace
    this.releaseTimer = null;
    this.inflight = false;

    this.mac = null;
    this.macAt = null;
    this.lastCpu = null;
    this.cpuNow = null;
    this.cpuSeries = [];
    this.mem = null;

    this.topAt = null;
    this.topSec = null;
    this.totalPower = null;
    this.self = null;           // { cpu, memBytes, readerCpu }
    this.appSeries = new Map(); // name → { t, power, cpu, memBytes, lastSeen }
    this.apps = [];
    this.scan = null;
    this.hist = new Map();
    this.onTop = (s) => this.takeTop(s);
    this.top.on('sample', this.onTop);
  }

  get running() { return this.on_; }

  start({ mode = 'auto' } = {}) {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
    this.held = false;
    this.mode = POWER_REFRESH.includes(mode) ? mode : 'auto';
    if (this.on_) { this.syncTop(); return; }
    this.on_ = true;
    this.tick();
  }

  // release — the column is hidden. The 1 s clock stops now (no reads, no
  // redraws); top keeps running for graceMs, then stop(). start() within the
  // grace picks up where it was, with no restart of top.
  release(graceMs = RELEASE_GRACE_MS) {
    if (!this.on_) return;
    this.on_ = false;
    this.held = true;
    clearTimeout(this.timer);
    this.timer = null;
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => this.stop(), graceMs);
    this.releaseTimer.unref?.();
  }

  // The sessions' history is kept across stop/start (the column comes back
  // with its graphs); the latest top sample is not, so nothing old is drawn
  // as current. The top child ends here.
  stop() {
    this.on_ = false;
    this.held = false;
    clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
    clearTimeout(this.timer);
    this.timer = null;
    this.top.stop();
    this.scan = null;
    this.apps = [];
    this.topAt = null;
    this.topSec = null;
    this.totalPower = null;
    this.self = null;
  }

  syncTop() {
    if (!this.on_) return;
    const onBattery = !!(this.mac && this.mac.onBattery);
    this.top.start(topSeconds(this.mode, onBattery));
  }

  async tick() {
    if (!this.on_ || this.inflight) return;
    this.inflight = true;
    try {
      const now = this.now();
      let c = null;
      try { c = cpuTicks(this.cpusFn()); } catch {}
      const perCore = cpuPercentBetween(this.lastCpu, c);
      if (c) this.lastCpu = c;
      if (perCore != null && c?.cores) {
        this.cpuNow = { percent: Math.min(100, perCore / c.cores), cores: c.cores };
        this.cpuSeries = [...this.cpuSeries, this.cpuNow.percent].slice(-CPU_HIST);
      }
      const jobs = [Promise.resolve(this.readMemoryFn()).then((m) => { this.mem = m; }, () => {})];
      if (this.macAt == null || now - this.macAt >= MAC_EVERY_MS) {
        this.macAt = now;
        jobs.push(Promise.resolve(this.macPower.sample()).then((m) => { this.mac = m; }, () => {}));
      }
      await Promise.all(jobs);
      this.syncTop();
      if (this.on_) this.emit('change', this.snapshot());
    } finally {
      this.inflight = false;
      if (this.on_) {
        this.timer = setTimeout(() => this.tick(), this.tickMs);
        this.timer.unref?.();
      }
    }
  }

  takeTop(s) {
    if ((!this.on_ && !this.held) || !s?.procs) return;
    const now = s.takenAtMs ?? this.now();
    const skip = s.selfPid != null ? [s.selfPid] : [];
    const procs = s.procs;
    this.topAt = now;
    this.topSec = s.sec ?? null;
    let total = 0;
    for (const p of procs.values()) total += p.power || 0;
    this.totalPower = total;
    const reader = s.selfPid != null ? procs.get(s.selfPid) : null;
    const mc = procs.get(this.mcPid);
    this.self = {
      cpu: mc ? mc.cpu : null,
      memBytes: mc ? mc.memBytes : null,
      power: mc ? mc.power : null,
      readerCpu: reader ? reader.cpu : null,
      readerPower: reader ? reader.power : null,
    };

    // Apps: update every group's series, rank on the recent average.
    const groups = groupApps(procs, { skipPids: skip, mcPid: this.mcPid });
    const from = now - APP_HIST_MS;
    for (const g of groups) {
      const old = this.appSeries.get(g.name) || { t: [], power: [] };
      let i = 0;
      while (i < old.t.length && old.t[i] < from) i++;
      this.appSeries.set(g.name, {
        t: [...old.t.slice(i), now],
        power: [...old.power.slice(i), g.power],
        cpu: g.cpu,
        memBytes: g.memBytes,
        count: g.count,
        hasMc: g.hasMc,
        lastSeen: now,
      });
    }
    for (const [name, v] of this.appSeries) if (v.lastSeen < from) this.appSeries.delete(name);
    const seen = new Set(groups.map(g => g.name));
    this.apps = [...this.appSeries]
      .filter(([name]) => seen.has(name))
      .map(([name, v]) => ({
        name,
        power: v.power[v.power.length - 1] ?? 0,
        avgPower: avgSince(v.t, v.power, now - RANK_MS) ?? 0,
        cpu: v.cpu,
        memBytes: v.memBytes,
        count: v.count,
        hasMc: v.hasMc,
        t: v.t,
        series: v.power,
      }))
      .sort((a, b) => b.avgPower - a.avgPower || b.cpu - a.cpu)
      .slice(0, TOP_APPS);

    // Sessions.
    let sessions = [];
    try { sessions = this.sessionsFn() || []; } catch {}
    this.scan = scanFromTop(procs, sessions, skip);
    this.hist = pushPowerSample(this.hist, this.scan, sessions, now);
  }

  snapshot() {
    return {
      takenAtMs: this.now(),
      mode: this.mode,
      mac: this.mac,
      cpu: this.cpuNow ? { ...this.cpuNow, series: this.cpuSeries } : null,
      mem: this.mem,
      top: {
        available: this.top.available,
        running: this.top.running,
        sec: this.topSec,
        takenAtMs: this.topAt,
        totalPower: this.totalPower,
      },
      self: this.self,
      apps: this.apps,
      scan: this.scan,
      hist: this.hist,
    };
  }
}
