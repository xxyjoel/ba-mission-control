// server/gitChanges.mjs — 0505: the changes tab's git row. What is
// uncommitted in a session's folder, from git itself:
//
//   git diff --numstat HEAD --          files, lines added and removed
//   git ls-files --others --exclude-standard -z   untracked files
//
// It covers what claude's transcript can't see: edits made with shell
// commands, by other sessions, or by the user. So the TUI labels it
// "uncommitted in this folder", never "this session".
//
// 0514: it also lists the files, for the changes tab's file list, and
// gitFilePatch reads one file's diff. `--relative` keeps both to the
// session's folder (ls-files already was), so a session in a subfolder of a
// repo sees what is uncommitted under its folder, as the label says.
//
// Rules:
//   - argv only (execFile, no shell); the folder is the cwd, never an arg.
//     A file path from git's own output goes after `--`, with
//     --literal-pathspecs, so `*`, `[` or a leading `-` stay plain names.
//   - async with a time limit; never on the render path.
//   - GIT_OPTIONAL_LOCKS=0, so a background read never takes the index lock
//     a git command the user runs at the same moment would need.
//   - A failure says what failed (state: 'not-repo' | 'timeout' | 'no-git' |
//     'failed'). It is never a clean 0.

import { execFile } from 'node:child_process';
import { stat, lstat, open } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export const GIT_TIMEOUT_MS = 1500;
const MAX_BUFFER = 512 * 1024;
// 0514: the file list keeps this many files; more sets listMany.
export const LIST_MAX = 500;
// One file's diff keeps this many lines; more sets cut.
export const PATCH_MAX_LINES = 4000;
// An untracked file is read up to this many bytes for its preview.
export const UNTRACKED_MAX_BYTES = 256 * 1024;

function run(cwd, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile('git', args, {
        cwd,
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      }, (err, stdout) => {
        if (!err) return resolve({ ok: true, out: String(stdout || '') });
        if (err.code === 'ENOENT') return resolve({ ok: false, why: 'no-git' });
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ ok: false, why: 'too-big', out: String(stdout || '') });
        if (err.killed || err.signal === 'SIGTERM') return resolve({ ok: false, why: 'timeout' });
        resolve({ ok: false, why: 'failed', code: err.code });
      });
    } catch {
      resolve({ ok: false, why: 'failed' });
    }
    child?.on?.('error', () => {});
  });
}

// parseNumstat — "added<TAB>removed<TAB>path" per line; a binary file reads
// "-<TAB>-<TAB>path" and counts as a file with no line numbers.
export function parseNumstat(text) {
  let files = 0, added = 0, removed = 0, binary = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    const [a, r] = line.split('\t');
    files++;
    if (a === '-' || r === '-') { binary++; continue; }
    const na = Number(a), nr = Number(r);
    if (Number.isFinite(na)) added += na;
    if (Number.isFinite(nr)) removed += nr;
  }
  return { files, added, removed, binary };
}

// parseNumstatZ — `--numstat -z --no-renames`: "added<TAB>removed<TAB>path"
// per NUL. A path may hold a tab or a newline; only the first two tabs split.
// `cut`: the output passed the buffer cap, so the last record may end
// mid-path. Only records closed by a NUL are kept; a half path would read as
// a deleted file under a wrong name.
export function parseNumstatZ(text, { cut = false } = {}) {
  const out = [];
  let src = String(text || '');
  if (cut) src = src.slice(0, src.lastIndexOf('\0') + 1);
  for (const rec of src.split('\0')) {
    if (!rec) continue;
    const t1 = rec.indexOf('\t');
    const t2 = t1 < 0 ? -1 : rec.indexOf('\t', t1 + 1);
    if (t2 < 0) continue;
    const a = rec.slice(0, t1), r = rec.slice(t1 + 1, t2), path = rec.slice(t2 + 1);
    if (!path) continue;
    const binary = a === '-' || r === '-';
    out.push({ path, added: binary ? 0 : Number(a) || 0, removed: binary ? 0 : Number(r) || 0, binary });
  }
  return out;
}

// gitChangeSummary — { state:'ok', files, added, removed, binary, untracked,
// untrackedMany, noCommits, list, listMany } or { state } for a failure.
// list: [{ path, added, removed, binary, untracked, deleted, mtime }], the
// newest change first (by the file's time on disk), deleted files last.
// path is relative to the session's folder. An untracked file has
// added/removed null: git does not count its lines.
export async function gitChangeSummary(cwd, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  if (typeof cwd !== 'string' || !cwd) return { state: 'no-folder' };
  // A missing folder fails the spawn with ENOENT too: check it first, so
  // ENOENT below means git itself is missing.
  try { if (!(await stat(cwd)).isDirectory()) return { state: 'no-folder' }; } catch { return { state: 'no-folder' }; }
  const inside = await run(cwd, ['rev-parse', '--is-inside-work-tree'], timeoutMs);
  if (!inside.ok) return { state: inside.why === 'failed' ? 'not-repo' : inside.why };
  if (inside.out.trim() !== 'true') return { state: 'not-repo' };
  const head = await run(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], timeoutMs);
  if (!head.ok && head.why !== 'failed') return { state: head.why };
  const noCommits = !head.ok;
  // No commits yet: compare the index with the empty tree instead of HEAD.
  const diff = await run(cwd, ['diff', '--numstat', '-z', '--no-renames', '--relative', noCommits ? '--cached' : 'HEAD', '--'], timeoutMs);
  if (!diff.ok && diff.why !== 'too-big') return { state: diff.why };
  const entries = parseNumstatZ(diff.out, { cut: !diff.ok });
  const counts = {
    files: entries.length,
    added: entries.reduce((n, e) => n + e.added, 0),
    removed: entries.reduce((n, e) => n + e.removed, 0),
    binary: entries.filter(e => e.binary).length,
  };
  const others = await run(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], timeoutMs);
  if (!others.ok && others.why !== 'too-big') return { state: others.why };
  const loose = others.out ? others.out.split('\0').filter(Boolean) : [];
  // A cut-off output can end mid-path: drop the last piece.
  if (!others.ok && loose.length) loose.pop();
  const all = [
    ...entries.map(e => ({ ...e, untracked: false, deleted: false, mtime: 0 })),
    ...loose.map(path => ({ path, added: null, removed: null, binary: false, untracked: true, deleted: false, mtime: 0 })),
  ];
  const list = all.slice(0, LIST_MAX);
  await Promise.all(list.map(async (f) => {
    try { f.mtime = (await lstat(join(cwd, f.path))).mtimeMs; } catch { f.deleted = !f.untracked; }
  }));
  list.sort((a, b) => (Number(a.deleted) - Number(b.deleted)) || (b.mtime - a.mtime) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    state: 'ok',
    ...counts,
    filesMany: !diff.ok,            // the output passed the cap: counts are a floor
    untracked: loose.length,
    untrackedMany: !others.ok,
    noCommits,
    list,
    listMany: all.length > LIST_MAX || !diff.ok || !others.ok,
  };
}

// parsePatch — one file's unified diff → { hunks, binary, created, deleted,
// cut }. hunks: [{ oldStart, newStart, lines }], each line with its ' ', '+'
// or '-' sign (the shape changesLines.hunkRows reads). A hunk ends when its
// own line counts run out, so header lines that follow are never read as
// code. "\ No newline at end of file" is dropped.
export function parsePatch(text, maxLines = PATCH_MAX_LINES) {
  const hunks = [];
  let cur = null, oldLeft = 0, newLeft = 0, binary = false, created = false, deleted = false, cut = false, kept = 0;
  for (const line of String(text || '').split('\n')) {
    if (cur && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith('\\')) continue;
      const c = line[0];
      if (c === '+') newLeft--;
      else if (c === '-') oldLeft--;
      else if (c === ' ' || line === '') { oldLeft--; newLeft--; }
      else { cur = null; continue; }
      if (kept >= maxLines) { cut = true; continue; }
      cur.lines.push(line === '' ? ' ' : line);
      kept++;
      continue;
    }
    if (line.startsWith('\\')) continue;
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m) {
      cur = { oldStart: Number(m[1]), newStart: Number(m[3]), lines: [] };
      oldLeft = m[2] == null ? 1 : Number(m[2]);
      newLeft = m[4] == null ? 1 : Number(m[4]);
      hunks.push(cur);
      continue;
    }
    cur = null;
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true;
    else if (line.startsWith('new file mode')) created = true;
    else if (line.startsWith('deleted file mode')) deleted = true;
  }
  return { hunks, binary, created, deleted, cut };
}

// An untracked file's preview: every line added. Regular files only (a pipe
// would hang the read; a link can point anywhere), read up to
// UNTRACKED_MAX_BYTES; a NUL byte in the first 8000 means binary, as git
// decides.
async function untrackedPatch(cwd, path) {
  const base = resolve(cwd);
  const abs = resolve(base, path);
  if (!abs.startsWith(base + sep)) return { state: 'failed' };
  let fh;
  try {
    const st = await lstat(abs);
    if (st.isSymbolicLink()) return { state: 'ok', hunks: [], created: true, special: 'a symbolic link' };
    if (!st.isFile()) return { state: 'ok', hunks: [], created: true, special: 'not a regular file' };
    fh = await open(abs, FS.O_RDONLY | (FS.O_NOFOLLOW || 0) | (FS.O_NONBLOCK || 0));
    const fst = await fh.stat();
    if (!fst.isFile()) return { state: 'ok', hunks: [], created: true, special: 'not a regular file' };
    const len = Math.min(fst.size, UNTRACKED_MAX_BYTES);
    const buf = Buffer.alloc(len);
    const { bytesRead } = len ? await fh.read(buf, 0, len, 0) : { bytesRead: 0 };
    const data = buf.subarray(0, bytesRead);
    if (data.subarray(0, 8000).includes(0)) return { state: 'ok', hunks: [], created: true, binary: true };
    let lines = data.toString('utf8').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    let cut = fst.size > UNTRACKED_MAX_BYTES;
    if (cut && lines.length) lines.pop();          // the last line may be cut mid-way
    if (lines.length > PATCH_MAX_LINES) { lines = lines.slice(0, PATCH_MAX_LINES); cut = true; }
    const hunks = lines.length ? [{ oldStart: 0, newStart: 1, lines: lines.map(l => '+' + l.replace(/\r$/, '')) }] : [];
    return { state: 'ok', hunks, created: true, binary: false, cut, added: lines.length };
  } catch (e) {
    return { state: e?.code === 'ENOENT' ? 'gone' : 'failed' };
  } finally {
    await fh?.close().catch(() => {});
  }
}

// gitFilePatch — one file's diff against HEAD (the index when there are no
// commits), or an untracked file's text. { state:'ok', hunks, binary,
// created, deleted, cut, special? } or { state } for a failure.
export async function gitFilePatch(cwd, path, { untracked = false, noCommits = false, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  if (typeof cwd !== 'string' || !cwd || typeof path !== 'string' || !path) return { state: 'no-folder' };
  if (untracked) return untrackedPatch(cwd, path);
  const r = await run(cwd, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative', '-U3',
    noCommits ? '--cached' : 'HEAD', '--', path], timeoutMs);
  if (!r.ok && r.why !== 'too-big') return { state: r.why };
  const p = parsePatch(r.out);
  return { state: 'ok', ...p, cut: p.cut || !r.ok };
}
