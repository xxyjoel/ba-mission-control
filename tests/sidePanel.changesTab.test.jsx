// tests/sidePanel.changesTab.test.jsx — 0505: the changes tab, in the whole
// app.
//
// Pins: Tab goes session → details → changes → session; on the changes tab
// ↑↓ still move between cards and the pane follows; ↵ steps in to read
// (status bar READ), where ↑↓ scroll, → changes file, and Esc steps back
// without opening settings; q and digits do nothing while reading; the
// frame fits the terminal and leaves the last column blank, in browse and
// read mode, at the smallest side sizes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import stringWidth from 'string-width';

const CFG = join(process.env.MC_TEST_SCRATCH || tmpdir(), 'mc-0505-changes');
mkdirSync(CFG, { recursive: true });
process.env.MC_CONFIG_DIR = CFG;
writeFileSync(join(CFG, 'settings.json'), JSON.stringify({ layout: 'side', powerColumn: 'on' }));

const React = await import('react');
const { render } = await import('ink');
const { default: App } = await import('../tui/App.jsx');
const { FakeFleet, strip, tick } = await import('./lib/fakeFleet0408.js');

class Stdout extends EventEmitter {
  constructor(columns, rows) { super(); this.columns = columns; this.rows = rows; this.last = ''; }
  write = (f) => { this.last = f; };
}
class Stderr extends EventEmitter { write = () => {}; }
class Stdin extends EventEmitter {
  isTTY = true; data = null;
  write = (d) => { this.data = d; this.emit('readable'); this.emit('data', d); };
  setEncoding() {} setRawMode() {} resume() {} pause() {} ref() {} unref() {}
  read = () => { const d = this.data; this.data = null; return d; };
}
const AUTH = { ok: true, plan: 'mock', account: 'test', source: 'env' };
const NOW = Date.now();
const edit = (file, n, ago) => ({
  file, ts: NOW - ago, created: false, cut: false, userModified: false, added: n, removed: 1,
  hunks: [{ oldStart: 1, newStart: 1, lines: ['-old line', ...Array.from({ length: n }, (_, i) => `+line ${i + 1} of ${file.split('/').pop()}`)] }],
});

async function boot(cols, rows) {
  const fleet = new FakeFleet([2, 3]);
  const [a2, a3] = [fleet.agentBySlot(2), fleet.agentBySlot(3)];
  // A folder that does not exist: the git row reads "folder unknown" and no
  // git process starts.
  a2.cwd = '/nonexistent-mc-0505/alpha';
  a3.cwd = '/nonexistent-mc-0505/beta';
  a2.edits = [edit('/nonexistent-mc-0505/alpha/one.js', 40, 120_000), edit('/nonexistent-mc-0505/alpha/two.js', 3, 60_000)];
  a3.edits = [edit('/nonexistent-mc-0505/beta/three.js', 2, 30_000)];
  const stdout = new Stdout(cols, rows), stdin = new Stdin(), stderr = new Stderr();
  const inst = render(React.createElement(App, { fleet, auth: AUTH }),
    { stdout, stdin, stderr, debug: true, exitOnCtrlC: false, patchConsole: false });
  await tick(); await tick(); await tick(60);
  const frame = () => strip(stdout.last).replace(/\n$/, '');
  const press = async (k) => { stdin.write(k); await tick(80); };
  return { frame, press, done: async () => { inst.unmount(); await tick(10); } };
}

function fits(frame, cols, rows, label) {
  const lines = frame.split('\n');
  assert.ok(lines.length <= rows, `${label}: ${lines.length} rows on a ${rows}-row terminal`);
  for (const [i, l] of lines.entries()) {
    const w = stringWidth(l.replace(/\s+$/, ''));
    assert.ok(w <= cols - 1, `${label}: row ${i} is ${w} wide on ${cols} columns: ${JSON.stringify(l)}`);
  }
}

const UP = '\x1b[A', DOWN = '\x1b[B', RIGHT = '\x1b[C', ESC = '\x1b', TAB = '\t', ENTER = '\r';

test('Tab cycles three tabs; on changes, ↑↓ move between cards and the pane follows', async () => {
  const app = await boot(130, 40);
  try {
    assert.match(app.frame(), /live view · ↵ to type into this session · Tab → details/);
    await app.press(TAB);
    assert.match(app.frame(), /Tab → changes · ↵ to type into this session/);
    assert.match(app.frame(), /CHANGES +Tab → the changes tab .*\n.*2 edits in 2 files/, 'details carries the one-line summary');
    await app.press(TAB);
    let f = app.frame();
    assert.match(f, /↑↓ another session · ↵ step in to read · Tab → session/);
    assert.match(f, /two\.js/);
    // The git row is read a moment after the tab shows (GIT_DELAY_MS).
    for (let i = 0; i < 30 && !/git folder unknown/.test(app.frame()); i++) await tick(100);
    f = app.frame();
    assert.match(f, /git folder unknown/);
    assert.match(f, /─ LIST ─/);
    await app.press(DOWN);
    f = app.frame();
    assert.match(f, /three\.js/, 'the pane follows the selection');
    assert.doesNotMatch(f, /two\.js/);
    await app.press(UP);
    await app.press(TAB);
    assert.match(app.frame(), /live view · ↵ to type into this session/, 'and back to session');
  } finally { await app.done(); }
});

test('↵ on changes steps in to read; ↑↓ scroll, → file, Esc back, other keys ignored', async () => {
  const app = await boot(130, 40);
  try {
    await app.press(TAB); await app.press(TAB);
    await app.press(ENTER);
    let f = app.frame();
    assert.match(f, /─ READ ─/, 'the status bar says read');
    assert.match(f, /Esc back to the list/);
    assert.match(f, /two\.js {2}1 edit by this session/, 'the newest file first');
    await app.press(RIGHT);
    f = app.frame();
    assert.match(f, /one\.js {2}1 edit by this session .* lines 1–\d+ of 42/);
    await app.press(DOWN); await app.press(DOWN);
    assert.match(app.frame(), /lines 3–\d+ of 42/, '↓ scrolls, not the card selection');
    await app.press('q');
    await app.press('3');
    f = app.frame();
    assert.match(f, /─ READ ─/, 'q and digits are ignored while reading');
    assert.match(f, /│ SESSIONS \d/, 'no modal replaced the view');
    await app.press(ESC);
    f = app.frame();
    assert.match(f, /─ LIST ─/, 'Esc steps back to the list');
    assert.match(f, /│ SESSIONS \d/, 'and does not open settings');
    assert.match(f, /↵ step in to read/, 'still on the changes tab');
  } finally { await app.done(); }
});

for (const [cols, rows] of [[115, 24], [180, 24], [200, 50]]) {
  test(`changes tab ${cols}×${rows}: browse and read fit, last column blank`, async () => {
    const app = await boot(cols, rows);
    try {
      await app.press(TAB); await app.press(TAB);
      fits(app.frame(), cols, rows, 'browse');
      await app.press(ENTER);
      fits(app.frame(), cols, rows, 'read');
      assert.match(app.frame(), /─ READ ─/);
      await app.press(RIGHT); await app.press('\x1b[6~');
      fits(app.frame(), cols, rows, 'read, paged');
    } finally { await app.done(); }
  });
}
