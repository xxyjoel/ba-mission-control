// server/transcriptFacts.mjs — facts about a session that only the WHOLE
// transcript can answer (0497, 0498):
//
//   workedMs  the time claude spent working: the sum of every
//             system/turn_duration record's durationMs. Idle time is not in it,
//             so a two-month-old conversation that ran 29 hours reads 1d05h,
//             not 1464h (the owner's "hundreds or thousands of hours" report).
//   MCP       which MCP servers the session has, from claude's own
//             `deferred_tools_delta` attachment records: tools added and
//             removed (mcp__<server>__<tool>), plus the servers that failed,
//             need sign-in, or are still starting.
//   skills    the skill names claude listed to the model (`skill_listing`).
//   health    0515: the session's health score, from server/sessionHealth.mjs.
//             Every record goes into a small accumulator; the score is taken
//             after the whole-file pass and again at each turn end.
//   edits     0505: the session's recent code edits, from the result of each
//             Edit or Write call (`toolUseResult.structuredPatch`: hunks with
//             oldStart, newStart and lines marked -, + or unchanged). Only the
//             patch is kept: the same record carries whole copies of the file
//             (`originalFile`, `content`), which are dropped at once. Shell
//             edits (sed, scripts) leave no such record; the git row covers
//             them.
//
// Why a whole-file pass: the status prime (sessionFileTailer 0178) reads only
// the last 256 KiB. The tool and skill listings sit at session start, at each
// resume and right after each compaction — almost never in that window — and
// turn_duration records are spread across the whole file. scanTranscriptFacts
// reads the head up to the primed offset once, filtering lines by a cheap
// substring test before JSON.parse (measured: a 63 MB transcript in 86 ms);
// the forward tailer then applies new records through applyFact.
//
// Listing semantics, read from real transcripts (2026-12-08):
//   - deferred_tools_delta is a DELTA against what the model already has in
//     context. A resume adds and removes against the existing set.
//   - After system/compact_boundary claude sends the FULL listing again with
//     nothing removed (seen: 261 added, 0 removed, right after each boundary).
//     So the sets reset at a compact boundary, or servers removed before the
//     compaction would linger forever.
//   - skill_listing with isInitial:true is a full listing; otherwise it adds.
//   - failedMcpServers / needsAuthMcpServers / pendingMcpServers: we take the
//     LATEST record's lists as the current state. Unverified: claude may mean
//     them as one-time notices rather than a snapshot. They repeat on records
//     that add nothing, which suggests a snapshot.
//
// Every name and error string here comes from the untrusted transcript; the TUI
// must humanize() + trunc() before drawing them.

import { open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { emptyHealth, ingestHealth, scoreHealth, healthVerdict } from './sessionHealth.mjs';

// Lines worth parsing during the whole-file pass. A false positive (the word
// inside a user message) is harmless — the record type is checked after parse.
export const FACT_MARKER = /"(?:turn_duration|deferred_tools_delta|skill_listing|compact_boundary|structuredPatch)"/;
const EDIT_MARKER = '"structuredPatch"';
// 0515: records the health probes read. claude writes compact JSON, so the
// type field has no spaces. `Compact` keeps the other records the compaction
// probe counts (PreCompact / PostCompact / isCompactSummary in any record).
const HEALTH_MARKER = /"type":"(?:user|assistant|system)"|Compact/;

const SCAN_CHUNK = 1 << 20;   // 1 MiB reads
const MAX_NAMES = 4000;       // bound the sets against a runaway transcript
const MAX_SERVER_LIST = 200;
// 0505: edit bounds. Memory: at most EDITS_MAX × EDIT_LINES_MAX lines of
// EDIT_LINE_CHARS a session. The whole-file pass parses edit records only in
// the last EDIT_SCAN_WINDOW bytes (each record holds the whole file, so
// parsing every one would be slow), and skips a record over EDIT_RECORD_MAX.
export const EDITS_MAX = 30;
export const EDIT_LINES_MAX = 200;
const EDIT_LINE_CHARS = 400;
export const EDIT_RECORD_MAX = 2 * 1024 * 1024;
export const EDIT_SCAN_WINDOW = 4 * 1024 * 1024;

// A fresh fact holder. Stored on the agent under these field names so the
// forward tailer (parseEvent) and the whole-file pass share one shape.
export function emptyFacts() {
  return {
    workedMs: 0,
    mcpTools: new Set(),     // mcp__<server>__<tool> names in the model's set
    mcpFailed: [],           // [{ name, code, error, willRetry }]
    mcpNeedsAuth: [],        // [name]
    mcpPending: [],          // [name]
    skills: new Set(),       // skill names, "plugin:skill" or "skill"
    factsKnown: false,       // true once any listing or turn has been read
    workedKnown: false,      // true once the tailer has read the whole file
    edits: [],               // 0505: newest last, at most EDITS_MAX
    editsSkipped: 0,         // 0505: edit records too large to read
    healthAcc: emptyHealth(),  // 0515: what the health probes need, bounded
    healthReading: null,     // 0515: the last score, or null before one
  };
}

// Copy a fact holder onto the agent (overwrite). Used after the whole-file
// pass, before the forward tailer starts, so nothing is counted twice.
export function setFacts(agent, facts, { known = true } = {}) {
  agent.workedMs = facts.workedMs;
  // A completed pass is a measurement: a transcript with no finished turn
  // really did zero work. Before the tailer reads anything it stays unknown.
  agent.workedKnown = known;
  agent.mcpTools = facts.mcpTools;
  agent.mcpFailed = facts.mcpFailed;
  agent.mcpNeedsAuth = facts.mcpNeedsAuth;
  agent.mcpPending = facts.mcpPending;
  agent.skills = facts.skills;
  agent.factsKnown = facts.factsKnown;
  agent.edits = facts.edits;
  agent.editsSkipped = facts.editsSkipped;
  agent.healthAcc = facts.healthAcc;
  agent.healthReading = facts.healthReading;
}

export function resetFacts(agent, { known = true } = {}) { setFacts(agent, emptyFacts(), { known }); }

// Make sure the agent carries the holder fields (an agent built before this
// module existed, or a scratch object in the status prime).
function ensure(agent) {
  if (!(agent.mcpTools instanceof Set)) agent.mcpTools = new Set();
  if (!(agent.skills instanceof Set)) agent.skills = new Set();
  if (!Array.isArray(agent.mcpFailed)) agent.mcpFailed = [];
  if (!Array.isArray(agent.mcpNeedsAuth)) agent.mcpNeedsAuth = [];
  if (!Array.isArray(agent.mcpPending)) agent.mcpPending = [];
  if (!Number.isFinite(agent.workedMs)) agent.workedMs = 0;
  if (!Array.isArray(agent.edits)) agent.edits = [];
  if (!Number.isFinite(agent.editsSkipped)) agent.editsSkipped = 0;
  if (!agent.healthAcc || typeof agent.healthAcc !== 'object') agent.healthAcc = emptyHealth();
  if (agent.healthReading === undefined) agent.healthReading = null;
}

// ── 0515: session health ───────────────────────────────────────────────
// The score is taken at each turn end (claude's turn_duration record), as the
// session-benchmarking Stop hook does, and once after the whole-file pass.
// The trend compares with the previous score of THIS session in this run of
// mc: the first score after mc starts has no arrow and no trend verdict.
export function isTurnEnd(ev) {
  return ev?.type === 'system' && ev.subtype === 'turn_duration';
}

// rescoreHealth — score the holder's accumulator and store the reading.
// A transcript with nothing scorable keeps the reading null (no chip), never 0.
// No reading before claude's first answer: a transcript of metadata alone
// would score 100 off the compaction probe.
export function rescoreHealth(holder) {
  let r = null;
  try { r = scoreHealth(holder.healthAcc); } catch { r = null; }
  if (!r || !Number.isFinite(r.score) || !(r.turns > 0)) { holder.healthReading = null; return null; }
  const prev = holder.healthReading && Number.isFinite(holder.healthReading.score) ? holder.healthReading.score : null;
  const verdict = healthVerdict(r.score, prev);
  let arrow = '';
  if (prev != null) {
    const d = r.score - prev;
    arrow = d > 0.5 ? '↑' : d < -0.5 ? '↓' : '·';
  }
  holder.healthReading = {
    score: r.score,
    verdict,
    verdictWord: String(verdict).split('—')[0].trim() || '?',
    arrow,
    axes: r.axes || null,
    turns: Number.isFinite(r.turns) ? r.turns : null,
  };
  return holder.healthReading;
}

// noteHealth — one record from the forward tailer. Never throws: a health
// error must not stop the status, cost or facts that share the tailer.
export function noteHealth(agent, ev) {
  if (!agent || !ev || typeof ev !== 'object') return;
  try {
    ensure(agent);
    ingestHealth(agent.healthAcc, ev);
    if (isTurnEnd(ev)) rescoreHealth(agent);
  } catch { /* scoring is best-effort */ }
}

const int = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);

// editFromRecord — one edit from a user record whose toolUseResult carries a
// patch (Edit; Write of an existing file) or a new file's content (Write
// create: its patch is empty). null for anything else. Lines keep their
// leading -, + or space; text is cut but not cleaned: the TUI cleans it.
export function editFromRecord(ev) {
  if (!ev || ev.type !== 'user') return null;
  const t = ev.toolUseResult;
  if (!t || typeof t !== 'object' || typeof t.filePath !== 'string' || !t.filePath) return null;
  if (!Array.isArray(t.structuredPatch)) return null;
  let budget = EDIT_LINES_MAX;
  let added = 0, removed = 0, cut = false;
  const hunks = [];
  for (const h of t.structuredPatch) {
    if (!h || typeof h !== 'object' || !Array.isArray(h.lines)) continue;
    const lines = [];
    for (const raw of h.lines) {
      if (typeof raw !== 'string') continue;
      if (raw[0] === '+') added++;
      else if (raw[0] === '-') removed++;
      if (budget > 0) { lines.push(raw.slice(0, EDIT_LINE_CHARS)); budget--; } else cut = true;
    }
    if (lines.length) hunks.push({ oldStart: int(h.oldStart), newStart: int(h.newStart), lines });
  }
  let created = false;
  if (!hunks.length && t.type === 'create' && typeof t.content === 'string') {
    created = true;
    const all = t.content.split('\n');
    if (all.length && all[all.length - 1] === '') all.pop();
    added = all.length;
    cut = all.length > EDIT_LINES_MAX;
    hunks.push({ oldStart: 0, newStart: 1, lines: all.slice(0, EDIT_LINES_MAX).map(l => '+' + l.slice(0, EDIT_LINE_CHARS)) });
  }
  if (!hunks.length) return null;
  const ts = Date.parse(ev.timestamp);
  return {
    file: t.filePath.slice(0, 1000),
    ts: Number.isFinite(ts) ? ts : null,
    created, added, removed, cut,
    userModified: t.userModified === true,
    hunks,
  };
}

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : v == null ? '' : String(v).slice(0, max));

// The server half of an MCP tool name: mcp__<server>__<tool>. null otherwise.
export function mcpServerOf(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null;
  const rest = name.slice(5);
  const cut = rest.indexOf('__');
  if (cut <= 0) return null;
  return rest.slice(0, cut);
}

function serverNames(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list.slice(0, MAX_SERVER_LIST)) {
    const n = typeof x === 'string' ? x : x?.name;
    if (typeof n === 'string' && n) out.push(n.slice(0, 120));
  }
  return out;
}

// applyFact — apply one transcript record to the agent's facts. Returns true
// when something changed. Safe on any object (the status prime's scratch
// included): it only touches the fact fields.
export function applyFact(agent, ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.type === 'user') {
    const e = editFromRecord(ev);
    if (!e) return false;
    ensure(agent);
    // A new array each time, so the TUI sees the change.
    agent.edits = [...agent.edits.slice(-(EDITS_MAX - 1)), e];
    return true;
  }
  if (ev.type === 'system') {
    if (ev.subtype === 'turn_duration') {
      const ms = Number(ev.durationMs);
      ensure(agent);
      agent.factsKnown = true;
      if (Number.isFinite(ms) && ms > 0) agent.workedMs += ms;
      return true;
    }
    if (ev.subtype === 'compact_boundary') {
      // A full listing follows; start the sets over (see header).
      ensure(agent);
      agent.mcpTools = new Set();
      agent.skills = new Set();
      return true;
    }
    return false;
  }
  if (ev.type !== 'attachment') return false;
  const a = ev.attachment;
  if (!a || typeof a !== 'object') return false;
  if (a.type === 'deferred_tools_delta') {
    ensure(agent);
    agent.factsKnown = true;
    for (const n of Array.isArray(a.removedNames) ? a.removedNames : []) {
      if (typeof n === 'string') agent.mcpTools.delete(n);
    }
    for (const n of Array.isArray(a.addedNames) ? a.addedNames : []) {
      if (typeof n === 'string' && n.startsWith('mcp__') && agent.mcpTools.size < MAX_NAMES) agent.mcpTools.add(n.slice(0, 200));
    }
    for (const n of Array.isArray(a.readdedNames) ? a.readdedNames : []) {
      if (typeof n === 'string' && n.startsWith('mcp__') && agent.mcpTools.size < MAX_NAMES) agent.mcpTools.add(n.slice(0, 200));
    }
    agent.mcpFailed = (Array.isArray(a.failedMcpServers) ? a.failedMcpServers : [])
      .slice(0, MAX_SERVER_LIST)
      .filter(x => x && typeof x.name === 'string' && x.name)
      .map(x => ({
        name: x.name.slice(0, 120),
        code: x.errorCode == null ? null : str(x.errorCode, 24),
        error: str(x.error, 200),
        willRetry: x.willRetry === true,
      }));
    agent.mcpNeedsAuth = serverNames(a.needsAuthMcpServers);
    agent.mcpPending = serverNames(a.pendingMcpServers);
    return true;
  }
  if (a.type === 'skill_listing') {
    ensure(agent);
    agent.factsKnown = true;
    if (a.isInitial === true) agent.skills = new Set();
    for (const n of Array.isArray(a.names) ? a.names : []) {
      if (typeof n === 'string' && n && agent.skills.size < MAX_NAMES) agent.skills.add(n.slice(0, 120));
    }
    return true;
  }
  return false;
}

// mcpServers — the per-server view the TUI draws, sorted: failed first, then
// needs sign-in, starting, connected; by name within each.
//   state: 'connected' | 'failed' | 'auth' | 'pending'
// A server with tools in the set AND in the failed list is reported failed
// (the latest record says it failed). null when nothing has been read yet.
export function mcpServers(agent) {
  if (!agent?.factsKnown) return null;
  const tools = new Map();
  for (const n of agent.mcpTools || []) {
    const s = mcpServerOf(n);
    if (s) tools.set(s, (tools.get(s) || 0) + 1);
  }
  const out = new Map();
  for (const [name, count] of tools) out.set(name, { name, state: 'connected', tools: count });
  for (const name of agent.mcpPending || []) out.set(name, { name, state: 'pending', tools: tools.get(name) || 0 });
  for (const name of agent.mcpNeedsAuth || []) out.set(name, { name, state: 'auth', tools: tools.get(name) || 0 });
  for (const f of agent.mcpFailed || []) {
    out.set(f.name, { name: f.name, state: 'failed', tools: tools.get(f.name) || 0, code: f.code, error: f.error, willRetry: f.willRetry });
  }
  const rank = { failed: 0, auth: 1, pending: 2, connected: 3 };
  return [...out.values()].sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
}

// skillGroups — skills grouped by plugin ("plugin:skill"); bare names go under
// the empty plugin. Sorted by plugin, then by count descending.
export function skillGroups(agent) {
  if (!agent?.factsKnown) return null;
  const groups = new Map();
  for (const n of agent.skills || []) {
    const cut = n.indexOf(':');
    const plugin = cut > 0 ? n.slice(0, cut) : '';
    const skill = cut > 0 ? n.slice(cut + 1) : n;
    if (!groups.has(plugin)) groups.set(plugin, []);
    groups.get(plugin).push(skill);
  }
  return [...groups.entries()]
    .map(([plugin, names]) => ({ plugin, names: names.sort() }))
    .sort((a, b) => (a.plugin === '' ? 1 : 0) - (b.plugin === '' ? 1 : 0) || a.plugin.localeCompare(b.plugin));
}

// The snapshot fields for toJSON(). Plain data only (no Sets).
export function factsSnapshot(agent) {
  return {
    workedMs: agent?.workedKnown ? (agent.workedMs || 0) : null,
    mcp: mcpServers(agent),
    skills: skillGroups(agent),
    // 0505: the array itself, not a copy (replaced on each new edit). null
    // until the whole-file pass has run: not read yet, never "no edits".
    edits: agent?.workedKnown ? (Array.isArray(agent.edits) ? agent.edits : []) : null,
    editsSkipped: agent?.editsSkipped || 0,
    // 0515: { score, verdict, verdictWord, arrow, axes, turns } or null.
    health: agent?.healthReading || null,
  };
}

// scanTranscriptFacts — the whole-file pass over [0, endOffset). Returns a
// fact holder, or null when the file cannot be read. Only complete lines that
// end before endOffset are applied; the forward tailer starts at endOffset.
export async function scanTranscriptFacts(path, endOffset) {
  const facts = emptyFacts();
  if (!(endOffset > 0)) return facts;
  let fh;
  try { fh = await open(path, 'r'); } catch { return null; }
  try {
    const buf = Buffer.alloc(SCAN_CHUNK);
    const decoder = new StringDecoder('utf8');
    let pos = 0;
    let rest = '';
    while (pos < endOffset) {
      const want = Math.min(SCAN_CHUNK, endOffset - pos);
      const { bytesRead } = await fh.read(buf, 0, want, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      rest += decoder.write(buf.subarray(0, bytesRead));
      let start = 0;
      let nl;
      while ((nl = rest.indexOf('\n', start)) >= 0) {
        const line = rest.slice(start, nl);
        start = nl + 1;
        let fact = FACT_MARKER.test(line);
        if (fact && line.includes(EDIT_MARKER)) {
          // 0505: edits only near the end; never parse an oversized record.
          if (pos < endOffset - EDIT_SCAN_WINDOW) fact = false;
          else if (line.length > EDIT_RECORD_MAX) { facts.editsSkipped++; fact = false; }
        }
        // 0515: the health probes read user, assistant and system records.
        const health = HEALTH_MARKER.test(line);
        if (!fact && !health) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (fact) applyFact(facts, ev);
        if (health) { try { ingestHealth(facts.healthAcc, ev); } catch { /* best-effort */ } }
      }
      rest = rest.slice(start);
    }
    rescoreHealth(facts);
    return facts;
  } catch {
    return null;
  } finally {
    try { await fh.close(); } catch {}
  }
}
