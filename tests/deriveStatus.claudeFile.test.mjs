// tests/deriveStatus.claudeFile.test.mjs — 0489–0491. Status from claude's
// own status file plus exact records, one test per case seen on 2026-11-23.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveStatus, FILE_SETTLE_MS, OVER_LIMIT_GRACE_MS,
} from '../server/deriveStatus.mjs';

const NOW = 1_900_000_000_000;
const SEC = 1000;
const MIN = 60 * SEC;

function thunk(value) {
  const f = () => { f.calls++; return value; };
  f.calls = 0;
  return f;
}

function sig(over = {}) {
  return {
    hookStatus: 'working', hookStatusTs: NOW - 10 * MIN,
    connectorStatus: 'working', lastConnectorTs: NOW - 10 * MIN,
    lastPtyTs: NOW - 10 * MIN, lastEventTs: NOW - 10 * MIN, lastSubHookTs: 0,
    awaitingPrompt: null, awaitingPromptTs: 0,
    pendingSubagents: new Map(),
    hasPty: true, paused: false, errored: false,
    scanApproval: thunk(false), scanWorking: thunk(false), liveSubAgents: () => [],
    claudeState: { status: 'busy', waitingFor: null, statusTs: NOW - 20 * MIN },
    mainTurnOpen: true, turnEndTs: NOW - 30 * MIN,
    permissionPending: null, openTools: new Map(),
    ...over,
  };
}

test('gtm-gov-miner: mc Stop seen but other Stop hooks still running → WORKING, not IDLE', () => {
  const r = deriveStatus(sig({ hookStatus: 'idle', hookStatusTs: NOW - 30 * SEC }), NOW);
  assert.equal(r.status, 'working');
  assert.equal(r.reason, 'claude-busy-stop-hooks');
  assert.equal(r.exact, true);
});

test('labor-market-app: busy after the turn-end record → IDLE with background work live', () => {
  const r = deriveStatus(sig({
    mainTurnOpen: false, turnEndTs: NOW - 10 * MIN, hookStatus: 'idle',
    claudeState: { status: 'busy', waitingFor: null, statusTs: NOW - 15 * MIN },
  }), NOW);
  assert.equal(r.status, 'idle');
  assert.equal(r.reason, 'claude-busy-turn-over');
  assert.equal(r.bgStatus, 'working', 'claude says background work is live');
  assert.equal(r.bgCount, null, 'not counted by mc, so uncounted, never a made-up number');
});

test('busy right after the turn-end record (file not rewritten yet) → IDLE, no background claim', () => {
  const r = deriveStatus(sig({
    mainTurnOpen: false, turnEndTs: NOW - (FILE_SETTLE_MS - 500), hookStatus: 'idle',
    claudeState: { status: 'busy', waitingFor: null, statusTs: NOW - 2 * MIN },
  }), NOW);
  assert.equal(r.status, 'idle');
  assert.equal(r.bgStatus, null);
});

test('busy set after the last turn ended, before mc read the new prompt → WORKING', () => {
  const r = deriveStatus(sig({
    mainTurnOpen: false, turnEndTs: NOW - 5 * MIN, hookStatus: 'idle',
    claudeState: { status: 'busy', waitingFor: null, statusTs: NOW - 1 * SEC },
  }), NOW);
  assert.equal(r.status, 'working');
});

test('outbound-orchestrator: a 10-minute wait 8 minutes in → WORKING with its facts, no STUCK', () => {
  const r = deriveStatus(sig({
    openTools: new Map([['toolu_1', { name: 'Bash', startTs: NOW - 8 * MIN, limitMs: 10 * MIN }]]),
  }), NOW);
  assert.equal(r.status, 'working');
  assert.equal(r.stuckMin, 0);
  assert.deepEqual(r.runningTool, { name: 'Bash', elapsedMs: 8 * MIN, limitMs: 10 * MIN, overLimit: false });
});

test('a tool still open past its own limit is flagged; one with no limit never is', () => {
  const past = deriveStatus(sig({
    openTools: new Map([['t', { name: 'Bash', startTs: NOW - (10 * MIN + OVER_LIMIT_GRACE_MS + SEC), limitMs: 10 * MIN }]]),
  }), NOW);
  assert.equal(past.runningTool.overLimit, true);
  const nolimit = deriveStatus(sig({
    openTools: new Map([['t', { name: 'mcp__x__y', startTs: NOW - 60 * MIN, limitMs: null }]]),
  }), NOW);
  assert.equal(nolimit.runningTool.overLimit, false);
  assert.equal(nolimit.runningTool.limitMs, null);
});

test('a foreground agent call is not the running tool (the agents list shows it)', () => {
  const r = deriveStatus(sig({
    pendingSubagents: new Map([['ag', { label: 'x', type: 'agent', startTs: NOW - 5 * MIN }]]),
    openTools: new Map([['ag', { name: 'Agent', startTs: NOW - 5 * MIN, limitMs: null }]]),
  }), NOW);
  assert.equal(r.runningTool, null);
});

test('waiting in the file → WAITING (input), with no approval', () => {
  const r = deriveStatus(sig({ claudeState: { status: 'waiting', waitingFor: 'input needed', statusTs: NOW - SEC } }), NOW);
  assert.equal(r.status, 'waiting');
  assert.equal(r.approvalWaiting, false);
  assert.equal(r.reason, 'claude-waiting:input needed');
});

test('PermissionRequest pending during a turn → WAITING with approval', () => {
  const r = deriveStatus(sig({ permissionPending: { ts: NOW - SEC, agent: null, tool: 'Bash' } }), NOW);
  assert.equal(r.status, 'waiting');
  assert.equal(r.approvalWaiting, true);
  assert.equal(r.reason, 'hook-permission-request');
});

test('a permission request left over after the turn ended does not show', () => {
  const r = deriveStatus(sig({
    claudeState: { status: 'idle', waitingFor: null, statusTs: NOW - SEC },
    mainTurnOpen: false, permissionPending: { ts: NOW - MIN, agent: null, tool: 'Bash' },
  }), NOW);
  assert.equal(r.status, 'idle');
});

test('shell and idle in the file → IDLE', () => {
  for (const status of ['shell', 'idle']) {
    const r = deriveStatus(sig({ mainTurnOpen: false, claudeState: { status, waitingFor: null, statusTs: NOW - MIN } }), NOW);
    assert.equal(r.status, 'idle', status);
  }
});

test('with the file, the screen checks are never consulted', () => {
  const s = sig({ scanApproval: thunk(true), scanWorking: thunk(true), lastPtyTs: NOW - 10 * MIN });
  const r = deriveStatus(s, NOW);
  assert.equal(r.status, 'working');
  assert.equal(s.scanApproval.calls, 0);
  assert.equal(s.scanWorking.calls, 0);
});

test('with no file, the older rules still apply (STUCK can accrue)', () => {
  const r = deriveStatus(sig({ claudeState: null }), NOW);
  assert.equal(r.exact, false);
  assert.ok(r.stuckMin >= 5, `stuckMin ${r.stuckMin}`);
  assert.equal(r.runningTool, null);
});

test('paused still wins over the file', () => {
  const r = deriveStatus(sig({ paused: true }), NOW);
  assert.equal(r.status, 'paused');
});
