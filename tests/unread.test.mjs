// tests/unread.test.mjs — 0489/0491/0492. The transcript side: the main
// turn's open/closed state, the open tool calls, and the unread mark.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEvent } from '../server/jsonlConnector.mjs';

const at = (ms) => new Date(ms).toISOString();
const T0 = Date.parse('2026-11-23T19:41:00Z');

const makeAgent = (over = {}) => ({
  status: 'idle', activity: '', tail: [], todos: [], tokensIn: 0, tokensOut: 0,
  tokensCacheRead: 0, context: 0, costSession: 0, lastEventTs: 0, lastConnectorTs: 0,
  spawnedAt: T0 - 60_000, seenTs: 0, unreadSince: 0, mainTurnOpen: false, openTools: new Map(),
  ...over,
});
const prompt = (ms, text = 'go') => ({ type: 'user', timestamp: at(ms), message: { role: 'user', content: text } });
const bash = (ms, id, input) => ({
  type: 'assistant', timestamp: at(ms),
  message: { model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input }] },
});
const result = (ms, id, text = 'ok') => ({
  type: 'user', timestamp: at(ms),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
});
const turnEnd = (ms) => ({ type: 'system', subtype: 'turn_duration', timestamp: at(ms), durationMs: 1 });

test('a prompt opens the main turn; turn_duration closes it and marks the reply unread', () => {
  const a = makeAgent();
  parseEvent(prompt(T0), a);
  assert.equal(a.mainTurnOpen, true);
  parseEvent(turnEnd(T0 + 5000), a);
  assert.equal(a.mainTurnOpen, false);
  assert.equal(a.turnEndTs, T0 + 5000);
  assert.equal(a.unreadSince, T0 + 5000);
});

test('startup replay: a turn that ended before this agent started is not unread', () => {
  const a = makeAgent({ spawnedAt: T0 + 60_000 });
  parseEvent(prompt(T0), a);
  parseEvent(turnEnd(T0 + 5000), a);
  assert.equal(a.unreadSince, 0);
});

test('a turn the user already opened stays read when the transcript is replayed', () => {
  const a = makeAgent({ seenTs: T0 + 10_000 });
  parseEvent(turnEnd(T0 + 5000), a);
  assert.equal(a.unreadSince, 0);
});

test('open tool calls carry their start time and own limit; the result closes them', () => {
  const a = makeAgent();
  parseEvent(prompt(T0), a);
  parseEvent(bash(T0 + 5000, 'toolu_wait', { command: 'until …; do sleep 20; done', timeout: 600000 }), a);
  assert.deepEqual(a.openTools.get('toolu_wait'), { name: 'Bash', startTs: T0 + 5000, limitMs: 600000 });
  parseEvent(bash(T0 + 6000, 'toolu_bg', { command: 'x', run_in_background: true, timeout: 600000 }), a);
  assert.equal(a.openTools.get('toolu_bg').limitMs, null, 'a background call has no limit to show');
  parseEvent(bash(T0 + 7000, 'toolu_nolimit', { command: 'x' }), a);
  assert.equal(a.openTools.get('toolu_nolimit').limitMs, null, 'no default limit is assumed');
  parseEvent(result(T0 + 8000, 'toolu_wait'), a);
  assert.equal(a.openTools.has('toolu_wait'), false);
  parseEvent(turnEnd(T0 + 9000), a);
  assert.equal(a.openTools.size, 0, 'turn end clears what is left');
});

test('an interrupt ends the turn with no turn_duration', () => {
  const a = makeAgent();
  parseEvent(prompt(T0), a);
  parseEvent(bash(T0 + 1000, 'toolu_1', { command: 'x' }), a);
  parseEvent(result(T0 + 2000, 'toolu_1', '[Request interrupted by user for tool use]'), a);
  assert.equal(a.mainTurnOpen, false);
  assert.equal(a.openTools.size, 0);
});

test('a main-thread record after a mid-work turn_duration reopens the turn', () => {
  const a = makeAgent();
  parseEvent(turnEnd(T0), a);
  parseEvent(bash(T0 + 1000, 'toolu_1', { command: 'x' }), a);
  assert.equal(a.mainTurnOpen, true);
});

test('only Bash carries a limit: an MCP tool timeout (other units) is not read as one', () => {
  const a = makeAgent();
  parseEvent(prompt(T0), a);
  parseEvent({
    type: 'assistant', timestamp: at(T0 + 1000),
    message: { model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_mcp', name: 'mcp__steward__scan', input: { timeout: 30 } }] },
  }, a);
  assert.equal(a.openTools.get('toolu_mcp').limitMs, null);
});

test('an interrupt and /clear stamp the turn end, so a busy file after them reads as background work', () => {
  const a = makeAgent();
  parseEvent(prompt(T0), a);
  parseEvent(bash(T0 + 1000, 'toolu_1', { command: 'x' }), a);
  parseEvent(result(T0 + 2000, 'toolu_1', '[Request interrupted by user for tool use]'), a);
  assert.equal(a.turnEndTs, T0 + 2000);
  parseEvent(prompt(T0 + 3000), a);
  parseEvent(prompt(T0 + 4000, '<command-name>/clear</command-name>'), a);
  assert.equal(a.mainTurnOpen, false);
  assert.equal(a.turnEndTs, T0 + 4000);
});
