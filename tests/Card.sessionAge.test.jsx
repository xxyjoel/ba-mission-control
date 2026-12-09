// tests/Card.sessionAge.test.jsx — 0497: the ⧗ hourglass is the time claude
// WORKED, not the conversation's age.
//
// 0409 made ⧗ the conversation's age (first transcript record), which fixed
// seven relaunched slots all reading one second. But age never stops: the
// owner saw "hundreds or thousands of hours" — a two-month-old conversation
// that ran 29 hours read 1464h. Now ⧗ = workedMs (the sum of the transcript's
// turn_duration records, from server/transcriptFacts.mjs) plus the turn
// running now (turnStartTs). Unknown still renders UNKNOWN, never 0s.
import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { Box } from 'ink';
import Card from '../tui/Card.jsx';
import { THEMES } from '../tui/lib/themes.js';
import { UNKNOWN } from '../tui/lib/format.js';

const theme = THEMES.bluearch || Object.values(THEMES)[0];
const base = {
  id: 's1', slot: 1, status: 'idle', name: 'repo', branch: 'main', cwd: '/tmp',
  context: 12000, tokensIn: 100, tokensOut: 50, costSession: 0.01, spark: [0, 0, 0],
  tail: [], permissionMode: 'default', sessionId: 'uuid-1',
  model: 'sonnet-4.6', resolvedModel: 'claude-sonnet-4-6',
};
// cardWidth must clear 44 or the vitals row drops the hourglass entirely
// (Card.jsx gates it on innerW >= 40).
const W = 56;
const draw = (agent) => render(
  <Box width={W}><Card agent={{ ...base, ...agent }} cardWidth={W} theme={theme} threshold={100000} now={Date.now()} /></Box>,
).lastFrame();

function uptimeOf(frame) {
  const m = frame.replace(/\x1b\[[0-9;]*m/g, '').match(/⧗(\S+)/);
  return m ? m[1] : null;
}

const H = 60 * 60 * 1000;
const DAY = 24 * H;

test('an old conversation shows the time claude worked, not its age', () => {
  const now = Date.now();
  // The reported shape: 61 days old, 29.4 hours of work.
  const up = uptimeOf(draw({ sessionStartedAt: now - 61 * DAY, workedMs: 29.4 * H }));
  assert.equal(up, '1d05h');
});

test('the running turn counts while it runs', () => {
  const now = Date.now();
  const up = uptimeOf(draw({ status: 'working', workedMs: 10 * 60_000, turnStartTs: now - 5 * 60_000 }));
  assert.equal(up, '15m');
});

test('a measured zero reads 0s', () => {
  // The tailer read the whole transcript and found no finished turn.
  assert.equal(uptimeOf(draw({ workedMs: 0 })), '0s');
});

test('not read yet renders unknown, not a plausible zero', () => {
  // 0409 guarantee: a missing measurement never renders as a number.
  const f = draw({ workedMs: null, sessionStartedAt: Date.now() - DAY, spawnedAt: Date.now() - 3000 });
  assert.equal(uptimeOf(f), UNKNOWN);
  assert.doesNotMatch(f, /⧗0s/);
});

test('the longest reading does not widen the card past its budget', () => {
  const f = draw({ workedMs: 400 * DAY, turnCount: 999, messageCount: 999 });
  for (const line of f.split('\n')) {
    const plain = line.replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(plain.length <= W, `row overflows the card: ${JSON.stringify(plain)}`);
  }
});

// The card can only read what the snapshot carries. sessionFileTailer sets
// agent.sessionStartedAt; both agent classes must ship it through toJSON or
// the fix above is inert — and Agent must carry it too, because
// tests/ptyAgent.test.mjs pins PtyAgent.toJSON as a superset of Agent's.
test('both agent classes ship sessionStartedAt through toJSON', async () => {
  const { PtyAgent } = await import('../server/ptyAgent.mjs');
  const { Agent } = await import('../server/agent.mjs');
  const args = {
    slot: 1, id: 's1-age', cwd: '/tmp/fake-cwd', model: 'sonnet-4.6',
    sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    spawn: () => { throw new Error('not spawned in this test'); },
  };
  const p = new PtyAgent(args);
  const a = new Agent(args);
  // Unset until the tailer reads the transcript — null, never a stand-in now().
  assert.equal(p.toJSON().sessionStartedAt, null);
  assert.equal(a.toJSON().sessionStartedAt, null);
  // What sessionFileTailer.primeSessionStartedAt() does.
  const began = Date.now() - 3 * DAY;
  p.sessionStartedAt = began;
  assert.equal(p.toJSON().sessionStartedAt, began, 'the card reads this value');
  assert.notEqual(p.toJSON().spawnedAt, began, 'spawnedAt stays the object clock');
});
