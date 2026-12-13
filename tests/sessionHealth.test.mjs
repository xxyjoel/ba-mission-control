// tests/sessionHealth.test.mjs — the session health engine (server/sessionHealth.mjs),
// a port of the Python session-benchmarking engine's session scoring.
//
// Pins: parity with Python on every synthetic fixture (each probe, each axis,
// the score, the verdict) and after EVERY record of each fixture; feeding
// records one at a time equals a batch over the same prefix; long sessions
// whose test results arrive late; the accumulator's bounds; garbage never
// throws or pollutes a prototype; healthVerdict's branches.
//
// Where the expected numbers come from. Each fixture in
// tests/fixtures/sessionHealth/ is synthetic (written by a generator script;
// relative file paths, no real names). The Python engine (core/session_health.py,
// working tree of 2026-12-13, Python 3.9, uncalibrated, default config) scored
// it like this:
//   * a fresh temp dir, not a git repo and without .project-health/, as cwd and root:
//       session_health.py . --transcript t.jsonl --json --no-save --no-run
//   * user records LIFTED first: message.content copied to a top-level `content`,
//     the only place Python's adapter reads (DIFFERENCES 1 in sessionHealth.mjs);
//   * every relative Edit/Write path created in the temp dir, so S8's
//     os.path.exists check sees the edited files (DIFFERENCES 2);
//   * once on the whole file, and once on every prefix: `prefixes` is the
//     composite after each record (null where Python had no session axis).
// `unpatched` is Python's composite on the raw file, without the lift: what
// unmodified Python reports for these records. LONG came from the same run over
// longSession() written out as JSONL, at every 53rd record. The literals were
// printed by a script from Python's JSON output, not typed. The scripts are in
// scripts/health-parity/: gen-fixtures.mjs <outdir> writes the fixtures;
// SB_ENGINE=<session-benchmarking>/core/session_health.py py-expected.py
// tests/fixtures/sessionHealth > py-expected.json scores them; emit-literals.py
// prints the literals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  emptyHealth, ingestHealth, scoreHealth as scoreHealthMc, healthVerdict, pyRound, HEALTH_LIMITS,
  restateScale, PROMPT_SCALE_FROM,
} from '../server/sessionHealth.mjs';

// Parity is against Python's own prompt rule. mc scales the restate penalty
// past PROMPT_SCALE_FROM prompts (difference 6), tested on its own below.
const scoreHealth = (acc) => scoreHealthMc(acc, { pythonPromptRule: true });
import { longSession, stalledSession } from './fixtures/sessionHealth/longSession.mjs';

const FIXTURES = new URL('./fixtures/sessionHealth/', import.meta.url);
const load = (name) => readFileSync(new URL(name, FIXTURES), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const feed = (recs, acc = emptyHealth()) => {
  for (const r of recs) ingestHealth(acc, r);
  return acc;
};
const near = (actual, expected, what) => {
  if (expected === null) {
    assert.equal(actual, null, `${what}: expected unavailable, got ${actual}`);
    return;
  }
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= 0.1,
    `${what}: js ${actual} vs python ${expected}`);
};

const EXPECTED = {
  'abandoned.jsonl': {
    score: 96, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: 94.8, efficiency: 100, execution: 87.4, human: 100 },
    probes: { edit_revisits: 100, repeated_identical_error: 100, edit_test_edit_cycles: 100, identical_command_rerun: 100, hardcode_to_pass: null, edit_then_revert: 100, abandoned_edits: 0, tool_entropy: 100, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 82.1, iterations_per_turn: 100, prompt_health: 100 },
    prefixes: [100, 98.8, 98.8, 97.9, 97.9, 97.1, 97.1, 95.7, 95.7, 95.2, 95.2, 96.1, 96.1, 96.1, 96.1, 96.1, 96.1, 96.8, 96.8, 96.7, 96.7, 96.7, 96.7, 96.8, 95.8, 96.6, 96.6, 96, 96, 96],
    unpatched: 96.8,
  },
  'bash-loop.jsonl': {
    score: 74.3, verdict: "STABLE — holding steady",
    axes: { stuck: 63.4, efficiency: 100, execution: 29.4, human: 100 },
    probes: { edit_revisits: 100, repeated_identical_error: 0, edit_test_edit_cycles: 100, identical_command_rerun: 33.3, hardcode_to_pass: null, edit_then_revert: null, abandoned_edits: 75, tool_entropy: 67.1, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 0, iterations_per_turn: 100, prompt_health: 100 },
    prefixes: [100, 100, 100, 100, 91.9, 89.8, 79.3, 75.8, 66.7, 63.2, 54.1, 50.7, 50.7, 52.7, 52.7, 74.3, 74.3, 74.3],
    unpatched: 91.2,
  },
  'chat-only.jsonl': {
    score: 100, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: null, efficiency: 100, execution: 100, human: 100 },
    probes: { edit_revisits: null, repeated_identical_error: null, edit_test_edit_cycles: null, identical_command_rerun: null, hardcode_to_pass: null, edit_then_revert: null, abandoned_edits: null, tool_entropy: null, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: null, iterations_per_turn: 100, prompt_health: 100 },
    prefixes: [100, 99.4, 99.4, 100],
    unpatched: 100,
  },
  'efficiency.jsonl': {
    score: 91.8, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: 100, efficiency: 32.7, execution: 95.8, human: 100 },
    probes: { edit_revisits: 100, repeated_identical_error: null, edit_test_edit_cycles: 100, identical_command_rerun: 100, hardcode_to_pass: null, edit_then_revert: null, abandoned_edits: 100, tool_entropy: 100, tokens_per_turn: 11.8, cache_hit_rate: 46.7, compaction_frequency: 33.3, max_tokens_truncation: 44.4, failed_tool_rate: 100, iterations_per_turn: 85.7, prompt_health: 100 },
    prefixes: [100, 81.2, 85.6, 85.6, 79.8, 79.8, 78.4, 78.4, 77, 88.4, 88.4, 90.3, 90.3, 91.8],
    unpatched: 91.8,
  },
  'hardcode.jsonl': {
    score: 90.3, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: 92, efficiency: 100, execution: 49.6, human: 100 },
    probes: { edit_revisits: 100, repeated_identical_error: 100, edit_test_edit_cycles: 100, identical_command_rerun: 83.3, hardcode_to_pass: 66.7, edit_then_revert: 100, abandoned_edits: 50, tool_entropy: 95.7, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 28.6, iterations_per_turn: 100, prompt_health: 100 },
    prefixes: [100, 100, 91.9, 91.3, 91.3, 91.5, 91.5, 92.7, 92.7, 93.7, 89.6, 88.9, 88.9, 90.3, 90.3, 90.3],
    unpatched: 96.7,
  },
  'healthy.jsonl': {
    score: 98.4, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: 96.7, efficiency: 100, execution: 100, human: 100 },
    probes: { edit_revisits: 100, repeated_identical_error: null, edit_test_edit_cycles: 100, identical_command_rerun: 100, hardcode_to_pass: null, edit_then_revert: 100, abandoned_edits: 50, tool_entropy: 100, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 100, iterations_per_turn: 100, prompt_health: 100 },
    prefixes: [100, 100, 100, 100, 100, 100, 98.9, 98.9, 98, 98, 99.2, 99.2, 99.2, 99.2, 99.2, 99.2, 99.2, 98.4, 98.4, 98.4, 98.4, 98.4, 98.4],
    unpatched: 98.4,
  },
  'late-results.jsonl': {
    score: 91.5, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: 91.7, efficiency: 100, execution: 60.8, human: 100 },
    probes: { edit_revisits: 100, repeated_identical_error: 100, edit_test_edit_cycles: 75, identical_command_rerun: 83.3, hardcode_to_pass: 100, edit_then_revert: 100, abandoned_edits: 75, tool_entropy: 100, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 44.4, iterations_per_turn: 100, prompt_health: 100 },
    prefixes: [100, 98.9, 98.9, 99.2, 99.2, 99.2, 92.1, 92.1, 92.1, 92.1, 93.1, 93.1, 93.1, 92.6, 92.6, 89.2, 89.7, 89.7, 89.7, 90.9, 90.9, 91.5],
    unpatched: 97.6,
  },
  'legacy-shape.jsonl': {
    score: 78.7, verdict: "STABLE — holding steady",
    axes: { stuck: 83.1, efficiency: 100, execution: 29.4, human: 82.5 },
    probes: { edit_revisits: 100, repeated_identical_error: 66.7, edit_test_edit_cycles: 75, identical_command_rerun: 66.7, hardcode_to_pass: 100, edit_then_revert: 100, abandoned_edits: 75, tool_entropy: 100, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 0, iterations_per_turn: 100, prompt_health: 82.5 },
    prefixes: [100, 100, 100, 91.9, 91.3, 91.3, 91.5, 87.1, 82.1, 79.8, 79.8, 78.7, 78.7],
    unpatched: 78.7,
  },
  'meta-only.jsonl': {
    score: 100, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: null, efficiency: 100, execution: null, human: null },
    probes: { edit_revisits: null, repeated_identical_error: null, edit_test_edit_cycles: null, identical_command_rerun: null, hardcode_to_pass: null, edit_then_revert: null, abandoned_edits: null, tool_entropy: null, tokens_per_turn: null, cache_hit_rate: null, compaction_frequency: 100, max_tokens_truncation: null, failed_tool_rate: null, iterations_per_turn: null, prompt_health: null },
    prefixes: [100, 100, 100],
    unpatched: 100,
  },
  'prompts.jsonl': {
    score: 90.7, verdict: "HEALTHY — converging, debt under control",
    axes: { stuck: 94.1, efficiency: 93.8, execution: 100, human: 80 },
    probes: { edit_revisits: 100, repeated_identical_error: null, edit_test_edit_cycles: 100, identical_command_rerun: null, hardcode_to_pass: null, edit_then_revert: 66.7, abandoned_edits: 75, tool_entropy: 100, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 66.7, max_tokens_truncation: 100, failed_tool_rate: 100, iterations_per_turn: 100, prompt_health: 80 },
    prefixes: [100, 100, 100, 98.9, 98.9, 98.9, 98.9, 95.6, 93.8, 93.8, 89.2, 90.2, 90.2, 90.7, 90.7, 90.7, 90.7, 90.7],
    unpatched: 96.4,
  },
  'thrashing.jsonl': {
    score: 36.4, verdict: "AT RISK — multiple weak dimensions, review before continuing",
    axes: { stuck: 8.7, efficiency: 100, execution: 37.7, human: 56.7 },
    probes: { edit_revisits: 0, repeated_identical_error: 0, edit_test_edit_cycles: 0, identical_command_rerun: 0, hardcode_to_pass: 33.3, edit_then_revert: 0, abandoned_edits: 50, tool_entropy: 84.4, tokens_per_turn: 100, cache_hit_rate: 100, compaction_frequency: 100, max_tokens_truncation: 100, failed_tool_rate: 11.8, iterations_per_turn: 100, prompt_health: 56.7 },
    prefixes: [100, 100, 100, 98.9, 98.9, 99.2, 92.6, 91, 91, 90.9, 83.8, 83.1, 83.1, 82.9, 77.6, 69.6, 65.2, 65.2, 62.7, 62.7, 62.3, 57.2, 49.9, 49.9, 49.4, 48.1, 43.5, 38.1, 38.1, 38.6, 38.6, 38, 36.6, 37.1, 37.1, 36.4, 36.4, 36.4],
    unpatched: 68.3,
  },
};
const LONG = {
  'long.jsonl': { score: 40.9, axes: { stuck: 3.1, efficiency: 68.4, execution: 60, human: 85.1 },
    probes: { edit_revisits: 0, repeated_identical_error: 0, edit_test_edit_cycles: 0, identical_command_rerun: 0, hardcode_to_pass: 0, edit_then_revert: 0, abandoned_edits: 0, tool_entropy: 81.2, tokens_per_turn: 78.8, cache_hit_rate: 78.3, compaction_frequency: 0, max_tokens_truncation: 96.8, failed_tool_rate: 43.5, iterations_per_turn: 99.7, prompt_health: 85.1 },
    prefixes: [[53, 70.8], [106, 52.8], [159, 42.7], [212, 41.7], [265, 41.6], [318, 41.2], [371, 41.6], [424, 41], [477, 41.4], [530, 41.6], [583, 41.8], [636, 41.8], [689, 41.4], [742, 41.4], [795, 41.6], [848, 41.7], [901, 41.5], [954, 41.4], [1007, 41.2], [1060, 40.9], [1113, 40.9], [1166, 40.8], [1219, 41], [1272, 40.9], [1325, 40.9], [1378, 40.9], [1381, 40.9]] },
  'long-s3.jsonl': { score: 42.7, axes: { stuck: 2.7, efficiency: 68.4, execution: 53.6, human: 94.6 },
    probes: { edit_revisits: 0, repeated_identical_error: 0, edit_test_edit_cycles: 0, identical_command_rerun: 0, hardcode_to_pass: 0, edit_then_revert: 0, abandoned_edits: 0, tool_entropy: 70.6, tokens_per_turn: 77.2, cache_hit_rate: 79.3, compaction_frequency: 0, max_tokens_truncation: 97.9, failed_tool_rate: 34.2, iterations_per_turn: 100, prompt_health: 94.6 },
    prefixes: [[53, 59], [106, 48.1], [159, 45], [212, 44.3], [265, 45.2], [318, 44.6], [371, 44.2], [424, 44.1], [477, 43.4], [530, 43], [583, 42.7], [636, 42.7], [689, 42.7], [700, 42.7]] },
};

const AXIS_NAMES = ['stuck', 'efficiency', 'execution', 'human'];

function assertMatches(js, exp, where) {
  assert.ok(js, `${where}: scoreHealth returned null`);
  near(js.score, exp.score, `${where} score`);
  for (const a of AXIS_NAMES) near(js.axes[a], exp.axes[a], `${where} axis ${a}`);
  for (const [m, s] of Object.entries(exp.probes)) {
    assert.equal(js.probes[m].available, s !== null, `${where} ${m} available`);
    near(js.probes[m].score, s, `${where} ${m}`);
  }
}

for (const [name, exp] of Object.entries(EXPECTED)) {
  test(`parity with Python: ${name}`, () => {
    const js = scoreHealth(feed(load(name)));
    assertMatches(js, exp, name);
    assert.equal(healthVerdict(js.score, null), exp.verdict);
    assert.deepEqual(Object.keys(js.probes).sort(), Object.keys(exp.probes).sort());
  });

  test(`parity with Python after every record: ${name}`, () => {
    const recs = load(name);
    assert.equal(recs.length, exp.prefixes.length);
    const acc = emptyHealth();
    recs.forEach((r, i) => {
      ingestHealth(acc, r);
      const js = scoreHealth(acc);
      if (exp.prefixes[i] === null) assert.equal(js, null, `${name}#${i + 1}`);
      else near(js && js.score, exp.prefixes[i], `${name}#${i + 1}`);
    });
  });

  test(`one record at a time equals a batch on every prefix: ${name}`, () => {
    const recs = load(name);
    const acc = emptyHealth();
    recs.forEach((r, i) => {
      ingestHealth(acc, r);
      const inc = scoreHealth(acc);
      assert.deepEqual(scoreHealth(acc), inc, 'scoreHealth must not change the accumulator');
      assert.deepEqual(inc, scoreHealth(feed(recs.slice(0, i + 1))), `${name}#${i + 1}`);
    });
  });
}

test('the fixtures cover every probe firing and not firing', () => {
  const members = Object.keys(EXPECTED['healthy.jsonl'].probes);
  for (const m of members) {
    const scores = Object.values(EXPECTED).map((e) => e.probes[m]);
    assert.ok(scores.some((s) => s !== null && s < 100), `${m} never fires`);
    assert.ok(scores.some((s) => s === 100), `${m} is never clean`);
  }
  assert.ok(EXPECTED['healthy.jsonl'].score >= 95 && EXPECTED['thrashing.jsonl'].score < 40);
});

test('an empty transcript, or no axis at all, scores null (not 0)', () => {
  assert.equal(scoreHealth(emptyHealth()), null);
  assert.equal(scoreHealth(feed(load('empty.jsonl'))), null);
  assert.equal(scoreHealth(feed([null, 5, 'x', []])), null);
  assert.equal(scoreHealth(null), null);
  assert.equal(scoreHealth({}), null);
});

test('records come from message.content (real claude) or top-level content (Python fixtures)', () => {
  const sid = { sessionId: 's', isSidechain: false };
  const use = { ...sid, type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make' } }], usage: { input_tokens: 1, output_tokens: 1 } } };
  const block = { type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'make: *** No rule to make target' };
  const real = scoreHealth(feed([{ ...sid, type: 'user', message: { role: 'user', content: 'no, wrong again' } }, use,
    { ...sid, type: 'user', message: { role: 'user', content: [block] } }]));
  const legacy = scoreHealth(feed([{ ...sid, type: 'user', content: 'no, wrong again' }, use,
    { ...sid, type: 'user', content: [block] }]));
  assert.deepEqual(real, legacy);
  // unmodified Python reads 0/1 failed and an empty prompt here (it never looks in message.content)
  assert.equal(real.probes.failed_tool_rate.value, 1);
  assert.equal(real.probes.repeated_identical_error.available, true);
  assert.equal(real.probes.prompt_health.score, 65);
});

test('S8: an edited file nobody references counts as abandoned even if gone from disk', () => {
  // Python skips it when os.path.exists is false; the engine reads no files.
  const js = scoreHealth(feed([{ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'w', name: 'Write', input: { file_path: '/nonexistent-mc-health/gone.js', content: 'x' } },
  ] } }]));
  assert.equal(js.probes.abandoned_edits.value, 1);
  assert.equal(js.probes.abandoned_edits.score, 75);
});

test('S8 with absolute paths: exact, suffix and basename references', () => {
  // Python gave the same "2 abandoned: x.js, z.js" on this sequence with the files present on disk.
  let n = 0;
  const use = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${++n}`, name, input }] } });
  const js = scoreHealth(feed([
    use('Edit', { file_path: '/w/a/x.js', old_string: 'a', new_string: 'b' }),
    use('Edit', { file_path: '/w/b/y.js', old_string: 'a', new_string: 'b' }),
    use('Write', { file_path: '/w/c/z.js', content: 'x' }),
    use('Write', { file_path: '/w/d/q.js', content: 'x' }),
    use('Write', { file_path: '/w/a/r.js', content: 'x' }),
    use('Read', { file_path: '/w/a/x.js' }),                // same path
    use('Read', { file_path: '/elsewhere/w/b/y.js' }),      // ends with it
    use('Read', { file_path: '/w/c/zz.js' }),               // not a reference
    use('Grep', { pattern: 'q', path: 'xx/w/d/q.js' }),     // ends with it
    use('Bash', { command: 'node r.js' }),                  // names the basename
    use('Edit', { file_path: '/w/a/x.js', old_string: 'b', new_string: 'c' }), // pending again
  ]));
  assert.equal(js.probes.abandoned_edits.value, 2);
  assert.equal(js.probes.abandoned_edits.detail, 'S8: 2 abandoned edit(s): x.js, z.js');
});

for (const [name, opts] of [['long.jsonl', undefined], ['long-s3.jsonl', { seed: 3, rounds: 300 }]]) {
  test(`parity with Python on a long session with late results: ${name}`, () => {
    const exp = LONG[name];
    const recs = longSession(opts);
    const want = new Map(exp.prefixes);
    const acc = emptyHealth();
    let maxTail = 0;
    recs.forEach((r, i) => {
      ingestHealth(acc, r);
      maxTail = Math.max(maxTail, acc.tail.length - acc.tailHead);
      if (want.has(i + 1)) near(scoreHealth(acc).score, want.get(i + 1), `${name}#${i + 1}`);
    });
    assertMatches(scoreHealth(acc), exp, name);
    assert.ok(maxTail > HEALTH_LIMITS.TAIL_KEEP, 'some test result arrived after TAIL_KEEP newer events');
  });
}

test('a test result that never comes: the S2/S7 tail stops at TAIL_MAX', () => {
  const acc = feed(stalledSession());
  assert.ok(acc.tail.length - acc.tailHead <= HEALTH_LIMITS.TAIL_MAX);
  assert.ok(acc.tail.length <= 2 * HEALTH_LIMITS.TAIL_MAX + 2);
  // Python: 80.1, edit_test_edit_cycles 100 (the missing result reads as "no error" in both)
  const js = scoreHealth(acc);
  near(js.score, 80.1, 'stalled score');
  assert.equal(js.probes.edit_test_edit_cycles.value, 0);
});

test('a test result later than TAIL_MAX events: the documented difference', () => {
  // Python: 83.5 with 1 edit→test→edit cycle. Here the waiting test was already
  // committed as "no result", so S2 stays 0 (score 85.7); E7/S3/S7 still see the result.
  const js = scoreHealth(feed(stalledSession({ lateResult: true })));
  near(js.score, 85.7, 'stalled-late score');
  assert.equal(js.probes.edit_test_edit_cycles.value, 0);
  near(js.probes.failed_tool_rate.score, 99.9, 'E7 sees the late result');
  near(js.probes.repeated_identical_error.score, 100, 'S3 sees the late result');
  near(js.probes.hardcode_to_pass.score, 100, 'S7 is available after the late result');
});

// Every container and string in the accumulator, for the bounds test.
function measure(acc) {
  let maxString = 0;
  let maxContainer = 0;
  const seen = new Set();
  const stack = [acc];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') { maxString = Math.max(maxString, v.length); continue; }
    if (v === null || typeof v !== 'object' || seen.has(v)) continue;
    seen.add(v);
    if (v instanceof Map) {
      maxContainer = Math.max(maxContainer, v.size);
      for (const [k, x] of v) stack.push(k, x);
    } else if (v instanceof Set) {
      maxContainer = Math.max(maxContainer, v.size);
      for (const x of v) stack.push(x);
    } else if (Array.isArray(v)) {
      maxContainer = Math.max(maxContainer, v.length);
      for (const x of v) stack.push(x);
    } else {
      for (const k of Object.keys(v)) stack.push(k, v[k]);
    }
  }
  return { maxString, maxContainer };
}

test('the accumulator stays bounded and keeps no long strings', () => {
  const L = HEALTH_LIMITS;
  const acc = emptyHealth();
  const big = 'x'.repeat(1 << 20);
  const letters = (i) => i.toString(26).replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 26)));
  let id = 0;
  const call = (name, input, err, content) => {
    const tid = `toolu_${++id}`;
    ingestHealth(acc, { type: 'assistant', message: { content: [{ type: 'tool_use', id: tid, name, input }], usage: { input_tokens: 1, output_tokens: 1 } } });
    ingestHealth(acc, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tid, is_error: err, content }] } });
  };
  ingestHealth(acc, { type: 'user', message: { content: big + ' no ' + 'y'.repeat(1 << 20) } });
  call('Bash', { command: big }, true, big);
  call('Edit', { file_path: '/p/' + 'd'.repeat(5000), old_string: big, new_string: big + 'z' }, false, 'ok');
  for (let i = 0; i < L.MAX_CMDS + 500; i++) {
    call('Bash', { command: `echo ${letters(i)} ${'-'.repeat(60)}` }, true, `error ${letters(i)}`);
  }
  for (let i = 0; i < L.MAX_PATHS + 300; i++) {
    call('Edit', { file_path: `/work/demo-app/src/f${i}.js`, old_string: `a${i}`, new_string: `b${i}` }, false, 'ok');
  }
  for (let i = 0; i < 60; i++) call(`mcp__demo__tool_${'q'.repeat(300)}_${i}`, {}, false, 'ok');
  assert.ok(acc.ids.size <= L.MAX_IDS);
  assert.ok(acc.cmds.size <= L.MAX_CMDS);
  assert.ok(acc.errKeys.size <= L.MAX_ERR_KEYS);
  assert.ok(acc.paths.size <= L.MAX_PATHS);
  assert.ok(acc.names.size <= L.MAX_NAMES);
  assert.ok(acc.s6Stored <= L.MAX_S6);
  const { maxString, maxContainer } = measure(acc);
  assert.ok(maxString <= L.MAX_PATH_CHARS, `longest kept string ${maxString}`);
  assert.ok(maxContainer <= Math.max(L.MAX_IDS, L.MAX_CMDS, L.MAX_ERR_KEYS, 2 * L.TAIL_MAX + 2), `largest container ${maxContainer}`);
  const js = scoreHealth(acc);
  assert.ok(Number.isFinite(js.score) && js.score >= 0 && js.score <= 100);
});

// Deterministic PRNG for the fuzz test.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('garbage records never throw, never pollute a prototype, never give a non-finite score', () => {
  let deep = [];
  for (let i = 0; i < 100000; i++) deep = [deep];
  const garbage = [
    null, undefined, 0, 1, -1, NaN, Infinity, '', 'x', true, false, [], [1, 2], {},
    { type: 'assistant' }, { type: 'assistant', message: null }, { type: 'assistant', message: 'str' },
    { type: 'assistant', message: [] }, { type: 'assistant', message: { content: 'str', usage: [] } },
    { type: 'assistant', message: { content: [null, 1, 'x', [], { type: 'tool_use' },
      { type: 'tool_use', name: 7, input: 'str', id: {} },
      { type: 'tool_use', name: ['Edit'], input: { file_path: 5, old_string: {}, new_string: [] }, id: 3 },
      { type: 'tool_use', name: 'Edit', input: { file_path: ['a'], old_string: 1, new_string: true }, id: true },
      { type: 'tool_use', name: 'Bash', input: { command: { rm: 1 } }, id: 'b' }],
    usage: { input_tokens: 'many', output_tokens: null, iterations: 5, cache_read_input_tokens: {}, cache_creation_input_tokens: -1 } } },
    { type: 'assistant', isSidechain: 'no', message: { stop_reason: 5, usage: { input_tokens: 1e308, output_tokens: 1e308 } } },
    { type: 'assistant', message: { usage: { input_tokens: -1e308, output_tokens: -1e308, cache_read_input_tokens: 1e308, cache_creation_input_tokens: -1e308 } } },
    { type: 'user' }, { type: 'user', content: null }, { type: 'user', content: 5 }, { type: 'user', message: 'x' },
    { type: 'user', message: { content: { a: 1 } } },
    { type: 'user', message: { content: [null, { type: 'tool_result' }, { type: 'tool_result', tool_use_id: null },
      { type: 'tool_result', tool_use_id: {}, is_error: 'yes', content: { x: 1 } },
      { type: 'tool_result', tool_use_id: 'b', is_error: [], content: [null, 1, { text: 5 }, { text: 'boom' }] },
      { type: 'tool_result', tool_use_id: 3, is_error: 1, content: 42 }] } },
    JSON.parse('{"__proto__": {"polluted": 1}, "type": "user", "message": {"content": "hi"}}'),
    JSON.parse('{"type":"assistant","message":{"content":[{"type":"tool_use","id":"__proto__","name":"Edit","input":{"file_path":"__proto__","old_string":"constructor","new_string":"toString"}}]}}'),
    JSON.parse('{"type":"assistant","message":{"content":[{"type":"tool_use","id":"constructor","name":"__proto__","input":{"command":"hasOwnProperty"}}]}}'),
    JSON.parse('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"__proto__","is_error":true,"content":"toString"}]}}'),
    JSON.parse('{"type":"user","message":{"content":"constructor __proto__ toString valueOf no"}}'),
    { type: 'attachment', hookName: 7, hook_name: 'PreCompact' }, { type: 5 }, { type: 'COMPACT' },
    { type: 'system', deep },
  ];
  const acc = emptyHealth();
  for (const g of garbage) {
    assert.doesNotThrow(() => ingestHealth(acc, g));
    const js = scoreHealth(acc);
    if (js !== null) assert.ok(Number.isFinite(js.score), `score ${js.score}`);
  }
  assert.doesNotThrow(() => ingestHealth(null, { type: 'user' }));
  assert.doesNotThrow(() => ingestHealth(undefined, null));

  // Mutate real-shaped records field by field with wrong-typed values.
  const r = rng(42);
  const bad = [null, 0, -3, 1.5, '', 'zz', true, [], [null], {}, { a: 1 }, 1e308];
  const pick = (a) => a[Math.floor(r() * a.length)];
  const mutate = (v, depth) => {
    if (v === null || typeof v !== 'object') return r() < 0.15 ? pick(bad) : v;
    if (depth > 6) return v;
    const out = Array.isArray(v) ? [] : {};
    for (const k of Object.keys(v)) out[k] = r() < 0.08 ? pick(bad) : mutate(v[k], depth + 1);
    return out;
  };
  const fuzzAcc = emptyHealth();
  for (const name of Object.keys(EXPECTED)) {
    for (const rec of load(name)) {
      for (let i = 0; i < 3; i++) {
        assert.doesNotThrow(() => ingestHealth(fuzzAcc, mutate(rec, 0)));
        const js = scoreHealth(fuzzAcc);
        if (js !== null) {
          assert.ok(Number.isFinite(js.score) && js.score >= 0 && js.score <= 100, `fuzz score ${js.score}`);
          for (const a of AXIS_NAMES) assert.ok(js.axes[a] === null || Number.isFinite(js.axes[a]));
        }
      }
    }
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(typeof ({}).toString, 'function');
});

test('pyRound is Python round(): half-even on exact ties only', () => {
  assert.equal(pyRound(12.25, 1), 12.2);
  assert.equal(pyRound(93.75, 1), 93.8);
  assert.equal(pyRound(0.15, 1), 0.1);   // 0.15 is a little below .15 in binary
  assert.equal(pyRound(0.0625, 3), 0.062);
  assert.equal(pyRound(2.675, 2), 2.67);
  assert.equal(pyRound(8.5, 0), 8);
  assert.equal(pyRound(9.5, 0), 10);
  assert.equal(pyRound(66.66666666666667, 1), 66.7);
});

test('healthVerdict: every branch, Python thresholds and strings', () => {
  // Expected strings: Python's synthesize_verdict on the same (composite, prev composite).
  const cases = [
    [70, 80, 'REGRESSING — composite fell 10 pts since last run'],
    [71.5, 80, 'REGRESSING — composite fell 8 pts since last run'],   // 8.5 rounds half-even
    [72.3, 80.3, 'REGRESSING — composite fell 8 pts since last run'], // -8.000000000000007
    [72, 80, 'REGRESSING — composite fell 8 pts since last run'],     // exactly -8
    [85, null, 'HEALTHY — converging, debt under control'],
    [85, undefined, 'HEALTHY — converging, debt under control'],
    [85, 85, 'HEALTHY — converging, debt under control'],
    [90, 80, 'HEALTHY — converging, debt under control'],
    [85, 90, 'STABLE — holding steady'],
    [80, 81, 'STABLE — holding steady'],
    [75, 60, 'IMPROVING — composite up 15 pts'],
    [75.5, 67, 'IMPROVING — composite up 8 pts'],
    [66.5, 58, 'IMPROVING — composite up 8 pts'],
    [70, null, 'STABLE — holding steady'],
    [70, 65, 'STABLE — holding steady'],
    [64.9, null, 'AT RISK — multiple weak dimensions, review before continuing'],
    [50, null, 'AT RISK — multiple weak dimensions, review before continuing'],
    [50, 57.9, 'AT RISK — multiple weak dimensions, review before continuing'],
  ];
  for (const [score, prev, want] of cases) assert.equal(healthVerdict(score, prev), want, `${score} vs ${prev}`);
  assert.equal(healthVerdict(null, 80), null);
  assert.equal(healthVerdict(undefined), null);
  assert.equal(healthVerdict(NaN, 80), null);
  assert.equal(healthVerdict(70, NaN), 'STABLE — holding steady');
});

// ── difference 6: mc's restate penalty follows the share of restated prompts ──
test('the restate penalty is Python\'s up to 10 prompts, then scales with the share', () => {
  assert.equal(PROMPT_SCALE_FROM, 10);
  assert.equal(restateScale(0), 1);
  assert.equal(restateScale(10), 1);
  assert.equal(restateScale(20), 0.5);
  assert.equal(restateScale(1134), 10 / 1134);
  // A short session: the same score as Python.
  const short = feed(load('prompts.jsonl'));
  assert.equal(scoreHealthMc(short).probes.prompt_health.score, scoreHealth(short).probes.prompt_health.score);
});

test('a long session with restated prompts no longer drops the human axis to 0', () => {
  const sid = { sessionId: 's', isSidechain: false, timestamp: '2026-03-02T09:00:00Z' };
  const recs = [];
  for (let i = 0; i < 60; i++) {
    // Every 6th prompt restates the one before with correction words, on topic.
    const text = i % 6 === 5 ? 'no, the slugify helper is still wrong, fix the slugify helper again'
      : `please update the slugify helper step ${i}`;
    recs.push({ ...sid, type: 'user', message: { role: 'user', content: text } });
    recs.push({ ...sid, type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, output_tokens: 10 } } });
  }
  const acc = feed(recs);
  const py = scoreHealth(acc).probes.prompt_health;
  const mc = scoreHealthMc(acc).probes.prompt_health;
  assert.ok(py.score < mc.score, `mc ${mc.score} is gentler than Python ${py.score} on a long session`);
  assert.ok(mc.score >= 60, `mc prompt score ${mc.score}: about one restate in six costs a few points, not all`);
});
