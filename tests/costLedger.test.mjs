// tests/costLedger.test.mjs — 0520: the recount of this Mac's Claude Code
// spending from claude's saved conversations. Synthetic files only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CostLedger, parseLedgerLine } from '../server/costLedger.mjs';
import { deriveCost } from '../server/jsonlConnector.mjs';

const OPUS = 'claude-opus-5-5';
const T0 = Date.UTC(2026, 11, 11, 16, 0);   // a week start
const iso = (ms) => new Date(ms).toISOString();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);

function reply(id, ts, out, { sid = 'S1', model = OPUS, extra = {} } = {}) {
  return JSON.stringify({
    type: 'assistant', sessionId: sid, timestamp: iso(ts),
    message: { id, model, usage: { input_tokens: 0, output_tokens: out, ...extra } },
  }) + '\n';
}
const usd = (out) => deriveCost({ output_tokens: out }, OPUS);

function tree() {
  const root = mkdtempSync(join(tmpdir(), 'ledger-'));
  const proj = join(root, '-Users-x-proj');
  mkdirSync(proj, { recursive: true });
  return { root, proj, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('parseLedgerLine: a reply is priced; other lines are not', () => {
  const e = parseLedgerLine(reply('m1', T0 + 1000, 1000).trim());
  assert.equal(e.id, 'm1');
  assert.equal(e.sessionId, 'S1');
  near(e.usd, usd(1000));
  assert.equal(parseLedgerLine(JSON.stringify({ type: 'user', message: { content: 'hi' } })), null);
  assert.equal(parseLedgerLine('{not json'), null);
  // The words inside a quoted conversation (escaped) do not count as a reply.
  assert.equal(parseLedgerLine(JSON.stringify({ type: 'api-request-blob', body: reply('m9', T0, 5) })), null);
});

test('streaming copies of one reply count once, at their final size', async () => {
  const t = tree();
  try {
    writeFileSync(join(t.proj, 'S1.jsonl'),
      reply('m1', T0 + 1000, 100) + reply('m1', T0 + 1200, 900) + reply('m1', T0 + 1300, 900) + reply('m2', T0 + 2000, 50));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    assert.equal(L.entries.size, 2);
    near(L.total(T0), usd(900) + usd(50));
  } finally { t.done(); }
});

test('a reply repeated in another file (resume or fork) is not counted again', async () => {
  const t = tree();
  try {
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('m1', T0 + 1000, 500));
    writeFileSync(join(t.proj, 'S2.jsonl'), reply('m1', T0 + 1000, 500, { sid: 'S2' }) + reply('m3', T0 + 5000, 10, { sid: 'S2' }));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    near(L.total(T0), usd(500) + usd(10));
  } finally { t.done(); }
});

test('replies before the window and files untouched since are left out', async () => {
  const t = tree();
  try {
    const old = join(t.proj, 'OLD.jsonl');
    writeFileSync(old, reply('o1', T0 - 86400_000, 999));
    utimesSync(old, new Date(T0 - 86400_000), new Date(T0 - 86400_000));
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('a', T0 - 5000, 777) + reply('b', T0 + 5000, 10));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    assert.ok(!L.files.has(old), 'a file not written this week is never opened');
    near(L.total(), usd(10));
  } finally { t.done(); }
});

test('sub-agent files count under the parent session', async () => {
  const t = tree();
  try {
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('m1', T0 + 1000, 100));
    const sub = join(t.proj, 'S1', 'subagents');
    mkdirSync(join(sub, 'workflows', 'wf_1'), { recursive: true });
    writeFileSync(join(sub, 'agent-a.jsonl'), reply('s1', T0 + 2000, 200) + reply('s1', T0 + 2100, 200));
    writeFileSync(join(sub, 'workflows', 'wf_1', 'agent-b.jsonl'), reply('s2', T0 + 3000, 300));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    const s = L.sessionSummary('S1');
    assert.equal(s.messages, 3);
    near(s.usd, usd(100) + usd(200) + usd(300));
    assert.equal(L.sessionSummary('nobody').usd, 0);
  } finally { t.done(); }
});

test('a tick reads only what was added; a partial last line waits for its end', async () => {
  const t = tree();
  try {
    const f = join(t.proj, 'S1.jsonl');
    writeFileSync(f, reply('m1', T0 + 1000, 100));
    const L = new CostLedger({ root: t.root, chunk: 64 });   // tiny chunks: lines span reads
    L.setSince(T0);
    await L.refresh({ now: T0 + 10_000 });
    near(L.total(), usd(100));
    const line = reply('m2', T0 + 2000, 40);
    appendFileSync(f, line.slice(0, 30));                    // half a line
    await L.refresh({ now: T0 + 20_000 });
    near(L.total(), usd(100));
    appendFileSync(f, line.slice(30));
    await L.refresh({ now: T0 + 30_000 });
    near(L.total(), usd(100) + usd(40));
  } finally { t.done(); }
});

test('a new conversation file is found between full walks', async () => {
  const t = tree();
  try {
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('m1', T0 + 1000, 100));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh({ now: T0 + 10_000 });
    writeFileSync(join(t.proj, 'S2.jsonl'), reply('m2', T0 + 2000, 30, { sid: 'S2' }));
    // A folder's mtime has one-second steps on some file systems; make sure it moved.
    utimesSync(t.proj, new Date(), new Date(Date.now() + 5000));
    await L.refresh({ now: T0 + 25_000 });
    near(L.total(), usd(100) + usd(30));
  } finally { t.done(); }
});

test('total(t0, t1) and a later window start drop older replies', async () => {
  const t = tree();
  try {
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('a', T0 + 1000, 10) + reply('b', T0 + 9000, 20));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    near(L.total(T0, T0 + 5000), usd(10));
    near(L.total(T0 + 5000), usd(20));
    L.setSince(T0 + 5000);
    near(L.total(), usd(20));
  } finally { t.done(); }
});

test('an earlier window start reads the files again from the top', async () => {
  const t = tree();
  try {
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('a', T0 + 1000, 10) + reply('b', T0 + 9000, 20));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0 + 5000);
    await L.refresh();
    near(L.total(), usd(20));
    L.setSince(T0);
    await L.refresh();
    near(L.total(), usd(10) + usd(20));
  } finally { t.done(); }
});

test('advisor tokens are counted and reported apart', async () => {
  const t = tree();
  try {
    const extra = { iterations: [{ type: 'advisor_message', model: OPUS, input_tokens: 100_000, output_tokens: 0 }] };
    writeFileSync(join(t.proj, 'S1.jsonl'), reply('m1', T0 + 1000, 0, { extra }));
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    near(L.sessionSummary('S1').advisorUsd, 0.4);
    near(L.total(), 0.4);
  } finally { t.done(); }
});

test('a missing projects folder reads as nothing, without throwing', async () => {
  const L = new CostLedger({ root: join(tmpdir(), 'no-such-ledger-root-0520') });
  L.setSince(T0);
  await L.refresh();
  assert.equal(L.ready, true);
  assert.equal(L.total(), 0);
});

test('between(t0, t1) matches total(t0, t1)', async () => {
  const t = tree();
  try {
    let body = '';
    for (let i = 0; i < 50; i++) body += reply(`m${i}`, T0 + i * 1000, (i * 37) % 500 + 1);
    writeFileSync(join(t.proj, 'S1.jsonl'), body);
    const L = new CostLedger({ root: t.root });
    L.setSince(T0);
    await L.refresh();
    for (const [a, b] of [[T0, T0 + 50_000], [T0 + 3000, T0 + 3000], [T0 + 2500, T0 + 17_000], [T0 - 1, T0 + 1]]) {
      near(L.between(a, b), L.total(a, b));
    }
  } finally { t.done(); }
});
