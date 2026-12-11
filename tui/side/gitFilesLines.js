// tui/side/gitFilesLines.js — 0514: the changes tab's git view, as lines of
// parts. What is uncommitted in the session's folder, file by file.
//
//   wide pane (inner width ≥ TWO_COL_MIN_W): files left, a short diff right
//     CHANGES  git uncommitted in this folder: 3 files · +18 −6 · 1 untracked
//       this session: 2 edits in 1 file · +9 −3 · last 2m ago · ● its files
//     ▸ ● src/app.tsx     +9 −3 │ src/app.tsx  +9 −3
//         README.md       +9 −3 │   − const total = items.length;
//         notes.txt         new │   + const total = items.filter(isVisible)…
//
//   narrow pane: the file list only, each file with +N −M.
//
//   open (↵ on a file): one file's whole diff, full width, scrolled.
//     ‹ 1/3 ›  src/app.tsx  +9 −3                      lines 1–30 of 61
//        38   import useState from './state';
//
// Pure, so it is unit-testable. Every row fits `width` cells and the view
// fits `rows`. Code text is the user's files: cleanCodeLine() (inside
// diffBody and fitPath) strips escape sequences and turns tabs into spaces.

import stringWidth from 'string-width';
import { fitPath, summaryParts, gitParts, diffBody, fitRows, NUM_MIN_W } from './changesLines.js';

const T = (text, tone = 'fg', extra) => ({ text, tone, ...(extra || {}) });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const widthOf = (parts) => parts.reduce((n, p) => n + stringWidth(p.text), 0);

// The pane's inner width from which the list and the preview sit side by
// side. 115 columns gives 63 (list only); 150 gives 98; 180 with the power
// column gives 81 (two columns).
export const TWO_COL_MIN_W = 80;
const SEP = ' │ ';

// The list column's width for a wide pane.
export function listColW(W) {
  return Math.max(28, Math.min(46, Math.round(W * 0.4)));
}

// Is the git view the one to show? Only when git read the folder and found
// at least one changed file; otherwise the tab shows the session's edits.
export function gitListOn(git) {
  return git?.state === 'ok' && Array.isArray(git.list) && git.list.length > 0;
}

// The selected file's index: by path while that file is still listed (the
// list reorders as files change), else the index, clamped.
export function gitFileIndex(list, file = 0, filePath = null) {
  const n = Array.isArray(list) ? list.length : 0;
  if (!n) return 0;
  if (filePath) {
    const i = list.findIndex(f => f.path === filePath);
    if (i >= 0) return i;
  }
  return Math.max(0, Math.min(n - 1, file | 0));
}

// Files this session edited (claude's Edit and Write), as folder paths.
function sessionFiles(agent) {
  const cwd = typeof agent?.cwd === 'string' ? agent.cwd.replace(/\/+$/, '') : '';
  const set = new Set();
  if (!cwd || !Array.isArray(agent?.edits)) return set;
  for (const e of agent.edits) {
    if (typeof e?.file === 'string' && e.file.startsWith(cwd + '/')) set.add(e.file.slice(cwd.length + 1));
  }
  return set;
}

// The counts at the end of a file's row.
function statParts(f) {
  if (f.untracked) return [T('new', 'green')];
  if (f.binary) return [T('binary', 'dim'), ...(f.deleted ? [T(' deleted', 'red')] : [])];
  if (f.deleted) return [T(`−${f.removed}`, 'red'), T(' deleted', 'red')];
  return [T(`+${f.added}`, 'green'), T(' '), T(`−${f.removed}`, 'red')];
}

// One file's row in the list, `w` cells wide: pointer, marker, path, counts
// at the right edge.
function fileRowParts(f, w, { selected, marked, markCol }) {
  const stats = statParts(f);
  const lead = [T(selected ? '▸ ' : '  ', 'accent')];
  if (markCol) lead.push(T(marked ? '● ' : '  ', 'accent'));
  const room = Math.max(4, w - widthOf(lead) - widthOf(stats) - 1);
  const path = fitPath(f.path, room);
  const pad = Math.max(1, w - widthOf(lead) - stringWidth(path) - widthOf(stats));
  const tone = f.deleted ? 'red' : 'fg';
  return [...lead, selected ? T(path, 'fg', { inverse: true }) : T(path, tone), T(' '.repeat(pad)), ...stats];
}

// The header row of one file: path, counts, notes.
function fileHead(f, w, extra = []) {
  const notes = [
    ...(f.untracked ? [T(' · untracked', 'dim')] : []),
    ...(f.deleted ? [T(' · deleted', 'red')] : []),
  ];
  const tail = [T('  '), ...statParts(f), ...notes, ...extra];
  const path = fitPath(f.path, Math.max(8, w - widthOf(tail)));
  return [T(path, 'white', { bold: true }), ...tail];
}

// The body of one file's diff, or the line that says why there is none.
function patchBody(patch, w, numbers, context) {
  if (!patch) return { rows: [[T('  reading…', 'faint')]], ok: false };
  if (patch.state !== 'ok') {
    const why = { timeout: 'git timed out', 'no-git': 'git is not installed', gone: 'the file is gone', 'too-big': 'too large' }[patch.state] || 'git failed';
    return { rows: [[T(`  could not read the diff: ${why}`, 'yellow')]], ok: false };
  }
  if (patch.special) return { rows: [[T(`  ${patch.special} · not shown`, 'dim')]], ok: false };
  if (patch.binary) return { rows: [[T('  binary file · no lines to show', 'dim')]], ok: false };
  if (!patch.hunks?.length) return { rows: [[T('  no line changes (an empty file, or only its mode)', 'dim')]], ok: false };
  const rows = diffBody(patch.hunks, w, numbers, context);
  if (patch.cut) rows.push([T(`${numbers ? '       ' : '  '}… cut: too large to show all of it`, 'faint')]);
  return { rows, ok: true };
}

// The top two rows: the folder's totals, then this session's own edits.
function headRows(agent, git, marked, now) {
  return [
    [T('CHANGES', 'accent', { bold: true }), T('  '), ...gitParts(git)],
    [T('  this session: ', 'dim'), ...summaryParts(agent, now), ...(marked ? [T(' · ● its files', 'accent')] : [])],
  ];
}

// gitListView — the file list (and, wide, the selected file's short diff).
// `stepped` is read mode: the selection shows and moves. In browse mode the
// preview is the first (newest) file. `patch` is { path, result } for the
// file the preview should show; another path reads as "reading…".
export function gitListView({ agent, git, patch = null, width = 80, rows = 20, file = 0, filePath = null, stepped = false, now = Date.now() }) {
  const W = Math.max(10, width | 0);
  const R = Math.max(1, rows | 0);
  const list = gitListOn(git) ? git.list : [];
  const mine = sessionFiles(agent);
  const markCol = list.some(f => mine.has(f.path));
  const head = headRows(agent, git, markCol, now);
  const n = list.length;
  const sel = stepped ? gitFileIndex(list, file, filePath) : 0;
  if (!n) {
    const lines = fitRows([...head, [T('  nothing uncommitted now · Esc back to the cards', 'dim')]].slice(0, R), W);
    return { lines, files: 0, file: 0, paths: [], page: 1, wide: false };
  }
  const wide = W >= TWO_COL_MIN_W;
  const LW = wide ? listColW(W) : W;
  const RW = wide ? W - LW - SEP.length : 0;
  const bodyR = Math.max(1, R - head.length);
  // The list window follows the selection. When the files pass the rows, the
  // last row says which ones show.
  const over = n > bodyR;
  const page = over ? Math.max(1, bodyR - 1) : bodyR;
  const start = over ? Math.max(0, Math.min(n - page, sel - Math.floor(page / 2))) : 0;
  const left = list.slice(start, start + page).map((f, i) => fileRowParts(f, LW, {
    selected: stepped && start + i === sel, marked: mine.has(f.path), markCol,
  }));
  if (over) {
    const more = git.listMany ? `${n}+` : String(n);
    left.push([T(`  ${start + 1}–${start + left.length} of ${more} files`, 'faint')]);
  }
  if (!wide) {
    return { lines: fitRows([...head, ...left].slice(0, R), W), files: n, file: sel, paths: list.map(f => f.path), page, wide };
  }
  const f = list[sel];
  const res = patch && patch.path === f.path ? patch.result : null;
  const body = patchBody(res, RW, false, 1);
  const right = [fileHead(f, RW)];
  const roomR = bodyR - 1;
  if (body.rows.length <= roomR) right.push(...body.rows);
  else {
    right.push(...body.rows.slice(0, Math.max(0, roomR - 1)));
    const hidden = body.rows.length - Math.max(0, roomR - 1);
    right.push([T(`  … ${plural(hidden, 'more line')}${stepped ? ' · ↵ to read all' : ''}`, 'faint')]);
  }
  const L = fitRows(left, LW);
  const Rr = fitRows(right, RW);
  const joined = [];
  for (let i = 0; i < bodyR; i++) {
    const l = L[i] || [];
    const pad = LW - widthOf(l);
    joined.push([...l, ...(pad > 0 ? [T(' '.repeat(pad))] : []), T(SEP, 'faint'), ...(Rr[i] || [])]);
  }
  // Trailing empty rows add nothing.
  while (joined.length && !L[joined.length - 1] && !Rr[joined.length - 1]) joined.pop();
  return { lines: fitRows([...head, ...joined].slice(0, R), W), files: n, file: sel, paths: list.map(x => x.path), page, wide };
}

// gitFileView — one file's whole diff, full width, scrolled. Returns what
// the key handler clamps with: files, the file index used, paths, total body
// rows, page height and the scroll used.
export function gitFileView({ agent, git, patch = null, width = 80, rows = 20, file = 0, filePath = null, scroll = 0 }) {
  const W = Math.max(10, width | 0);
  const R = Math.max(1, rows | 0);
  const list = gitListOn(git) ? git.list : [];
  const n = list.length;
  if (!n) {
    const lines = fitRows([[T('CHANGES', 'accent', { bold: true }), T('  '), ...gitParts(git)],
      [T('  nothing uncommitted now · Esc back to the files', 'dim')]].slice(0, R), W);
    return { lines, files: 0, file: 0, paths: [], total: 0, page: 1, scroll: 0 };
  }
  const fi = gitFileIndex(list, file, filePath);
  const f = list[fi];
  const numbers = W >= NUM_MIN_W;
  const res = patch && patch.path === f.path ? patch.result : null;
  const body = patchBody(res, W, numbers, null).rows;
  const page = Math.max(1, R - 1);
  const maxScroll = Math.max(0, body.length - page);
  const sc = Math.max(0, Math.min(maxScroll, scroll | 0));
  const shown = body.slice(sc, sc + page);
  const range = body.length > page ? `lines ${sc + 1}–${sc + shown.length} of ${body.length}` : '';
  const pos = [T(`‹ ${fi + 1}/${n} ›  `, 'faint')];
  const headLeft = [...pos, ...fileHead(f, Math.max(8, W - widthOf(pos) - (range ? stringWidth(range) + 2 : 0)))];
  const leftW = widthOf(headLeft);
  const head = range && leftW + 2 + stringWidth(range) <= W
    ? [...headLeft, T(' '.repeat(W - leftW - stringWidth(range))), T(range, 'faint')]
    : headLeft;
  return {
    lines: fitRows([head, ...shown].slice(0, R), W),
    files: n, file: fi, paths: list.map(x => x.path), total: body.length, page, scroll: sc,
  };
}

// The pane footer and the status bar's read hints, per level.
export const GIT_HINTS = {
  browse: '↑↓ another session · ↵ step in to pick a file · Tab → session',
  list: '↑↓ pick a file · ↵ open it · Esc back to the cards',
  open: '↑↓ PgUp PgDn scroll · ← → file · Esc back to the files',
};
export const GIT_READ_HINTS = {
  list: '↑ ↓ pick a file · ↵ open · Esc back to list',
  open: '↑ ↓ PgUp PgDn scroll · ← → file · Esc back to files',
};

