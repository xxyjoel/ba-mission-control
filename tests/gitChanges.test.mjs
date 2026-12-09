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
