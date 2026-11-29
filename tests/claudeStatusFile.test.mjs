// tests/claudeStatusFile.test.mjs — 0489. Reading the status file claude
// writes about itself (~/.claude/sessions/<pid>.json).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, utimesSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  parseClaudeStatus, claudeSessionStatusPath, createClaudeStatusReader,
} from '../server/claudeStatusFile.mjs';

const PID = 424242;
// The shape claude 2.1.332 writes (field names only; values made up).
const record = (over = {}) => JSON.stringify({
  pid: PID, sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', cwd: '/tmp/x', kind: 'interactive',
  status: 'busy', statusUpdatedAt: 1_900_000_000_000, updatedAt: 1_900_000_000_500, ...over,
});

test('parse: busy, shell, idle and waiting are read with their time', () => {
  for (const status of ['busy', 'shell', 'idle', 'waiting']) {
    const s = parseClaudeStatus(record({ status }), PID);
    assert.equal(s.status, status);
    assert.equal(s.statusTs, 1_900_000_000_000);
  }
});

test('parse: waitingFor is kept, capped', () => {
  assert.equal(parseClaudeStatus(record({ status: 'waiting', waitingFor: 'input needed' }), PID).waitingFor, 'input needed');
  assert.equal(parseClaudeStatus(record({ status: 'waiting', waitingFor: 'x'.repeat(500) }), PID).waitingFor.length, 60);
  assert.equal(parseClaudeStatus(record({ status: 'busy' }), PID).waitingFor, null);
});

test('parse: another pid, an unknown status, or garbage is not a status', () => {
  assert.equal(parseClaudeStatus(record({ pid: PID + 1 }), PID), null);
  assert.equal(parseClaudeStatus(record({ status: 'thinking' }), PID), null);
  assert.equal(parseClaudeStatus('{"pid":', PID), null);
  assert.equal(parseClaudeStatus('[]', PID), null);
  assert.equal(parseClaudeStatus('null', PID), null);
});

test('path: under HOME, null for a bad pid', () => {
  assert.match(claudeSessionStatusPath(PID), /\.claude\/sessions\/424242\.json$/);
  assert.equal(claudeSessionStatusPath(0), null);
  assert.equal(claudeSessionStatusPath(-5), null);
  assert.equal(claudeSessionStatusPath('12'), null);
});

test('reader: reads the real file, re-reads only when it changes', (t) => {
  const path = claudeSessionStatusPath(PID);
  mkdirSync(dirname(path), { recursive: true });
  t.after(() => rmSync(path, { force: true }));
  writeFileSync(path, record({ status: 'busy' }));
  let reads = 0;
  const read = createClaudeStatusReader({ read: (...a) => { reads++; return readFileSync(...a); } });
  assert.equal(read(PID).status, 'busy');
  assert.equal(read(PID).status, 'busy');
  assert.equal(reads, 1, 'unchanged file is not read again');
  writeFileSync(path, record({ status: 'idle', statusUpdatedAt: 1_900_000_001_000 }));
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  assert.equal(read(PID).status, 'idle');
});

test('reader: a half-written file keeps the last good value; a missing file is null', (t) => {
  const path = claudeSessionStatusPath(PID);
  mkdirSync(dirname(path), { recursive: true });
  t.after(() => rmSync(path, { force: true }));
  writeFileSync(path, record({ status: 'waiting', waitingFor: 'input needed' }));
  const read = createClaudeStatusReader();
  assert.equal(read(PID).status, 'waiting');
  writeFileSync(path, '{"pid":424242,"stat');
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  assert.equal(read(PID).status, 'waiting', 'cut-short read keeps the last good value');
  rmSync(path);
  assert.equal(read(PID), null);
});
