// tests/planRate.test.mjs — 0520: the plan-week dollar estimate.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recordReading, bestRate, withBest, weekFigure, planWeekStart, localMidnight,
  emptyHistory, MIN_POINTS, KEEP_WINDOWS, WEEK_MS,
} from '../tui/lib/planRate.js';

const R = Date.UTC(2026, 11, 18, 16, 0);     // this window resets Fri 10:00 CT
const H = 3600_000;

test('recordReading keeps only rises, per window', () => {
  let h = emptyHistory();
  h = recordReading(h, { t: 1, pct: 26, resetsAt: R });
  const same = recordReading(h, { t: 2, pct: 26, resetsAt: R });
  assert.equal(same, h, 'an equal % is not a new reading');
  assert.equal(recordReading(h, { t: 3, pct: 20, resetsAt: R }), h, 'a lower % is a stale write');
  h = recordReading(h, { t: 4, pct: 27, resetsAt: R });
  assert.deepEqual(h.windows[String(R)].readings, [{ t: 1, pct: 26 }, { t: 4, pct: 27 }]);
  assert.equal(recordReading(h, { t: 5, pct: null, resetsAt: R }), h);
});

test('recordReading keeps the newest windows only', () => {
  let h = emptyHistory();
  for (let i = 0; i < KEEP_WINDOWS + 3; i++) h = recordReading(h, { t: i, pct: 1, resetsAt: R + i * WEEK_MS });
  const keys = Object.keys(h.windows).map(Number).sort((a, b) => a - b);
  assert.equal(keys.length, KEEP_WINDOWS);
  assert.equal(keys[keys.length - 1], R + (KEEP_WINDOWS + 2) * WEEK_MS);
});

test('bestRate: the highest $ per point over pairs at least MIN_POINTS apart', () => {
  const readings = [{ t: 0, pct: 0 }, { t: 10, pct: 2 }, { t: 20, pct: 10 }, { t: 30, pct: 30 }];
  // Local $ is $1 per time unit.
  const cost = (a, b) => b - a;
  const b = bestRate(readings, cost);
  // rate = $ ÷ (points + 1). Pairs ≥4 pts: (0,10) 20/11, (0,30) 30/31,
  // (2,10) 10/9, (2,30) 20/29, (10,30) 10/21.
  assert.equal(b.rate, 20 / 11);
  assert.equal(b.points, 10);
  assert.equal(bestRate([{ t: 0, pct: 0 }, { t: 10, pct: MIN_POINTS - 1 }], cost), null, 'too few points');
  assert.equal(bestRate([{ t: 0, pct: 0 }, { t: 10, pct: 9 }], () => 0), null, 'no local $: no rate');
});

test('weekFigure: no rate yet shows this Mac\'s dollars', () => {
  const usage = { sevenDay: { usedPct: 69, resetsAt: R } };
  assert.deepEqual(weekFigure({ usage, localUsd: 258, hist: emptyHistory(), best: null }),
    { kind: 'mac', usd: 258, localUsd: 258 });
  assert.deepEqual(weekFigure({ usage: null, localUsd: 12, hist: null }), { kind: 'mac', usd: 12, localUsd: 12 });
});

test('weekFigure: % × best rate, never below this Mac', () => {
  const usage = { sevenDay: { usedPct: 69, resetsAt: R } };
  const f = weekFigure({ usage, localUsd: 258, hist: emptyHistory(), best: { rate: 5 } });
  assert.equal(f.kind, 'est');
  assert.equal(f.usd, 345);
  const low = weekFigure({ usage, localUsd: 400, hist: emptyHistory(), best: { rate: 5 } });
  assert.equal(low.usd, 400);
});

test('weekFigure: an earlier week\'s best rate counts; a much older one does not', () => {
  const usage = { sevenDay: { usedPct: 10, resetsAt: R } };
  const hist = { windows: {
    [String(R - WEEK_MS)]: { readings: [], best: { rate: 6 } },
    [String(R - 5 * WEEK_MS)]: { readings: [], best: { rate: 50 } },
  } };
  const f = weekFigure({ usage, localUsd: 1, hist, best: { rate: 4 } });
  assert.equal(f.rate, 6);
  assert.equal(f.usd, 60);
});

test('withBest stores a window\'s rate and returns the same object when unchanged', () => {
  let h = recordReading(emptyHistory(), { t: 1, pct: 1, resetsAt: R });
  const b = { rate: 3, usd: 12, points: 4, t0: 1, t1: 2 };
  const h2 = withBest(h, R, b);
  assert.deepEqual(h2.windows[String(R)].best, b);
  assert.equal(withBest(h2, R, { ...b }), h2);
});

test('planWeekStart: the plan week, else Monday', () => {
  const now = R - 2 * 24 * H;
  assert.equal(planWeekStart({ sevenDay: { resetsAt: R } }, now), R - WEEK_MS);
  // No reading, or a reset in the past: local Monday 00:00.
  const mon = planWeekStart(null, new Date(2026, 11, 16, 10, 30).getTime());
  assert.equal(mon, new Date(2026, 11, 14).getTime());
  assert.equal(planWeekStart({ sevenDay: { resetsAt: 1 } }, new Date(2026, 11, 14, 0, 1).getTime()), new Date(2026, 11, 14).getTime());
  assert.equal(localMidnight(new Date(2026, 11, 16, 10, 30).getTime()), new Date(2026, 11, 16).getTime());
});

test('planWeekStart: right after a reset (no live reading) the week starts at the reset', () => {
  const hist = recordReading(emptyHistory(), { t: R - 3 * H, pct: 90, resetsAt: R });
  const afterReset = R + 2 * H;
  // mergeUsage drops the expired window: usedPct null, resetsAt 0.
  const gone = { sevenDay: { usedPct: null, resetsAt: 0 } };
  assert.equal(planWeekStart(gone, afterReset, hist), R);
  // A window that ended over a week ago does not count.
  assert.notEqual(planWeekStart(gone, R + WEEK_MS + H, hist), R);
  // A live reading still wins.
  assert.equal(planWeekStart({ sevenDay: { resetsAt: R + WEEK_MS } }, afterReset, hist), R);
});
