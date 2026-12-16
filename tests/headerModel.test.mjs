// tests/headerModel.test.mjs — 0502: the one-line header.
//
// Pins: the row never exceeds its width (20–300 cells) for every provider
// set with every warning on; what drops first when it is narrow; Cursor gets
// its own cell only when signed in and is never added to Claude's numbers;
// outside text (the zone label) is cleaned.

import test from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { headerModel, weekCostParts } from '../tui/lib/headerModel.js';

const NOW = 1_800_000_000_000;
const usage = {
  fiveHour: { usedPct: 42, resetsAt: NOW + 3600_000 },
  sevenDay: { usedPct: 91, resetsAt: NOW + 86400_000 },
  updatedAt: NOW - 45 * 60_000,
};
const agents = [
  { id: 'a', slot: 1, status: 'working', provider: 'claude', costSession: 3 },
  { id: 'b', slot: 2, status: 'waiting', provider: 'claude', costSession: 1, lastApiErrorTs: NOW - 1000 },
  { id: 'c', slot: 3, status: 'paused', provider: 'claude' },
  { id: 'd', slot: 4, status: 'idle', provider: 'cursor', costSession: 0.25 },
  { id: 'e', slot: 5, status: 'error', provider: 'claude' },
  { id: 'f', slot: 6, status: 'empty' },
];
const PROVIDER_SETS = [
  null,
  [{ id: 'claude', ok: true }],
  [{ id: 'claude', ok: true }, { id: 'cursor', ok: true }],
  [{ id: 'claude', ok: true }, { id: 'cursor', ok: false }],
  [{ id: 'claude', ok: false }, { id: 'mystery', ok: true }, { id: 'cursor', ok: true }],
];
const text = (segs) => segs.map(s => s.parts.map(p => p.text).join('')).join('  ');
const all = (m) => `${text(m.left)}  ${text(m.right)}`;

test('the header never exceeds its width, for every provider set, with every warning on', () => {
  for (const providers of PROVIDER_SETS) {
    for (let w = 0; w <= 300; w += 1) {
      const m = headerModel({
        agents, orphanPorts: 3, usage, fmtReset: () => '1h', weekCost: 240, weekKind: 'est', weekBudget: 250,
        providers, zone: 'CST', nowStr: '15:43', now: NOW,
      }, w);
      const drawn = stringWidth(text(m.left)) + stringWidth(text(m.right))
        + (m.left.length && m.right.length ? 2 : 0);
      assert.ok(drawn <= w, `w=${w} drawn=${drawn}: ${all(m)}`);
      assert.equal(m.width, drawn);
      if (w >= 14) assert.equal(m.left[0]?.key, 'brand', `brand kept at ${w}`);
    }
  }
});

test('wide: everything shows, with the reset times and the zone', () => {
  const m = headerModel({
    agents, orphanPorts: 1, usage, fmtReset: () => '1h', weekCost: 96, weekBudget: 250,
    providers: PROVIDER_SETS[2], zone: 'CST', nowStr: '15:43', now: NOW,
  }, 300);
  const t = all(m);
  assert.match(t, /▶ bluearch-mc/);
  assert.match(t, /█ 5 live/);
  assert.match(t, /work 1  wait 1  paused 1  idle 1  err 1/);
  assert.match(t, /⚠ 1 orphan port · x/);
  assert.match(t, /⚠ 1 api retrying/);
  assert.match(t, /plan 5h 42% ↻1h · 7d 91% ↻1h · 45m old/);
  assert.match(t, /cost·week \$96\.00 Mac\/\$250/, 'no rate yet: this Mac\'s dollars, labelled');
  assert.match(t, /CST 15:43/);
  // Cursor's own cost only, never added to Claude's.
  assert.match(t, /cursor \$0\.25/);
});

test('narrow: short forms first, then the least important segments go', () => {
  const m = headerModel({
    agents, orphanPorts: 2, usage, fmtReset: () => '1h', weekCost: 96,
    providers: PROVIDER_SETS[2], zone: 'CST', nowStr: '15:43', now: NOW,
  }, 100);
  const t = all(m);
  assert.doesNotMatch(t, /cursor/, 'the cursor cell goes before the counts');
  assert.match(t, /15:43/, 'the clock stays');
  assert.match(t, /⚠ 2/, 'warnings stay');
  assert.match(t, /work 1/);
});

test('no Cursor cell while Cursor is signed out; no plan cell without usage', () => {
  const t = all(headerModel({ agents, providers: PROVIDER_SETS[3], nowStr: '15:43', now: NOW }, 300));
  assert.doesNotMatch(t, /cursor/);
  assert.doesNotMatch(t, /plan/);
  assert.match(t, /cost·week \$0\.00 Mac(?!\/)/, 'budget 0 hides the budget');
});

test('0520: the week total turns yellow from 80% of the budget, red at 100%', () => {
  const tone = (wk, budget = 250) => headerModel({ agents: [], weekCost: wk, weekBudget: budget, nowStr: '1' }, 300)
    .right.find(s => s.key === 'week').parts[1].tone;
  assert.equal(tone(100), 'fg');
  assert.equal(tone(201), 'yellow');
  assert.equal(tone(250), 'red');
  assert.equal(tone(9999, 0), 'fg', 'no budget: no colour');
});

test('0520: an estimate shows whole dollars with ≈ and no "Mac" label', () => {
  const t = all(headerModel({ agents: [], weekCost: 344.6, weekKind: 'est', weekBudget: 500, nowStr: '1' }, 300));
  assert.match(t, /cost·week ≈\$345\/\$500/);
  assert.doesNotMatch(t, /Mac/);
  const short = weekCostParts({ usd: 344.6, kind: 'est', budget: 500 }).short.map(p => p.text).join('');
  assert.equal(short, 'wk ≈$345');
});

test('outside text in the zone label is cleaned', () => {
  const t = all(headerModel({ agents: [], zone: 'X\x1b]52;c;ZXZpbA==\x07\x1b[2J', nowStr: '1' }, 300));
  assert.ok(!/[\x00-\x1f\x7f]/.test(t), JSON.stringify(t));
});
