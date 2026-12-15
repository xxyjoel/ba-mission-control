// server/topStream.mjs — 0518: every process's CPU, memory and energy impact,
// from one long-lived `top` child read as a stream.
//
//   top -l 0 -s <sec> -stats pid,ppid,cpu,mem,power,command
//
// Why top: on macOS it is the only source of per-process energy impact (the
// POWER column, the same unitless score as Activity Monitor's Energy tab)
// without root. /usr/bin/top is setuid root, so it sees every process.
//
// Measured on an M4 Pro (515 processes) on 2026-12-15:
//   • about 0.12 s of CPU per sample, whatever columns are asked for
//     (-F, -R and -n 0 changed nothing): about 12% of one core at 1 s and
//     2.5% at 5 s. Starting it costs about 1.5 s of CPU once.
//   • each sample arrives in one write (top flushes per sample).
//   • the first sample's %CPU and POWER are all 0: it is skipped.
//   • COMMAND is the kernel's name for the process (16 chars, may hold
//     spaces: "Google Chrome"). A process.title of 'srv --token=SECRET' did
//     not show: top printed "node". It is still outside text: cleaned before
//     anything draws it.
//   • killing mc with SIGKILL ends top too: its next write hits a closed pipe.
//
// macOS only: Linux's top takes other flags. Elsewhere start() does nothing
// and the power column falls back to mc's 10 s process scan. MC_NO_TOP=1
// turns it off on a Mac too (the test runner sets it).

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

export const TOP_STATS = 'pid,ppid,cpu,mem,power,command';
export const topArgs = (sec) => ['-l', '0', '-s', String(sec), '-stats', TOP_STATS];
// After a failed start (or top exiting on its own), wait before the next try.
export const TOP_RETRY_MS = 30_000;
const MAX_BUFFER = 2 * 1024 * 1024;
// One sample arrives in one write; a pause this long ends it.
const QUIET_MS = 60;

const UNIT = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

// parseMem — top's MEM cell ("631M+", "8497K-", "1.2G", "0B") → bytes, or null.
export function parseMem(cell) {
  const m = String(cell ?? '').match(/^([\d.]+)([BKMGT]?)[+-]?$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? Math.round(n * UNIT[m[2] || 'B']) : null;
}

// Control characters out; the kernel name is at most 16 characters, 32 kept.
const cleanName = (s) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 32);

// parseTopSample — one sample's text (from "Processes:" on) →
//   { procs: Map(pid → {pid, ppid, cpu, memBytes, power, name}),
//     cpu: {user, sys, idle} | null }
// or null when the text has no process table. Never throws.
export function parseTopSample(text) {
  const t = String(text ?? '');
  const head = t.search(/^\s*PID\s+PPID\s+%CPU\s+MEM\s+POWER\s+COMMAND\s*$/m);
  if (head < 0) return null;
  const cpuM = t.match(/^CPU usage:\s*([\d.]+)% user,\s*([\d.]+)% sys,\s*([\d.]+)% idle/m);
  const procs = new Map();
  const body = t.slice(head).split('\n').slice(1);
  for (const line of body) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+([\d.]+)\s+(.*?)\s*$/);
    if (!m) continue;
    const pid = Number(m[1]);
    procs.set(pid, {
      pid,
      ppid: Number(m[2]),
      cpu: Number(m[3]) || 0,
      memBytes: parseMem(m[4]),
      power: Number(m[5]) || 0,
      name: cleanName(m[6]),
    });
  }
  return {
    procs,
    cpu: cpuM ? { user: Number(cpuM[1]), sys: Number(cpuM[2]), idle: Number(cpuM[3]) } : null,
  };
}

// splitSamples — a stream buffer → [complete sample texts], rest. A sample
// is complete when the next one starts; the last one is complete only when
// `flush` is set (the stream went quiet).
export function splitSamples(buf, flush = false) {
  const starts = [];
  const re = /^Processes:/gm;
  let m;
  while ((m = re.exec(buf))) starts.push(m.index);
  if (!starts.length) return { samples: [], rest: flush ? '' : buf };
  const samples = [];
  for (let i = 0; i < starts.length - 1; i++) samples.push(buf.slice(starts[i], starts[i + 1]));
  const last = buf.slice(starts[starts.length - 1]);
  if (flush) { samples.push(last); return { samples, rest: '' }; }
  return { samples, rest: last };
}

// TopStream — one per mc. start(sec) (re)starts top at that interval;
// stop() ends it. Emits 'sample' { takenAtMs, sec, procs, cpu, selfPid }.
// selfPid is top's own pid, so callers can leave the reader out of the lists.
export class TopStream extends EventEmitter {
  constructor({ spawnFn = spawn, platform = process.platform, now = () => Date.now(), env = process.env } = {}) {
    super();
    this.spawnFn = spawnFn;
    this.platform = platform;
    this.disabled = env?.MC_NO_TOP === '1';
    this.now = now;
    this.child = null;
    this.sec = null;
    this.buf = '';
    this.quiet = null;
    this.seen = 0;               // samples since this child started
    this.failedAt = null;        // when top last failed or ended on its own
    this.onExit = () => { try { this.child?.kill('SIGTERM'); } catch {} };
  }

  get available() { return this.platform === 'darwin' && !this.disabled; }
  get running() { return !!this.child; }

  // start — no-op when top already runs at `sec`, or a retry is not due.
  start(sec) {
    if (!this.available) return false;
    const s = Math.max(1, Math.round(Number(sec) || 1));
    if (this.child && this.sec === s) return true;
    if (!this.child && this.failedAt != null && this.now() - this.failedAt < TOP_RETRY_MS) return false;
    this.stop();
    let child;
    try {
      child = this.spawnFn('top', topArgs(s), { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      this.failedAt = this.now();
      return false;
    }
    this.child = child;
    this.sec = s;
    this.buf = '';
    this.seen = 0;
    process.once('exit', this.onExit);
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', (chunk) => this.onData(child, chunk));
    const ended = () => {
      if (this.child !== child) return;
      this.child = null;
      this.sec = null;
      this.failedAt = this.now();
      clearTimeout(this.quiet);
      process.removeListener('exit', this.onExit);
    };
    child.on('error', ended);
    child.on('exit', ended);
    return true;
  }

  stop() {
    clearTimeout(this.quiet);
    this.quiet = null;
    this.buf = '';
    const c = this.child;
    this.child = null;
    this.sec = null;
    process.removeListener('exit', this.onExit);
    if (c) { try { c.kill('SIGTERM'); } catch {} }
  }

  onData(child, chunk) {
    if (this.child !== child) return;
    this.buf += String(chunk);
    if (this.buf.length > MAX_BUFFER) this.buf = this.buf.slice(-MAX_BUFFER);
    const { samples, rest } = splitSamples(this.buf);
    this.buf = rest;
    for (const s of samples) this.take(child, s);
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.child !== child) return;
      const done = splitSamples(this.buf, true);
      this.buf = '';
      for (const s of done.samples) this.take(child, s);
    }, QUIET_MS);
    this.quiet.unref?.();
  }

  take(child, text) {
    const parsed = parseTopSample(text);
    if (!parsed) return;
    this.seen += 1;
    if (this.seen === 1) return;   // the first sample has no CPU or POWER yet
    this.emit('sample', { takenAtMs: this.now(), sec: this.sec, procs: parsed.procs, cpu: parsed.cpu, selfPid: child.pid });
  }
}
