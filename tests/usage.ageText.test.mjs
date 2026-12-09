// tests/usage.ageText.test.mjs — 0499: plan usage numbers say when they are old.
// The file only changes when a status line runs, so quiet hours leave old
// numbers that look live. Fresh (< 10 min) or unknown → no marker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { usageAgeText, USAGE_STALE_MS } from '../tui/lib/usage.js';

const NOW = 1_800_000_000_000;

test('no marker when fresh or when the time is unknown', () => {
  assert.equal(usageAgeText(NOW - (USAGE_STALE_MS - 1), NOW), null);
  assert.equal(usageAgeText(0, NOW), null);
  assert.equal(usageAgeText(undefined, NOW), null);
  assert.equal(usageAgeText(NaN, NOW), null);
});

test('minutes, hours, then days', () => {
  assert.equal(usageAgeText(NOW - 10 * 60_000, NOW), '10m old');
  assert.equal(usageAgeText(NOW - 59 * 60_000, NOW), '59m old');
  assert.equal(usageAgeText(NOW - 3 * 3_600_000, NOW), '3h old');
  assert.equal(usageAgeText(NOW - 50 * 3_600_000, NOW), '2d old');
});
