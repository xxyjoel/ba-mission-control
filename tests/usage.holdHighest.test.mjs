// tests/usage.holdHighest.test.mjs — 0513: an idle claude's stale write
// cannot pull the plan % down.
//
// abtop's status-line script runs in every claude and stamps its write with
// the current time. A claude idle since last night writes last night's 80%
// over today's 93%. Within one window (same resets_at) the used % only goes
// up, so mergeUsage keeps the highest reading.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MC_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'mc-usage-held-'));
const { mergeUsage, loadHeldUsage, saveHeldUsage, WINDOW_TOLERANCE_MS } = await import('../tui/lib/usage.js');

const NOW = Date.parse('2026-12-10T12:00:00-06:00');
const WEEK_RESET = Date.parse('2026-12-11T10:00:00-06:00');
const FIVE_RESET = NOW + 2 * 3_600_000;
const read = (seven, at, { reset = WEEK_RESET, five = null, fiveReset = FIVE_RESET } = {}) => ({
  updatedAt: at,
  fiveHour: { usedPct: five, resetsAt: five == null ? 0 : fiveReset },
  sevenDay: { usedPct: seven, resetsAt: seven == null ? 0 : reset },
  source: 'claude',
});

test('the 2026-12-10 flip: 94 → stale 80 → 93 keeps 94 the whole time', () => {
  let u = mergeUsage(null, read(94, NOW - 60_000), NOW);
  assert.equal(u.sevenDay.usedPct, 94);
  const before = u;
  u = mergeUsage(u, read(80, NOW), NOW);            // idle claude, fresh stamp
  assert.equal(u, before, 'a lower write in the same window is ignored (same object: no re-render)');
  assert.equal(u.updatedAt, NOW - 60_000, 'the stale write does not make the old number look fresh');
  u = mergeUsage(u, read(93, NOW + 5_000), NOW + 5_000);
  assert.equal(u.sevenDay.usedPct, 94);
});

test('same window, equal or higher: taken, with its time', () => {
  let u = mergeUsage(null, read(90, NOW - 10_000), NOW);
  u = mergeUsage(u, read(90, NOW), NOW);
  assert.equal(u.updatedAt, NOW, 'equal is taken');
  u = mergeUsage(u, read(95, NOW + 1), NOW + 1);
  assert.equal(u.sevenDay.usedPct, 95);
  // A few seconds apart still counts as the same window.
  u = mergeUsage(u, read(70, NOW + 2, { reset: WEEK_RESET + WINDOW_TOLERANCE_MS / 2 }), NOW + 2);
  assert.equal(u.sevenDay.usedPct, 95);
});

test('a later window starts over; an earlier window is ignored', () => {
  let u = mergeUsage(null, read(94, NOW), NOW);
  const next = WEEK_RESET + 7 * 86_400_000;
  u = mergeUsage(u, read(3, NOW + 1, { reset: next }), NOW + 1);
  assert.equal(u.sevenDay.usedPct, 3, 'the new week');
  assert.equal(u.sevenDay.resetsAt, next);
  u = mergeUsage(u, read(94, NOW + 2), NOW + 2);
  assert.equal(u.sevenDay.usedPct, 3, 'a claude still on the old week cannot bring 94 back');
});

test('after the held reset passes, the held % is dropped, and a stale old-week write is ignored', () => {
  let u = mergeUsage(null, read(94, NOW), NOW);
  const after = WEEK_RESET + 1000;
  u = mergeUsage(u, null, after);
  assert.equal(u, null, 'no window left: unknown, not 94%');
  u = mergeUsage(null, read(94, after), after);
  assert.equal(u.sevenDay.usedPct, null, 'a write whose reset time has passed is ignored');
});

test('a read without a window never blanks a held one; windows merge apart', () => {
  let u = mergeUsage(null, read(94, NOW, { five: 40 }), NOW);
  u = mergeUsage(u, read(94, NOW + 1, { five: null }), NOW + 1);
  assert.equal(u.fiveHour.usedPct, 40, '5h kept');
  u = mergeUsage(u, read(80, NOW + 2, { five: 55 }), NOW + 2);
  assert.equal(u.fiveHour.usedPct, 55, '5h rose: taken');
  assert.equal(u.sevenDay.usedPct, 94, '7d stale: held');
  assert.equal(u.updatedAt, NOW + 2, 'something was taken, so the time moves');
});

test('nothing at all → null; the held reading survives a restart', () => {
  assert.equal(mergeUsage(null, null, NOW), null);
  const u = mergeUsage(null, read(94, NOW), NOW);
  saveHeldUsage(u);
  const back = loadHeldUsage();
  assert.deepEqual(back, u);
  // First read after a restart is the stale 80: the saved 94 wins.
  assert.equal(mergeUsage(back, read(80, NOW + 60_000), NOW + 60_000).sevenDay.usedPct, 94);
});
