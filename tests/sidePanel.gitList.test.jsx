// tests/sidePanel.gitList.test.jsx — 0514: the changes tab's git view, in
// the whole app, on a real temporary repo.
//
// Pins: on the changes tab a session whose folder has uncommitted files
// shows them as a list; a wide pane shows the newest file's diff beside the
// list, a narrow pane shows the list only; ↵ steps in, ↓ moves the file
// selection (not the card); ↵ opens the file's whole diff; Esc goes back to
// the files, Esc again back to the cards without opening settings; the
// frame fits the terminal with the git view on screen.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, realpathSync, utimesSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import stringWidth from 'string-width';

const SCRATCH = process.env.MC_TEST_SCRATCH || tmpdir();
const CFG = join(SCRATCH, 'mc-0514-gitlist');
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

// A repo with a changed file (newest), an untracked file, and a deleted one.
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
const REPO = realpathSync(mkdtempSync(join(SCRATCH, 'mc-0514-repo-')));
git(REPO, 'init', '-q');
writeFileSync(join(REPO, 'alpha.txt'), Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
writeFileSync(join(REPO, 'gone.txt'), 'bye\n');
git(REPO, 'add', '.'); git(REPO, 'commit', '-q', '-m', 'init');
writeFileSync(join(REPO, 'alpha.txt'), Array.from({ length: 60 }, (_, i) => (i % 10 === 4 ? `CHANGED ${i + 1}` : `line ${i + 1}`)).join('\n') + '\n');
utimesSync(join(REPO, 'alpha.txt'), 2_000_000_000, 2_000_000_000);
writeFileSync(join(REPO, 'beta notes.txt'), 'new one\nnew two\n');
utimesSync(join(REPO, 'beta notes.txt'), 1_900_000_000, 1_900_000_000);
unlinkSync(join(REPO, 'gone.txt'));

async function boot(cols, rows, prep = () => {}) {
  const fleet = new FakeFleet([2, 3]);
  const [a2, a3] = [fleet.agentBySlot(2), fleet.agentBySlot(3)];
  a2.cwd = REPO;
  a2.edits = [];
  a3.cwd = '/nonexistent-mc-0514/beta';
  a3.edits = [];
  prep(a2, a3);
  const stdout = new Stdout(cols, rows), stdin = new Stdin(), stderr = new Stderr();
  const inst = render(React.createElement(App, { fleet, auth: AUTH }),
    { stdout, stdin, stderr, debug: true, exitOnCtrlC: false, patchConsole: false });
  await tick(); await tick(); await tick(60);
  const frame = () => strip(stdout.last).replace(/\n$/, '');
  const press = async (k, wait = 80) => { stdin.write(k); await tick(wait); };
  // Wait for git: a summary read after 400 ms, a file's diff 150 ms after it.
  const until = async (re, label) => {
    for (let i = 0; i < 60; i++) { if (re.test(frame())) return; await tick(50); }
    assert.fail(`${label}: never matched ${re}\n${frame()}`);
  };
  return { frame, press, until, done: async () => { inst.unmount(); await tick(10); } };
}

function fits(frame, cols, rows, label) {
  const lines = frame.split('\n');
  assert.ok(lines.length <= rows, `${label}: ${lines.length} rows on a ${rows}-row terminal`);
  for (const [i, l] of lines.entries()) {
    const w = stringWidth(l.replace(/\s+$/, ''));
    assert.ok(w <= cols - 1, `${label}: row ${i} is ${w} wide on ${cols} columns: ${JSON.stringify(l)}`);
  }
}

const DOWN = '\x1b[B', ESC = '\x1b', TAB = '\t', ENTER = '\r';

test('wide: files with the newest file\'s diff beside them; ↵ ↓ ↵ Esc Esc', async () => {
  const app = await boot(150, 40);
  try {
    await app.press(TAB); await app.press(TAB);
    await app.until(/git uncommitted in this folder: 2 files/, 'the git list');
    await app.until(/\+ CHANGED 5/, 'the preview of the newest file');
    let f = app.frame();
    assert.match(f, /alpha\.txt +\+6 −6 │ alpha\.txt {2}\+6 −6/, 'the newest file first, its diff on the right');
    assert.match(f, /beta notes\.txt +new │/);
    assert.match(f, /gone\.txt +−1 deleted │/);
    assert.match(f, /↵ step in to pick a file/);

    await app.press(ENTER);
    f = app.frame();
    assert.match(f, /─ READ ─/);
    assert.match(f, /▸ alpha\.txt/, 'the selection shows');
    assert.match(f, /pick a file · ↵ open/, 'the status bar says what the keys do');

    await app.press(DOWN);
    await app.until(/│ beta notes\.txt {2}new · untracked/, 'the preview follows the selection');
    await app.until(/\+ new two/, 'the untracked file\'s lines');
    f = app.frame();
    assert.match(f, /▸ beta notes\.txt/, '↓ moved the file selection');
    assert.match(f, /─ READ ─ +\[2\] repo-2/, 'not the card selection');

    await app.press(ENTER);
    await app.until(/‹ 2\/3 › {2}beta notes\.txt/, 'the open file');
    f = app.frame();
    assert.match(f, /1 \+ new one/, 'numbered lines, full width');
    assert.match(f, /Esc back to the files/);
    assert.match(f, /Esc back to files ┃/, 'the pane corner says where Esc goes');

    await app.press(ESC);
    f = app.frame();
    assert.match(f, /─ READ ─/, 'Esc closes the file, still reading');
    assert.match(f, /▸ beta notes\.txt/, 'back on the same file');

    await app.press(ESC);
    f = app.frame();
    assert.match(f, /─ LIST ─/, 'Esc again goes back to the cards');
    assert.match(f, /│ SESSIONS \d/, 'and does not open settings');
  } finally { await app.done(); }
});

test('narrow: the files only, each with its counts; ↵ ↵ opens the first file', async () => {
  const app = await boot(115, 30);
  try {
    await app.press(TAB); await app.press(TAB);
    await app.until(/git uncommitted in this folder: 2 files/, 'the git list');
    await app.press('', 400);
    const f = app.frame();
    assert.match(f, /alpha\.txt +\+6 −6 *│/, 'counts at the end of the row, then the pane border');
    assert.ok(!/new │ /.test(f) && !/\+6 −6 │ alpha/.test(f), 'no preview column');
    await app.press(ENTER);
    await app.press(ENTER);
    await app.until(/‹ 1\/3 › {2}alpha\.txt/, 'the open file');
    await app.until(/ {2}\+ CHANGED 5/, 'its diff, unnumbered under 70 columns');
  } finally { await app.done(); }
});

for (const [cols, rows] of [[115, 24], [180, 24], [200, 50]]) {
  test(`git view ${cols}×${rows}: browse, list and open fit, last column blank`, async () => {
    const app = await boot(cols, rows);
    try {
      await app.press(TAB); await app.press(TAB);
      await app.until(/git uncommitted in this folder/, 'the git list');
      await app.press('', 400);
      fits(app.frame(), cols, rows, 'browse');
      await app.press(ENTER);
      fits(app.frame(), cols, rows, 'list');
      await app.press(ENTER);
      await app.until(/‹ 1\/3 ›/, 'open');
      fits(app.frame(), cols, rows, 'open');
      await app.press('\x1b[6~');
      fits(app.frame(), cols, rows, 'open, paged');
    } finally { await app.done(); }
  });
}

// 0515: the side cards show each session's own health where the MCP chip was.
test('side cards: each session shows its own health dot, and no MCP chip', async () => {
  const mcp = [{ name: 'docs', state: 'connected', tools: 3 }, { name: 'gh', state: 'failed', tools: 0 }];
  const ui = await boot(150, 40, (a2, a3) => {
    a2.health = { score: 82.4, verdict: 'HEALTHY — converging, debt under control', verdictWord: 'HEALTHY', arrow: '↑' };
    a3.health = { score: 41, verdict: 'AT RISK — multiple weak dimensions, review before continuing', verdictWord: 'AT RISK', arrow: '↓' };
    a2.mcp = mcp; a3.mcp = mcp;
  });
  try {
    const cards = ui.frame().split('\n').map((l) => l.slice(0, 46)).join('\n');
    assert.match(cards, /●82↑/, 'slot 2 health');
    assert.match(cards, /●41↓/, 'slot 3 health');
    assert.doesNotMatch(cards, /mcp \d+✓/, 'the MCP chip is gone from the cards');
  } finally { await ui.done(); }
});
