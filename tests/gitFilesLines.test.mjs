// tests/gitFilesLines.test.mjs — 0514: the changes tab's git view.
//
// Pins: a wide pane shows the files left and the selected file's short diff
// right; a narrow pane shows the files only, each with +N −M (or new,
// binary, deleted); the threshold against the real pane widths; the
// selection follows its path when the list reorders; the list window
// follows the selection; every preview state says what it is; the open
// file scrolls and clamps; no row is wider than the pane and no tab or
// escape reaches the terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { gitListView, gitFileView, gitListOn, gitFileIndex, TWO_COL_MIN_W, listColW } from '../tui/side/gitFilesLines.js';
import { sidePaneW, SIDE_PANE_CHROME_COLS } from '../tui/lib/sideLayout.js';

const NOW = 1_800_000_000_000;
const F = (path, added, removed, extra = {}) => ({ path, added, removed, binary: false, untracked: false, deleted: false, mtime: 1, ...extra });
const LIST = [
  F('src/app.tsx', 9, 3),
  F('notes.txt', null, null, { untracked: true }),
  F('a/very/long/path/to/some/deeply/nested/module/file_with_long_name.go', 12, 4),
  F('img.png', 0, 0, { binary: true }),
  F('old.js', 0, 5, { deleted: true }),
];
const GIT = { state: 'ok', files: 4, added: 21, removed: 12, binary: 1, untracked: 1, untrackedMany: false, noCommits: false, list: LIST, listMany: false };
const AGENT = { cwd: '/w/proj', edits: [{ file: '/w/proj/src/app.tsx', ts: NOW - 60_000, added: 9, removed: 3, hunks: [] }] };
const PATCH = { path: 'src/app.tsx', result: { state: 'ok', hunks: [
  { oldStart: 10, newStart: 10, lines: [' import x', '-const total = items.length;', '+const total = items.filter(isVisible).length;', ' \tindented\x1b[31m red'] },
  { oldStart: 80, newStart: 80, lines: [' a', '-b', '+B', ' c'] },
] } };
const text = (r) => r.lines.map(l => l.map(p => p.text).join(''));

function fitsAll(r, W, R, label) {
  assert.ok(r.lines.length <= R, `${label}: ${r.lines.length} rows > ${R}`);
  for (const l of text(r)) {
    assert.ok(stringWidth(l) <= W, `${label}: ${stringWidth(l)} > ${W}: ${JSON.stringify(l)}`);
    assert.ok(!/[\t\x1b]/.test(l), `${label}: a tab or escape reached the row: ${JSON.stringify(l)}`);
  }
}

test('the two-column threshold against the real pane widths', () => {
  assert.equal(TWO_COL_MIN_W, 80);
  const inner = (cols, power) => sidePaneW(cols, power) - SIDE_PANE_CHROME_COLS;
  assert.ok(inner(115, false) < TWO_COL_MIN_W, '115 columns: list only');
  assert.ok(inner(150, false) >= TWO_COL_MIN_W, '150 columns: two columns');
  assert.ok(inner(180, true) >= TWO_COL_MIN_W, '180 columns with the power column: two columns');
  assert.ok(listColW(80) >= 28 && listColW(200) <= 46);
});

test('gitListOn: only a good read with files; gitFileIndex follows the path', () => {
  assert.equal(gitListOn(GIT), true);
  assert.equal(gitListOn({ ...GIT, list: [] }), false);
  assert.equal(gitListOn({ state: 'timeout' }), false);
  assert.equal(gitListOn(null), false);
  assert.equal(gitFileIndex(LIST, 0, 'img.png'), 3);
  assert.equal(gitFileIndex(LIST, 9, 'gone.js'), 4, 'a path no longer listed falls back to the index, clamped');
  assert.equal(gitFileIndex([], 3, 'x'), 0);
});

test('wide: files left, the newest file\'s short diff right, session files marked', () => {
  const r = gitListView({ agent: AGENT, git: GIT, patch: PATCH, width: 98, rows: 12, now: NOW });
  const t = text(r);
  assert.equal(r.wide, true);
  assert.match(t[0], /^CHANGES {2}git uncommitted in this folder: 4 files · \+21 −12 · 1 untracked/);
  assert.match(t[1], /this session: 1 edit in 1 file .* ● its files/);
  assert.match(t[2], /^ {2}● src\/app\.tsx +\+9 −3 │ src\/app\.tsx {2}\+9 −3$/);
  assert.match(t[3], /notes\.txt +new │/);
  assert.match(t[5], /img\.png +binary │/);
  assert.match(t[6], /old\.js +−5 deleted │/);
  assert.ok(t.some(l => /│ +− const total = items\.length;/.test(l)), 'the removed line');
  assert.ok(t.some(l => /│ +\+ const total = items\.filter/.test(l)), 'the added line');
  assert.ok(!t.some(l => l.startsWith('▸')), 'browse mode shows no selection');
  fitsAll(r, 98, 12, 'wide');
});

test('narrow: the files only, each with its counts; ↵ hint lives in the footer', () => {
  const r = gitListView({ agent: AGENT, git: GIT, patch: PATCH, width: 63, rows: 12, stepped: true, file: 1, now: NOW });
  const t = text(r);
  assert.equal(r.wide, false);
  assert.ok(!t.some(l => l.includes('│')), 'no preview column');
  assert.match(t[2], /src\/app\.tsx +\+9 −3$/);
  assert.match(t[3], /^▸ {3}notes\.txt +new$/, 'the selection shows when stepped in');
  assert.ok(r.lines[3].some(p => p.inverse && p.text === 'notes.txt'));
  assert.match(t[4], /file_with_long_name\.go +\+12 −4$/, 'a long path is cut from the left; the name stays');
  assert.deepEqual([r.files, r.file, r.paths[1]], [5, 1, 'notes.txt']);
  fitsAll(r, 63, 12, 'narrow');
});

test('the selection stays on its file when the list reorders; the window follows it', () => {
  const reordered = { ...GIT, list: [LIST[3], LIST[0], LIST[1], LIST[2], LIST[4]] };
  const r = gitListView({ agent: AGENT, git: reordered, width: 63, rows: 12, stepped: true, file: 0, filePath: 'img.png', now: NOW });
  assert.equal(r.file, 0);
  const r2 = gitListView({ agent: AGENT, git: GIT, width: 63, rows: 12, stepped: true, file: 0, filePath: 'img.png', now: NOW });
  assert.equal(r2.file, 3);
  const many = { ...GIT, list: Array.from({ length: 40 }, (_, i) => F(`f${String(i).padStart(2, '0')}.js`, i, 0)) };
  const w = gitListView({ agent: AGENT, git: many, width: 63, rows: 10, stepped: true, file: 30, now: NOW });
  const t = text(w);
  assert.ok(t.some(l => /^▸ {1}f30\.js/.test(l)), 'the selected file shows');
  assert.match(t.at(-1), /^ {2}\d+–\d+ of 40 files$/);
  assert.equal(w.page, 7, '10 rows − 2 head − 1 position row');
  fitsAll(w, 63, 10, 'windowed');
  const capped = gitListView({ agent: AGENT, git: { ...many, listMany: true }, width: 63, rows: 10, now: NOW });
  assert.match(text(capped).at(-1), /of 40\+ files/);
});

test('every preview state says what it is', () => {
  const at = (result, path = 'src/app.tsx') => text(gitListView({ agent: AGENT, git: GIT, patch: result && { path, result }, width: 98, rows: 8, now: NOW })).join('\n');
  assert.match(at(null), /reading…/);
  assert.match(at({ state: 'ok', hunks: [] }, 'other.js'), /reading…/, 'a diff for another file is not shown');
  assert.match(at({ state: 'timeout' }), /could not read the diff: git timed out/);
  assert.match(at({ state: 'ok', hunks: [], binary: true }), /binary file · no lines to show/);
  assert.match(at({ state: 'ok', hunks: [], special: 'a symbolic link' }), /a symbolic link · not shown/);
  assert.match(at({ state: 'ok', hunks: [] }), /no line changes/);
  const big = { state: 'ok', cut: true, hunks: [{ oldStart: 1, newStart: 1, lines: Array.from({ length: 50 }, (_, i) => `+l${i}`) }] };
  assert.match(at(big), /… \d+ more lines/);
});

test('open: one file\'s whole diff, numbered when wide, scrolled and clamped', () => {
  const r = gitFileView({ agent: AGENT, git: GIT, patch: PATCH, width: 98, rows: 6, file: 0 });
  const t = text(r);
  assert.match(t[0], /^‹ 1\/5 › {2}src\/app\.tsx {2}\+9 −3 +lines 1–5 of 9$/);
  assert.match(t[1], /^ +10 {3}import x$/);
  assert.match(t[2], /^ +11 − const total = items\.length;$/);
  assert.equal(r.total, 9, "4 lines, a gap row, 4 lines");
  const end = gitFileView({ agent: AGENT, git: GIT, patch: PATCH, width: 98, rows: 6, scroll: 99 });
  assert.equal(end.scroll, 4, 'scroll clamps to the last page');
  const narrow = gitFileView({ agent: AGENT, git: GIT, patch: PATCH, width: 50, rows: 6 });
  assert.match(text(narrow)[1], /^ {4}import x$/, 'no numbers under 70 columns');
  assert.match(text(gitFileView({ agent: AGENT, git: { ...GIT, list: [] }, width: 60, rows: 4 })).join('\n'), /nothing uncommitted now · Esc back to the files/);
  fitsAll(r, 98, 6, 'open');
});

test('no row is wider than the pane, at any size', () => {
  for (const W of [10, 20, 40, 63, 79, 80, 81, 98, 127, 160]) {
    for (const R of [1, 2, 3, 5, 8, 20]) {
      for (const stepped of [false, true]) {
        fitsAll(gitListView({ agent: AGENT, git: GIT, patch: PATCH, width: W, rows: R, stepped, file: 2, now: NOW }), W, R, `list ${W}×${R}`);
      }
      fitsAll(gitFileView({ agent: AGENT, git: GIT, patch: PATCH, width: W, rows: R, file: 0 }), W, R, `open ${W}×${R}`);
    }
  }
});
