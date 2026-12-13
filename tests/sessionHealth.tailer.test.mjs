// tests/sessionHealth.tailer.test.mjs — 0515: session health through the REAL
// transcript tailer, from a file on disk to factsSnapshot(agent).health.
//
// The unit tests cover the engine, the whole-file pass and parseEvent one at a
// time. This one runs startSessionTailer on a transcript, so the status prime
// (which replays the last 256 KiB through parseEvent), the whole-file pass and
// the forward read all run as in mc. The fixture is smaller than the prime's
// window, so a record fed twice would change the counts: the reading must equal
// the engine over the file's records exactly once.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startSessionTailer, claudeProjectDir } from '../server/sessionFileTailer.mjs';
import { factsSnapshot } from '../server/transcriptFacts.mjs';
import { emptyHealth, ingestHealth, scoreHealth } from '../server/sessionHealth.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = (name) => readFileSync(new URL(`./fixtures/sessionHealth/${name}.jsonl`, import.meta.url), 'utf8');
const records = (text) => text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const turnEnd = { type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: '2026-03-02T10:00:00Z' };

function engine(recs) {
  const acc = emptyHealth();
  for (const r of recs) ingestHealth(acc, r);
  return scoreHealth(acc);
}

function makeAgent(cwd) {
  const agent = new EventEmitter();
  Object.assign(agent, {
    cwd, sessionId: '0c3d4e5f-6071-4289-abcd-000000005150', status: 'idle', activity: '', tail: [],
    todos: [], spawnedAt: Date.now(), appendTail(e) { this.tail.push(e); },
  });
  return agent;
}

async function until(fn, label, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(25); }
  assert.fail(`${label}: timed out`);
}

test('the tailer scores the whole transcript once, then rescores at each new turn end', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mc-health-tail-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(claudeProjectDir(cwd), { recursive: true });
  const agent = makeAgent(cwd);
  const file = join(claudeProjectDir(cwd), `${agent.sessionId}.jsonl`);
  const head = fixture('thrashing');
  writeFileSync(file, head);

  const tailer = startSessionTailer({ agent, statPollMs: 50 });
  t.after(() => tailer.stop());

  // Attach: the whole-file pass scores every existing record exactly once.
  const first = await until(() => factsSnapshot(agent).health, 'first score');
  const want = engine(records(head));
  assert.equal(first.score, want.score, 'score over the file, each record once');
  assert.equal(first.turns, want.turns, 'turn count: a doubled prime tail would inflate it');
  assert.deepEqual(first.axes, want.axes);
  assert.equal(first.arrow, '', 'no trend on the first score');

  // claude appends a healthy stretch and ends the turn: a new score, with a trend.
  const more = fixture('healthy') + JSON.stringify(turnEnd) + '\n';
  appendFileSync(file, more);
  const second = await until(() => {
    const h = factsSnapshot(agent).health;
    return h && h !== first && h.turns !== first.turns ? h : null;
  }, 'rescore at the turn end');
  const wantAll = engine([...records(head), ...records(more)]);
  assert.equal(second.score, wantAll.score, 'score over the whole file after the append');
  assert.equal(second.turns, wantAll.turns);
  assert.ok(['↑', '↓', '·'].includes(second.arrow), `trend arrow: ${second.arrow}`);
  assert.match(second.verdict, /^(HEALTHY|IMPROVING|STABLE|REGRESSING|AT RISK) — /);
});
