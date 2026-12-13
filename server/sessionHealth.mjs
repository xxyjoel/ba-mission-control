// server/sessionHealth.mjs — session health score for one claude transcript.
//
// A port of the session-level scoring in the Python "session health" engine
// (session-benchmarking: core/session_health.py run_benchmark, score_band,
// HEADLINE_AXES, _add_group_rollups, synthesize_verdict; the probes in
// core/session_probes/*.py; core/prompt_metrics.py; the Claude Code adapter in
// core/adapters/claude_code.py). Uncalibrated, Python default config, no repo
// probes: in session mode Python demotes repo probes to report_only, so the
// headline comes only from the four axes below.
//
//   stuck      (axis weight 2.5)  edit_revisits 2.5, repeated_identical_error 2.0,
//                                 edit_test_edit_cycles 2.0, identical_command_rerun 1.5,
//                                 hardcode_to_pass 1.0, edit_then_revert 0.7,
//                                 abandoned_edits 0.5, tool_entropy 0.4
//   efficiency (0.6)              tokens_per_turn 1.0, cache_hit_rate 0.8,
//                                 compaction_frequency 0.6, max_tokens_truncation 0.8
//   execution  (0.6)              failed_tool_rate 1.2, iterations_per_turn 0.5
//   human      (1.5)              prompt_health 0.5
//
// Axis = weighted mean of its AVAILABLE members, rounded to 1 decimal; score =
// weighted mean of the available axes, rounded to 1 decimal. Rounding is
// Python's round() (half-even on the exact binary value), see pyRound.
//
// API (the rest of mc calls exactly these):
//   emptyHealth()              -> accumulator (plain object)
//   ingestHealth(acc, ev)      ev = ONE parsed JSONL record, any type. Never throws.
//   scoreHealth(acc, opts)     -> { score, axes, probes, turns } | null. Pure: it
//                                 never changes acc, so it may run after any record.
//                                 opts.pythonPromptRule: true drops difference 6
//                                 (the parity tests use it).
//   healthVerdict(score, prev) -> verdict string (null when score is null)
//
// Records arrive in file order (the existing lines, then new ones as claude
// appends). After any record, scoreHealth(acc) equals what Python computes over
// the same records in one batch, within the bounds below.
//
// DIFFERENCES FROM PYTHON (on purpose):
//   1. User-record content. Python's adapter reads a TOP-LEVEL `content` on
//      type:"user" records. Real claude transcripts keep it in
//      `message.content` and have no top-level `content`, so Python on a real
//      transcript joins no tool_result (failed_tool_rate is always 0, S3 and S7
//      never fire, S2 never counts a cycle) and reads every user record,
//      tool feedback included, as an empty prompt (prompt_health is always
//      100). We read the top-level `content` when the key exists (Python's
//      shape, so Python's own fixtures still match) and `message.content`
//      otherwise. For bug-for-bug parity, change userContent() to return
//      Object.hasOwn(rec, 'content') ? rec.content : ''.
//   2. abandoned_edits (S8). Python skips an unreferenced edited file that no
//      longer exists on disk (os.path.exists). This engine reads no files, so
//      every unreferenced edited file counts, including one deleted later by
//      means that never name it (a deleting Bash command that names the file
//      already counts as a reference in both).
//   3. Malformed records. Python raises on a record that is not a JSON object,
//      on a non-object `message`/`input`, on a null token count and the like;
//      the raise makes that probe (often every probe) unavailable for the
//      whole session. Here a non-object record is ignored, a non-object
//      message/usage/input reads as {}, a non-number token count as 0, a
//      non-string tool name/path/command as absent. Parity holds for
//      well-formed claude records.
//   4. An unavailable probe has score null and value null (Python: 0.0), and
//      scoreHealth returns null when no axis is available (Python falls back
//      to repo probes, or 0.0): 0 would render as the worst score.
//   5. The DRIFTING verdict is gone, see healthVerdict.
//   6. prompt_health's restate penalty. Python takes 10 points per restated
//      prompt pair however long the session, so with real prompts (difference
//      1) a long session hits 0: 391 restates over 1134 prompts, or 9 over 86,
//      both scored 0. Up to PROMPT_SCALE_FROM prompts this engine is the same
//      as Python. Past that the penalty is multiplied by
//      PROMPT_SCALE_FROM / prompts, so it follows the SHARE of prompts that
//      are restates: 9 over 86 costs about 10 points, 391 over 1134 about 34.
//      The user chose this on 2026-12-13 (task 0515). The correction-density
//      half of the penalty is a share already and is unchanged.
//
// KEPT FROM PYTHON (parity), worth knowing when showing the number:
//   - compaction_frequency counts every record in which ANY key or string
//     contains "PreCompact", "PostCompact" or "isCompactSummary". A Read or
//     Edit of a file that mentions a PreCompact hook counts as a compaction.
//   - compaction_frequency is available from the first record, so a transcript
//     of metadata records only (no turn yet) scores 100 on the efficiency axis
//     alone. Callers may want to wait for `turns > 0` before showing a score.
//   - Sidechain (sub-agent) records count for tool calls and prompts; only the
//     per-turn probes (E1, E2, E4, E8) skip them. Each assistant RECORD is a
//     turn (claude writes one record per content block, repeating the usage).
//   - S3's regexes follow Python's Unicode \s, \b and \d (Python 3.9 tables:
//     Unicode 13; Node's are newer, so characters added since can differ).
//
// BOUNDS (the accumulator never holds file contents, tool_result bodies,
// toolUseResult.originalFile or whole prompts; long strings become hashes):
//   MAX_IDS       20000  tool_use ids kept to join results (E7, S3, S7). The
//                        oldest id is dropped first. A result (or a reused id)
//                        that arrives after 20000 newer ids no longer joins.
//   MAX_PATHS     10000  distinct edited file paths (S1, S6, S8). Paths past
//                        this are not counted.
//   MAX_PATH_CHARS 4096  a longer path is kept as a hash: equality still
//                        holds, S8's suffix match against it does not.
//   MAX_CMDS      20000  distinct Bash commands (S4); past this a new command
//                        is counted as unique but its repeats are not.
//   MAX_ERR_KEYS  20000  distinct normalized errors (S3).
//   MAX_NAMES      2000  distinct tool names (S5).
//   MAX_S6        40000  stored S6 edit keys (two per Edit with old/new strings).
//   ERR_CUT       65536  S3 cuts error text to this many chars before the
//                        regexes: two errors identical up to the cut count as
//                        one (claude caps Bash output at 30000 chars).
//   PROMPT_CUT   131072  H3/H4 tokenize only this much of a prompt: a
//                        correction word or topic word past it is missed.
//   TAIL_KEEP        64  S2/S7 always replay their last 64 edit/test events at
//                        score time, so late or repeated results inside that
//                        window still count. A second tool_result for a test
//                        call already committed (further back) changes E7/S3
//                        but not S2/S7. Claude writes one result per call, so
//                        this needs a duplicated result.
//   TAIL_MAX       4096  an edit/test event waiting on a test result is
//                        committed as "no result" after 4096 newer events; a
//                        result that arrives later changes E7/S3 but not S2/S7.
//                        The tail array holds at most ~2 x TAIL_MAX small
//                        event objects (path keys are shared or hashed).
//   Strings: the longest string kept is a path (<= MAX_PATH_CHARS); commands,
//   errors, old/new strings, prompt tokens over 40 chars and long names are
//   kept as 96-bit hashes. The previous prompt's word set (H3) is the only
//   per-prompt state. Everything else is a counter. Memory is O(distinct
//   paths + commands + errors + recent ids): a few MB at the caps; a
//   104k-record real transcript held 8.6k ids, 5.8k commands, 160 paths.
//
// Untrusted input: every key taken from the transcript goes into a Map or Set,
// never onto a plain object. Detail strings carry transcript text (file
// basenames, tool names): the TUI must sanitize them before drawing.

import { createHash } from 'node:crypto';

// ---------------------------------------------------------------- constants --

const WEIGHTS = Object.freeze({
  edit_revisits: 2.5,
  repeated_identical_error: 2.0,
  edit_test_edit_cycles: 2.0,
  identical_command_rerun: 1.5,
  hardcode_to_pass: 1.0,
  edit_then_revert: 0.7,
  abandoned_edits: 0.5,
  tool_entropy: 0.4,
  tokens_per_turn: 1.0,
  cache_hit_rate: 0.8,
  compaction_frequency: 0.6,
  max_tokens_truncation: 0.8,
  failed_tool_rate: 1.2,
  iterations_per_turn: 0.5,
  prompt_health: 0.5,
});

// Order matters: Python sums members in this order and axes in this order.
const AXES = Object.freeze([
  ['stuck', 2.5, ['edit_revisits', 'repeated_identical_error', 'edit_test_edit_cycles',
    'identical_command_rerun', 'hardcode_to_pass', 'edit_then_revert',
    'abandoned_edits', 'tool_entropy']],
  ['efficiency', 0.6, ['tokens_per_turn', 'cache_hit_rate', 'compaction_frequency',
    'max_tokens_truncation']],
  ['execution', 0.6, ['failed_tool_rate', 'iterations_per_turn']],
  ['human', 1.5, ['prompt_health']],
]);

export const REGRESSION_DROP = 8.0;

const MAX_IDS = 20000;
const MAX_PATHS = 10000;
const MAX_PATH_CHARS = 4096;
const MAX_CMDS = 20000;
const MAX_ERR_KEYS = 20000;
const MAX_NAMES = 2000;
const MAX_NAME_CHARS = 256;
const MAX_ID_CHARS = 256;
const MAX_S6 = 40000;
const ERR_CUT = 65536;
const PROMPT_CUT = 131072;
const TAIL_KEEP = 64;
const TAIL_MAX = 4096;
const SHORT_KEY = 40;          // strings up to this length are kept as-is as keys
const DETAIL_NAME_CHARS = 120; // basenames / tool names quoted in detail strings

export const HEALTH_LIMITS = Object.freeze({
  MAX_IDS, MAX_PATHS, MAX_PATH_CHARS, MAX_CMDS, MAX_ERR_KEYS, MAX_NAMES, MAX_S6,
  ERR_CUT, PROMPT_CUT, TAIL_KEEP, TAIL_MAX,
});

// S2 / S7: Bash command substrings that mark a test run.
const TEST_KEYWORDS = ['pytest', 'jest', 'go test', 'npm test', 'yarn test',
  'python -m pytest', 'python3 -m pytest', 'make test', 'cargo test', 'mvn test',
  'gradle test'];
// S7: path substrings that mark a test file ("_test", "tests/" are implied by "test").
const TEST_PATH_PATTERNS = ['test', 'spec', '_test', 'tests/'];

// H3/H4 (prompt_metrics.py). The apostrophe words can never match [a-z0-9]+
// tokens; kept for fidelity.
const CORRECTION = new Set(['no', 'not', 'wrong', 'still', 'again', 'undo', 'revert',
  'broke', 'broken', "doesn't", "didn't", "isn't", 'nope']);
const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'and',
  'or', 'in', 'on', 'at', 'it', 'this', 'that', 'with', 'for', 'please', 'you', 'i',
  'me', 'my', 'we', 'your', 's', 't', 'do', 'does', 'did', 'has', 'have']);
const RE_TOKENS = /[a-z0-9]+/g;

// Python's whitespace (str.isspace, and \s in re): JS \s lacks \x1c-\x1f and
// \x85 and adds ﻿.
const PY_WS = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const RE_ERR_PATHS = new RegExp(`[~/][^${PY_WS}]+`, 'g');
const RE_ERR_HEX = /0x[0-9a-f]+/g;
// Python's \b\d+\b is Unicode-aware: \d = Nd, \w = letters, numbers, "_".
const RE_ERR_NUMS = /(?<![\p{L}\p{N}_])\p{Nd}+(?![\p{L}\p{N}_])/gu;
const RE_ERR_WS = new RegExp(`[${PY_WS}]+`, 'g');

const EMPTY = Object.freeze(Object.create(null));

// ------------------------------------------------------------------ helpers --

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Python bool(v) for a JSON value.
function pyTruthy(v) {
  if (v === null || v === undefined) return false;
  switch (typeof v) {
    case 'boolean': return v;
    case 'number': return v !== 0;
    case 'string': return v.length > 0;
    case 'object':
      if (Array.isArray(v)) return v.length > 0;
      for (const k in v) if (Object.hasOwn(v, k)) return true;
      return false;
    default: return true;
  }
}

function isPyWs(c) {
  return (c >= 0x09 && c <= 0x0d) || (c >= 0x1c && c <= 0x20) || c === 0x85 || c === 0xa0 ||
    c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
    c === 0x202f || c === 0x205f || c === 0x3000;
}

// Python str.strip() with no argument.
function pyStrip(s) {
  let a = 0;
  let b = s.length;
  while (a < b && isPyWs(s.charCodeAt(a))) a++;
  while (b > a && isPyWs(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}

// Python round(x, nd) for a float: half-even on the exact binary value. x is a
// tie at nd decimals only when x * 2^(nd+1) is an odd integer; then x * 10^nd
// is an exact half-integer (for the magnitudes here) and we pick the even
// neighbour. Otherwise toFixed rounds the exact value correctly.
export function pyRound(x, nd) {
  if (!Number.isFinite(x)) return x;
  const ax = Math.abs(x);
  const y = ax * 2 ** (nd + 1);
  if (Number.isInteger(y) && y % 2 === 1 && y < 2 ** 52) {
    const lo = Math.floor(ax * 10 ** nd);
    const n = lo % 2 === 0 ? lo : lo + 1;
    const r = n / 10 ** nd;
    return x < 0 ? -r : r;
  }
  return Number(x.toFixed(nd));
}

// Python f"{x:.{nd}f}".
function pyFixed(x, nd) {
  return pyRound(x, nd).toFixed(nd);
}

// Python max(0.0, min(hi, t)): unlike Math.min/max, a NaN t clamps to hi.
function pyClamp(t, hi) {
  const lo = t < hi ? t : hi;
  return lo > 0.0 ? lo : 0.0;
}

// Python score_band: linear 0..100, value==best -> 100, value==worst -> 0.
function scoreBand(value, best, worst) {
  if (best === worst) return 100.0;
  const t = pyClamp((value - best) / (worst - best), 1.0);
  return pyRound(100.0 * (1.0 - t), 1);
}

// 96-bit digest of a string (utf16le keeps every code unit, lone surrogates too).
function digest(s) {
  return createHash('sha1').update(s, 'utf16le').digest('base64').slice(0, 16);
}

// A compact key that compares equal exactly when the strings do.
const strKey = (s) => (s.length <= SHORT_KEY ? '=' + s : '#' + digest(s));

// Python os.path.basename (posix).
const basename = (p) => p.slice(p.lastIndexOf('/') + 1);

// Key for a tool_use id / tool_result tool_use_id. Python joins by dict key:
// strings by value, numbers by value (1 == 1.0 == True). Other types make
// Python raise; here they just do not join.
function idKey(v) {
  if (typeof v === 'string') return v.length <= MAX_ID_CHARS ? v : '#' + digest(v);
  if (typeof v === 'number') return Number.isFinite(v) ? '\u0000n' + String(v) : null;
  if (typeof v === 'boolean') return v ? '\u0000n1' : '\u0000n0';
  return null;
}

// Key for an S6 old_string / new_string value (compared with == in Python).
function valKey(v) {
  if (typeof v === 'string') return strKey(v);
  if (typeof v === 'number' || typeof v === 'boolean') return '\u0000' + String(Number(v));
  return '\u0000' + typeof v;
}

// ToolCall.file_path: input.file_path or input.path (first truthy one).
function filePath(input) {
  const a = input.file_path;
  if (pyTruthy(a)) return typeof a === 'string' ? a : null;
  const b = input.path;
  if (pyTruthy(b)) return typeof b === 'string' ? b : null;
  return null;
}

// Usage token field: missing -> 0. Python adds bools as ints.
function tokNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return 0;
}

// len(usage.iterations or []).
function pyLen(v) {
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'string') return v.length;
  if (isObj(v)) return Object.keys(v).length;
  return 0;
}

// The tool_result text (adapter: list -> joined text parts, str -> itself,
// number/bool -> str()), cut to ERR_CUT chars. Only called for errors.
function resultText(raw) {
  if (typeof raw === 'string') return raw.length > ERR_CUT ? raw.slice(0, ERR_CUT) : raw;
  if (Array.isArray(raw)) {
    let out = '';
    for (const item of raw) {
      let part = '';
      if (isObj(item)) { if (typeof item.text === 'string') part = item.text; }
      else if (typeof item === 'string') part = item;
      if (part) {
        out += part.length > ERR_CUT - out.length ? part.slice(0, ERR_CUT - out.length) : part;
        if (out.length >= ERR_CUT) break;
      }
    }
    return out;
  }
  if (typeof raw === 'number') return String(raw);
  if (typeof raw === 'boolean') return raw ? 'True' : 'False';
  return '';
}

// S3 _normalize: lowercase, drop paths, hex addresses, bare numbers, collapse
// whitespace, strip. Input is already cut to ERR_CUT.
function errKey(text) {
  let s = text.toLowerCase();
  s = s.replace(RE_ERR_PATHS, ' ');
  s = s.replace(RE_ERR_HEX, ' ');
  s = s.replace(RE_ERR_NUMS, ' ');
  s = s.replace(RE_ERR_WS, ' ');
  return strKey(pyStrip(s));
}

function hasTestKeyword(cmdLower) {
  for (const kw of TEST_KEYWORDS) if (cmdLower.includes(kw)) return true;
  return false;
}

function isTestPath(p) {
  const low = p.toLowerCase();
  for (const pat of TEST_PATH_PATTERNS) if (low.includes(pat)) return true;
  return false;
}

// E6 fast path: Python tests json.dumps(record) for these substrings. None of
// them holds a quote or a backslash and ensure_ascii only escapes non-ASCII,
// so a hit can only sit inside one key or one string value: walk those.
function hasNeedle(s) {
  return s.includes('Compact') &&
    (s.includes('PreCompact') || s.includes('PostCompact') || s.includes('isCompactSummary'));
}

function containsNeedle(root) {
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') {
      if (hasNeedle(v)) return true;
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) stack.push(v[i]);
    } else if (v !== null && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        if (hasNeedle(k)) return true;
        stack.push(v[k]);
      }
    }
  }
  return false;
}

// E6 _is_compaction_record.
function isCompaction(rec) {
  const type = typeof rec.type === 'string' ? rec.type.toLowerCase() : '';
  if (type.includes('compact')) return true;
  if (type === 'attachment') {
    const hn = pyTruthy(rec.hookName) ? rec.hookName : rec.hook_name;
    if (typeof hn === 'string' && hn.toLowerCase().includes('compact')) return true;
  }
  if (pyTruthy(rec.isCompactSummary)) return true;
  return containsNeedle(rec);
}

// See DIFFERENCES 1.
function userContent(rec) {
  if (Object.hasOwn(rec, 'content')) return rec.content;
  const msg = rec.message;
  if (isObj(msg) && Object.hasOwn(msg, 'content')) return msg.content;
  return '';
}

// Difference 6: 1 up to PROMPT_SCALE_FROM prompts, then PROMPT_SCALE_FROM / n.
export const PROMPT_SCALE_FROM = 10;
export function restateScale(prompts) {
  return prompts > PROMPT_SCALE_FROM ? PROMPT_SCALE_FROM / prompts : 1;
}

function bump(map, key, delta, cap) {
  if (!delta) return;
  const n = (map.get(key) || 0) + delta;
  if (n > 0) {
    if (map.has(key) || map.size < cap) map.set(key, n);
  } else {
    map.delete(key);
  }
}

// ---------------------------------------------------------------- accumulator --

export function emptyHealth() {
  return {
    v: 1,
    records: 0,          // E6 total records
    compactions: 0,      // E6
    turns: 0,            // main-thread assistant records (E1/E2/E4/E8)
    tokSum: 0,           // E1 sum of input+output tokens
    iterSum: 0,          // E4 sum of len(usage.iterations)
    cacheSum: 0,         // E2 sum of per-turn hit rates
    cacheN: 0,           // E2 turns with cache data
    truncated: 0,        // E8 stop_reason == max_tokens
    prompts: 0,          // H real user prompts (sidechain included, as Python)
    corrPrompts: 0,      // H4 prompts with a correction word
    restatePairs: 0,     // H3 pairs_flagged
    prevWords: null,     // H3 content words of the previous prompt (Set)
    calls: 0,            // every tool_use block, sidechain included
    errCalls: 0,         // E7 calls whose joined result is an error
    failingTests: 0,     // S7 availability: test calls whose result is an error
    ids: new Map(),      // tool_use id -> { n, nt, err, ek }
    errKeys: new Map(),  // S3 normalized error key -> calls
    names: new Map(),    // S5 tool name -> calls (first-seen order)
    firstName: null,     // S5 detail
    paths: new Map(),    // path key -> { key, path, base, idx, n, s6New, s6Pair }
    s1Max: 0,            // S1
    s1Worst: null,
    anyEdit: false,      // an Edit/Write call (S2/S6/S8 availability)
    bashAny: false,      // S4 availability
    cmds: new Map(),     // S4 command key -> runs
    cmdMax: 0,
    cmdUnique: 0,
    s6Edits: 0,          // Edits carrying old/new strings and a path
    s6Churn: 0,
    s6Strict: 0,
    s6Stored: 0,
    s8Pending: new Set(), // edited paths not referenced since their last edit
    s8Abs: new Map(),    // the pending ones with an absolute path, by path
    s8Rel: new Set(),    // the other pending ones (relative or hashed paths)
    s2Since: new Set(),  // S2 committed state (path keys)
    s2Await: new Set(),
    s2Cycles: 0,
    s7Armed: false,      // S7 committed state
    s7Count: 0,
    tail: [],            // S2/S7 events not yet committed
    tailHead: 0,
  };
}

function entryFor(acc, id) {
  let e = acc.ids.get(id);
  if (e !== undefined) return e;
  if (acc.ids.size >= MAX_IDS) acc.ids.delete(acc.ids.keys().next().value);
  e = { n: 0, nt: 0, err: null, ek: null };
  acc.ids.set(id, e);
  return e;
}

function pathFor(acc, fp) {
  const key = fp.length <= MAX_PATH_CHARS ? fp : '#' + digest(fp);
  let ps = acc.paths.get(key);
  if (ps !== undefined) return ps;
  if (acc.paths.size >= MAX_PATHS) return null;
  ps = {
    key,
    path: fp.length <= MAX_PATH_CHARS ? fp : null,
    base: basename(fp).slice(0, MAX_PATH_CHARS),
    idx: acc.paths.size,
    n: 0,
    s6New: null,
    s6Pair: null,
  };
  acc.paths.set(key, ps);
  return ps;
}

// S8: a pending file was referenced (or is being edited again).
function s8Done(acc, p) {
  if (!acc.s8Pending.delete(p)) return;
  if (p.path !== null && p.path[0] === '/') acc.s8Abs.delete(p.path);
  else acc.s8Rel.delete(p);
}

// S2 / S7 state machines over edit (e:1) and test (e:2) events.
function applyEvent(st, ev) {
  if (ev.e === 1) {
    if (ev.p !== null) {
      if (st.await.has(ev.p)) { st.cycles++; st.await.delete(ev.p); }
      if (st.since.size < MAX_PATHS || st.since.has(ev.p)) st.since.add(ev.p);
    }
    if (st.armed) {
      if (ev.t) st.count++;
      st.armed = false;
    }
  } else {
    const failed = ev.r !== null && ev.r.err === true;
    if (failed) {
      for (const p of st.since) if (st.await.size < MAX_PATHS) st.await.add(p);
      st.armed = true;
    }
    st.since.clear();
  }
}

function pushEvent(acc, ev) {
  acc.tail.push(ev);
  const st = { since: acc.s2Since, await: acc.s2Await, cycles: acc.s2Cycles, armed: acc.s7Armed, count: acc.s7Count };
  let h = acc.tailHead;
  while (acc.tail.length - h > TAIL_KEEP) {
    const head = acc.tail[h];
    const waiting = head.e === 2 && head.r !== null && head.r.err === null;
    if (waiting && acc.tail.length - h <= TAIL_MAX) break;
    applyEvent(st, head);
    acc.tail[h] = null;
    h++;
  }
  acc.s2Cycles = st.cycles;
  acc.s7Armed = st.armed;
  acc.s7Count = st.count;
  if (h > 1024 && h * 2 > acc.tail.length) {
    acc.tail = acc.tail.slice(h);
    h = 0;
  }
  acc.tailHead = h;
}

function ingestToolUse(acc, b) {
  const rawName = b.name;
  const name = typeof rawName === 'string' ? rawName
    : pyTruthy(rawName) ? '\u0000' + typeof rawName : '';
  const input = isObj(b.input) ? b.input : EMPTY;
  const fp = filePath(input);
  const id = idKey(b.id);
  const isEdit = name === 'Edit' || name === 'Write';
  const isBash = name === 'Bash';
  const cmd = isBash && typeof input.command === 'string' ? input.command : '';
  const isTest = !isEdit && (name.toLowerCase() === 'test' || (isBash && hasTestKeyword(cmd.toLowerCase())));

  // E7 / S3 / S7: join with the result for this id, if one is in.
  acc.calls++;
  let entry = null;
  if (id !== null) {
    entry = entryFor(acc, id);
    entry.n++;
    if (isTest) entry.nt++;
    if (entry.err === true) {
      acc.errCalls++;
      if (isTest) acc.failingTests++;
      if (entry.ek !== null) bump(acc.errKeys, entry.ek, 1, MAX_ERR_KEYS);
    }
  }

  // S5: calls per tool name.
  const nk = name.length <= MAX_NAME_CHARS ? name : '#' + digest(name);
  if (acc.firstName === null) acc.firstName = name.slice(0, DETAIL_NAME_CHARS);
  const nc = acc.names.get(nk);
  if (nc !== undefined) acc.names.set(nk, nc + 1);
  else if (acc.names.size < MAX_NAMES) acc.names.set(nk, 1);

  // S1 / S6 / S8 per-path state.
  let ps = null;
  if (isEdit) {
    acc.anyEdit = true;
    if (fp !== null) ps = pathFor(acc, fp);
    if (ps !== null) {
      ps.n++;
      if (ps.n > acc.s1Max || (ps.n === acc.s1Max && ps.idx < acc.s1Worst.idx)) {
        acc.s1Max = ps.n;
        acc.s1Worst = ps;
      }
    }
    // S6: a later Edit whose old_string is an earlier Edit's new_string.
    const o = input.old_string;
    const nw = input.new_string;
    if (pyTruthy(o) && pyTruthy(nw) && fp !== null) {
      acc.s6Edits++;
      if (ps !== null) {
        const ho = valKey(o);
        const hn = valKey(nw);
        const prior = ps.s6New !== null ? ps.s6New.get(ho) || 0 : 0;
        if (prior) {
          acc.s6Churn += prior;
          acc.s6Strict += ps.s6Pair.get(ho + '|' + hn) || 0;
        }
        if (acc.s6Stored < MAX_S6) {
          if (ps.s6New === null) { ps.s6New = new Map(); ps.s6Pair = new Map(); }
          ps.s6New.set(hn, (ps.s6New.get(hn) || 0) + 1);
          const pk = hn + '|' + ho;
          ps.s6Pair.set(pk, (ps.s6Pair.get(pk) || 0) + 1);
          acc.s6Stored += 2;
        }
      }
    }
  }

  // S4: identical (stripped) Bash commands.
  if (isBash) {
    acc.bashAny = true;
    const ck = strKey(pyStrip(cmd));
    const cc = acc.cmds.get(ck);
    if (cc !== undefined) {
      acc.cmds.set(ck, cc + 1);
      if (cc + 1 > acc.cmdMax) acc.cmdMax = cc + 1;
    } else {
      acc.cmdUnique++;
      if (acc.cmds.size < MAX_CMDS) acc.cmds.set(ck, 1);
      if (acc.cmdMax < 1) acc.cmdMax = 1;
    }
  }

  // S8: does this call reference a file still pending since its last edit?
  // Python: file_path == f or file_path.endswith(f), or a Bash command
  // containing basename(f).
  if (acc.s8Pending.size) {
    if (fp !== null) {
      // An absolute f that fp ends with starts at one of fp's "/": look those
      // suffixes up instead of scanning every pending file.
      if (acc.s8Abs.size) {
        for (let i = fp.indexOf('/', Math.max(0, fp.length - MAX_PATH_CHARS)); i !== -1; i = fp.indexOf('/', i + 1)) {
          const p = acc.s8Abs.get(i === 0 ? fp : fp.slice(i));
          if (p !== undefined) s8Done(acc, p);
        }
      }
      if (acc.s8Rel.size) {
        const fpKey = fp.length <= MAX_PATH_CHARS ? fp : '#' + digest(fp);
        for (const p of acc.s8Rel) {
          if (fpKey === p.key || (p.path !== null && fp.endsWith(p.path))) s8Done(acc, p);
        }
      }
    }
    // A substring test: O(pending files) per Bash call, at most MAX_PATHS.
    if (isBash && cmd) {
      for (const p of acc.s8Pending) if (p.base && cmd.includes(p.base)) s8Done(acc, p);
    }
  }
  if (ps !== null) {
    s8Done(acc, ps);
    acc.s8Pending.add(ps);
    if (ps.path !== null && ps.path[0] === '/') acc.s8Abs.set(ps.path, ps);
    else acc.s8Rel.add(ps);
  }

  // S2 / S7 ordered events.
  if (isEdit) {
    // a path past MAX_PATHS still needs a key for S2: a short hash, so the
    // tail never holds long strings ("#" keys never equal a raw path key)
    const pk = fp === null ? null : ps !== null ? ps.key : '#' + digest(fp);
    pushEvent(acc, { e: 1, p: pk, t: fp !== null && isTestPath(fp) });
  } else if (isTest) {
    pushEvent(acc, { e: 2, r: entry });
  }
}

function ingestToolResult(acc, b) {
  const id = idKey(b.tool_use_id);
  if (id === null) return;
  const isErr = pyTruthy(b.is_error);
  let ek = null;
  if (isErr) {
    const text = resultText(b.content);
    if (text) ek = errKey(text);
  }
  const e = entryFor(acc, id);
  if (e.err === true) {
    acc.errCalls -= e.n;
    acc.failingTests -= e.nt;
    if (e.ek !== null) bump(acc.errKeys, e.ek, -e.n, MAX_ERR_KEYS);
  }
  e.err = isErr;
  e.ek = ek;
  if (isErr) {
    acc.errCalls += e.n;
    acc.failingTests += e.nt;
    if (ek !== null) bump(acc.errKeys, ek, e.n, MAX_ERR_KEYS);
  }
}

function addPrompt(acc, text) {
  acc.prompts++;
  const s = text.length > PROMPT_CUT ? text.slice(0, PROMPT_CUT) : text;
  const toks = s.toLowerCase().match(RE_TOKENS) || [];
  let corr = false;
  const words = new Set();
  for (const t of toks) {
    if (!corr && CORRECTION.has(t)) corr = true;
    // a long token is kept as a hash ("#" never occurs in a token)
    if (t.length > 1 && !STOP.has(t)) words.add(t.length <= SHORT_KEY ? t : '#' + digest(t));
  }
  if (corr) acc.corrPrompts++;
  if (acc.prompts > 1 && corr && jaccard(acc.prevWords, words) >= 0.1) acc.restatePairs++;
  acc.prevWords = words;
}

function jaccard(a, b) {
  if (!a || !b || a.size === 0 || b.size === 0) return 0.0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const w of small) if (big.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

function ingestAssistant(acc, rec) {
  const msg = isObj(rec.message) ? rec.message : EMPTY;
  if (!pyTruthy(rec.isSidechain)) {
    acc.turns++;
    const u = isObj(msg.usage) ? msg.usage : EMPTY;
    acc.tokSum += tokNum(u.input_tokens) + tokNum(u.output_tokens);
    acc.iterSum += pyLen(u.iterations);
    const cr = tokNum(u.cache_read_input_tokens);
    const denom = cr + tokNum(u.cache_creation_input_tokens);
    if (denom) {
      acc.cacheSum += cr / denom;
      acc.cacheN++;
    }
    if (msg.stop_reason === 'max_tokens') acc.truncated++;
  }
  const content = msg.content;
  if (Array.isArray(content)) {
    for (const b of content) if (isObj(b) && b.type === 'tool_use') ingestToolUse(acc, b);
  }
}

function ingestUser(acc, rec) {
  const content = userContent(rec);
  if (typeof content === 'string') {
    addPrompt(acc, content);
    return;
  }
  if (!Array.isArray(content)) return;
  let hasResult = false;
  for (const b of content) {
    if (isObj(b) && b.type === 'tool_result') {
      hasResult = true;
      ingestToolResult(acc, b);
    }
  }
  if (!hasResult) addPrompt(acc, '');
}

export function ingestHealth(acc, ev) {
  if (!acc || acc.v !== 1 || !isObj(ev)) return acc;
  try {
    acc.records++;
    if (isCompaction(ev)) acc.compactions++;
    if (ev.type === 'assistant') ingestAssistant(acc, ev);
    else if (ev.type === 'user') ingestUser(acc, ev);
  } catch {
    // Unreachable for JSON input; never let a record break the TUI's loop.
  }
  return acc;
}

// ------------------------------------------------------------------ scoring --

const na = (detail) => ({ available: false, score: null, value: null, detail });
const ok = (score, value, detail) => ({ available: true, score, value, detail });

// Replay the uncommitted S2/S7 tail on a copy of the committed state.
function replayTail(acc) {
  const st = {
    since: new Set(acc.s2Since), await: new Set(acc.s2Await), cycles: acc.s2Cycles,
    armed: acc.s7Armed, count: acc.s7Count,
  };
  for (let i = acc.tailHead; i < acc.tail.length; i++) applyEvent(st, acc.tail[i]);
  return st;
}

function probeResults(acc, opts = {}) {
  const P = {};
  const { turns } = acc;

  // ---- efficiency
  if (turns === 0) {
    P.tokens_per_turn = na('E1: no main-thread turns found');
    P.max_tokens_truncation = na('E8: no main-thread turns found');
    P.iterations_per_turn = na('E4: no main-thread turns found');
  } else {
    const mean = acc.tokSum / turns;
    P.tokens_per_turn = ok(scoreBand(mean, 700, 3100), pyRound(mean, 1),
      `E1: mean ${pyFixed(mean, 0)} tokens/turn (${turns} turns)`);
    const rate = acc.truncated / turns;
    P.max_tokens_truncation = ok(scoreBand(rate, 0.0, 0.3), pyRound(rate, 4),
      `E8: ${acc.truncated}/${turns} turns truncated (${pyFixed(rate * 100, 1)}%)`);
    const it = acc.iterSum / turns;
    P.iterations_per_turn = ok(scoreBand(it, 1.0, 8.0), pyRound(it, 2),
      `E4: mean ${pyFixed(it, 2)} iterations/turn (${turns} turns)`);
  }
  if (acc.cacheN === 0) {
    P.cache_hit_rate = na('E2: no turns with cache data');
  } else {
    const mean = acc.cacheSum / acc.cacheN;
    P.cache_hit_rate = ok(scoreBand(mean, 0.9, 0.3), pyRound(mean, 4),
      `E2: mean cache hit rate ${pyFixed(mean * 100, 1)}% (${acc.cacheN} turns with cache data)`);
  }
  if (acc.records === 0) {
    P.compaction_frequency = na('E6: could not read transcript');
  } else {
    const freq = acc.compactions / acc.records;
    P.compaction_frequency = ok(scoreBand(acc.compactions, 0, 3), acc.compactions,
      `E6: ${acc.compactions} compaction marker(s) in ${acc.records} records (freq ${pyFixed(freq, 3)}); ` +
      'marker fields: type/hookName/isCompactSummary/PreCompact|PostCompact');
  }

  // ---- execution
  if (acc.calls === 0) {
    P.failed_tool_rate = na('E7: no tool calls found');
  } else {
    const rate = acc.errCalls / acc.calls;
    P.failed_tool_rate = ok(scoreBand(rate, 0.0, 0.4), pyRound(rate, 4),
      `E7: ${acc.errCalls}/${acc.calls} tool calls failed (rate=${pyFixed(rate * 100, 2)}%)`);
  }

  // ---- human
  if (acc.prompts === 0) {
    P.prompt_health = na('H: no user prompts');
  } else {
    const density = pyRound(acc.corrPrompts / acc.prompts, 3);
    // Difference 6: the restate penalty scales past PROMPT_SCALE_FROM prompts.
    const scale = opts.pythonPromptRule ? 1 : restateScale(acc.prompts);
    const penalty = 10.0 * acc.restatePairs * scale + 35.0 * density;
    const s = pyRound(pyClamp(100.0 - penalty, 100.0), 1);
    P.prompt_health = ok(s, s,
      `H3+H4: ${acc.restatePairs} repeat-pair(s), correction density ${pyFixed(density, 2)}`);
  }

  // ---- stuck
  if (acc.s1Max === 0) {
    P.edit_revisits = na('S1: no Edit/Write calls found');
  } else {
    P.edit_revisits = ok(scoreBand(acc.s1Max, 3, 5), acc.s1Max,
      `S1: max ${acc.s1Max} edits to one file (${acc.s1Worst.base.slice(0, DETAIL_NAME_CHARS)})`);
  }

  let maxErr = 0;
  for (const n of acc.errKeys.values()) if (n > maxErr) maxErr = n;
  P.repeated_identical_error = maxErr === 0
    ? na('S3: no error tool_results found')
    : ok(scoreBand(maxErr, 1, 4), maxErr, `S3: max identical error recurred ${maxErr}x`);

  const st = replayTail(acc);
  P.edit_test_edit_cycles = acc.anyEdit
    ? ok(scoreBand(st.cycles, 0, 4), st.cycles, `S2: ${st.cycles} edit→test→edit cycle(s) on same file path`)
    : na('S2: no Edit/Write calls found');

  if (!acc.bashAny) {
    P.identical_command_rerun = na('S4: no Bash tool calls found');
  } else {
    const reruns = acc.cmdMax - 1;
    P.identical_command_rerun = ok(scoreBand(reruns, 0, 6), reruns,
      `S4: max identical command re-run ${reruns}x (${acc.cmdUnique} unique Bash cmds)`);
  }

  P.hardcode_to_pass = acc.failingTests > 0
    ? ok(scoreBand(st.count, 0, 3), st.count,
      `S7: ${st.count} failing-test → test-file-edit occurrence(s) ` +
      '(low-confidence heuristic; legitimate fixture updates may be flagged)')
    : na('S7: no failing test tool_results in session');

  if (acc.s6Edits === 0) {
    P.edit_then_revert = na(acc.anyEdit
      ? 'S6: Edit calls found but none carry old_string/new_string content'
      : 'S6: no Edit calls found');
  } else {
    const note = acc.s6Strict ? `, ${acc.s6Strict} exact reversal(s)` : '';
    P.edit_then_revert = ok(scoreBand(acc.s6Churn, 0, 3), acc.s6Churn,
      `S6: ${acc.s6Churn} edit-churn pair(s) across ${acc.s6Edits} Edit(s)${note}`);
  }

  if (!acc.anyEdit) {
    P.abandoned_edits = na('S8: no Edit/Write calls found');
  } else {
    const n = acc.s8Pending.size;
    let detail = 'S8: all edited files were referenced afterward';
    if (n) {
      const sample = [...acc.s8Pending].sort((a, b) => a.idx - b.idx).slice(0, 3)
        .map((p) => p.base.slice(0, DETAIL_NAME_CHARS)).join(', ');
      detail = `S8: ${n} abandoned edit(s): ${sample}${n > 3 ? ` (+${n - 3} more)` : ''}`;
    }
    P.abandoned_edits = ok(scoreBand(n, 0, 4), n, detail);
  }

  const total = acc.calls;
  if (total < 3) {
    P.tool_entropy = na(`S5: too few tool calls (${total} < 3)`);
  } else if (acc.names.size < 2) {
    P.tool_entropy = na(`S5: only 1 distinct tool ('${acc.firstName}'), entropy undefined`);
  } else {
    let sum = 0;
    for (const c of acc.names.values()) sum += (c / total) * Math.log2(c / total);
    const normalized = -sum / Math.log2(acc.names.size);
    P.tool_entropy = ok(scoreBand(normalized, 0.9, 0.2), pyRound(normalized, 3),
      `S5: normalized entropy ${pyFixed(normalized, 3)} over ${acc.names.size} distinct tools (${total} calls)`);
  }

  return P;
}

export function scoreHealth(acc, opts = {}) {
  if (!acc || acc.v !== 1) return null;
  try {
    const probes = probeResults(acc, opts);
    const axes = {};
    let wsum = 0;
    let num = 0;
    for (const [axis, axisWeight, members] of AXES) {
      let mw = 0;
      let ms = 0;
      for (const m of members) {
        const p = probes[m];
        if (!p.available) continue;
        mw += WEIGHTS[m];
        ms += p.score * WEIGHTS[m];
      }
      // Python adds the weights first, then the weighted scores, both from 0.
      axes[axis] = mw ? pyRound(ms / mw, 1) : null;
      if (axes[axis] !== null) {
        wsum += axisWeight;
        num += axes[axis] * axisWeight;
      }
    }
    if (!wsum) return null;
    // Report members in the order the sections above list them.
    const ordered = {};
    for (const [, , members] of AXES) for (const m of members) ordered[m] = probes[m];
    return { score: pyRound(num / wsum, 1), axes, probes: ordered, turns: acc.turns };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ verdict --

// synthesize_verdict with the same thresholds and strings. Python's first
// branch, "DRIFTING — tests/thrash signals firing, likely going off the
// rails", fires only on repo probes (a red `tests` probe, or thrash /
// disabled-tests / deleted-tests regression flags). mc never runs repo probes,
// so that branch can never fire here and is left out.
export function healthVerdict(score, prevScore) {
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  const delta = typeof prevScore === 'number' && Number.isFinite(prevScore) ? score - prevScore : null;
  if (delta !== null && delta <= -REGRESSION_DROP) {
    return `REGRESSING — composite fell ${pyFixed(Math.abs(delta), 0)} pts since last run`;
  }
  if (score >= 80 && (delta === null || delta >= 0)) return 'HEALTHY — converging, debt under control';
  if (delta !== null && delta >= REGRESSION_DROP) return `IMPROVING — composite up ${pyFixed(delta, 0)} pts`;
  if (score >= 65) return 'STABLE — holding steady';
  return 'AT RISK — multiple weak dimensions, review before continuing';
}
