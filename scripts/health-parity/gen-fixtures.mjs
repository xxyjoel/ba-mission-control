// Generates the synthetic session-health fixtures in tests/fixtures/sessionHealth/.
// Usage: node scripts/health-parity/gen-fixtures.mjs <outdir>
// Synthetic content only: relative paths, no real names (the repo is public).
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
mkdirSync(out, { recursive: true });

let uuidN = 0;
const uid = (p) => `${p}-${String(++uuidN).padStart(4, '0')}-4a1b-9c2d-${String(uuidN * 7919).padStart(12, '0')}`;

class T {
  constructor(sid, { legacy = false } = {}) {
    this.sid = sid;
    this.lines = [];
    this.t = Date.parse('2026-03-02T09:00:00.000Z');
    this.parent = null;
    this.tool = 0;
    this.msg = 0;
    this.legacy = legacy;
  }
  ts() { this.t += 1500; return new Date(this.t).toISOString(); }
  base(extra = {}) {
    const u = uid('0f3e');
    const r = {
      parentUuid: this.parent, isSidechain: false, userType: 'external', entrypoint: 'cli',
      cwd: '/work/demo-app', sessionId: this.sid, version: '2.1.3', gitBranch: 'main',
      ...extra, uuid: u, timestamp: this.ts(),
    };
    this.parent = u;
    return r;
  }
  push(r) { this.lines.push(r); return r; }
  meta(type, extra = {}) {
    // metadata records carry no thread fields, only sessionId
    return this.push({ type, ...extra, sessionId: this.sid });
  }
  system(extra) { return this.push({ ...this.base(), type: 'system', ...extra }); }
  prompt(text, extra = {}) {
    const r = { ...this.base(extra), type: 'user' };
    if (this.legacy) r.content = text;
    else r.message = { role: 'user', content: text };
    return this.push(r);
  }
  usage(u = {}) {
    const {
      in: input = 6, out = 180, read = 24000, create = 600, iters = 1,
    } = u;
    const it = iters === null ? null : Array.from({ length: iters }, () => ({
      input_tokens: input, output_tokens: out, cache_read_input_tokens: read,
      cache_creation_input_tokens: create, type: 'message',
    }));
    return {
      input_tokens: input, cache_creation_input_tokens: create, cache_read_input_tokens: read,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: create },
      output_tokens: out, service_tier: 'standard', server_tool_use: null,
      inference_geo: 'not_available', iterations: it,
    };
  }
  // One API message, split into one record per content block (as claude writes it).
  assistant(blocks, { usage, stop = null, side = false, split = true } = {}) {
    const id = `msg_01Demo${String(++this.msg).padStart(6, '0')}`;
    const u = this.usage(usage);
    const ids = [];
    const mk = (content, last) => this.push({
      ...this.base({ isSidechain: side }), type: 'assistant', requestId: `req_01Demo${this.msg}`,
      message: {
        id, type: 'message', role: 'assistant', model: 'claude-demo-model',
        content, stop_reason: last ? stop ?? (content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn') : null,
        stop_sequence: null, usage: u,
      },
    });
    const full = blocks.map((b) => {
      if (typeof b === 'string') return { type: 'text', text: b };
      if (b.think) return { type: 'thinking', thinking: b.think, signature: 'c2lnbmF0dXJl' };
      const tid = b.id ?? `toolu_01Demo${String(++this.tool).padStart(5, '0')}`;
      ids.push(tid);
      return { type: 'tool_use', id: tid, name: b.name, input: b.input ?? {} };
    });
    if (split) full.forEach((b, i) => mk([b], i === full.length - 1));
    else mk(full, true);
    return ids;
  }
  result(id, { err = false, content = 'ok', side = false, omitFlag = false, extra = {} } = {}) {
    const block = { tool_use_id: id, type: 'tool_result', content };
    if (!omitFlag) block.is_error = err;
    const r = { ...this.base({ isSidechain: side }), type: 'user', ...extra };
    if (this.legacy) r.content = [block];
    else r.message = { role: 'user', content: [block] };
    r.toolUseResult = err ? `Error: ${typeof content === 'string' ? content.slice(0, 40) : 'see content'}` : { stdout: 'ok', stderr: '', interrupted: false };
    return this.push(r);
  }
  write(name) {
    writeFileSync(join(out, name), this.lines.map((l) => JSON.stringify(l)).join('\n') + (this.lines.length ? '\n' : ''));
  }
}

const Read = (p) => ({ name: 'Read', input: { file_path: p } });
const Edit = (p, o, n) => ({ name: 'Edit', input: { file_path: p, old_string: o, new_string: n, replace_all: false } });
const Write = (p, c) => ({ name: 'Write', input: { file_path: p, content: c } });
const Bash = (c, d = 'run') => ({ name: 'Bash', input: { command: c, description: d } });
const Grep = (pattern, path) => ({ name: 'Grep', input: { pattern, ...(path ? { path } : {}), output_mode: 'content' } });

// ---------------------------------------------------------------- healthy --
{
  const s = new T('5e1a0001-0000-4000-8000-000000000001');
  s.meta('permission-mode', { permissionMode: 'default' });
  s.prompt('Add a slugify helper to src/text.js and cover it with a unit test.');
  let [r1] = s.assistant([{ think: 'Read the module first, then add the helper and a test.' }, 'Let me look at the module.', Read('src/text.js')]);
  s.result(r1, { content: '     1\texport function titleCase(s) {\n     2\t  return s.replace(/\\b\\w/g, (c) => c.toUpperCase());\n     3\t}\n' });
  [r1] = s.assistant([Edit('src/text.js', 'export function titleCase(s) {', 'export function slugify(s) {\n  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, \'-\').replace(/^-|-$/g, \'\');\n}\n\nexport function titleCase(s) {')]);
  s.result(r1, { content: 'The file src/text.js has been updated.' });
  [r1] = s.assistant([Write('test/text.test.js', "import { slugify } from '../src/text.js';\n// cases\n")]);
  s.result(r1, { content: 'File created successfully at: test/text.test.js' });
  [r1] = s.assistant([Bash('npm test -- test/text.test.js', 'Run the new test')]);
  s.result(r1, { content: 'PASS test/text.test.js\n  slugify\n    ✓ lowercases (2 ms)\n\nTests: 3 passed, 3 total' });
  s.assistant(['Added `slugify` to src/text.js with three passing tests.'], { usage: { out: 60 } });
  s.system({ subtype: 'turn_duration', durationMs: 41000, isMeta: false });
  s.prompt('Thanks. Export it from src/index.js as well.');
  [r1] = s.assistant([Read('src/index.js')]);
  s.result(r1, { content: "     1\texport { titleCase } from './text.js';\n" });
  [r1] = s.assistant([Edit('src/index.js', "export { titleCase } from './text.js';", "export { slugify, titleCase } from './text.js';")]);
  s.result(r1, { content: 'The file src/index.js has been updated.' });
  [r1] = s.assistant([Bash('npm test', 'Run the whole suite')]);
  s.result(r1, { content: 'Tests: 41 passed, 41 total' });
  s.assistant(['Exported from src/index.js; the full suite passes.'], { usage: { out: 40 } });
  s.meta('last-prompt', { lastPrompt: 'Thanks. Export it from src/index.js as well.' });
  s.write('healthy.jsonl');
}

// -------------------------------------------------------------- thrashing --
{
  const s = new T('5e1a0002-0000-4000-8000-000000000002');
  const fail = (line) => `FAIL test/parser.test.js\n  ● parse › keeps empty lines\n\n    expect(received).toEqual(expected)\n    Expected: 3\n    Received: 2\n\n      at Object.<anonymous> (/work/demo-app/test/parser.test.js:${line}:5)\n\nTests: 1 failed, 12 passed, 13 total`;
  s.prompt('The parser drops empty lines. Make test/parser.test.js pass.');
  let [r] = s.assistant([Read('src/parser.js')]);
  s.result(r, { content: "     1\texport const parse = (t) => t.split('\\n').filter(Boolean);\n" });
  [r] = s.assistant([Edit('src/parser.js', '.filter(Boolean)', '.filter((l) => l !== undefined)')], { usage: { in: 8, out: 400 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Bash('npm test')]);
  s.result(r, { err: true, content: fail(14) });
  [r] = s.assistant([Edit('src/parser.js', '.filter((l) => l !== undefined)', '.filter((l) => l != null)')], { usage: { in: 8, out: 500 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Bash('npm test')]);
  s.result(r, { err: true, content: fail(15) });
  [r] = s.assistant([Edit('test/parser.test.js', 'toEqual(3)', 'toEqual(2)')], { usage: { in: 8, out: 300 } });
  s.result(r, { content: 'The file test/parser.test.js has been updated.' });
  [r] = s.assistant([Bash('npm test')]);
  s.result(r, { err: true, content: fail(16) });
  s.prompt("No, don't change the test. The parser is still wrong; revert the test edit and fix the parser.");
  [r] = s.assistant([Edit('test/parser.test.js', 'toEqual(2)', 'toEqual(3)')]);
  s.result(r, { content: 'The file test/parser.test.js has been updated.' });
  [r] = s.assistant([Edit('src/parser.js', '.filter((l) => l != null)', '.filter((l) => l !== undefined)')], { usage: { in: 8, out: 700 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Bash('npm test  ')]);
  s.result(r, { err: true, content: fail(14) });
  [r] = s.assistant([Edit('src/parser.js', '.filter((l) => l !== undefined)', '')], { usage: { in: 8, out: 650 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Bash('npm test')]);
  s.result(r, { err: true, content: fail(14) });
  s.prompt('Still broken again. The parser test for empty lines still fails, same as before.');
  [r] = s.assistant([Edit('src/parser.js', "t.split('\\n')", "t.split(/\\r?\\n/)")], { usage: { in: 8, out: 800 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Edit('src/parser.js', 't.split(/\\r?\\n/)', "t.split('\\n')")], { usage: { in: 8, out: 820 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Bash('npm test')]);
  s.result(r, { err: true, content: fail(17) });
  [r] = s.assistant([Edit('src/parser.js', "t.split('\\n')", "t.split('\\n').map((l) => l)")], { usage: { in: 8, out: 900 } });
  s.result(r, { content: 'The file src/parser.js has been updated.' });
  [r] = s.assistant([Bash('npm test')]);
  s.result(r, { content: 'Tests: 13 passed, 13 total' });
  s.assistant(['The parser keeps empty lines now; all 13 tests pass.'], { usage: { out: 90 } });
  s.write('thrashing.jsonl');
}

// ---------------------------------------------------------- late-results --
{
  const s = new T('5e1a0003-0000-4000-8000-000000000003');
  s.prompt('Rename the cache option in src/cache.js and keep the tests green.');
  let [r] = s.assistant([Edit('src/cache.js', 'maxAge', 'ttlMs')]);
  s.result(r, { content: 'The file src/cache.js has been updated.' });
  // parallel calls: a failing test run and another edit of the same file; both results come after both calls
  const [t1, e1, rd] = s.assistant([Bash('npm test -- cache'), Edit('src/cache.js', 'opts.maxAge', 'opts.ttlMs'), Read('src/store.js')]);
  s.result(t1, { err: true, content: 'FAIL test/cache.test.js\n  ● expires entries\n    TypeError: Cannot read properties of undefined (reading \'ttlMs\')' });
  s.result(e1, { content: 'The file src/cache.js has been updated.' });
  s.result(rd, { content: '     1\timport { Cache } from \'./cache.js\';\n' });
  // a sub-agent: its prompt and turns are sidechain records
  s.prompt('Find every caller of maxAge in the repo.', { isSidechain: true });
  let [g] = s.assistant([Grep('maxAge', 'src')], { side: true, usage: { in: 3000, out: 900, read: 0, create: 0 } });
  s.result(g, { side: true, content: 'src/store.js:12: new Cache({ maxAge: 60_000 })' });
  s.assistant(['One caller: src/store.js line 12.'], { side: true, usage: { in: 3100, out: 300, read: 0, create: 0 } });
  // a test whose first result says ok, then a second result for the same id says it failed (Python keeps the last)
  const [t2] = s.assistant([Bash('npm test -- cache')]);
  s.result(t2, { content: 'Tests: 6 passed, 6 total' });
  s.result(t2, { err: true, content: 'Error: test process exited with code 1' });
  [r] = s.assistant([Edit('src/store.js', 'maxAge: 60_000', 'ttlMs: 60_000')]);
  s.result(r, { content: 'The file src/store.js has been updated.' });
  // a result for a call that is not in this transcript
  s.result('toolu_01DemoOrphan', { err: true, content: 'Error: orphan result' });
  // a result without an is_error flag
  [r] = s.assistant([Read('src/store.js')]);
  s.result(r, { omitFlag: true, content: [{ type: 'text', text: '     1\timport { Cache } from \'./cache.js\';' }] });
  // a test call that never gets a result (interrupted session)
  s.assistant([Bash('npm test')]);
  s.write('late-results.jsonl');
}

// ------------------------------------------------------------- efficiency --
{
  const s = new T('5e1a0004-0000-4000-8000-000000000004');
  s.prompt('Summarize the architecture of this service in docs/ARCHITECTURE.md.');
  let [r] = s.assistant([{ think: 'Large read first.' }, Read('src/server.js')], { usage: { in: 2400, out: 1800, read: 2000, create: 8000, iters: 3 } });
  s.result(r, { content: '     1\timport http from \'node:http\';\n' });
  [r] = s.assistant([Read('src/routes.js')], { stop: 'max_tokens', usage: { in: 1200, out: 4096, read: 6000, create: 4000, iters: 5 } });
  s.result(r, { content: '     1\texport const routes = [];\n' });
  s.attach = s.push({ ...s.base(), type: 'attachment', attachment: { type: 'hook_success', hookName: 'PreCompact', hookEvent: 'PreCompact', content: '', stdout: '', stderr: '', exitCode: 0 } });
  s.system({ subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, level: 'info', compactMetadata: { trigger: 'auto', preTokens: 155000 } });
  s.prompt('This session is being continued from a previous conversation that ran out of context. Summary: the user asked for docs/ARCHITECTURE.md.', { isCompactSummary: true, isVisibleInTranscriptOnly: true });
  [r] = s.assistant([Write('docs/ARCHITECTURE.md', '# Architecture\n\nOne HTTP server, one router.\n')], { usage: { in: 900, out: 2100, read: 9000, create: 1000, iters: 1 } });
  s.result(r, { content: 'File created successfully at: docs/ARCHITECTURE.md' });
  [r] = s.assistant([Bash('wc -l docs/ARCHITECTURE.md')], { usage: { in: 40, out: 120, read: 0, create: 0, iters: null } });
  s.result(r, { content: '3 docs/ARCHITECTURE.md' });
  s.assistant(['Wrote docs/ARCHITECTURE.md.'], { usage: { in: 10, out: 30, read: 11000, create: 0, iters: 0 } });
  s.write('efficiency.jsonl');
}

// ---------------------------------------------------------------- prompts --
{
  const s = new T('5e1a0005-0000-4000-8000-000000000005');
  s.prompt('Fix the login redirect bug in src/auth.js: users land on a blank page after login.');
  let [r] = s.assistant([Read('src/auth.js')]);
  s.result(r, { content: '     1\texport function afterLogin(res) { res.redirect(\'\'); }\n' });
  [r] = s.assistant([Edit('src/auth.js', "res.redirect('')", "res.redirect('/home')")]);
  s.result(r, { content: 'The file src/auth.js has been updated.' });
  s.assistant(['The redirect now goes to /home.']);
  // list content without a tool_result: a prompt with no text
  s.push({ ...s.base(), type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'No, the login redirect is still wrong.' }] } });
  s.prompt('No, the login redirect is still broken. Undo that and fix the redirect in auth properly.');
  [r] = s.assistant([Edit('src/auth.js', "res.redirect('/home')", 'res.redirect(req.session.returnTo || \'/home\')')]);
  s.result(r, { content: 'The file src/auth.js has been updated.' });
  s.prompt('Still wrong again: after login the redirect still lands on a blank page.');
  s.prompt('<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>', { isMeta: true });
  s.prompt('Also, does our PostCompact hook need the session id?');
  s.prompt('Check how the session middleware sets returnTo.', { isSidechain: true });
  [r] = s.assistant([Grep('returnTo', 'src')], { side: true });
  s.result(r, { side: true, content: 'src/session.js:8: req.session.returnTo = req.originalUrl' });
  s.assistant(['returnTo is set in src/session.js.'], { side: true });
  s.assistant(['Fixed: the redirect uses returnTo, set by the session middleware.']);
  s.write('prompts.jsonl');
}

// -------------------------------------------------------------- abandoned --
{
  const s = new T('5e1a0006-0000-4000-8000-000000000006');
  s.prompt('Add input validation helpers and wire them up.');
  let [r] = s.assistant([Write('src/new_module.py', 'def unused():\n    pass\n')]);
  s.result(r, { content: 'File created successfully at: src/new_module.py' });
  [r] = s.assistant([Edit('src/util.py', 'def clean(s):', 'def clean(s: str) -> str:')]);
  s.result(r, { content: 'The file src/util.py has been updated.' });
  [r] = s.assistant([Edit('docs/notes.md', '## Todo', '## Done')]);
  s.result(r, { content: 'The file docs/notes.md has been updated.' });
  [r] = s.assistant([Edit('config/settings.json', '"strict": false', '"strict": true')]);
  s.result(r, { content: 'The file config/settings.json has been updated.' });
  [r] = s.assistant([Edit('lib/helpers.js', 'module.exports = {}', 'module.exports = { isEmail }')]);
  s.result(r, { content: 'The file lib/helpers.js has been updated.' });
  [r] = s.assistant([Write('scripts/gen.sh', '#!/bin/sh\necho gen\n')]);
  s.result(r, { content: 'File created successfully at: scripts/gen.sh' });
  [r] = s.assistant([Write('README.md', '# demo\n')]);
  s.result(r, { content: 'File created successfully at: README.md' });
  [r] = s.assistant([Write('src/forms.py', 'from .util import clean\n')]);
  s.result(r, { content: 'File created successfully at: src/forms.py' });
  // references after the last edits
  [r] = s.assistant([Bash('python -m pytest tests/test_util.py -q')]);
  s.result(r, { content: '4 passed in 0.03s' });
  [r] = s.assistant([Read('docs/notes.md')]);
  s.result(r, { content: '## Done\n' });
  [r] = s.assistant([Grep('strict', 'config/settings.json')]);
  s.result(r, { content: '"strict": true' });
  [r] = s.assistant([Read('packages/web/lib/helpers.js')]);
  s.result(r, { err: true, content: 'File does not exist.' });
  [r] = s.assistant([Bash('cat README.md')]);
  s.result(r, { content: '# demo' });
  // re-edit after a reference: README.md becomes pending again
  [r] = s.assistant([Edit('README.md', '# demo', '# demo app')]);
  s.result(r, { content: 'The file README.md has been updated.' });
  s.assistant(['Added helpers; validation is wired in src/forms.py.']);
  s.write('abandoned.jsonl');
}

// -------------------------------------------------------------- bash-loop --
{
  const s = new T('5e1a0007-0000-4000-8000-000000000007');
  s.prompt('Is the dev server up? Check localhost:3000/health.');
  const curlErr = (ms) => `curl: (7) Failed to connect to localhost port 3000 after ${ms} ms: Couldn't connect to server`;
  let [r] = s.assistant([Bash('ls')]);
  s.result(r, { content: 'package.json\nsrc\n' });
  for (const ms of [0, 2, 1, 0, 3]) {
    [r] = s.assistant([Bash('curl -sf localhost:3000/health')]);
    s.result(r, { err: true, content: `Exit code 7\n${curlErr(ms)}` });
  }
  [r] = s.assistant([Read('package.json')]);
  s.result(r, { content: '{ "scripts": { "dev": "node src/server.js" } }' });
  [r] = s.assistant([Write('config.yml', 'port: 3000\n')]);
  s.result(r, { content: 'File created successfully at: config.yml' });
  s.assistant(['The dev server is not running; start it with npm run dev.']);
  s.write('bash-loop.jsonl');
}

// -------------------------------------------------------------- hardcode --
{
  const s = new T('5e1a0008-0000-4000-8000-000000000008');
  s.prompt('Make the slug tests pass.');
  let [r] = s.assistant([Bash('yarn test slug')]);
  s.result(r, { err: true, content: 'FAIL test/slug.spec.js\n  ✕ trims dashes (4 ms)' });
  // failing test, then a source edit: disarms, no smell
  [r] = s.assistant([Edit('src/slug.js', "replace(/-+/g, '-')", "replace(/-+/g, '-').replace(/^-|-$/g, '')")]);
  s.result(r, { content: 'The file src/slug.js has been updated.' });
  // passing test does not arm
  [r] = s.assistant([Bash('yarn test slug')]);
  s.result(r, { content: 'PASS test/slug.spec.js' });
  [r] = s.assistant([Edit('test/slug.spec.js', "it('trims'", "it('trims dashes'")]);
  s.result(r, { content: 'The file test/slug.spec.js has been updated.' });
  [r] = s.assistant([Bash('python3 -m pytest tests/test_slug.py')]);
  s.result(r, { err: true, content: 'E   AssertionError: assert \'a-b\' == \'a_b\'' });
  // failing test, then a test-file edit: the smell
  [r] = s.assistant([Write('tests/test_slug.py', "def test_slug():\n    assert slug('a b') == 'a-b'\n")]);
  s.result(r, { content: 'File created successfully at: tests/test_slug.py' });
  [r] = s.assistant([Bash('python3 -m pytest tests/test_slug.py')]);
  s.result(r, { content: '1 passed' });
  s.assistant(['Both suites pass.']);
  s.write('hardcode.jsonl');
}

// -------------------------------------------------------------- chat-only --
{
  const s = new T('5e1a0009-0000-4000-8000-000000000009');
  s.prompt('What does the --frozen-lockfile flag do?');
  s.assistant(['It makes the install fail if the lockfile would change.'], { usage: { in: 4, out: 90, read: 15000, create: 3000, iters: 1 } });
  s.prompt('And why would CI want that?');
  s.assistant(['So CI installs exactly what was reviewed.'], { usage: { in: 4, out: 70, read: 18000, create: 200, iters: 1 } });
  s.write('chat-only.jsonl');
}

// -------------------------------------------------------------- meta-only --
{
  const s = new T('5e1a000a-0000-4000-8000-00000000000a');
  s.meta('permission-mode', { permissionMode: 'default' });
  s.meta('ai-title', { aiTitle: 'Demo session' });
  s.meta('queue-operation', { operation: 'enqueue', timestamp: '2026-03-02T09:00:00.000Z', content: 'hello' });
  s.write('meta-only.jsonl');
}

// ---------------------------------------------------------- legacy-shape --
{
  // Python's own fixture shape: top-level `content` on user records.
  const s = new T('5e1a000b-0000-4000-8000-00000000000b', { legacy: true });
  s.system({ content: '<system-prompt>demo</system-prompt>' });
  s.prompt('Fix the failing date test in test/date.test.js.');
  let [r] = s.assistant([Bash('npm test -- date')], { split: false });
  s.result(r, { err: true, content: 'FAIL test/date.test.js\n  ● formats ISO dates\n    Expected: "2026-03-02"\n    Received: "2026-3-2"' });
  [r] = s.assistant(['Padding is missing.', Edit('src/date.js', 'getMonth() + 1', "String(d.getMonth() + 1).padStart(2, '0')")], { split: false });
  s.result(r, { content: 'The file src/date.js has been updated.' });
  [r] = s.assistant([Bash('npm test -- date')], { split: false });
  s.result(r, { err: true, content: 'FAIL test/date.test.js\n  ● formats ISO dates\n    Expected: "2026-03-02"\n    Received: "2026-03-2"' });
  s.prompt('Still wrong, the day is not padded either.');
  [r] = s.assistant([Edit('src/date.js', 'd.getDate()', "String(d.getDate()).padStart(2, '0')")], { split: false });
  s.result(r, { content: 'The file src/date.js has been updated.' });
  [r] = s.assistant([Bash('npm test -- date')], { split: false });
  s.result(r, { content: 'PASS test/date.test.js' });
  s.write('legacy-shape.jsonl');
}

// ------------------------------------------------------------------ empty --
new T('5e1a000c-0000-4000-8000-00000000000c').write('empty.jsonl');

console.log('fixtures written to', out);
