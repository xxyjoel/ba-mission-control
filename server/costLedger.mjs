// server/costLedger.mjs — 0520: what Claude Code on this Mac spent, recounted
// from claude's own saved conversations.
//
// Why: mc used to keep a running tally (tui/lib/costStore.js) that added any
// rise in a session's cost. A figure that fell and came back was counted
// twice, and days of $12,339 and $12,168 showed up (2026-12-08, -10) against
// about $185 and $98 really spent. This module counts from the source instead.
// The count is the same every time it runs over the same files.
//
// What it reads: every `*.jsonl` under ~/.claude/projects/<project>/ (main
// conversations, mc's sessions and every other claude on this Mac) plus each
// active session's `<sessionId>/subagents/**/agent-*.jsonl`.
//
// Rules:
//   - one cost per reply: claude writes several lines per reply while it
//     streams, all with one message.id. The ledger keeps one entry per id (the
//     copy with the most output), across files too, so a resumed or forked
//     conversation that repeats old replies does not count them again.
//   - priced with deriveCost (models.js rates), advisor calls included.
//   - only replies stamped at or after `since` are kept (the plan week).
//
// Cost on the Mac: the first scan of a week reads every file changed in it
// (measured 2026-12-16: 56 files, 182 MB), in 1 MB chunks that yield to the
// event loop, so Ink keeps drawing. After that a 15 s tick re-checks only the
// files active this week and reads only what was added. A full walk of the
// folders (7,275 files on that Mac, about 0.5 s of system time) runs every
// 5 minutes, to catch an old conversation that was resumed.
//
// Never throws: an unreadable file or a bad line is skipped.

import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { deriveCost, advisorCost } from './jsonlConnector.mjs';

export const LEDGER_CHUNK = 1 << 20;
export const LEDGER_TICK_MS = 15_000;
export const LEDGER_WALK_MS = 5 * 60_000;
const NL = 0x0a;

// Same folder sessionFileTailer.claudeProjectDir uses.
export function defaultProjectsRoot() {
  return join(homedir(), '.claude', 'projects');
}

// One saved line → a ledger entry, or null when it is not a priced reply.
// Cheap checks first: most lines are not assistant replies.
export function parseLedgerLine(line) {
  if (!line || !line.includes('"type":"assistant"') || !line.includes('"usage"')) return null;
  let d;
  try { d = JSON.parse(line); } catch { return null; }
  if (!d || d.type !== 'assistant') return null;
  const m = d.message;
  if (!m || typeof m.id !== 'string' || !m.usage || !m.model) return null;
  const ts = Date.parse(d.timestamp ?? '');
  if (!Number.isFinite(ts)) return null;
  const u = m.usage;
  return {
    id: m.id,
    ts,
    usd: deriveCost(u, m.model),
    advisorUsd: advisorCost(u, m.model),
    model: m.model,
    sessionId: typeof d.sessionId === 'string' ? d.sessionId : null,
    out: u.output_tokens || 0,
    tokIn: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0),
    tokCacheRead: u.cache_read_input_tokens || 0,
  };
}

const yieldNow = () => new Promise(r => setImmediate(r));

export class CostLedger extends EventEmitter {
  constructor({ root = defaultProjectsRoot(), fs = fsp, chunk = LEDGER_CHUNK } = {}) {
    super();
    this.root = root;
    this.fs = fs;
    this.chunk = chunk;
    this.since = null;          // ms; replies before it are not kept
    this.entries = new Map();   // message id → entry
    this.files = new Map();     // path → { offset, carry: Buffer|null, mtime, size }
    this.projDirs = new Map();  // project dir → its mtime when last listed
    this.subDirs = new Map();   // subagents dir → its mtime when last listed
    this.ready = false;         // true after the first full scan
    this.lastWalk = 0;
    this._busy = null;
    this._timer = null;
    this._gen = 0;              // bumps on a reset; a scan from before it stops
    this.version = 0;           // bumps whenever entries change
    this._cum = null;           // { version, ts: [], sum: [] } for between()
  }

  // Keep replies from `ms` on. An earlier start than before needs every file
  // read again from the top; a later one only drops old entries.
  setSince(ms) {
    if (!Number.isFinite(ms)) return;
    if (this.since == null || ms < this.since) {
      this.since = ms;
      this.entries.clear();
      this.files.clear();
      this.projDirs.clear();
      this.subDirs.clear();
      this.ready = false;
      this.lastWalk = 0;
      this._gen++;
      this.version++;
      return;
    }
    if (ms === this.since) return;
    this.since = ms;
    let dropped = false;
    for (const [id, e] of this.entries) if (e.ts < ms) { this.entries.delete(id); dropped = true; }
    if (dropped) { this.version++; this.emit('change'); }
  }

  start({ tickMs = LEDGER_TICK_MS } = {}) {
    if (this._timer) return;
    this.refresh();
    this._timer = setInterval(() => this.refresh(), tickMs);
    this._timer.unref?.();
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  // One pass: a full walk when one is due, else only the active files.
  // Concurrent calls share the pass in flight.
  refresh({ now = Date.now(), full = false } = {}) {
    if (this._busy) return this._busy;
    this._busy = this._pass(now, full).finally(() => { this._busy = null; });
    return this._busy;
  }

  async _pass(now, full) {
    if (this.since == null) return false;
    const gen = this._gen;
    const walk = full || !this.ready || now - this.lastWalk >= LEDGER_WALK_MS;
    let added = false;
    try {
      const files = walk ? await this._walk() : await this._hot();
      for (const f of files) {
        if (gen !== this._gen) return false;
        if (await this._read(f, gen)) added = true;
      }
      if (walk) this.lastWalk = now;
    } catch { /* never throws */ }
    if (gen !== this._gen) return false;
    const first = !this.ready;
    this.ready = true;
    if (first) this.emit('ready');
    if (added || first) this.emit('change');
    return added;
  }

  async _stat(p) {
    try { return await this.fs.stat(p); } catch { return null; }
  }

  async _list(dir) {
    try { return await this.fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  }

  // Every project folder's *.jsonl, plus the sub-agent files of each session
  // active this week. Returns the files that changed in the window.
  async _walk() {
    const out = [];
    for (const d of await this._list(this.root)) {
      if (!d.isDirectory()) continue;
      const proj = join(this.root, d.name);
      const st = await this._stat(proj);
      if (st) this.projDirs.set(proj, st.mtimeMs);
      for (const f of await this._list(proj)) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const p = join(proj, f.name);
        if (await this._consider(p)) out.push(p);
      }
    }
    out.push(...await this._subagentFiles(out, true));
    return out;
  }

  // Between walks: files already active this week, new files in a project
  // folder that changed, and new sub-agent files of active sessions.
  async _hot() {
    const out = [];
    for (const [proj, mt] of this.projDirs) {
      const st = await this._stat(proj);
      if (!st || st.mtimeMs === mt) continue;
      this.projDirs.set(proj, st.mtimeMs);
      for (const f of await this._list(proj)) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const p = join(proj, f.name);
        if (!this.files.has(p) && await this._consider(p)) out.push(p);
      }
    }
    for (const p of this.files.keys()) {
      if (out.includes(p)) continue;
      if (await this._consider(p)) out.push(p);
    }
    out.push(...await this._subagentFiles([...this.files.keys()], false).then(l => l.filter(p => !out.includes(p))));
    return out;
  }

  // The sub-agent files under each active main conversation `<sid>.jsonl`.
  async _subagentFiles(mains, force) {
    const out = [];
    for (const m of mains) {
      if (!m.endsWith('.jsonl') || m.includes('/subagents/')) continue;
      const dir = join(m.slice(0, -'.jsonl'.length), 'subagents');
      const st = await this._stat(dir);
      if (!st) continue;
      const known = this.subDirs.get(dir);
      if (!force && known === st.mtimeMs) continue;
      this.subDirs.set(dir, st.mtimeMs);
      for (const f of await this._list(dir)) {
        if (f.isFile() && f.name.endsWith('.jsonl')) {
          const p = join(dir, f.name);
          if (await this._consider(p)) out.push(p);
        } else if (f.isDirectory() && f.name === 'workflows') {
          for (const run of await this._list(join(dir, 'workflows'))) {
            if (!run.isDirectory()) continue;
            for (const g of await this._list(join(dir, 'workflows', run.name))) {
              if (!g.isFile() || !g.name.endsWith('.jsonl')) continue;
              const p = join(dir, 'workflows', run.name, g.name);
              if (await this._consider(p)) out.push(p);
            }
          }
        }
      }
    }
    return out;
  }

  // True when the file has bytes in the window that were not read yet.
  async _consider(p) {
    const st = await this._stat(p);
    if (!st) return false;
    const known = this.files.get(p);
    if (!known) {
      if (st.mtimeMs < this.since) return false;
      this.files.set(p, { offset: 0, carry: null, mtime: st.mtimeMs, size: st.size });
      return st.size > 0;
    }
    if (st.size < known.offset) {          // rewritten shorter: read again
      known.offset = 0; known.carry = null;
    }
    known.mtime = st.mtimeMs;
    known.size = st.size;
    return st.size > known.offset;
  }

  async _read(p, gen) {
    const f = this.files.get(p);
    if (!f) return false;
    let fh;
    try { fh = await this.fs.open(p, 'r'); } catch { return false; }
    let added = false;
    try {
      while (f.offset < f.size) {
        if (gen !== this._gen) return false;
        const len = Math.min(this.chunk, f.size - f.offset);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, f.offset);
        if (!bytesRead) break;
        f.offset += bytesRead;
        const data = f.carry ? Buffer.concat([f.carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
        const cut = data.lastIndexOf(NL);
        if (cut < 0) { f.carry = data; continue; }
        f.carry = cut + 1 < data.length ? Buffer.from(data.subarray(cut + 1)) : null;
        for (const line of data.subarray(0, cut).toString('utf8').split('\n')) {
          const e = parseLedgerLine(line);
          if (e && this._add(e)) added = true;
        }
        await yieldNow();
      }
    } catch { /* keep what was read */ } finally {
      try { await fh.close(); } catch {}
    }
    return added;
  }

  _add(e) {
    if (e.ts < this.since) return false;
    const prev = this.entries.get(e.id);
    if (prev && prev.out > e.out) return false;
    if (prev && prev.out === e.out && prev.usd === e.usd) return false;
    this.entries.set(e.id, prev ? { ...e, ts: Math.min(prev.ts, e.ts) } : e);
    this.version++;
    return true;
  }

  // between(t0, t1) — the same as total(t0, t1), in O(log n) after one sort
  // per change. For planRate.bestRate, which asks for many ranges.
  between(t0, t1) {
    if (!this._cum || this._cum.version !== this.version) {
      const list = [...this.entries.values()].sort((a, b) => a.ts - b.ts);
      const ts = new Array(list.length);
      const sum = new Array(list.length + 1);
      sum[0] = 0;
      for (let i = 0; i < list.length; i++) { ts[i] = list[i].ts; sum[i + 1] = sum[i] + list[i].usd; }
      this._cum = { version: this.version, ts, sum };
    }
    const { ts, sum } = this._cum;
    const lower = (t) => { let lo = 0, hi = ts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; } return lo; };
    return sum[lower(t1)] - sum[lower(t0)];
  }

  // USD of replies stamped in [t0, t1).
  total(t0 = -Infinity, t1 = Infinity) {
    let usd = 0;
    for (const e of this.entries.values()) if (e.ts >= t0 && e.ts < t1) usd += e.usd;
    return usd;
  }

  // One session's replies in the window, sub-agents included.
  sessionSummary(sessionId) {
    const s = { usd: 0, advisorUsd: 0, messages: 0, byModel: {}, tokIn: 0, tokOut: 0, tokCacheRead: 0 };
    if (!sessionId) return s;
    for (const e of this.entries.values()) {
      if (e.sessionId !== sessionId) continue;
      s.usd += e.usd;
      s.advisorUsd += e.advisorUsd;
      s.messages += 1;
      s.byModel[e.model] = (s.byModel[e.model] || 0) + e.usd;
      s.tokIn += e.tokIn;
      s.tokOut += e.out;
      s.tokCacheRead += e.tokCacheRead;
    }
    return s;
  }
}
