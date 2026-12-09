// tests/changesLines.test.mjs — 0505: the changes tab's rows.
//
// Pins: every row fits the pane's width and the list fits its rows, at every
// size, in browse and read mode; code from a file cannot reach the terminal
// as an escape sequence; line numbers go under 70 columns; read mode clamps
// its file and scroll; the summary and git rows never turn "unknown" or a
// failure into 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import {
  changesBrowse, changesRead, summaryParts, gitParts, changedFiles, hunkRows, relPath, fitPath, NUM_MIN_W,
} from '../tui/side/changesLines.js';
import { cleanCodeLine } from '../tui/lib/format.js';

const textOf = (parts) => parts.map(p => p.text).join('');
const NOW = Date.parse('2026-12-09T18:00:00Z');
const hunk = (start, lines) => ({ oldStart: start, newStart: start, lines });
const edit = (file, hunks, ago, extra = {}) => {
  const all = hunks.flatMap(h => h.lines);
  return { file, ts: NOW - ago, created: false, cut: false, userModified: false,
    added: all.filter(l => l[0] === '+').length, removed: all.filter(l => l[0] === '-').length, hunks, ...extra };
};
const EVIL = 'x = 1;\x1b]52;c;ZXZpbA==\x07\x1b[2J\rcarriage\tTAB\x07bell 世界';
const EDITS = [
  edit('/w/app/src/old.js', [hunk(1, ['+a', '+b'])], 900_000),
  edit('/w/app/src/app.tsx', [hunk(40, [' const a = 1;', ' const b = 2;', '-const total = items.length;', '+const total = items.filter(isVisible).length;', ' x', ' y', ' z', '-' + EVIL, '+fixed'])], 120_000),
  edit('/w/app/src/app.tsx', [hunk(5, ['+import x from "y";']), hunk(90, [' keep', '+' + 'L'.repeat(500)])], 60_000, { userModified: true }),
  edit('/home/elsewhere/notes.md', [hunk(1, ['+new'])], 30_000, { created: true }),
];
const AGENT = { cwd: '/w/app', edits: EDITS, editsSkipped: 1 };
const GIT = { state: 'ok', files: 4, added: 52, removed: 20, untracked: 2 };

test('browse: every row fits, at every width and height', () => {
  for (let w = 10; w <= 230; w += 7) {
    for (const rows of [1, 2, 3, 5, 8, 12, 15, 31, 61]) {
      const { lines } = changesBrowse({ agent: AGENT, git: GIT, width: w, rows, now: NOW });
      assert.ok(lines.length <= rows, `${lines.length} rows in ${rows} at width ${w}`);
      for (const l of lines) assert.ok(stringWidth(textOf(l)) <= w, `width ${w}: ${JSON.stringify(textOf(l))}`);
    }
  }
});

test('read: every row fits, at every width, height, file and scroll', () => {
  for (let w = 10; w <= 230; w += 11) {
    for (const rows of [1, 2, 3, 6, 15, 41]) {
      for (const file of [-1, 0, 1, 2, 9]) {
        for (const scroll of [-5, 0, 3, 999]) {
          const r = changesRead({ agent: AGENT, git: GIT, width: w, rows, file, scroll, now: NOW });
          assert.ok(r.lines.length <= rows);
          for (const l of r.lines) assert.ok(stringWidth(textOf(l)) <= w, `width ${w}: ${JSON.stringify(textOf(l))}`);
          assert.ok(r.file >= 0 && r.file < r.files, 'the file index is clamped');
          assert.ok(r.scroll >= 0 && r.scroll <= Math.max(0, r.total - r.page), 'the scroll is clamped');
        }
      }
    }
  }
});

test('code cannot reach the terminal as an escape sequence', () => {
  const all = [
    ...changesBrowse({ agent: AGENT, git: GIT, width: 200, rows: 60, now: NOW }).lines,
    ...changesRead({ agent: AGENT, git: GIT, width: 200, rows: 60, file: 1, now: NOW }).lines,
  ].map(textOf).join('\n');
  assert.ok(all.includes('carriage  TAB'), 'the tab is two spaces and the text is kept');
  assert.doesNotMatch(all, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, 'no control character left');
  assert.doesNotMatch(all, /ZXZpbA/, 'the clipboard payload is gone');
  assert.equal(cleanCodeLine('\t\tif (a) {'), '    if (a) {', 'indentation is kept');
});

test('line numbers show from 70 columns and go below', () => {
  const wide = changesBrowse({ agent: AGENT, git: GIT, width: NUM_MIN_W, rows: 40, now: NOW }).lines.map(textOf);
  const narrow = changesBrowse({ agent: AGENT, git: GIT, width: NUM_MIN_W - 1, rows: 40, now: NOW }).lines.map(textOf);
  assert.ok(wide.some(l => /^ +42 \+ const total/.test(l)), wide.join('\n'));
  assert.ok(narrow.some(l => /^ {2}\+ const total/.test(l)), narrow.join('\n'));
  assert.ok(!narrow.some(l => /^ +42 /.test(l)));
});

test('browse: newest first; what does not fit folds into one row', () => {
  const lines = changesBrowse({ agent: AGENT, git: GIT, width: 100, rows: 12, now: NOW }).lines.map(textOf);
  assert.match(lines[0], /^CHANGES {2}4 edits in 3 files · \+\d+ −\d+ · last 30s ago · 1 edit too large to show/);
  assert.match(lines[1], /git uncommitted in this folder: 4 files · \+52 −20 · 2 untracked/);
  assert.match(lines[2], /~\/|notes\.md/, 'the newest edit is first');
  assert.ok(lines.some(l => /\+ \d+ older edits? · ↵ to read/.test(l)), lines.join('\n'));
  // Each edit shown has its header and at least one line of code.
  const heads = lines.map((l, i) => (/^ {2}\S.* · \d+[smhd]\S* ago/.test(l) ? i : -1)).filter(i => i >= 0);
  assert.ok(heads.length >= 2, lines.join('\n'));
  for (const i of heads) assert.match(lines[i + 1] || '', /^ +\d+ [+−] |^ +\d+ {3}/, `a code line after: ${lines[i]}`);
});

test('read: one file at a time, its edits newest first, with the range', () => {
  const files = changedFiles(EDITS);
  assert.deepEqual(files.map(f => f.file), ['/home/elsewhere/notes.md', '/w/app/src/app.tsx', '/w/app/src/old.js']);
  const r = changesRead({ agent: AGENT, git: GIT, width: 120, rows: 8, file: 1, scroll: 0, now: NOW });
  const t = r.lines.map(textOf);
  assert.match(t[1], /^src\/app\.tsx {2}2 edits by this session · \+\d+ −\d+ +lines 1–6 of \d+$/);
  assert.match(t[2], /^edit 1m ago · 2 hunks · changed by you before it was accepted/);
  const end = changesRead({ agent: AGENT, git: GIT, width: 120, rows: 8, file: 1, scroll: 999, now: NOW });
  assert.equal(end.scroll, end.total - end.page);
});

test('read with no edits says so, and Esc is named', () => {
  const r = changesRead({ agent: { cwd: '/w', edits: [] }, git: GIT, width: 80, rows: 10, now: NOW });
  assert.equal(r.files, 0);
  assert.ok(r.lines.map(textOf).some(l => /nothing to read · Esc back/.test(l)));
});

test('summary and git rows: unknown and failures are said, never 0', () => {
  assert.equal(textOf(summaryParts({}, NOW)), 'not read yet');
  assert.equal(textOf(summaryParts({ edits: [] }, NOW)), 'no edits by this session yet');
  assert.equal(textOf(gitParts(null)), 'git checking…');
  for (const [state, want] of [['not-repo', 'not a repository'], ['timeout', 'timed out'], ['no-git', 'not installed'], ['no-folder', 'folder unknown'], ['failed', 'failed'], ['weird', 'failed']]) {
    const t = textOf(gitParts({ state }));
    assert.ok(t.includes(want), `${state}: ${t}`);
    assert.doesNotMatch(t, /\b0\b/);
  }
  assert.equal(textOf(gitParts({ state: 'ok', files: 0, added: 0, removed: 0, untracked: 0 })), 'git nothing uncommitted in this folder');
  assert.match(textOf(gitParts({ state: 'ok', files: 3, added: 1, removed: 2, untracked: 0, untrackedMany: true, noCommits: true })),
    /no commits yet · uncommitted in this folder: 3 files · \+1 −2 · many untracked/);
});

test('hunk rows number old lines for removals and new lines for the rest', () => {
  const rows = hunkRows({ oldStart: 10, newStart: 12, lines: [' a', '-b', '+c', '+d', ' e'] });
  assert.deepEqual(rows.map(r => `${r.sign}${r.num}`), [' 12', '−11', '+13', '+14', ' 15']);
  const ctx = hunkRows({ oldStart: 1, newStart: 1, lines: [' 1', ' 2', ' 3', '+x', ' 4', ' 5', ' 6', ' 7', '-y', ' 8'] }, 1);
  assert.deepEqual(ctx.map(r => (r.gap ? `gap${r.num}` : r.sign)), [' ', '+', ' ', 'gap8', ' ', '−', ' ']);
});

test('paths: relative inside the folder, the file name kept when cut', () => {
  assert.equal(relPath('/w/app/src/a.js', '/w/app/'), 'src/a.js');
  assert.equal(relPath('/other/a.js', '/w/app'), '/other/a.js');
  const cut = fitPath('very/long/path/to/the/file.js', 12);
  assert.ok(cut.startsWith('…') && cut.endsWith('file.js') && stringWidth(cut) <= 12, cut);
});

test('read: the view stays on its file when a new edit reorders the list', () => {
  const r1 = changesRead({ agent: AGENT, git: GIT, width: 120, rows: 10, file: 1, now: NOW });
  assert.equal(r1.paths[r1.file], '/w/app/src/app.tsx');
  const moved = { ...AGENT, edits: [...EDITS, edit('/w/app/src/zzz.js', [hunk(1, ['+q'])], 1_000)] };
  const r2 = changesRead({ agent: moved, git: GIT, width: 120, rows: 10, file: 1, filePath: '/w/app/src/app.tsx', now: NOW });
  assert.equal(r2.file, 2, 'its index moved');
  assert.match(r2.lines.map(textOf)[1], /^src\/app\.tsx /, 'the same file shows');
  const gone = changesRead({ agent: AGENT, git: GIT, width: 120, rows: 10, file: 0, filePath: '/w/none.js', now: NOW });
  assert.equal(gone.file, 0, 'a file no longer listed falls back to the index');
});
