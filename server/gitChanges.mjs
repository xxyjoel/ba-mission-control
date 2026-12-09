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
// Rules:
//   - argv only (execFile, no shell); the folder is the cwd, never an arg.
//   - async with a time limit; never on the render path.
//   - GIT_OPTIONAL_LOCKS=0, so a background read never takes the index lock
//     a git command the user runs at the same moment would need.
//   - A failure says what failed (state: 'not-repo' | 'timeout' | 'no-git' |
//     'failed'). It is never a clean 0.

import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';

export const GIT_TIMEOUT_MS = 1500;
const MAX_BUFFER = 512 * 1024;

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

// gitChangeSummary — { state:'ok', files, added, removed, binary, untracked,
// untrackedMany, noCommits } or { state } for a failure.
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
  const diff = await run(cwd, noCommits ? ['diff', '--numstat', '--cached', '--'] : ['diff', '--numstat', 'HEAD', '--'], timeoutMs);
  if (!diff.ok && diff.why !== 'too-big') return { state: diff.why };
  const counts = parseNumstat(diff.out);
  const others = await run(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], timeoutMs);
  if (!others.ok && others.why !== 'too-big') return { state: others.why };
  const untracked = others.out ? others.out.split('\0').filter(Boolean).length : 0;
  return {
    state: 'ok',
    ...counts,
    filesMany: !diff.ok,            // the output passed the cap: counts are a floor
    untracked,
    untrackedMany: !others.ok,
    noCommits,
  };
}
