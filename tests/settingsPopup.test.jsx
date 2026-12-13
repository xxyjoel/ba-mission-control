// tests/settingsPopup.test.jsx — 0509: Settings opens as a pop-up in front of
// the main view, centered on the terminal.
//
// Pins: the pop-up layer centers its child at several terminal sizes and
// leaves every row outside the child as it was; the child's fill covers the
// text behind it; Settings keeps one height for every tab; in App, Esc opens
// Settings over the grid (the grid still shows around it), keys go to Settings
// only, and Esc closes it.

import React, { useState } from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { render } from 'ink-testing-library';
import { Box, Text, renderToString } from 'ink';
import Popup from '../tui/lib/Popup.jsx';
import Settings, { SETTINGS_CHROME, SETTINGS_BODY_MAX, settingsBodyRows } from '../tui/modals/Settings.jsx';
import { SETTINGS_SCHEMA, SETTINGS_DEFAULTS } from '../tui/lib/settings.js';
import { THEMES } from '../tui/lib/themes.js';
import App from '../tui/App.jsx';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const strip = (s) => (s || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
// The header's first row with its clock masked: the minute can turn between
// two frames.
const headRow = (frame) => frame.split('\n')[0].replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '##:##');
const theme = Object.values(THEMES)[0];

function screen(cols, rows, popup) {
  const bg = Array.from({ length: rows }, (_, i) => (
    <Text key={i} wrap="truncate">{`r${i} `.padEnd(cols, i % 2 ? 'x' : '.')}</Text>
  ));
  return renderToString(
    <Box width={cols} height={rows} flexDirection="column" overflow="hidden">
      {bg}
      {popup}
    </Box>,
    { columns: cols },
  ).split('\n');
}

for (const [cols, rows, w, h] of [[80, 24, 40, 10], [120, 40, 92, 23], [200, 60, 92, 23]]) {
  test(`pop-up: centered at ${cols}×${rows}, rows outside it unchanged, fill covers the text behind`, () => {
    const before = screen(cols, rows, null);
    const after = screen(cols, rows, (
      <Popup cols={cols} rows={rows}>
        <Box width={w} height={h} borderStyle="round" backgroundColor="#000000" flexShrink={0}>
          <Text>SETTINGS</Text>
        </Box>
      </Popup>
    ));
    assert.equal(after.length, before.length);
    const top = after.findIndex((l) => l.includes('╭'));
    const left = [...after[top]].indexOf('╭');
    // An odd leftover splits with the extra row or column on either side.
    assert.ok(Math.abs(top - (rows - h) / 2) <= 0.5, `centered top to bottom: top ${top}`);
    assert.ok(Math.abs(left - (cols - w) / 2) <= 0.5, `centered left to right: left ${left}`);
    for (let y = 0; y < rows; y++) {
      if (y >= top && y < top + h) {
        const row = [...after[y]];
        // Left and right of the box: the text behind, unchanged.
        assert.equal(row.slice(0, left).join(''), [...before[y]].slice(0, left).join(''), `row ${y} left of the box`);
        assert.equal(row.slice(left + w).join(''), [...before[y]].slice(left + w).join(''), `row ${y} right of the box`);
        // Inside the box: no text from behind shows through.
        assert.doesNotMatch(row.slice(left + 1, left + w - 1).join(''), /[x.]/, `row ${y} inside the box`);
      } else {
        assert.equal(after[y], before[y], `row ${y} outside the box`);
      }
    }
  });
}

function SettingsHost({ rows }) {
  const [s, setS] = useState({ ...SETTINGS_DEFAULTS });
  return <Settings settings={s} setSettings={setS} onClose={() => {}} theme={theme} width={92} rows={rows} providers={[]} />;
}

test('Settings: one height for every tab, so the pop-up does not jump', async () => {
  const r = render(<SettingsHost rows={50} />);
  await tick();
  const heights = [];
  for (let t = 1; t <= SETTINGS_SCHEMA.length; t++) {
    r.stdin.write(String(t));
    await tick();
    heights.push(strip(r.lastFrame()).split('\n').length);
  }
  r.unmount();
  assert.deepEqual(new Set(heights).size, 1, `heights by tab: ${heights.join(', ')}`);
  assert.equal(heights[0], SETTINGS_CHROME + SETTINGS_BODY_MAX);
});

test('Settings: body height leaves a row clear above and below on short terminals', () => {
  for (const rows of [16, 20, 24, 30]) {
    assert.ok(SETTINGS_CHROME + settingsBodyRows(rows) <= rows - 2 || settingsBodyRows(rows) === 3, `rows ${rows}`);
  }
  assert.equal(settingsBodyRows(200), SETTINGS_BODY_MAX);
});

class FakeFleet extends EventEmitter {
  constructor(liveSlots = []) {
    super();
    this.sends = [];
    this._snap = { sessionStart: Date.now(), now: Date.now(), agents: [] };
    for (let i = 1; i <= 10; i++) {
      if (liveSlots.includes(i)) {
        this._snap.agents.push({
          id: `s${i}-fake`, slot: i, status: 'idle',
          name: `repo-${i}`, model: 'claude-sonnet-4-6',
          branch: 'main', cwd: '/tmp',
          context: 1000, tokensIn: 100, tokensOut: 50,
          costSession: 0.01, costWeek: 0,
          spark: [1, 1, 1], activity: '',
          tail: [], permissionMode: 'default',
          sessionId: `uuid-${i}`,
        });
      } else {
        this._snap.agents.push({ id: `empty-${i}`, slot: i, status: 'empty', name: null, model: null });
      }
    }
  }
  snapshot() { return { ...this._snap, now: Date.now() }; }
  agentBySlot(s) { return this._snap.agents[s - 1]; }
  agentById(id) { return this._snap.agents.find((a) => a.id === id) || null; }
  setCostCap() {}
  setSlots(n) { return n; }
  killAll() {}
  launch() {}
  resume() {}
  kill() { this.sends.push('kill'); }
  send(...a) { this.sends.push(['send', ...a]); }
  broadcast(...a) { this.sends.push(['broadcast', ...a]); return { sent: 0, skipped: 0 }; }
  setSlotCostCap() { return true; }
}

test('App: Esc opens Settings in front of the grid; keys stay in Settings; Esc closes it', async () => {
  const fleet = new FakeFleet([1, 2]);
  const r = render(<App fleet={fleet} auth={{ ok: true, plan: 'mock', account: 'test', source: 'env' }} />);
  await tick(); await tick();
  const grid = strip(r.lastFrame());
  assert.match(grid, /repo-1/);

  r.stdin.write('\x1b'); await tick(60);
  const open = strip(r.lastFrame());
  assert.match(open, /⚙ SETTINGS/, 'Settings shows');
  // The grid is still drawn around the pop-up: the header's first row is
  // above it, untouched.
  assert.equal(headRow(open), headRow(grid), 'the main view stays behind the pop-up');
  const lines = open.split('\n');
  const top = lines.findIndex((l) => l.includes('┏'));
  const bottom = lines.findIndex((l) => l.includes('┗'));
  assert.ok(top > 0 && bottom > top, 'the box has rows of the main view above it');
  assert.ok(bottom < lines.length - 1, 'and below it');

  // Keys that mean something on the grid do nothing to it while Settings shows.
  for (const k of ['?', 'q', 'b', 'd', 'n']) { r.stdin.write(k); await tick(); }
  const still = strip(r.lastFrame());
  // Every other modal replaces the whole screen, so Settings still showing
  // means none of them opened.
  assert.match(still, /⚙ SETTINGS/, 'still Settings: no other modal opened');
  assert.equal(headRow(still), headRow(grid), 'the main view is still behind it');
  assert.deepEqual(fleet.sends, [], 'nothing reached a session');

  r.stdin.write('\x1b'); await tick(60);
  const closed = strip(r.lastFrame());
  assert.doesNotMatch(closed, /⚙ SETTINGS/, 'Esc closes Settings');
  assert.match(closed, /repo-1/);
  r.unmount();
});

test('App: Settings keeps its tab when the main view swaps between grid and side', async () => {
  const fleet = new FakeFleet([1]);
  const r = render(<App fleet={fleet} auth={{ ok: true, plan: 'mock', account: 'test', source: 'env' }} />);
  // ink-testing-library's stdout is 100 columns; the side layout needs 115.
  let cols = 150, rows = 44;
  Object.defineProperty(r.stdout, 'columns', { get: () => cols, configurable: true });
  Object.defineProperty(r.stdout, 'rows', { get: () => rows, configurable: true });
  r.stdout.emit('resize');
  await tick(60);

  r.stdin.write('\x1b'); await tick(60);   // Settings
  r.stdin.write('2'); await tick();        // LAYOUT tab, the Layout row
  assert.match(strip(r.lastFrame()), /▶ Layout\s+◀ grid ▶/);
  r.stdin.write('\x1b[C'); await tick(80); // → : grid → side, behind the pop-up
  let f = strip(r.lastFrame());
  assert.match(f, /SESSIONS 1/, 'the side layout now shows behind the pop-up');
  assert.match(f, /▶ Layout\s+◀ side ▶/, 'Settings kept its tab and row');

  cols = 112; rows = 34; r.stdout.emit('resize'); await tick(80); // below 115: grid
  f = strip(r.lastFrame());
  assert.doesNotMatch(f, /SESSIONS 1/, 'the grid again');
  assert.match(f, /▶ Layout\s+◀ side ▶/, 'Settings kept its tab across the resize');
  r.unmount();
});

// 0511: New Session, its Ctrl+B folder browser and `:repos` are pop-ups too.
function popupBox(frame, title) {
  const lines = frame.split('\n');
  const titleRow = lines.findIndex((l) => l.includes(title));
  assert.ok(titleRow >= 0, `${title} shows`);
  let top = titleRow; while (top > 0 && !lines[top].includes('┏')) top--;
  let bottom = titleRow; while (bottom < lines.length - 1 && !lines[bottom].includes('┗')) bottom++;
  const left = [...lines[top]].indexOf('┏');
  const right = [...lines[top]].lastIndexOf('┓');
  return { lines, top, bottom, left, right };
}
function assertCenteredOverGrid(frame, grid, title, cols = 100) {
  const b = popupBox(frame, title);
  assert.equal(headRow(frame), headRow(grid), `${title}: the header behind it is untouched`);
  assert.ok(b.top > 0 && b.bottom < b.lines.length - 1, `${title}: rows of the main view above and below it`);
  const w = b.right - b.left + 1;
  assert.ok(Math.abs(b.left - (cols - w) / 2) <= 0.5, `${title}: centered left to right (left ${b.left}, width ${w})`);
}

test('App: New Session and its Ctrl+B folder browser open as centered pop-ups; Esc closes', async () => {
  const fleet = new FakeFleet([1, 2]);
  const r = render(<App fleet={fleet} auth={{ ok: true, plan: 'mock', account: 'test', source: 'env' }} />);
  await tick(); await tick();
  const grid = strip(r.lastFrame());

  r.stdin.write('n'); await tick(80);
  assertCenteredOverGrid(strip(r.lastFrame()), grid, 'NEW SESSION');

  // Letters go to the path field, not to the grid's hotkeys.
  for (const k of ['q', 'b', 'd']) { r.stdin.write(k); await tick(); }
  let f = strip(r.lastFrame());
  assert.match(f, /NEW SESSION/);
  assert.match(f, /qbd/, 'typed into the path field');
  assert.deepEqual(fleet.sends, [], 'nothing reached a session');

  r.stdin.write('\x02'); await tick(120);  // Ctrl+B: browse folders
  assertCenteredOverGrid(strip(r.lastFrame()), grid, 'PICK REPO LOCATION');

  r.stdin.write('\x1b'); await tick(80);   // back to New Session
  assert.match(strip(r.lastFrame()), /NEW SESSION/);
  r.stdin.write('\x1b'); await tick(80);   // close
  f = strip(r.lastFrame());
  assert.doesNotMatch(f, /NEW SESSION|PICK REPO LOCATION/);
  assert.match(f, /repo-1/);
  r.unmount();
});

test('App: :repos opens the folder picker as a centered pop-up', async () => {
  const fleet = new FakeFleet([1]);
  const r = render(<App fleet={fleet} auth={{ ok: true, plan: 'mock', account: 'test', source: 'env' }} />);
  await tick(); await tick();
  const grid = strip(r.lastFrame());
  r.stdin.write(':'); await tick();
  r.stdin.write('repos'); await tick();
  r.stdin.write('\r'); await tick(120);
  // The status bar shows the command bar while typing; compare the header.
  assertCenteredOverGrid(strip(r.lastFrame()), grid, 'PICK REPO LOCATION');
  r.stdin.write('\x1b'); await tick(80);
  assert.doesNotMatch(strip(r.lastFrame()), /PICK REPO LOCATION/);
  r.unmount();
});
