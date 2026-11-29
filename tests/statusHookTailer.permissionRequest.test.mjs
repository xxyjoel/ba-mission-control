// tests/statusHookTailer.permissionRequest.test.mjs — 0490. Tool permission
// prompts come from the PermissionRequest hook, set and cleared per thread.

import test from 'node:test';
import assert from 'node:assert/strict';
import { notePermissionEvent } from '../server/statusHookTailer.mjs';
import { buildHookSettings } from '../server/hookSettings.mjs';

// eventTs clamps a future time to now, so records sit just in the past.
const T0 = Date.now() - 1000;
const agentAt = (over = {}) => ({ spawnedAt: T0 - 60_000, permissionModeArgvTs: T0 - 60_000, permissionPending: null, ...over });
const ev = (event, over = {}) => ({ ts: T0, session_id: 'x', event, ...over });

test('hook settings register PermissionRequest and PostToolUseFailure', () => {
  const { hooks } = buildHookSettings({ emitterPath: '/tmp/emit-status.mjs' });
  assert.ok(Array.isArray(hooks.PermissionRequest), 'PermissionRequest registered');
  assert.ok(Array.isArray(hooks.PostToolUseFailure), 'PostToolUseFailure registered');
});

test('main thread: set on request, cleared by that tool finishing', () => {
  const a = agentAt();
  assert.equal(notePermissionEvent(a, ev('PermissionRequest', { tool_name: 'Bash' })), true);
  assert.deepEqual(a.permissionPending, { ts: T0, agent: null, tool: 'Bash' });
  assert.equal(notePermissionEvent(a, ev('PostToolUse', { tool_name: 'Read' })), false, 'another tool finishing does not clear it');
  assert.ok(a.permissionPending);
  assert.equal(notePermissionEvent(a, ev('PostToolUse', { tool_name: 'Bash' })), true);
  assert.equal(a.permissionPending, null);
});

test('main thread: cleared by a failed call, a Stop, or a new prompt', () => {
  for (const [event, extra] of [['PostToolUseFailure', { tool_name: 'Edit' }], ['Stop', {}], ['StopFailure', {}], ['UserPromptSubmit', {}]]) {
    const a = agentAt();
    notePermissionEvent(a, ev('PermissionRequest', { tool_name: 'Edit' }));
    notePermissionEvent(a, ev(event, extra));
    assert.equal(a.permissionPending, null, event);
  }
});

test('subagent: cleared only by that subagent, never by the main thread', () => {
  const a = agentAt();
  notePermissionEvent(a, ev('PermissionRequest', { tool_name: 'Bash', sub: true, agent: 'agent-1' }));
  assert.equal(a.permissionPending.agent, 'agent-1');
  notePermissionEvent(a, ev('PostToolUse', { tool_name: 'Bash' }));
  notePermissionEvent(a, ev('Stop'));
  notePermissionEvent(a, ev('PreToolUse', { tool_name: 'Bash', sub: true, agent: 'agent-2' }));
  assert.ok(a.permissionPending, 'main-thread and other-subagent events leave it');
  notePermissionEvent(a, ev('PreToolUse', { tool_name: 'Grep', sub: true, agent: 'agent-1' }));
  assert.equal(a.permissionPending, null);
});

test('a request older than this claude process is history, not a prompt', () => {
  const a = agentAt({ permissionModeArgvTs: T0 + 1 }); // this process started after the record
  assert.equal(notePermissionEvent(a, ev('PermissionRequest', { tool_name: 'Bash' })), false);
  assert.equal(a.permissionPending, null);
});

test('garbage records change nothing', () => {
  const a = agentAt();
  assert.equal(notePermissionEvent(a, null), false);
  assert.equal(notePermissionEvent(a, 'x'), false);
  assert.equal(notePermissionEvent(null, ev('PermissionRequest')), false);
});

// ── approval seen through the process table ────────────────────────────────────

import { clearApprovedBashPermission, startStatusHookTailer } from '../server/statusHookTailer.mjs';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { statusFilePath } from '../server/statusFile.mjs';

test('approved Bash: a claude shell from a later second clears the request', () => {
  const a = agentAt({ permissionPending: { ts: 1_800_000_000_400, agent: null, tool: 'Bash' } });
  assert.equal(clearApprovedBashPermission(a, [{ pid: 1, startTs: 1_800_000_000_000 }]), false, 'same second: may predate the request');
  assert.equal(clearApprovedBashPermission(a, [{ pid: 2, startTs: 1_799_999_990_000 }]), false, 'older shell');
  assert.ok(a.permissionPending);
  assert.equal(clearApprovedBashPermission(a, [{ pid: 3, startTs: 1_800_000_003_000 }]), true);
  assert.equal(a.permissionPending, null);
});

test('approved Bash: other tools and no request are left alone', () => {
  const a = agentAt({ permissionPending: { ts: 1_800_000_000_400, agent: null, tool: 'Edit' } });
  assert.equal(clearApprovedBashPermission(a, [{ pid: 3, startTs: 1_800_000_009_000 }]), false);
  assert.ok(a.permissionPending);
  assert.equal(clearApprovedBashPermission(agentAt(), [{ pid: 3, startTs: 1_800_000_009_000 }]), false);
  assert.equal(clearApprovedBashPermission(null, []), false);
});

// ── through the tailer ─────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(25); }
  return pred();
}

test('tailer: a subagent PermissionRequest sets the request but never moves the main mode or status', async () => {
  const agent = new EventEmitter();
  Object.assign(agent, {
    sessionId: randomUUID(), hookStatus: 'working', hookStatusTs: Date.now() - 5000,
    permissionMode: 'auto', spawnedAt: Date.now() - 60_000, permissionModeArgvTs: Date.now() - 60_000,
    permissionPending: null,
  });
  const f = statusFilePath({ sessionId: agent.sessionId });
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, '');
  const t = startStatusHookTailer({ agent });
  try {
    await sleep(50);
    const rec = { ts: Date.now(), session_id: agent.sessionId, sub: true, agent: 'agent-9', tool_name: 'Bash', permission_mode: 'bypassPermissions' };
    appendFileSync(f, JSON.stringify({ ...rec, event: 'PermissionRequest' }) + '\n');
    appendFileSync(f, JSON.stringify({ ...rec, agent: 'agent-8', event: 'PostToolUseFailure', tool_name: 'Read' }) + '\n'); // another subagent: leaves agent-9's request
    await waitFor(() => agent.permissionPending?.agent === 'agent-9');
  } finally { t.stop(); rmSync(f, { force: true }); }
  assert.equal(agent.permissionPending?.agent, 'agent-9', 'the subagent request is held');
  assert.equal(agent.permissionMode, 'auto', 'a subagent mode never reaches the main chip');
  assert.equal(agent.hookStatus, 'working');
});
