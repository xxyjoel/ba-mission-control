// tests/transcriptFacts.test.mjs — 0497/0498: worked time, MCP servers and
// skills read from claude's transcript.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  emptyFacts, applyFact, mcpServers, skillGroups, factsSnapshot,
  scanTranscriptFacts, mcpServerOf, setFacts,
  editFromRecord, EDITS_MAX, EDIT_LINES_MAX, EDIT_RECORD_MAX, EDIT_SCAN_WINDOW,
} from '../server/transcriptFacts.mjs';
import { parseEvent } from '../server/jsonlConnector.mjs';
import { emptyHealth, ingestHealth, scoreHealth } from '../server/sessionHealth.mjs';

const turn = (ms) => ({ type: 'system', subtype: 'turn_duration', durationMs: ms, timestamp: '2026-12-08T10:00:00Z' });
const delta = (extra) => ({ type: 'attachment', attachment: { type: 'deferred_tools_delta', addedNames: [], removedNames: [], ...extra } });
const skills = (names, isInitial) => ({ type: 'attachment', attachment: { type: 'skill_listing', names, isInitial, skillCount: names.length } });
const boundary = { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' } };

test('mcpServerOf takes the server half of mcp__server__tool', () => {
  assert.equal(mcpServerOf('mcp__docs__search'), 'docs');
  assert.equal(mcpServerOf('mcp__claude_ai_Notes__read_page'), 'claude_ai_Notes');
  assert.equal(mcpServerOf('Bash'), null);
  assert.equal(mcpServerOf('mcp__broken'), null);
});

test('turn_duration records add up to worked time', () => {
  const f = emptyFacts();
  applyFact(f, turn(60_000));
  applyFact(f, turn(90_000));
  applyFact(f, turn(-5));            // junk is ignored
  applyFact(f, { type: 'system', subtype: 'turn_duration' });
  assert.equal(f.workedMs, 150_000);
});

test('deltas add and remove tools; the latest record sets failed, sign-in and starting', () => {
  const f = emptyFacts();
  applyFact(f, delta({
    addedNames: ['mcp__docs__a', 'mcp__docs__b', 'mcp__tracker__c', 'Bash'],
    failedMcpServers: [{ name: 'repo', errorCode: 400, error: 'bad request', willRetry: false }],
    needsAuthMcpServers: [{ name: 'calendar' }],
    pendingMcpServers: ['search'],
  }));
  applyFact(f, delta({ removedNames: ['mcp__tracker__c'], failedMcpServers: [{ name: 'repo', errorCode: 400 }] }));
  const servers = mcpServers(f);
  assert.deepEqual(servers.map(s => [s.name, s.state, s.tools]), [
    ['repo', 'failed', 0],
    ['docs', 'connected', 2],
  ]);
  assert.equal(servers[0].code, '400');
});

test('a compact boundary starts the sets over, so removed servers do not linger', () => {
  const f = emptyFacts();
  applyFact(f, delta({ addedNames: ['mcp__old__x', 'mcp__docs__a'] }));
  applyFact(f, skills(['kit:one', 'kit:two'], true));
  applyFact(f, boundary);
  applyFact(f, delta({ addedNames: ['mcp__docs__a'] }));
  applyFact(f, skills(['kit:one'], true));
  assert.deepEqual(mcpServers(f).map(s => s.name), ['docs']);
  assert.deepEqual(skillGroups(f), [{ plugin: 'kit', names: ['one'] }]);
});

test('skill listings: initial replaces, later ones add; grouped by plugin', () => {
  const f = emptyFacts();
  applyFact(f, skills(['review-kit:a', 'review-kit:b', 'plain'], true));
  applyFact(f, skills(['notes:c'], false));
  assert.deepEqual(skillGroups(f), [
    { plugin: 'notes', names: ['c'] },
    { plugin: 'review-kit', names: ['a', 'b'] },
    { plugin: '', names: ['plain'] },
  ]);
});

test('nothing read yet: the snapshot says unknown, not empty', () => {
  const snap = factsSnapshot(emptyFacts());
  assert.deepEqual(snap, { workedMs: null, mcp: null, skills: null, edits: null, editsSkipped: 0, health: null });
});

test('the whole-file pass stops at the offset the forward tailer starts from', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-facts-'));
  const path = join(dir, 's.jsonl');
  const lines = [
    { type: 'user', message: { content: 'mentions "turn_duration" in passing' } },
    turn(1000),
    delta({ addedNames: ['mcp__docs__a'] }),
    turn(2000),
  ].map(r => JSON.stringify(r) + '\n');
  writeFileSync(path, lines.join(''));
  const primedTo = statSync(path).size;
  writeFileSync(path, lines.join('') + JSON.stringify(turn(4000)) + '\n');
  const facts = await scanTranscriptFacts(path, primedTo);
  assert.equal(facts.workedMs, 3000, 'records after the offset are the forward tailer\'s');
  assert.deepEqual(mcpServers(facts).map(s => s.name), ['docs']);
  // The forward tailer then adds the rest through parseEvent.
  const agent = { tail: [], status: 'idle', todos: [] };
  setFacts(agent, facts);
  parseEvent(turn(4000), agent);
  assert.equal(factsSnapshot(agent).workedMs, 7000);
  assert.equal(await scanTranscriptFacts(join(dir, 'missing.jsonl'), 10), null);
});

test('parseEvent applies listings without bumping the event clock (0394)', () => {
  const agent = { tail: [], status: 'idle', todos: [], lastEventTs: 0 };
  setFacts(agent, emptyFacts());
  assert.equal(parseEvent(delta({ addedNames: ['mcp__docs__a'] }), agent), true);
  assert.equal(agent.lastEventTs, 0);
  assert.equal(mcpServers(agent)[0].name, 'docs');
});

// ── 0505: code edits ──────────────────────────────────────────────────────
const editRec = (file, lines, extra = {}) => ({
  type: 'user', timestamp: '2026-12-09T10:00:00Z',
  toolUseResult: {
    filePath: file, oldString: 'a', newString: 'b', originalFile: 'WHOLE FILE '.repeat(50),
    structuredPatch: [{ oldStart: 10, oldLines: 2, newStart: 10, newLines: 3, lines }],
    userModified: false, replaceAll: false, ...extra,
  },
});

test('an Edit result becomes an edit: the patch is kept, the file copies are not', () => {
  const e = editFromRecord(editRec('/w/a.js', [' keep', '-old', '+new', '+more']));
  assert.equal(e.file, '/w/a.js');
  assert.equal(e.added, 2);
  assert.equal(e.removed, 1);
  assert.equal(e.created, false);
  assert.equal(e.ts, Date.parse('2026-12-09T10:00:00Z'));
  assert.deepEqual(e.hunks, [{ oldStart: 10, newStart: 10, lines: [' keep', '-old', '+new', '+more'] }]);
  assert.doesNotMatch(JSON.stringify(e), /WHOLE FILE/, 'originalFile is dropped');
});

test('a Write that creates a file shows its content as added lines', () => {
  const e = editFromRecord({ type: 'user', timestamp: 'bad', toolUseResult: {
    type: 'create', filePath: '/w/new.txt', content: 'one\ntwo\n', structuredPatch: [], originalFile: null } });
  assert.equal(e.created, true);
  assert.equal(e.added, 2);
  assert.equal(e.ts, null, 'an unreadable time is unknown, not 0');
  assert.deepEqual(e.hunks[0].lines, ['+one', '+two']);
  assert.doesNotMatch(JSON.stringify(e), /"content"/);
});

test('anything else is not an edit', () => {
  assert.equal(editFromRecord({ type: 'user', toolUseResult: { stdout: 'x', stderr: '' } }), null);
  assert.equal(editFromRecord({ type: 'user', toolUseResult: 'Error: no such file' }), null);
  assert.equal(editFromRecord({ type: 'assistant', toolUseResult: { filePath: '/a', structuredPatch: [] } }), null);
  assert.equal(editFromRecord({ type: 'user', toolUseResult: { filePath: '/a', structuredPatch: 'x' } }), null);
  assert.equal(editFromRecord({ type: 'user', toolUseResult: { filePath: '/a', structuredPatch: [{ lines: 'x' }] } }), null);
  assert.equal(editFromRecord(null), null);
});

test('an edit keeps at most 200 lines of 400 characters, and says it was cut', () => {
  const lines = Array.from({ length: 250 }, (_, i) => `+${'x'.repeat(i === 0 ? 1000 : 3)}`);
  const e = editFromRecord(editRec('/w/big.js', lines));
  const kept = e.hunks.flatMap(h => h.lines);
  assert.equal(kept.length, EDIT_LINES_MAX);
  assert.equal(e.added, 250, 'the counts cover every line');
  assert.equal(e.cut, true);
  assert.ok(kept[0].length <= 400);
});

test('the edits ring keeps the newest 30, in a new array each time', () => {
  const a = emptyFacts();
  let prev = a.edits;
  for (let i = 0; i < EDITS_MAX + 5; i++) {
    assert.equal(applyFact(a, editRec(`/w/f${i}.js`, ['+x'])), true);
    assert.notEqual(a.edits, prev, 'a new array, so the TUI sees the change');
    prev = a.edits;
  }
  assert.equal(a.edits.length, EDITS_MAX);
  assert.equal(a.edits[0].file, '/w/f5.js');
  assert.equal(a.edits.at(-1).file, `/w/f${EDITS_MAX + 4}.js`);
});

test('edits read as unknown until the whole file is read, then as the array itself', () => {
  const a = emptyFacts();
  applyFact(a, editRec('/w/a.js', ['+x']));
  assert.equal(factsSnapshot(a).edits, null);
  a.workedKnown = true;
  assert.equal(factsSnapshot(a).edits, a.edits);
  const b = emptyFacts(); b.workedKnown = true;
  assert.deepEqual(factsSnapshot(b).edits, []);
});

test('setFacts carries the edits, so the prime does not wipe them', () => {
  const facts = emptyFacts();
  applyFact(facts, editRec('/w/a.js', ['+x']));
  facts.editsSkipped = 2;
  const agent = {};
  setFacts(agent, facts, { known: true });
  assert.equal(agent.edits.length, 1);
  assert.equal(agent.editsSkipped, 2);
});

test('the whole-file pass reads edits only near the end, and skips one too large', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-edits-'));
  const p = join(dir, 's.jsonl');
  const early = JSON.stringify(editRec('/w/early.js', ['+x']));
  const filler = JSON.stringify({ type: 'user', message: { content: 'f'.repeat(1000) } });
  const fillerCount = Math.ceil(EDIT_SCAN_WINDOW / filler.length) + 10;
  const huge = JSON.stringify(editRec('/w/huge.js', ['+' + 'y'.repeat(EDIT_RECORD_MAX)]));
  const late = JSON.stringify(editRec('/w/late.js', ['+z']));
  const body = [early, ...Array(fillerCount).fill(filler), huge, late, ''].join('\n');
  writeFileSync(p, body);
  const facts = await scanTranscriptFacts(p, statSync(p).size);
  assert.deepEqual(facts.edits.map(e => e.file), ['/w/late.js'], 'the early edit is past the window; the huge one is skipped');
  assert.equal(facts.editsSkipped, 1);
});

test('parseEvent adds an edit as a side effect; the record reads the same', () => {
  const plain = { type: 'user', timestamp: '2026-12-09T10:00:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } };
  const withEdit = { ...plain, toolUseResult: editRec('/w/a.js', ['+x']).toolUseResult };
  const a = { ...emptyFacts() }, b = { ...emptyFacts() };
  // parseEvent stamps lastConnectorTs with Date.now(). Freeze the clock for
  // both calls: a millisecond tick between them failed this test once
  // (2026-12-10, 1796925882265 vs …264).
  const realNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  let ra, rb;
  try {
    ra = parseEvent(plain, a);
    rb = parseEvent(withEdit, b);
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(rb, ra, 'the same return value');
  assert.equal(a.edits.length, 0);
  assert.equal(b.edits.length, 1);
  assert.equal(b.lastConnectorTs, a.lastConnectorTs);
});

// ── 0515: session health through the facts pass ──────────────────────────
const fixture = (name) => readFileSync(new URL(`./fixtures/sessionHealth/${name}.jsonl`, import.meta.url), 'utf8');

test('the whole-file pass scores the session; the forward tailer rescores at each turn end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-facts-health-'));
  const path = join(dir, 's.jsonl');
  const text = fixture('thrashing');
  writeFileSync(path, text);
  const facts = await scanTranscriptFacts(path, statSync(path).size);
  // The same records fed straight to the engine give the same score.
  const acc = emptyHealth();
  for (const l of text.split('\n')) { if (l.trim()) ingestHealth(acc, JSON.parse(l)); }
  const want = scoreHealth(acc).score;
  assert.equal(facts.healthReading.score, want);
  assert.equal(facts.healthReading.arrow, '', 'no trend before a second score');
  assert.match(facts.healthReading.verdict, /^[A-Z ]+ — /);

  const agent = { tail: [], status: 'idle', todos: [] };
  setFacts(agent, facts);
  assert.equal(factsSnapshot(agent).health.score, want);
  // A healthy stretch, then a turn end: rescored, with a trend arrow.
  for (const l of fixture('healthy').split('\n')) { if (l.trim()) parseEvent(JSON.parse(l), agent); }
  parseEvent(turn(1000), agent);
  const h = factsSnapshot(agent).health;
  assert.ok(Number.isFinite(h.score));
  assert.ok(['↑', '↓', '·'].includes(h.arrow), `arrow after a second score: ${h.arrow}`);
});

test('no health reading before claude has answered once, and none for an empty file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-facts-health-'));
  const meta = join(dir, 'meta.jsonl');
  writeFileSync(meta, fixture('meta-only'));
  const f1 = await scanTranscriptFacts(meta, statSync(meta).size);
  assert.equal(f1.healthReading, null, 'metadata alone is not a score');
  const empty = join(dir, 'empty.jsonl');
  writeFileSync(empty, '');
  const f2 = await scanTranscriptFacts(empty, 0);
  assert.equal(factsSnapshot(f2).health, null);
});

test('a broken record never stops the facts or the status (health is best-effort)', () => {
  const agent = { tail: [], status: 'idle', todos: [] };
  setFacts(agent, emptyFacts());
  for (const ev of [{ type: 'user', message: null }, { type: 'assistant', message: { content: 'x', usage: 'bad' } }, { type: 'system' }]) {
    parseEvent(ev, agent);
  }
  parseEvent(turn(5000), agent);
  assert.equal(factsSnapshot(agent).workedMs, 5000, 'the turn still counted');
});
