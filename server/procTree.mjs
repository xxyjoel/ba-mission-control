// server/procTree.mjs — 0500: what runs under each session's claude, which
// TCP ports those processes listen on, and which ports were left behind.
//
// Two commands, both argv-form execFile (no shell, nothing interpolated):
//   ps -A -o pid=,ppid=,pcpu=,rss=,ucomm=
//       every process, its parent, cpu, memory and PROGRAM NAME. mc never
//       reads or keeps a command line (they can hold tokens and paths).
//       Not `comm`: on macOS it shows a title the process set for itself,
//       and `process.title = 'srv --token=SECRET'` came through whole (tested
//       2026-12-08). `ucomm` is the kernel's name from launch (16 chars).
//       Linux lets a process rename that too (prctl), so only the first word
//       is kept: "srv --token=…" → "srv".
//   lsof -nP -iTCP -sTCP:LISTEN -F pn
//       listening TCP sockets: p<pid> then n<addr:port> rows (-F always adds
//       f<fd> rows; they are skipped).
// Measured on macOS 2026-12-08: about 10 ms and 30 ms. The TUI runs a scan
// every SCAN_EVERY_MS only while the side panel is on (0470: idle cost).
//
// Orphans: a listener seen under a slot's claude is remembered (pid, port,
// program, slot, claude's pid). When that claude has ended and the same pid
// still listens on the same port with the same program, the port is an
// orphan. A process that left the tree while its claude still runs (a server
// that put itself in the background) is not one: its session is still there. Memory only: an mc restart forgets
// which session a port came from, so ports orphaned before mc started are not
// reported.

import { execFile } from 'node:child_process';

export const SCAN_EVERY_MS = 10_000;
const MAX_DEPTH = 6;
const MAX_PER_SLOT = 64;

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      // lsof exits 1 when nothing matches; partial stdout is still data.
      resolve(String(stdout || ''));
    });
  });
}

// programName — the first word of the name, path dropped, at most 32 chars.
// Never more: anything after a space may be an argument.
export const programName = (p) => {
  const s = String(p || '').trim().split(/\s+/)[0] || '';
  const cut = s.lastIndexOf('/');
  return (cut >= 0 ? s.slice(cut + 1) : s).replace(/:$/, '').slice(0, 32);
};

// parsePsTree — `pid ppid pcpu rss ucomm` rows → Map(pid → {pid, ppid, cpu,
// memKb, name}). The name is cut to its first word (programName).
export function parsePsTree(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/);
    if (!m) continue;
    const pid = Number(m[1]);
    out.set(pid, { pid, ppid: Number(m[2]), cpu: Number(m[3]), memKb: Number(m[4]), name: programName(m[5]) });
  }
  return out;
}

// parseLsofListen — `-F pn` output → Map(pid → sorted unique ports).
export function parseLsofListen(text) {
  const out = new Map();
  let pid = null;
  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1);
    if (tag === 'p') { pid = Number(val); continue; }
    if (tag !== 'n' || !Number.isInteger(pid)) continue;
    const cut = val.lastIndexOf(':');
    const port = cut >= 0 ? Number(val.slice(cut + 1)) : NaN;
    if (!Number.isInteger(port) || port <= 0) continue;
    if (!out.has(pid)) out.set(pid, new Set());
    out.get(pid).add(port);
  }
  return new Map([...out].map(([p, s]) => [p, [...s].sort((a, b) => a - b)]));
}

function childrenIndex(procs) {
  const kids = new Map();
  for (const p of procs.values()) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  return kids;
}

// descendants — every process under rootPid (not the root itself), with its
// depth (1 = started by claude directly). Bounded in depth and count.
export function descendants(procs, rootPid, kids = childrenIndex(procs)) {
  const out = [];
  const queue = (kids.get(rootPid) || []).map(pid => [pid, 1]);
  const seen = new Set([rootPid]);
  while (queue.length && out.length < MAX_PER_SLOT) {
    const [pid, depth] = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = procs.get(pid);
    if (!p) continue;
    out.push({ ...p, depth });
    if (depth < MAX_DEPTH) for (const c of kids.get(pid) || []) queue.push([c, depth + 1]);
  }
  return out;
}

// ProcWatch — one per mc. scan(sessions) where sessions is
// [{slot, id, name, pid}] (pid = the slot's claude). Returns
//   { bySlot: { [slot]: [{pid, name, cpu, memKb, ports, depth}] },
//     claude: { [slot]: {pid, name, cpu, memKb} }   (0503: claude itself)
//     ports:  { [slot]: [{pid, port}] },
//     orphans: [{pid, port, name, slot, sessionName, endedAt}] }
export class ProcWatch {
  constructor({ runCmd = run, now = () => Date.now() } = {}) {
    this.runCmd = runCmd;
    this.now = now;
    // key `${pid}:${port}` → { pid, port, name, slot, sessionName, claudePid, endedAt }
    this.seen = new Map();
  }

  async scan(sessions) {
    const [psOut, lsofOut] = await Promise.all([
      this.runCmd('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,rss=,ucomm=']),
      this.runCmd('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn']),
    ]);
    return this.apply(parsePsTree(psOut), parseLsofListen(lsofOut), sessions);
  }

  // Pure given its inputs plus this.seen — the part the tests drive.
  apply(procs, listen, sessions) {
    const kids = childrenIndex(procs);
    const bySlot = {};
    const claude = {};
    const ports = {};
    const under = new Map();   // pid → slot whose live claude it descends from
    const liveClaude = new Set();
    for (const s of sessions || []) {
      if (Number.isInteger(s.pid) && procs.has(s.pid)) liveClaude.add(s.pid);
    }
    for (const s of sessions || []) {
      if (!Number.isInteger(s.pid) || !procs.has(s.pid)) { bySlot[s.slot] = []; ports[s.slot] = []; continue; }
      const list = descendants(procs, s.pid, kids).map(p => ({ ...p, ports: listen.get(p.pid) || [] }));
      bySlot[s.slot] = list;
      const self = procs.get(s.pid);
      claude[s.slot] = { pid: self.pid, name: self.name, cpu: self.cpu, memKb: self.memKb };
      ports[s.slot] = [];
      for (const p of list) {
        under.set(p.pid, s.slot);
        for (const port of p.ports) {
          ports[s.slot].push({ pid: p.pid, port });
          const key = `${p.pid}:${port}`;
          // (Re)attribute: still under a live claude, so not an orphan.
          this.seen.set(key, { pid: p.pid, port, name: p.name, slot: s.slot, sessionName: s.name || '', claudePid: s.pid, endedAt: null });
        }
      }
    }
    const orphans = [];
    for (const [key, o] of this.seen) {
      const p = procs.get(o.pid);
      const stillListening = !!p && p.name === o.name && (listen.get(o.pid) || []).includes(o.port);
      if (!stillListening) { this.seen.delete(key); continue; }
      if (under.has(o.pid) || liveClaude.has(o.claudePid)) continue;
      // Its claude has ended; the port is still open.
      if (o.endedAt == null) o.endedAt = this.now();
      orphans.push({ ...o });
    }
    orphans.sort((a, b) => a.slot - b.slot || a.port - b.port);
    return { bySlot, claude, ports, orphans };
  }

  // verify — right before a stop: the pid must still run the same program
  // and still listen on the same port (pids get reused). Fresh commands.
  async verify(o) {
    const [psOut, lsofOut] = await Promise.all([
      this.runCmd('ps', ['-o', 'pid=,ppid=,pcpu=,rss=,ucomm=', '-p', String(o.pid)]),
      this.runCmd('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn', '-a', '-p', String(o.pid)]),
    ]);
    const p = parsePsTree(psOut).get(o.pid);
    const ports = parseLsofListen(lsofOut).get(o.pid) || [];
    return !!p && p.name === o.name && ports.includes(o.port);
  }

  // stop — SIGTERM to that one pid (never a process group), after verify.
  // Returns { ok, reason }.
  async stop(o, { kill = (pid, sig) => process.kill(pid, sig) } = {}) {
    if (!Number.isInteger(o?.pid) || o.pid <= 1) return { ok: false, reason: 'bad pid' };
    if (!(await this.verify(o))) {
      this.seen.delete(`${o.pid}:${o.port}`);
      return { ok: false, reason: `pid ${o.pid} is no longer ${o.name} on :${o.port}; nothing stopped` };
    }
    try { kill(o.pid, 'SIGTERM'); } catch (e) { return { ok: false, reason: e.code || e.message }; }
    this.seen.delete(`${o.pid}:${o.port}`);
    return { ok: true };
  }
}
