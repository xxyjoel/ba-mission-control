// tests/fixtures/sessionHealth/longSession.mjs — deterministic synthetic
// transcripts too long to commit as JSONL. Used by tests/sessionHealth.test.mjs;
// the expected numbers there came from running the Python engine on the same
// records (written out by a scratch script). Synthetic content only.

// mulberry32: a tiny seeded PRNG so every run builds the same records.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function builder(sid) {
  let n = 0;
  let tool = 0;
  let msg = 0;
  let t = Date.parse('2026-03-02T09:00:00.000Z');
  const recs = [];
  const base = (side = false) => ({
    parentUuid: null, isSidechain: side, userType: 'external', cwd: '/work/demo-app',
    sessionId: sid, version: '2.1.3', uuid: `u-${++n}`, timestamp: new Date(t += 1000).toISOString(),
  });
  const usage = (u) => ({
    input_tokens: u.in, output_tokens: u.out, cache_read_input_tokens: u.read,
    cache_creation_input_tokens: u.create, iterations: Array.from({ length: u.iters }, () => ({ type: 'message' })),
  });
  return {
    recs,
    prompt(text, side = false, extra = {}) {
      recs.push({ ...base(side), type: 'user', ...extra, message: { role: 'user', content: text } });
    },
    // tool calls of one message, one record per block; returns the ids
    calls(list, u, { side = false, stop = null } = {}) {
      const id = `msg_${++msg}`;
      const ids = [];
      list.forEach((c, i) => {
        const tid = `toolu_${++tool}`;
        ids.push(tid);
        recs.push({
          ...base(side), type: 'assistant',
          message: {
            id, role: 'assistant', model: 'claude-demo-model',
            content: [{ type: 'tool_use', id: tid, name: c.name, input: c.input }],
            stop_reason: i === list.length - 1 ? stop ?? 'tool_use' : null, usage: usage(u),
          },
        });
      });
      return ids;
    },
    text(s, u, { side = false, stop = 'end_turn' } = {}) {
      recs.push({
        ...base(side), type: 'assistant',
        message: { id: `msg_${++msg}`, role: 'assistant', model: 'claude-demo-model', content: [{ type: 'text', text: s }], stop_reason: stop, usage: usage(u) },
      });
    },
    result(id, err, content, side = false) {
      recs.push({ ...base(side), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content }] } });
    },
    meta(rec) { recs.push({ ...rec, sessionId: sid }); },
  };
}

const FILES = ['src/app.js', 'src/db.js', 'src/routes/users.js', 'src/routes/items.js', 'lib/util.js',
  'test/app.test.js', 'test/db.test.js', 'docs/notes.md', 'src/cache.js', 'config/default.json'];
const SNIPPETS = ['const a = 1;', 'const a = 2;', 'let a = 1;', 'return null;', 'return [];', 'await save(x);'];
const OTHER_CMDS = ['git status', 'ls src', 'git diff --stat', 'node -v', 'cat package.json'];
const ERRORS = [
  (k) => `FAIL test/app.test.js\n  ● app › boots\n    Expected: 200\n    Received: 500\n      at /work/demo-app/test/app.test.js:${k}:7`,
  (k) => `Error: connect ECONNREFUSED 127.0.0.1:${5400 + k}`,
  (k) => `TypeError: Cannot read properties of undefined (reading 'id') at 0x${(k * 4099).toString(16)}`,
];
const PROMPTS = [
  'Add pagination to the users route.',
  'No, the users route still returns everything again. Fix the pagination.',
  'Cache the items query in src/cache.js.',
  'That is wrong, revert the cache change and keep items uncached.',
  'Why does the db test time out?',
];

// A long mixed session: edits, failing and passing tests, parallel calls whose
// results arrive later (some held back for dozens of events), duplicate
// results, reruns, sub-agent records, compaction markers and prompts.
export function longSession({ seed = 7, rounds = 600 } = {}) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const b = builder('5e1a1001-0000-4000-8000-000000001001');
  const held = []; // [releaseAtRound, id, err, text]
  b.meta({ type: 'permission-mode', permissionMode: 'default' });
  for (let i = 0; i < rounds; i++) {
    const u = { in: 4 + Math.floor(r() * 900), out: 50 + Math.floor(r() * 1500), read: Math.floor(r() * 30000), create: Math.floor(r() * 6000), iters: Math.floor(r() * 3) };
    const roll = r();
    if (i % 25 === 0) b.prompt(pick(PROMPTS));
    if (roll < 0.30) {
      const f = pick(FILES);
      const [id] = b.calls([{ name: 'Edit', input: { file_path: f, old_string: pick(SNIPPETS), new_string: pick(SNIPPETS) } }], u);
      b.result(id, false, `The file ${f} has been updated.`);
    } else if (roll < 0.45) {
      const err = r() < 0.5;
      const [id] = b.calls([{ name: 'Bash', input: { command: pick(['npm test', 'npm test -- app', 'npx jest db']) } }], u);
      b.result(id, err, err ? pick(ERRORS)(Math.floor(r() * 40)) : 'Tests: 12 passed');
    } else if (roll < 0.55) {
      // parallel: a test and an edit, results after both; sometimes the test result is held back
      const f = pick(FILES);
      const [t1, e1] = b.calls([
        { name: 'Bash', input: { command: 'npm test' } },
        { name: 'Edit', input: { file_path: f, old_string: pick(SNIPPETS), new_string: pick(SNIPPETS) } },
      ], u);
      const err = r() < 0.6;
      const text = err ? pick(ERRORS)(Math.floor(r() * 40)) : 'Tests: 12 passed';
      // held results land up to ~300 rounds later: past TAIL_KEEP, so the tail must wait for them
      if (r() < 0.3) held.push([i + 5 + Math.floor(r() * 300), t1, err, text]);
      else b.result(t1, err, text);
      b.result(e1, false, `The file ${f} has been updated.`);
    } else if (roll < 0.65) {
      const f = pick(FILES);
      const [id] = b.calls([pick([{ name: 'Read', input: { file_path: f } }, { name: 'Grep', input: { pattern: 'save', path: f } }])], u);
      b.result(id, r() < 0.1, 'line 1');
    } else if (roll < 0.75) {
      const [id] = b.calls([{ name: 'Bash', input: { command: pick(OTHER_CMDS) } }], u);
      b.result(id, r() < 0.2, pick(ERRORS)(Math.floor(r() * 3)));
    } else if (roll < 0.80) {
      // a test result delivered twice; the second one wins in Python
      const [id] = b.calls([{ name: 'Bash', input: { command: 'npm test' } }], u);
      b.result(id, false, 'Tests: 12 passed');
      b.result(id, true, 'Error: test process exited with code 1');
    } else if (roll < 0.85) {
      b.prompt('Find where save() is called.', true);
      const [id] = b.calls([{ name: 'Grep', input: { pattern: 'save\\(', path: 'src' } }], u, { side: true });
      b.result(id, false, 'src/db.js:4', true);
      b.text('save() is called in src/db.js.', u, { side: true });
    } else if (roll < 0.87) {
      b.meta({ type: 'attachment', attachment: { type: 'hook_success', hookName: 'PreCompact' } });
    } else if (roll < 0.90) {
      const [id] = b.calls([{ name: 'Write', input: { file_path: `src/gen/file${i}.js`, content: 'export {};\n' } }], u);
      b.result(id, false, 'File created successfully');
    } else {
      b.text('Working on it.', u, { stop: r() < 0.1 ? 'max_tokens' : 'end_turn' });
    }
    while (held.length && held[0][0] <= i) {
      const [, id, err, text] = held.shift();
      b.result(id, err, text);
    }
    held.sort((x, y) => x[0] - y[0]);
  }
  for (const [, id, err, text] of held) b.result(id, err, text);
  return b.recs;
}

// One test call whose result never comes (or comes very late), then `edits`
// edit+result pairs on two files, then a failing test and an edit. Drives the
// S2/S7 tail past its TAIL_MAX safety valve.
export function stalledSession({ edits = 4200, lateResult = false } = {}) {
  const b = builder('5e1a1002-0000-4000-8000-000000001002');
  const u = { in: 10, out: 200, read: 20000, create: 500, iters: 1 };
  b.prompt('Refactor the routes.');
  const [e0] = b.calls([{ name: 'Edit', input: { file_path: 'src/a.js', old_string: 'x', new_string: 'y' } }], u);
  b.result(e0, false, 'ok');
  const [stalled] = b.calls([{ name: 'Bash', input: { command: 'npm test' } }], u);
  for (let i = 0; i < edits; i++) {
    const f = i % 2 ? 'src/a.js' : 'src/b.js';
    const [id] = b.calls([{ name: 'Edit', input: { file_path: f, old_string: `v${i}`, new_string: `v${i + 1}` } }], u);
    b.result(id, false, 'ok');
  }
  if (lateResult) b.result(stalled, true, 'FAIL test/a.test.js');
  return b.recs;
}
