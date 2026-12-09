// tests/crashNet.test.mjs — 0504 R1/R2: one slot's file or spawn failure must
// never exit mc.
//
// tui/main.jsx turns any unhandled rejection or uncaught exception into
// exit(1), and its exit handler kills every session. These tests make the
// failures happen on purpose:
//   - a transcript, hook status or sub-agent file that cannot be opened
//     (removed between stat and open, EMFILE)
//   - an auto-restart whose spawn throws
//   - a launch whose delayed first prompt throws
// and check that nothing escapes, and that reading resumes once the file
// opens again — without counting the history twice.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startSessionTailer, claudeProjectDir } from '../server/sessionFileTailer.mjs';
import { createReadCore, startStatusHookTailer } from '../server/statusHookTailer.mjs';
import { statusFilePath } from '../server/statusFile.mjs';
import { startSubagentUsageTailer } from '../server/subagentUsageTailer.mjs';
import { PtyAgent } from '../server/ptyAgent.mjs';
import { Fleet } from '../server/fleet.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failOpen = (t) => t.mock.method(fs.promises, 'open', async () => {
  throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
});

// Count unhandled rejections while a test runs (main.jsx would exit on one).
function watchRejections(t) {
  const seen = [];
  const onRej = (e) => seen.push(e);
  process.on('unhandledRejection', onRej);
  t.after(() => process.off('unhandledRejection', onRej));
  return seen;
}

const assistant = (text, out) => ({
  type: 'assistant', timestamp: new Date().toISOString(),
  message: {
    id: `msg_${randomUUID()}`, model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'end_turn',
    content: [{ type: 'text', text }],
    usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
});
const line = (rec) => JSON.stringify(rec) + '\n';

function transcriptAgent() {
  const cwd = mkdtempSync(join(tmpdir(), 'mc-crashnet-'));
  const sessionId = randomUUID();
  mkdirSync(claudeProjectDir(cwd), { recursive: true });
  const file = join(claudeProjectDir(cwd), `${sessionId}.jsonl`);
  const agent = new EventEmitter();
  Object.assign(agent, {
    cwd, sessionId, spawnedAt: Date.now(), status: 'idle', activity: '', tail: [], todos: [],
    tokensIn: 0, tokensOut: 0, tokensCacheRead: 0, context: 0, costSession: 0,
    lastEventTs: 0, lastConnectorTs: 0, resolvedModel: null,
    appendTail(e) { this.tail.push({ ...e, ts: e.ts ?? Date.now() }); },
  });
  return { agent, file };
}

test('session tailer: an open that fails mid-session escapes nowhere, and the next tick reads on', async (t) => {
  const rejections = watchRejections(t);
  const { agent, file } = transcriptAgent();
  writeFileSync(file, line(assistant('before', 3)));
  const tailer = startSessionTailer({ agent, drive: 'external' });
  t.after(() => tailer.stop());
  await sleep(150);
  const baseOut = agent.tokensOut;

  const m = failOpen(t);
  appendFileSync(file, line(assistant('during', 7)));
  tailer.tick();
  await sleep(100);
  assert.equal(rejections.length, 0, `unhandled: ${rejections.map(String)}`);
  assert.equal(agent.tokensOut, baseOut, 'nothing read while the file cannot open');

  m.mock.restore();
  tailer.tick();
  await sleep(100);
  assert.equal(agent.tokensOut, baseOut + 7, 'the same bytes are read once the file opens');
  assert.equal(rejections.length, 0);
});

test('session tailer: an open that fails during the startup replay skips to the end, never counts history twice', async (t) => {
  const rejections = watchRejections(t);
  const { agent, file } = transcriptAgent();
  writeFileSync(file, line(assistant('old 1', 100)) + line(assistant('old 2', 200)));
  // A resume seeds the saved totals before the tailer starts.
  agent.tokensOut = 300;
  const m = failOpen(t);
  const tailer = startSessionTailer({ agent, drive: 'external' });
  t.after(() => tailer.stop());
  await sleep(150);
  assert.equal(rejections.length, 0, `unhandled: ${rejections.map(String)}`);

  m.mock.restore();
  appendFileSync(file, line(assistant('new', 5)));
  tailer.tick();
  await sleep(100);
  assert.equal(agent.tokensOut, 305, 'only the new line adds; the old 300 are not replayed');
});

test('status core: an open that fails returns no events and keeps its place', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-crashnet-st-'));
  const file = join(dir, 's.ndjson');
  writeFileSync(file, line({ event: 'Stop', ts: Date.now() }));
  const core = createReadCore(file);
  const m = failOpen(t);
  assert.deepEqual(await core.readNew(), []);
  m.mock.restore();
  const events = await core.readNew();
  assert.equal(events.length, 1, 'the same line is read once the file opens');
});

test('status tailer: a failing open on tick escapes nowhere', async (t) => {
  const rejections = watchRejections(t);
  const sessionId = randomUUID();
  const file = statusFilePath({ sessionId });
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, line({ event: 'Stop', ts: Date.now() }));
  const agent = new EventEmitter();
  Object.assign(agent, { sessionId, status: 'idle', tail: [], appendTail() {} });
  const m = failOpen(t);
  const tailer = startStatusHookTailer({ agent, drive: 'external' });
  t.after(() => tailer.stop());
  tailer.tick();
  await sleep(100);
  m.mock.restore();
  assert.equal(rejections.length, 0, `unhandled: ${rejections.map(String)}`);
});

test('sub-agent tailer: scan resolves when a file cannot open, and reads it on the next scan', async (t) => {
  const { agent } = transcriptAgent();
  const dir = join(claudeProjectDir(agent.cwd), agent.sessionId, 'subagents');
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'agent-a1.jsonl');
  writeFileSync(f, '');
  const tailer = startSubagentUsageTailer({ agent, autoStart: false });
  t.after(() => tailer.stop());
  await tailer.scan();                    // primes: the empty file starts at 0
  appendFileSync(f, line({ type: 'assistant', isSidechain: true, message: { model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 9 } } }));
  const m = failOpen(t);
  await assert.doesNotReject(tailer.scan());
  m.mock.restore();
  await tailer.scan();
  assert.ok(agent.tokensOut >= 9, `sub-agent usage read after the failure (tokensOut ${agent.tokensOut})`);
});

test('auto-restart: a spawn that throws leaves the slot errored, never throws out of the timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = new PtyAgent({
    slot: 1, id: 's1', name: 'x', cwd: '/tmp/nonexistent-for-test',
    model: 'opus-4.8', permissionMode: 'auto', sessionId: randomUUID(),
  });
  let exitCb = null;
  a._spawn = () => ({ pid: 4242, onData() {}, write() {}, resize() {}, kill() {}, onExit(cb) { exitCb = cb; } });
  a.start();
  a._spawn = () => { throw new Error('posix_spawnp failed.'); };
  exitCb({ exitCode: 1, signal: 0 });     // transient crash: restart in 2 s
  assert.equal(a.toJSON().status, 'working', 'retry scheduled');
  assert.doesNotThrow(() => t.mock.timers.tick(2_001));
  assert.equal(a.toJSON().status, 'error', 'no process behind it: the card says so');
  assert.ok(a.tail.some((e) => e.kind === 'err' && /auto-restart failed: posix_spawnp failed/.test(e.text)),
    JSON.stringify(a.tail.slice(-3)));
  t.mock.timers.reset();
  a.kill?.();
});

test('launch: a first prompt whose send throws does not throw out of the timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sends = [];
  const fleet = new Fleet({
    slots: 2,
    // A registered provider id with a stand-in factory (no real cursor-agent).
    agentFactories: {
      cursor: ({ slot, id }) => Object.assign(new EventEmitter(), {
        slot, id, status: 'idle', start() {}, kill() {},
        send(text) { sends.push(text); throw new Error('EIO: write after exit'); },
        toJSON() { return { slot, id, status: 'idle' }; },
      }),
    },
  });
  t.after(() => fleet.stopPolling?.());
  fleet.launch({ slot: 1, cwd: '/tmp', name: 'f', provider: 'cursor', prompt: 'hello' });
  assert.doesNotThrow(() => t.mock.timers.tick(300));
  assert.deepEqual(sends, ['hello'], 'the prompt was attempted once');
  t.mock.timers.reset();
});
