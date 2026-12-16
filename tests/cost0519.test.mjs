// tests/cost0519.test.mjs — 0519: advisor calls count in a reply's cost, and a
// sub-agent reply written as several streaming lines is counted once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveCost, advisorCost } from '../server/jsonlConnector.mjs';
import { applySidechainUsage } from '../server/subagentUsageTailer.mjs';

const OPUS = 'claude-opus-5-5';   // $4 in, $20 out, $5 cache write, $0.40 cache read per M
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);

test('deriveCost adds advisor iterations, priced with their own model', () => {
  const usage = {
    input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    iterations: [
      { type: 'message', input_tokens: 0, output_tokens: 1000 },           // already in the top level
      { type: 'advisor_message', model: OPUS, input_tokens: 100_000, output_tokens: 5000 },
    ],
  };
  const main = 1000 * 20 / 1e6;                       // $0.02
  const adv = (100_000 * 4 + 5000 * 20) / 1e6;        // $0.50
  near(advisorCost(usage, OPUS), adv);
  near(deriveCost(usage, OPUS), main + adv);
});

test('deriveCost without iterations is unchanged', () => {
  near(deriveCost({ input_tokens: 1_000_000, output_tokens: 0 }, OPUS), 4);
  near(advisorCost({ input_tokens: 1_000_000 }, OPUS), 0);
});

test('a sub-agent reply streamed as three lines with one id is counted once', () => {
  const a = { costSession: 0, tokensIn: 0, tokensOut: 0, tokensCacheRead: 0 };
  const final = { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 };
  assert.equal(applySidechainUsage(a, { ...final, output_tokens: 100 }, OPUS, 'msg_1'), true); // partial
  assert.equal(applySidechainUsage(a, final, OPUS, 'msg_1'), true);                              // grew
  assert.equal(applySidechainUsage(a, final, OPUS, 'msg_1'), false);                             // copy
  near(a.costSession, deriveCost(final, OPUS));
  assert.equal(a.tokensOut, 500);
  assert.equal(a.tokensIn, 10);
  assert.equal(a.tokensCacheRead, 1000);
});

test('two different sub-agent replies both count', () => {
  const a = { costSession: 0, tokensIn: 0, tokensOut: 0, tokensCacheRead: 0 };
  const u = { input_tokens: 0, output_tokens: 1000 };
  applySidechainUsage(a, u, OPUS, 'msg_a');
  applySidechainUsage(a, u, OPUS, 'msg_b');
  near(a.costSession, 2 * deriveCost(u, OPUS));
});

test('a line with no message id is still added (old behaviour)', () => {
  const a = { costSession: 0, tokensIn: 0, tokensOut: 0, tokensCacheRead: 0 };
  const u = { input_tokens: 0, output_tokens: 1000 };
  applySidechainUsage(a, u, OPUS);
  applySidechainUsage(a, u, OPUS);
  near(a.costSession, 2 * deriveCost(u, OPUS));
});

test('a 1-hour cache write costs 2x input; a 5-minute one keeps the table rate', () => {
  const u = {
    input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0,
    cache_creation_input_tokens: 3_000_000,
    cache_creation: { ephemeral_1h_input_tokens: 1_000_000, ephemeral_5m_input_tokens: 2_000_000 },
  };
  near(deriveCost(u, OPUS), 1 * 4 * 2 + 2 * 5);   // $8 for 1h, $10 for 5m
  // No split: every write at the table rate, as before.
  near(deriveCost({ cache_creation_input_tokens: 1_000_000 }, OPUS), 5);
});
