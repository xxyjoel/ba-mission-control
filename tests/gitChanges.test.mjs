// tests/gitChanges.test.mjs — 0505: the changes tab's git row.
//
// Pins: a real temporary repo reads its uncommitted files, lines and
// untracked count; a binary file counts as a file without line numbers; a
// repo with no commits still reads; a folder that is not a repo, or that is
// missing, says so — a failure is never a clean 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gitChangeSummary, parseNumstat } from '../server/gitChanges.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
const fresh = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'mc-git-')));
  git(d, 'init', '-q');
  return d;
};

test('parseNumstat adds up lines and counts binary files apart', () => {
  assert.deepEqual(parseNumstat('3\t1\ta.js\n-\t-\timg.png\n10\t0\tb.js\n'), { files: 3, added: 13, removed: 1, binary: 1 });
  assert.deepEqual(parseNumstat(''), { files: 0, added: 0, removed: 0, binary: 0 });
});

test('a repo with changes: files, lines and untracked', async () => {
  const d = fresh();
  writeFileSync(join(d, 'a.txt'), 'one\ntwo\nthree\n');
  writeFileSync(join(d, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]));
  git(d, 'add', '.'); git(d, 'commit', '-q', '-m', 'init');
  writeFileSync(join(d, 'a.txt'), 'one\nTWO\nthree\nfour\n');
  writeFileSync(join(d, 'bin.dat'), Buffer.from([0, 9, 9, 9, 0, 255]));
  writeFileSync(join(d, 'new1.txt'), 'x');
  writeFileSync(join(d, 'new2.txt'), 'y');
  const r = await gitChangeSummary(d);
  assert.equal(r.state, 'ok');
  assert.equal(r.files, 2);
  assert.equal(r.added, 2);
  assert.equal(r.removed, 1);
  assert.equal(r.binary, 1);
  assert.equal(r.untracked, 2);
  assert.equal(r.noCommits, false);
});

test('a clean repo reads as nothing uncommitted', async () => {
  const d = fresh();
  writeFileSync(join(d, 'a.txt'), 'one\n');
  git(d, 'add', '.'); git(d, 'commit', '-q', '-m', 'init');
  const r = await gitChangeSummary(d);
  assert.deepEqual([r.state, r.files, r.untracked], ['ok', 0, 0]);
});

test('a repo with no commits yet still reads (staged and untracked)', async () => {
  const d = fresh();
  writeFileSync(join(d, 'staged.txt'), 'a\nb\n');
  git(d, 'add', 'staged.txt');
  writeFileSync(join(d, 'loose.txt'), 'c');
  const r = await gitChangeSummary(d);
  assert.equal(r.state, 'ok');
  assert.equal(r.noCommits, true);
  assert.equal(r.files, 1);
  assert.equal(r.added, 2);
  assert.equal(r.untracked, 1);
});

test('not a repo, a missing folder or no folder: said by name, never 0', async () => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'mc-nogit-')));
  const r1 = await gitChangeSummary(plain);
  assert.equal(r1.state, 'not-repo');
  assert.equal(r1.files, undefined);
  assert.equal((await gitChangeSummary(join(plain, 'gone'))).state, 'no-folder');
  assert.equal((await gitChangeSummary('')).state, 'no-folder');
  assert.equal((await gitChangeSummary(null)).state, 'no-folder');
});

// ── 0514: the file list and one file's diff ─────────────────────────────
import { mkdirSync, unlinkSync, symlinkSync, utimesSync } from 'node:fs';
import { execFileSync as run0514 } from 'node:child_process';
import { gitFilePatch, parsePatch, parseNumstatZ, PATCH_MAX_LINES } from '../server/gitChanges.mjs';

const at = (d, rel, secs) => utimesSync(join(d, rel), secs, secs);

test('parseNumstatZ: a path with a tab or a newline stays whole; binary reads as 0/0', () => {
  const out = parseNumstatZ('3\t1\ta b.js\0-\t-\timg.png\0' + '2\t0\tweird\tname\nx.txt\0');
  assert.deepEqual(out.map(e => e.path), ['a b.js', 'img.png', 'weird\tname\nx.txt']);
  assert.deepEqual(out.map(e => [e.added, e.removed, e.binary]), [[3, 1, false], [0, 0, true], [2, 0, false]]);
  // A cut-off output: the half-written last record is dropped, not read as a file.
  const cut = '1\t0\ta.js\0' + '2\t0\tsrc/half-writ';
  assert.deepEqual(parseNumstatZ(cut, { cut: true }).map(e => e.path), ['a.js']);
  assert.deepEqual(parseNumstatZ('', { cut: true }), []);
  assert.deepEqual(parseNumstatZ('2\t0\tno-nul-at-all', { cut: true }), []);
});

test('parsePatch: hunks, numbers, no-newline marker, flags; header lines after a hunk are not code', () => {
  const text = [
    'diff --git a/x.js b/x.js', 'index 1..2 100644', '--- a/x.js', '+++ b/x.js',
    '@@ -1,3 +1,3 @@', ' one', '-two', '+TWO', ' three',
    '@@ -10 +10,2 @@', '-ten', '+TEN', '+eleven', '\\ No newline at end of file',
    'diff --git a/y.js b/y.js', '--- a/y.js', '+++ b/y.js', '',
  ].join('\n');
  const p = parsePatch(text);
  assert.equal(p.hunks.length, 2);
  assert.deepEqual(p.hunks[0], { oldStart: 1, newStart: 1, lines: [' one', '-two', '+TWO', ' three'] });
  assert.deepEqual(p.hunks[1], { oldStart: 10, newStart: 10, lines: ['-ten', '+TEN', '+eleven'] });
  assert.equal(parsePatch('new file mode 100644\n@@ -0,0 +1 @@\n+a\n').created, true);
  assert.equal(parsePatch('deleted file mode 100644\n@@ -1 +0,0 @@\n-a\n').deleted, true);
  assert.equal(parsePatch('Binary files a/i.png and b/i.png differ\n').binary, true);
  const big = parsePatch(`@@ -1,0 +1,${PATCH_MAX_LINES + 5} @@\n` + Array.from({ length: PATCH_MAX_LINES + 5 }, (_, i) => `+l${i}`).join('\n') + '\n');
  assert.equal(big.hunks[0].lines.length, PATCH_MAX_LINES);
  assert.equal(big.cut, true);
});

test('the list: every kind of change, newest first, deleted last; odd names', async () => {
  const d = fresh();
  for (const f of ['mod.txt', 'gone.txt', 'old.txt', '-dash.txt', 'star*.txt', 'sp ace.txt']) writeFileSync(join(d, f), 'a\nb\n');
  git(d, 'add', '.'); git(d, 'commit', '-q', '-m', 'init');
  writeFileSync(join(d, 'mod.txt'), 'a\nB\nc\n'); at(d, 'mod.txt', 2_000_000_000);
  unlinkSync(join(d, 'gone.txt'));
  writeFileSync(join(d, 'staged.txt'), 'n\n'); git(d, 'add', 'staged.txt'); at(d, 'staged.txt', 1_900_000_000);
  writeFileSync(join(d, '-dash.txt'), 'a\nb\nDASH\n'); at(d, '-dash.txt', 1_800_000_000);
  writeFileSync(join(d, 'star*.txt'), 'STAR\n'); at(d, 'star*.txt', 1_700_000_000);
  writeFileSync(join(d, 'sp ace.txt'), 'a\nb\nc\n'); at(d, 'sp ace.txt', 1_600_000_000);
  writeFileSync(join(d, 'loose.txt'), 'x\ny\n'); at(d, 'loose.txt', 1_950_000_000);
  const r = await gitChangeSummary(d);
  assert.equal(r.state, 'ok');
  assert.deepEqual(r.list.map(f => f.path), ['mod.txt', 'loose.txt', 'staged.txt', '-dash.txt', 'star*.txt', 'sp ace.txt', 'gone.txt']);
  const by = Object.fromEntries(r.list.map(f => [f.path, f]));
  assert.deepEqual([by['mod.txt'].added, by['mod.txt'].removed], [2, 1]);
  assert.equal(by['gone.txt'].deleted, true);
  assert.deepEqual([by['loose.txt'].untracked, by['loose.txt'].added], [true, null]);
  assert.equal(r.files, 6, 'tracked files: mod, gone, staged, -dash, star*, sp ace');
  assert.equal(r.listMany, false);

  // One file's diff, for each kind. `star*.txt` must not match other files.
  const mod = await gitFilePatch(d, 'mod.txt');
  assert.deepEqual(mod.hunks[0].lines, [' a', '-b', '+B', '+c']);
  const star = await gitFilePatch(d, 'star*.txt');
  assert.deepEqual(star.hunks.flatMap(h => h.lines), ['-a', '-b', '+STAR'], 'literal name, not a pattern');
  const dash = await gitFilePatch(d, '-dash.txt');
  assert.deepEqual(dash.hunks[0].lines.filter(l => l[0] === '+'), ['+DASH']);
  assert.equal((await gitFilePatch(d, 'sp ace.txt')).hunks[0].lines.at(-1), '+c');
  const gone = await gitFilePatch(d, 'gone.txt');
  assert.equal(gone.deleted, true);
  assert.deepEqual(gone.hunks[0].lines, ['-a', '-b']);
  const staged = await gitFilePatch(d, 'staged.txt');
  assert.equal(staged.created, true);
  const loose = await gitFilePatch(d, 'loose.txt', { untracked: true });
  assert.deepEqual(loose.hunks[0].lines, ['+x', '+y']);
  assert.equal(loose.added, 2);
});

test('an untracked binary, a link and a pipe are named, never read as text', async () => {
  const d = fresh();
  writeFileSync(join(d, 'a.txt'), 'a\n'); git(d, 'add', '.'); git(d, 'commit', '-q', '-m', 'init');
  writeFileSync(join(d, 'blob.bin'), Buffer.from([1, 0, 2]));
  symlinkSync('/etc/hosts', join(d, 'link'));
  run0514('mkfifo', [join(d, 'pipe')]);
  assert.equal((await gitFilePatch(d, 'blob.bin', { untracked: true })).binary, true);
  assert.equal((await gitFilePatch(d, 'link', { untracked: true })).special, 'a symbolic link');
  assert.equal((await gitFilePatch(d, 'pipe', { untracked: true })).special, 'not a regular file');
  assert.equal((await gitFilePatch(d, '../outside', { untracked: true })).state, 'failed');
  assert.equal((await gitFilePatch(d, 'nope.txt', { untracked: true })).state, 'gone');
});

test('a session in a subfolder sees only what is under its folder, by its own paths', async () => {
  const d = fresh();
  mkdirSync(join(d, 'sub'));
  writeFileSync(join(d, 'top.txt'), 'a\n'); writeFileSync(join(d, 'sub', 'in.txt'), 'a\n');
  git(d, 'add', '.'); git(d, 'commit', '-q', '-m', 'init');
  writeFileSync(join(d, 'top.txt'), 'b\n'); writeFileSync(join(d, 'sub', 'in.txt'), 'b\n');
  writeFileSync(join(d, 'loose-top.txt'), 'x'); writeFileSync(join(d, 'sub', 'loose-in.txt'), 'x');
  const r = await gitChangeSummary(join(d, 'sub'));
  assert.deepEqual(r.list.map(f => f.path).sort(), ['in.txt', 'loose-in.txt']);
  assert.deepEqual([r.files, r.untracked], [1, 1]);
  assert.deepEqual((await gitFilePatch(join(d, 'sub'), 'in.txt')).hunks[0].lines, ['-a', '+b']);
});
