// tests/app/shellPopup.test.jsx — 0512: `!` opens the shell as a pop-up,
// centered on the window, with the main view drawn around it. Ctrl+Q closes
// it and the grid comes back whole.

import '../lib/force-color.js';
import React from 'react';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { EventEmitter } from 'node:events';
import App from '../../tui/App.jsx';
import { killShellSession } from '../../server/shellSession.mjs';

after(() => killShellSession());

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const strip = (s) => (s || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
// The header's first row with its clock masked: the minute can turn between
// two frames, which once failed this test in the release run.
const headRow = (frame) => frame.split('\n')[0].replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '##:##');

class FakeFleet extends EventEmitter {
  constructor() {
    super();
    this.sends = [];
    this._snap = { sessionStart: Date.now(), now: Date.now(), agents: [] };
    this._snap.agents.push({
      id: 's1-fake', slot: 1, status: 'idle', name: 'repo-1', model: 'claude-sonnet-4-6',
      branch: 'main', cwd: '/tmp', context: 1000, tokensIn: 100, tokensOut: 50,
      costSession: 0.01, costWeek: 0, spark: [1, 1, 1], activity: '', tail: [],
      permissionMode: 'default', sessionId: 'uuid-1',
    });
    for (let i = 2; i <= 10; i++) this._snap.agents.push({ id: `empty-${i}`, slot: i, status: 'empty', name: null, model: null });
  }
  snapshot() { return { ...this._snap, now: Date.now() }; }
  agentBySlot(s) { return this._snap.agents[s - 1]; }
  agentById(id) { return this._snap.agents.find((a) => a.id === id) || null; }
  setCostCap() {}
  setSlots(n) { return n; }
  killAll() {}
  launch() {}
  resume() {}
  kill() {}
  send(...a) { this.sends.push(a); }
  broadcast(...a) { this.sends.push(a); return { sent: 0, skipped: 0 }; }
  setSlotCostCap() { return true; }
}

test('App: ! opens the shell as a centered pop-up over the grid; Ctrl+Q closes it', async () => {
  const fleet = new FakeFleet();
  const r = render(<App fleet={fleet} auth={{ ok: true, plan: 'mock', account: 'test', source: 'env' }} />);
  await tick(); await tick();
  const grid = strip(r.lastFrame());
  assert.match(grid, /repo-1/);

  r.stdin.write('!'); await tick(200);
  const f = strip(r.lastFrame());
  const lines = f.split('\n');
  const head = lines.findIndex((l) => /┃\s+shell · /.test(l));
  assert.ok(head > 0, 'the shell box shows');
  // The box's left border is the first ┃ before "shell" on the title row.
  // Walk that column up and down to the box's own corners: the cards behind
  // it have corners of their own on other columns.
  const left = [...lines[head]].lastIndexOf('┃', [...lines[head]].findIndex((c, i, a) => a.slice(i, i + 5).join('') === 'shell'));
  const at = (y) => [...lines[y]][left];
  let top = head; while (top > 0 && at(top) !== '┏') top--;
  let bottom = head; while (bottom < lines.length - 1 && at(bottom) !== '┗') bottom++;
  const w = [...lines[top]].indexOf('┓', left) - left + 1;
  // The title is one row: inside the box, the row under it is blank (the
  // test's folder is a long temp path, which used to wrap onto it).
  assert.equal([...lines[head + 1]].slice(left + 1, left + w - 1).join('').trim(), '', 'nothing wraps under the title');
  // ink-testing-library: 100 columns; App's default is 50 rows.
  assert.equal(headRow(f), headRow(grid), 'the header behind it is untouched');
  assert.ok(top > 0 && bottom < lines.length - 1, 'rows of the main view above and below it');
  assert.ok(left > 0 && left + w < 100, 'columns of the main view left and right of it');
  assert.ok(Math.abs(left - (100 - w) / 2) <= 0.5, `centered left to right (left ${left}, width ${w})`);
  const h = bottom - top + 1;
  assert.ok(Math.abs(top - (lines.length - h) / 2) <= 1, `centered top to bottom (top ${top}, height ${h})`);

  r.stdin.write('\x11'); await tick(120);   // Ctrl+Q
  const closed = strip(r.lastFrame());
  assert.doesNotMatch(closed, /┃\s+shell · /, 'Ctrl+Q closes the shell');
  assert.match(closed, /repo-1/);
  assert.deepEqual(fleet.sends, [], 'nothing reached a session');
  r.unmount();
});
