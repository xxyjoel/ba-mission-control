// tests/jsonlConnector.test.mjs — coverage for server/jsonlConnector.mjs
// (the pure event parser + cost deriver that will replace
// stream-json's #handle() in the single-pipeline rewrite).
//
// Test strategy: build a minimal "agent-like" plain object, feed
// real-shape JSONL events through parseEvent, assert mutations.
// Cost tests use known token counts against the published pricing
// table in tui/lib/models.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEvent, deriveCost } from '../server/jsonlConnector.mjs';
import { MODELS, modelByCli, newestModelId } from '../tui/lib/models.js';
import { TAIL_MAX, TAIL_TEXT_MAX, TAIL_CHARS_MAX, FLEET_LOG_LINES_MAX } from '../tui/lib/settings.js';

// Expected cost derived from the CATALOG (single source of truth) — mirrors
// deriveCost's arithmetic but reads the rates from tui/lib/models.js, so a
// pricing change flows through both and these assertions self-heal. This tests
// the summation/cache logic, not a frozen dollar literal.
function expectedCost(u = {}, id) {
  const m = MODELS[id] || modelByCli(id);
  if (!m) return 0;
  return (
    (u.input_tokens || 0) * m.costPerMTokIn +
    (u.cache_creation_input_tokens || 0) * m.costPerMTokCacheCreation +
    (u.cache_read_input_tokens || 0) * m.costPerMTokCacheRead +
    (u.output_tokens || 0) * m.costPerMTokOut
  ) / 1e6;
}

function makeAgent(overrides = {}) {
  return {
    status: 'idle',
    activity: '',
    tail: [],
    todos: [],
    tokensIn: 0,
    tokensOut: 0,
    context: 0,
    costSession: 0,
    resolvedModel: null,
    permissionMode: 'acceptEdits',
    lastEventTs: 0,
    ...overrides,
  };
}

// ─── parseEvent: user events ──────────────────────────────────────

test('parseEvent: plain user prompt → tail (user) + activity + working', () => {
  const a = makeAgent();
  const changed = parseEvent({
    type: 'user',
    message: { role: 'user', content: 'hello claude' },
    sessionId: 's1',
  }, a);
  assert.equal(changed, true);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'user');
  assert.equal(a.tail[0].text, 'hello claude');
  assert.equal(a.activity, 'hello claude');
  assert.equal(a.status, 'working');
});

test('parseEvent: user with tool_result array → sys tail entry', () => {
  const a = makeAgent();
  const changed = parseEvent({
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu_1', content: 'file contents here', is_error: false },
      ],
    },
  }, a);
  assert.equal(changed, true);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'sys');
  assert.match(a.tail[0].text, /tool_result/);
  assert.match(a.tail[0].text, /file contents here/);
});

test('parseEvent: tool_result clears stale waiting → working + drops awaitingPrompt', () => {
  // Regression: after AskUserQuestion the card is 'waiting' + has awaitingPrompt.
  // The user's answer arrives as a user/tool_result — it must flip off 'waiting'
  // immediately, not linger until claude's next assistant record (the ~14s
  // "INPUT shows after I already answered" lag).
  const a = makeAgent({
    status: 'waiting',
    awaitingPrompt: { kind: 'single-select', tool: 'AskUserQuestion' },
  });
  const changed = parseEvent({
    type: 'user',
    message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'tu_q', content: 'Option A', is_error: false },
    ] },
  }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'working');
  assert.equal(a.awaitingPrompt, null);
});

test('parseEvent: user with tool_result is_error=true → marked as error', () => {
  const a = makeAgent();
  parseEvent({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', content: 'EACCES', is_error: true }],
    },
  }, a);
  assert.match(a.tail[0].text, /\(error\)/);
});

test('parseEvent: empty user content → no change', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'user', message: { content: '' } }, a);
  assert.equal(changed, false);
  assert.equal(a.tail.length, 0);
});

// ─── parseEvent: assistant events ─────────────────────────────────

test('parseEvent: assistant text → tail (asst) + activity + working', () => {
  const a = makeAgent();
  const changed = parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-7',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 6, output_tokens: 6 },
    },
  }, a);
  assert.equal(changed, true);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'asst');
  assert.equal(a.tail[0].text, 'pong');
  assert.equal(a.activity, 'pong');
  assert.equal(a.resolvedModel, 'claude-opus-4-7');
  assert.equal(a.status, 'idle', 'stop_reason=end_turn → idle');
});

test('parseEvent: assistant tool_use → tail (tool) + working', () => {
  const a = makeAgent();
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-7',
      content: [
        { type: 'tool_use', name: 'Bash', input: { command: 'ls -la' } },
      ],
      stop_reason: 'tool_use',
    },
  }, a);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'tool');
  assert.equal(a.tail[0].tool, 'Bash');
  assert.equal(a.tail[0].text, 'ls -la');
  assert.match(a.activity, /Bash.*ls -la/);
  assert.equal(a.status, 'working', 'stop_reason=tool_use → still working');
});

test('parseEvent: AskUserQuestion tool_use → waiting + awaitingPrompt chips', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-8',
      content: [
        { type: 'tool_use', name: 'AskUserQuestion', input: { questions: [
          { question: 'Which next?', header: 'Next', multiSelect: false, options: [
            { label: 'Phase E', description: '…' },
            { label: 'Fix #14', description: '…' },
          ] },
        ] } },
      ],
      stop_reason: 'tool_use',
    },
  }, a);
  // A human-blocking tool means claude is awaiting input, NOT computing.
  assert.equal(a.status, 'waiting', 'AskUserQuestion blocks on the user → waiting');
  assert.equal(a.awaitingPrompt.kind, 'single-select');
  assert.deepEqual(a.awaitingPrompt.options.map(o => o.text), ['Phase E', 'Fix #14']);
});

test('parseEvent: ExitPlanMode tool_use → waiting (approval gate)', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-8',
      content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: 'do X' } }],
      stop_reason: 'tool_use',
    },
  }, a);
  assert.equal(a.status, 'waiting', 'plan approval blocks on the user → waiting');
  assert.equal(a.awaitingPrompt.kind, 'approval');
});

test('parseEvent: assistant TodoWrite → agent.todos snapshot', () => {
  const a = makeAgent();
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-7',
      content: [
        { type: 'tool_use', name: 'TodoWrite', input: { todos: [
          { content: 'do A', status: 'completed', activeForm: 'doing A' },
          { content: 'do B', status: 'in_progress' },
          { content: 'do C', status: 'pending' },
        ] } },
      ],
    },
  }, a);
  assert.equal(a.todos.length, 3);
  assert.deepEqual(a.todos.map(t => t.status), ['completed', 'in_progress', 'pending']);
});

test('parseEvent: assistant thinking → tail (think)', () => {
  const a = makeAgent();
  parseEvent({
    type: 'assistant',
    message: {
      content: [{ type: 'thinking', thinking: 'let me think about this' }],
    },
  }, a);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'think');
});

test('parseEvent: assistant usage → tokens + cost accumulate', () => {
  const a = makeAgent();
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-7',
      content: [{ type: 'text', text: 'reply' }],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 100,
        cache_creation_input_tokens: 200,
        cache_read_input_tokens: 1000,
        output_tokens: 50,
      },
    },
  }, a);
  // tokensIn is FRESH input only (input + cache_creation); cache reads are
  // broken out into tokensCacheRead so the headline isn't inflated by the
  // context re-read each turn. context (the live window) still counts all three.
  assert.equal(a.tokensIn, 100 + 200);
  assert.equal(a.tokensCacheRead, 1000);
  assert.equal(a.tokensOut, 50);
  assert.equal(a.context, 1300);
  assert.ok(a.costSession > 0, 'cost should be positive');
});

test('parseEvent: sidechain assistant → does NOT overwrite ctx, still counts tokens', () => {
  // A sub-agent (Task) turn carries isSidechain:true and its own, smaller usage.
  // It must not clobber the main-thread context gauge, but its tokens are real
  // spend and still accumulate.
  const a = makeAgent({ context: 150000, tokensIn: 150000, tokensCacheRead: 0 });
  parseEvent({
    type: 'assistant',
    isSidechain: true,
    message: {
      model: 'claude-opus-4-7',
      content: [{ type: 'text', text: 'sub-agent reply' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, cache_creation_input_tokens: 300, cache_read_input_tokens: 13000, output_tokens: 20 },
    },
  }, a);
  assert.equal(a.context, 150000, 'sidechain must not move the main-thread ctx gauge');
  assert.equal(a.tokensIn, 150000 + 1 + 300, 'sidechain fresh input still counts as spend');
  assert.equal(a.tokensCacheRead, 13000, 'sidechain cache reads counted separately');
  assert.equal(a.tokensOut, 20);
});

test('parseEvent: duplicate message.id → usage counted ONCE (streaming-snapshot dedup)', () => {
  // Claude Code persists several JSONL lines per assistant message (streaming
  // snapshots share message.id). Summing every record over-counted tokens/cost
  // ~3.5x on real sessions. Same id + same usage must land exactly once.
  const a = makeAgent();
  const rec = () => ({
    type: 'assistant',
    message: {
      id: 'msg_dup1', model: 'claude-opus-4-7',
      content: [{ type: 'text', text: 'reply' }], stop_reason: 'end_turn',
      usage: { input_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 1000, output_tokens: 50 },
    },
  });
  parseEvent(rec(), a);
  parseEvent(rec(), a);  // duplicate snapshot
  parseEvent(rec(), a);  // triplicate
  assert.equal(a.tokensIn, 300, 'in↓ counted once, not 3x');
  assert.equal(a.tokensCacheRead, 1000, 'cache read counted once');
  assert.equal(a.tokensOut, 50, 'out↑ counted once');
  const oneCost = a.costSession;
  assert.ok(oneCost > 0);
  // A DIFFERENT message id accumulates normally on top.
  const a2 = makeAgent();
  parseEvent(rec(), a2);
  assert.equal(a2.costSession, oneCost, 'cost is counted once per unique message.id');
});

test('parseEvent: same message.id with growing usage → FINAL wins (partial→final)', () => {
  // If snapshots grow (partial then final), the delta model lands the final total.
  const a = makeAgent();
  const at = (out) => ({
    type: 'assistant',
    message: {
      id: 'msg_grow', model: 'claude-opus-4-7',
      content: [{ type: 'text', text: 'reply' }], stop_reason: 'end_turn',
      usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out },
    },
  });
  parseEvent(at(10), a);   // partial
  parseEvent(at(50), a);   // final
  assert.equal(a.tokensOut, 50, 'final output wins, not 10 and not 60');
  assert.equal(a.tokensIn, 100, 'input counted once');
});

test('parseEvent: assistant without usage → no token change', () => {
  const a = makeAgent({ tokensIn: 5 });
  parseEvent({
    type: 'assistant',
    message: { model: 'claude-opus-4-7', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' },
  }, a);
  assert.equal(a.tokensIn, 5, 'tokens unchanged when usage absent');
});

// ─── parseEvent: system events ────────────────────────────────────

test('parseEvent: system turn_duration → status idle', () => {
  const a = makeAgent({ status: 'working' });
  const changed = parseEvent({ type: 'system', subtype: 'turn_duration' }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'idle');
});

test('parseEvent: system api_error mid-retry → calm sys line + stays working', () => {
  // Transient ECONNRESET-style error claude is still retrying (attempt < max):
  // the card must NOT go red AND the log line must NOT be a red 'err' line —
  // claude is alive and working. Regression guard for the "flood of red api
  // error lines during healthy retries" report.
  const a = makeAgent();
  const changed = parseEvent({
    type: 'system',
    subtype: 'api_error',
    error: { type: null, cause: { code: 'ECONNRESET' } },
    retryAttempt: 1,
    maxRetries: 10,
  }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'working');
  assert.equal(a.tail[0].kind, 'sys', 'transient retry must be a calm sys line, not red err');
  assert.match(a.tail[0].text, /ECONNRESET/);
  assert.match(a.tail[0].text, /1\/10/);
  assert.doesNotMatch(a.tail[0].text, /^api error/, 'transient line reads as retry, not error');
  assert.match(a.activity, /retrying api/);
});

test('parseEvent: api_error increments apiErrorCount + stamps lastApiErrorTs', () => {
  // Fuels the fleet header's "N retrying (api)" heartbeat.
  const a = makeAgent();
  const t0 = Date.now();
  parseEvent({ type: 'system', subtype: 'api_error',
    error: { cause: { code: 'ECONNRESET' } }, retryAttempt: 1, maxRetries: 10 }, a);
  parseEvent({ type: 'system', subtype: 'api_error',
    error: { cause: { code: 'ECONNRESET' } }, retryAttempt: 2, maxRetries: 10 }, a);
  assert.equal(a.apiErrorCount, 2);
  assert.ok(a.lastApiErrorTs >= t0, 'lastApiErrorTs stamped');
});

test('parseEvent: system api_error retries exhausted → status error', () => {
  // attempt >= max means claude gave up — this one IS a terminal error.
  const a = makeAgent();
  const changed = parseEvent({
    type: 'system',
    subtype: 'api_error',
    error: { type: 'rate_limit' },
    retryAttempt: 5,
    maxRetries: 5,
  }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'error');
  assert.equal(a.tail[0].kind, 'err');
  assert.match(a.tail[0].text, /rate_limit/);
  assert.match(a.tail[0].text, /exhausted \(5\/5\)/);
});

test('parseEvent: system local_command → sys tail entry', () => {
  const a = makeAgent();
  parseEvent({ type: 'system', subtype: 'local_command', content: 'npm test' }, a);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'sys');
  assert.match(a.tail[0].text, /! npm test/);
});

test('parseEvent: system compact_boundary → resets ctx gauge to 0', () => {
  const a = makeAgent({ context: 150000 });
  const changed = parseEvent({ type: 'system', subtype: 'compact_boundary',
    content: 'Conversation compacted', compactMetadata: { preTokens: 136176 } }, a);
  assert.equal(changed, true);
  assert.equal(a.context, 0, 'ctx reset immediately on /compact');
  assert.match(a.tail[0].text, /compacted/);
});

test('parseEvent: user /clear → resets ctx gauge AND consumption summaries to 0', () => {
  // Real claude shape: /clear arrives as a `type:"user"` message whose content
  // is wrapped in <command-name>/clear</command-name> — NOT a local_command
  // system event (that one's content is only the command's stdout).
  const a = makeAgent({ context: 150000, tokensIn: 200000, tokensCacheRead: 900000, tokensOut: 50000, costSession: 1.23 });
  const changed = parseEvent({ type: 'user', message: { role: 'user',
    content: '<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>' } }, a);
  assert.equal(changed, true);
  assert.equal(a.context, 0, 'ctx reset immediately on /clear');
  assert.equal(a.tokensIn, 0, 'tokensIn reset on /clear');
  assert.equal(a.tokensCacheRead, 0, 'tokensCacheRead reset on /clear');
  assert.equal(a.tokensOut, 0, 'tokensOut reset on /clear');
  assert.equal(a.costSession, 0, 'costSession reset on /clear');
  assert.match(a.tail[0].text, /cleared/);
});

test('parseEvent: local_command non-clear leaves ctx untouched', () => {
  const a = makeAgent({ context: 150000 });
  parseEvent({ type: 'system', subtype: 'local_command', content: 'npm test' }, a);
  assert.equal(a.context, 150000, 'only /clear resets ctx');
});

test('parseEvent: system stop_hook_summary → ignored', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'system', subtype: 'stop_hook_summary', hookCount: 2 }, a);
  assert.equal(changed, false);
  assert.equal(a.tail.length, 0);
});

// ─── parseEvent: permission-mode ──────────────────────────────────

test('parseEvent: permission-mode → updates agent.permissionMode', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'permission-mode', permissionMode: 'plan' }, a);
  assert.equal(changed, true);
  assert.equal(a.permissionMode, 'plan');
  assert.equal(a.tail[0].kind, 'sys');
  assert.match(a.tail[0].text, /plan/);
});

test('parseEvent: permission-mode same as current → no change', () => {
  const a = makeAgent({ permissionMode: 'acceptEdits' });
  const changed = parseEvent({ type: 'permission-mode', permissionMode: 'acceptEdits' }, a);
  assert.equal(changed, false);
});

// ─── parseEvent: noise events ─────────────────────────────────────

test('parseEvent: ai-title → ignored (no-op)', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'ai-title', aiTitle: 'My Session' }, a);
  assert.equal(changed, false);
});

test('parseEvent: attachment → ignored', () => {
  const a = makeAgent();
  // 0498: tool and skill listings are read now (tests/transcriptFacts.test.mjs);
  // every other attachment is still noise.
  const changed = parseEvent({ type: 'attachment', attachment: { type: 'hook_success' } }, a);
  assert.equal(changed, false);
});

test('parseEvent: file-history-snapshot → ignored', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'file-history-snapshot' }, a);
  assert.equal(changed, false);
});

test('parseEvent: unknown event type → false, no mutation', () => {
  const a = makeAgent();
  const beforeTail = a.tail.length;
  const changed = parseEvent({ type: 'something-new' }, a);
  assert.equal(changed, false);
  assert.equal(a.tail.length, beforeTail);
});

test('parseEvent: malformed event (no type) → false', () => {
  const a = makeAgent();
  assert.equal(parseEvent({}, a), false);
  assert.equal(parseEvent(null, a), false);
  assert.equal(parseEvent({ type: null }, a), false);
});

// ─── parseEvent: side-effects ─────────────────────────────────────

test('parseEvent: material events bump lastEventTs; noise does NOT (0394)', () => {
  // 0394 contract flip: noise (ai-title, queue-operation, …) must leave BOTH
  // clocks untouched — a metadata write hours after a turn ended made the
  // connector look fresher than the Stop hook and pinned an idle card to
  // WORKING (gtm-gov-miner, 2026-08-29).
  const a = makeAgent({ lastEventTs: 0, lastConnectorTs: 0 });
  parseEvent({ type: 'ai-title' }, a);
  assert.equal(a.lastEventTs, 0, 'noise must not bump lastEventTs');
  assert.equal(a.lastConnectorTs, 0, 'noise must not bump lastConnectorTs');
  parseEvent({ type: 'user', message: { content: 'hi' } }, a);
  assert.ok(a.lastEventTs > 0, 'material event bumps lastEventTs');
  assert.ok(a.lastConnectorTs > 0, 'material event bumps lastConnectorTs');
});

// The ring used to be a hardcoded 40 with only 16 entries ever SHIPPED to the
// fleet log, which made a `fleetLogLines: 32` narrative setting unreachable by
// construction (measured live: 19 rows from 6 sessions). Both numbers are now
// derived from the schema's own ceiling, so this pins the DERIVED contract —
// hardcoding 40 again is the defect returning.
test('parseEvent: the tail ring is bounded by the derived TAIL_MAX', () => {
  const a = makeAgent();
  const over = 10;
  for (let i = 0; i < TAIL_MAX + over; i++) {
    parseEvent({ type: 'user', message: { content: `msg ${i}` } }, a);
  }
  assert.equal(a.tail.length, TAIL_MAX, 'oldest entries dropped at the count cap');
  assert.equal(a.tail[0].text, `msg ${over}`, 'eviction is oldest-first');
  assert.ok(TAIL_MAX >= FLEET_LOG_LINES_MAX,
    'the ring must be able to back the largest fleet-log setting');
});

test('parseEvent: the tail ring is also bounded by characters', () => {
  // A single unbounded stderr string used to be able to sit in the ring at any
  // size — appendTail pushed raw. Long entries must evict on the char budget
  // well before the count cap is reached.
  const a = makeAgent();
  const big = 'x'.repeat(TAIL_TEXT_MAX);
  for (let i = 0; i < 200; i++) {
    parseEvent({ type: 'user', message: { content: big } }, a);
  }
  const chars = a.tail.reduce((n, l) => n + (l.text || '').length + (l.preview || '').length, 0);
  assert.ok(a.tail.length < TAIL_MAX, `char cap evicted first (${a.tail.length} entries)`);
  assert.ok(chars <= TAIL_CHARS_MAX, `ring holds ${chars} chars, cap ${TAIL_CHARS_MAX}`);
});

// ─── deriveCost ────────────────────────────────────────────────────

test('deriveCost: pong-like turn (probe values, Opus 4.7)', () => {
  // Real values from scripts/probe-pty.mjs probe run.
  const u = { input_tokens: 6, cache_creation_input_tokens: 19400, cache_read_input_tokens: 15968, output_tokens: 6 };
  const cost = deriveCost(u, 'claude-opus-4-7');
  assert.ok(Math.abs(cost - expectedCost(u, 'claude-opus-4-7')) < 1e-9, `got ${cost}`);
  assert.ok(cost > 0, 'cache_creation + cache_read + fresh + output all folded in');
});

test('deriveCost: cache-heavy Sonnet turn', () => {
  const u = { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 10000, output_tokens: 500 };
  const cost = deriveCost(u, 'sonnet-4.6');
  assert.ok(Math.abs(cost - expectedCost(u, 'sonnet-4.6')) < 1e-9, `got ${cost}`);
});

test('deriveCost: output-heavy Haiku turn', () => {
  const u = { input_tokens: 100, output_tokens: 5000 };
  const cost = deriveCost(u, 'haiku-4.5');
  assert.ok(Math.abs(cost - expectedCost(u, 'haiku-4.5')) < 1e-9, `got ${cost}`);
});

test('deriveCost: friendly id also works', () => {
  const u = { input_tokens: 1000, output_tokens: 500 };
  const cost = deriveCost(u, 'opus-4.7');
  assert.ok(Math.abs(cost - expectedCost(u, 'opus-4.7')) < 1e-9, `got ${cost}`);
});

// 0408-M2: this test USED to pin `unknown model → 0`, and that pin was the
// defect — $0 silently disabled costSession, costCapUSD and dailyBudgetUSD for
// exactly the newest (most expensive) models. Unknown models now price at the
// newest same-family rate (estimatedPricingFor), flagged estimated; a model
// with no recognizable family inherits the newest opus.
test('deriveCost: unknown model of a KNOWN family prices at the newest family rate', () => {
  const u = { input_tokens: 100, output_tokens: 50 };
  const cost = deriveCost(u, 'claude-fable-9-9');
  assert.ok(cost > 0, '0408-M2: never $0 for an unknown model');
  const newestFable = expectedCost(u, newestModelId('fable'));
  assert.ok(Math.abs(cost - newestFable) < 1e-9,
    `inherits the newest fable rate; got ${cost}, expected ${newestFable}`);
});

test('deriveCost: unknown model with no recognizable family inherits newest opus (never 0)', () => {
  const u = { input_tokens: 100 };
  const cost = deriveCost(u, 'made-up-model');
  assert.ok(cost > 0, '0408-M2: never $0');
  // Falls through to newestModelId('opus') — currently opus-5.5 ($4/MTok in).
  assert.ok(Math.abs(cost - expectedCost(u, newestModelId('opus'))) < 1e-9, `got ${cost}`);
});

test('deriveCost: missing usage → 0', () => {
  assert.equal(deriveCost(null, 'opus-4.7'), 0);
  assert.equal(deriveCost(undefined, 'opus-4.7'), 0);
});

test('deriveCost: zero-token call → 0', () => {
  assert.equal(deriveCost({}, 'opus-4.7'), 0);
});

// ─── per-session metrics (#12) ──────────────────────────────────────

test('parseEvent: plain user prompt increments messageCount', () => {
  const a = makeAgent();
  parseEvent({ type: 'user', message: { role: 'user', content: 'hi' } }, a);
  assert.equal(a.messageCount, 1);
  parseEvent({ type: 'user', message: { role: 'user', content: 'again' } }, a);
  assert.equal(a.messageCount, 2);
});

test('parseEvent: tool_result user events do NOT increment messageCount', () => {
  const a = makeAgent();
  parseEvent({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
  }, a);
  assert.equal(a.messageCount || 0, 0);
});

test('parseEvent: system turn_duration increments turnCount + flips status idle', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({ type: 'system', subtype: 'turn_duration', duration_ms: 1234 }, a);
  assert.equal(a.turnCount, 1);
  assert.equal(a.status, 'idle');
});

test('parseEvent: multiple turn_duration events accumulate turnCount', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({ type: 'system', subtype: 'turn_duration', duration_ms: 100 }, a);
  parseEvent({ type: 'system', subtype: 'turn_duration', duration_ms: 200 }, a);
  parseEvent({ type: 'system', subtype: 'turn_duration', duration_ms: 300 }, a);
  assert.equal(a.turnCount, 3);
});

// ── waiting / needs-input detection on the PTY path ─────────────────
// Previously this pipeline only produced working/idle/error and the
// 'waiting' state never appeared on a card. end_turn now splits into
// idle (answered) vs waiting (asked the user something).

test('parseEvent: end_turn with a question → status waiting + awaitingPrompt', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'I can take either path. Should I proceed?' }],
      stop_reason: 'end_turn',
    },
  }, a);
  assert.equal(a.status, 'waiting');
  assert.ok(a.awaitingPrompt, 'awaitingPrompt populated so Zoom can render chips');
});

test('parseEvent: end_turn with an option list → status waiting (single-select)', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Which approach do you prefer?\n1. Rebase\n2. Merge' }],
      stop_reason: 'end_turn',
    },
  }, a);
  assert.equal(a.status, 'waiting');
  assert.equal(a.awaitingPrompt.kind, 'single-select');
});

test('parseEvent: end_turn with a plain answer → status idle, no awaitingPrompt', () => {
  const a = makeAgent({ status: 'working' });
  parseEvent({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Done. The file has been updated.' }],
      stop_reason: 'end_turn',
    },
  }, a);
  assert.equal(a.status, 'idle');
  assert.equal(a.awaitingPrompt, null);
});

test('parseEvent: assistant tool_use (no end_turn) stays working, not waiting', () => {
  const a = makeAgent({ status: 'idle' });
  parseEvent({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] },
  }, a);
  assert.equal(a.status, 'working');
});

// ── tok/min sparkline on the PTY path (#26) ─────────────────────────
// The PTY pipeline used to never touch spark, pinning the fleet t/min
// readout at a constant ~8000/agent. Assistant usage now feeds updateSpark.

test('parseEvent: assistant usage updates the spark + lastTokRate', () => {
  const a = makeAgent({ lastTokSampleTs: 0 });
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-8',
      content: [{ type: 'text', text: 'hi' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 8000, output_tokens: 0 },
    },
  }, a);
  assert.equal(a.spark.length, 15);
  assert.ok(a.lastTokRate > 0, 'rate derived from the usage token delta');
});

test('parseEvent: tok/min rate EXCLUDES cache_read (no ~100x inflation)', () => {
  // A turn that only re-reads a huge cached context and does NO fresh work.
  // cache_read_input_tokens re-counts the whole window every message, so folding
  // it into the throughput rate inflated tok/min ~100x (a normal turn read as
  // more than the model's entire context window per minute). Fresh work here is
  // zero, so the rate must NOT advance — but the cache read is still counted in
  // its own bucket (and kept out of the tokensIn headline).
  const a = makeAgent({ lastTokSampleTs: 0 });
  parseEvent({
    type: 'assistant',
    message: {
      model: 'claude-opus-4-8',
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 200000, output_tokens: 0 },
    },
  }, a);
  assert.equal(a.lastTokRate || 0, 0, 'pure cache-read turn does not drive tok/min');
  assert.equal(a.tokensCacheRead, 200000, 'cache read still counted in its own bucket');
  assert.equal(a.tokensIn || 0, 0, 'cache read stays out of the tokensIn headline');
});

// ─── parseEvent: parallel sub-agent (Task/Workflow) tracking ──────────────────

function taskUse(id, input = {}) {
  return { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Task', input }] } };
}
function toolResult(id) {
  return { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } };
}

test('subagents: Task tool_use adds a pending entry keyed by tool_use_id', () => {
  const a = makeAgent();
  parseEvent(taskUse('toolu_1', { description: 'deep research', subagent_type: 'Explore' }), a);
  assert.equal(a.pendingSubagents.size, 1);
  const e = a.pendingSubagents.get('toolu_1');
  assert.equal(e.label, 'deep research');
  assert.equal(e.type, 'Explore');
  assert.ok(e.startTs > 0);
});

test('subagents: matching tool_result removes the pending entry', () => {
  const a = makeAgent();
  parseEvent(taskUse('toolu_1'), a);
  parseEvent(toolResult('toolu_1'), a);
  assert.equal(a.pendingSubagents.size, 0);
});

test('subagents: parallel Task fan-out counts each concurrently; ends independently', () => {
  const a = makeAgent();
  parseEvent(taskUse('toolu_1', { description: 'a' }), a);
  parseEvent(taskUse('toolu_2', { description: 'b' }), a);
  parseEvent(taskUse('toolu_3', { description: 'c' }), a);
  assert.equal(a.pendingSubagents.size, 3);
  parseEvent(toolResult('toolu_2'), a);
  assert.equal(a.pendingSubagents.size, 2);
  assert.ok(a.pendingSubagents.has('toolu_1') && a.pendingSubagents.has('toolu_3'));
});

test('subagents: Workflow tool_use is tracked with a workflow label/type', () => {
  const a = makeAgent();
  parseEvent({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'toolu_wf', name: 'Workflow', input: { name: 'review-changes' } },
  ] } }, a);
  const e = a.pendingSubagents.get('toolu_wf');
  assert.equal(e.label, 'review-changes');
  assert.equal(e.type, 'workflow');
});

// 0408-D1: the claude CLI renamed the sub-agent launch tool 'Task' → 'Agent'
// (live transcripts 2026-09-18: 22 Agent / 45 Workflow / 0 Task). 'Task' above
// stays covered for old transcripts; 'Agent' must track identically or
// pendingSubagents never fills and the bg chip runs on the hook clock alone.
test('subagents: Agent tool_use is tracked like Task (current CLI name)', () => {
  const a = makeAgent();
  parseEvent({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'toolu_ag', name: 'Agent', input: { description: 'fix the tailer', subagent_type: 'general-purpose' } },
  ] } }, a);
  assert.equal(a.pendingSubagents.size, 1);
  const e = a.pendingSubagents.get('toolu_ag');
  assert.equal(e.label, 'fix the tailer');
  assert.equal(e.type, 'general-purpose');
  parseEvent(toolResult('toolu_ag'), a);
  assert.equal(a.pendingSubagents.size, 0, 'tool_result pairing ends it');
});

test('subagents: non-fan-out tools (Bash, Read) are not tracked', () => {
  const a = makeAgent();
  parseEvent({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'ls' } },
  ] } }, a);
  assert.equal(a.pendingSubagents === undefined || a.pendingSubagents.size === 0, true);
});

test('subagents: /clear clears the pending map', () => {
  const a = makeAgent();
  parseEvent(taskUse('toolu_1'), a);
  assert.equal(a.pendingSubagents.size, 1);
  parseEvent({ type: 'user', message: { role: 'user',
    content: '<command-name>/clear</command-name>' } }, a);
  assert.equal(a.pendingSubagents.size, 0);
});

// ─── 0408-P4: an Esc interrupt ends the turn ─────────────────────────────────
// An interrupt is recorded as a tool_result whose content starts with
// '[Request interrupted by user' and NO Stop hook ever fires for it (0/24
// recorded interrupts). Before this fix both channels said WORKING while
// claude sat idle at the prompt (STUCK after 5 min on un-hooked sessions).

test('P4: an interrupt tool_result sets status idle and clears awaitingPrompt', () => {
  const a = makeAgent();
  a.status = 'working';
  a.awaitingPrompt = { kind: 'binary' };
  const changed = parseEvent({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_x', is_error: true, content: '[Request interrupted by user for tool use]' },
  ] } }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'idle', '0408-P4: the turn is over — not working');
  assert.equal(a.awaitingPrompt, null, 'no pending ask survives an interrupt');
});

test('P4: the plain-text interrupt variant (array content) also ends the turn', () => {
  const a = makeAgent();
  a.status = 'working';
  const changed = parseEvent({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_y', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
  ] } }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'idle');
});

test('P4: a NORMAL tool_result still flips to working (existing contract intact)', () => {
  const a = makeAgent();
  a.status = 'waiting';
  parseEvent({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_z', content: 'ok' },
  ] } }, a);
  assert.equal(a.status, 'working', 'non-interrupt results keep the working transition');
});

test('P4: on a HOOKED agent the interrupt writes the idle the missing Stop would have', () => {
  const a = makeAgent();
  a.status = 'working';
  a.hookStatus = 'working'; // PreToolUse fired; no Stop will ever follow
  parseEvent({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_i', is_error: true, content: '[Request interrupted by user for tool use]' },
  ] } }, a);
  assert.equal(a.hookStatus, 'idle', 'hook channel released — sticky-working cannot pin the card');
  assert.ok(a.hookStatusTs > 0);
});

test('P4: an UN-hooked agent is not flipped into hooked mode by an interrupt', () => {
  const a = makeAgent();
  a.status = 'working';
  parseEvent({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_j', is_error: true, content: '[Request interrupted by user for tool use]' },
  ] } }, a);
  assert.equal(a.hookStatus ?? null, null, 'hookStatus stays null — hooked-mode gate untouched');
});

// ─── 0399: client-side records are noise — no status, no clock ────
// Local slash commands (/model, /compact, …) and their synthetic assistant
// echoes never start a turn: no hooks fire, so no Stop would ever clear a
// 'working' they fabricate. They must not touch status or lastConnectorTs
// (the freshness clock toJSON arbitrates against a real Stop hook).

test('0399: <command-name> user record → no working, no clock bump, sys tail line', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'user', message: { role: 'user',
    content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>' } }, a);
  assert.equal(changed, true); // tail line pushed
  assert.equal(a.status, 'idle');
  assert.ok(!a.lastConnectorTs);
  assert.equal(a.messageCount || 0, 0);
  assert.equal(a.tail.length, 1);
  assert.equal(a.tail[0].kind, 'sys');
  assert.match(a.tail[0].text, /local command: \/model/);
});

test('0399: caveat + local-command-stdout records are pure skips', () => {
  const a = makeAgent();
  for (const content of [
    '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>',
    '<local-command-stdout>Set model to Fable 5 and saved as your default</local-command-stdout>',
  ]) {
    const changed = parseEvent({ type: 'user', message: { role: 'user', content } }, a);
    assert.equal(changed, false);
  }
  assert.equal(a.status, 'idle');
  assert.ok(!a.lastConnectorTs);
  assert.equal(a.tail.length, 0);
});

test('0399: synthetic assistant echo → no working, no resolvedModel pollution', () => {
  const a = makeAgent();
  const changed = parseEvent({ type: 'assistant', message: {
    model: '<synthetic>', id: 'synth-1', stop_reason: 'stop_sequence',
    content: [{ type: 'text', text: 'No response requested.' }],
  } }, a);
  assert.equal(changed, false);
  assert.equal(a.status, 'idle');
  assert.equal(a.resolvedModel, null);
  assert.ok(!a.lastConnectorTs);
});

test('0399: /clear is exempt — reset still runs (and may bump the clock)', () => {
  const a = makeAgent({ context: 50000, status: 'working' });
  const changed = parseEvent({ type: 'user', message: { role: 'user',
    content: '<command-name>/clear</command-name>' } }, a);
  assert.equal(changed, true);
  assert.equal(a.status, 'idle');
  assert.equal(a.context, 0);
});

test('0399: a plain prompt merely MENTIONING the tags is still a real prompt', () => {
  const a = makeAgent();
  parseEvent({ type: 'user', message: { role: 'user',
    content: 'why does <command-name> appear in my transcript?' } }, a);
  assert.equal(a.status, 'working');
  assert.ok(a.lastConnectorTs > 0);
});

// ─── 0474: claude's compaction summary is not a prompt ───────────

test('0474: compaction summary (idle auto-compact) → stays idle, no clock bump', () => {
  // Shape copied from a real transcript (gtm-gov-miner, 2026-10-15): a
  // compact_boundary, then this user record, then attachments — no turn.
  const a = makeAgent({ status: 'idle', lastEventTs: 5, lastConnectorTs: 5 });
  const changed = parseEvent({
    type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true,
    message: { role: 'user', content: 'This session is being continued from a previous conversation…' },
    permissionMode: 'acceptEdits',
  }, a);
  assert.equal(changed, false);
  assert.equal(a.status, 'idle', 'nobody typed this — not working');
  assert.equal(a.lastEventTs, 5);
  assert.equal(a.lastConnectorTs, 5, 'cannot out-fresh the last Stop hook');
  assert.equal(a.tail.length, 0);
});

test('0474: compaction summary still reports a changed permission mode', () => {
  const a = makeAgent({ status: 'idle', permissionMode: 'default' });
  const changed = parseEvent({
    type: 'user', isCompactSummary: true,
    message: { role: 'user', content: 'summary' }, permissionMode: 'auto',
  }, a);
  assert.equal(changed, true);
  assert.equal(a.permissionMode, 'auto');
  assert.equal(a.status, 'idle');
});
