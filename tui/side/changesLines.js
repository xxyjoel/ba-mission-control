// tui/side/changesLines.js — 0505: the right pane's changes tab, as lines of
// parts. Two modes:
//
//   browse (list mode: ↑↓ still move between cards)
//     CHANGES  3 edits in 2 files · +18 −6 · last 2m ago
//       git  uncommitted in this folder: 4 files · +52 −20 · 2 untracked
//       src/app.tsx  +9 −3 · 2m ago
//          42 − const total = items.length;
//          42 + const total = items.filter(isVisible).length;
//          ·· line 88
//       … 4 more lines · ↵ to read all
//       + 1 older edit · ↵ to read them
//
//   read (↵ stepped in: ↑↓ scroll, ← → file, Esc back)
//      src/app.tsx +18 −6    src/api/client.ts +7 −2       ← file row
//     src/app.tsx  2 edits by this session · +18 −6   lines 1–30 of 61
//     edit 2m ago · 2 hunks
//          38   import useState from './state';
//          …
//
// Pure, so it is unit-testable. Every row fits `width` cells and the list
// fits `rows`. Code text comes from the user's files through claude's
// transcript: cleanCodeLine() strips escape sequences and control characters
// before it can reach the terminal; lines never wrap (a long one ends in …).

import stringWidth from 'string-width';
import { trunc, cleanCodeLine, fmtDurShort } from '../lib/format.js';

const T = (text, tone = 'fg', extra) => ({ text, tone, ...(extra || {}) });

// Under this many columns the line numbers go.
export const NUM_MIN_W = 70;
// Unchanged lines kept around each change in browse mode. Read mode shows
// what claude recorded (3 lines).
const BROWSE_CONTEXT = 1;

// The path to show: relative to the session's folder when inside it, else
// with ~ for the home folder.
export function relPath(file, cwd) {
  let f = String(file || '');
  const base = typeof cwd === 'string' && cwd ? cwd.replace(/\/+$/, '') : '';
  if (base && f.startsWith(base + '/')) return f.slice(base.length + 1);
  const home = process.env.HOME;
  if (home && f.startsWith(home + '/')) return '~' + f.slice(home.length);
  return f;
}

// Cut a path from the left, so the file name stays.
export function fitPath(p, w) {
  const s = cleanCodeLine(p);
  if (stringWidth(s) <= w) return s;
  if (w <= 2) return trunc(s, Math.max(0, w));
  let tail = s;
  while (tail.length && stringWidth('…' + tail) > w) tail = tail.slice(1);
  return '…' + tail;
}

const ago = (ts, now) => (Number.isFinite(ts) ? `${fmtDurShort(Math.max(0, now - ts))} ago` : 'time unknown');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// changedFiles — the session's edits grouped by file, newest file first; each
// file's edits newest first.
export function changedFiles(edits) {
  const byFile = new Map();
  for (let i = (edits || []).length - 1; i >= 0; i--) {
    const e = edits[i];
    if (!e || typeof e.file !== 'string') continue;
    let f = byFile.get(e.file);
    if (!f) { f = { file: e.file, added: 0, removed: 0, ts: e.ts, edits: [] }; byFile.set(e.file, f); }
    f.added += e.added || 0;
    f.removed += e.removed || 0;
    f.edits.push(e);
  }
  return [...byFile.values()];
}

// summaryParts — "3 edits in 2 files · +18 −6 · last 2m ago" (also used on
// the details tab's CHANGES line).
export function summaryParts(agent, now = Date.now()) {
  const edits = agent?.edits;
  // TODO(0505-providers): Cursor, legacy stream-json and mock slots never fill
  // edits, so they read "not read yet" for good. Say "not tracked for this
  // kind of session" once the snapshot says which kind it is.
  if (!Array.isArray(edits)) return [T('not read yet', 'dim')];
  const skipped = agent?.editsSkipped ? [T(` · ${plural(agent.editsSkipped, 'edit')} too large to show`, 'faint')] : [];
  if (!edits.length) return [T('no edits by this session yet', 'dim'), ...skipped];
  const files = changedFiles(edits);
  const added = edits.reduce((n, e) => n + (e.added || 0), 0);
  const removed = edits.reduce((n, e) => n + (e.removed || 0), 0);
  return [
    T(`${plural(edits.length, 'edit')} in ${plural(files.length, 'file')} · `, 'fg'),
    T(`+${added}`, 'green'), T(' '), T(`−${removed}`, 'red'),
    T(` · last ${ago(edits[edits.length - 1].ts, now)}`, 'dim'),
    ...skipped,
  ];
}

// gitParts — the git row. A failed read says what failed, never 0.
export function gitParts(git) {
  if (!git) return [T('git ', 'dim'), T('checking…', 'faint')];
  switch (git.state) {
    case 'ok': break;
    case 'not-repo': return [T('git ', 'dim'), T('not a repository', 'faint')];
    case 'timeout': return [T('git ', 'dim'), T('timed out', 'yellow')];
    case 'no-git': return [T('git ', 'dim'), T('not installed', 'faint')];
    case 'no-folder': return [T('git ', 'dim'), T('folder unknown', 'faint')];
    default: return [T('git ', 'dim'), T('failed', 'yellow')];
  }
  const pre = git.noCommits ? 'no commits yet · ' : '';
  const untracked = git.untrackedMany ? 'many untracked' : git.untracked ? `${git.untracked} untracked` : '';
  if (!git.files && !git.untracked && !git.untrackedMany) {
    return [T('git ', 'dim'), T(`${pre}nothing uncommitted in this folder`, 'dim')];
  }
  const files = git.filesMany ? `${git.files}+ files` : plural(git.files, 'file');
  return [
    T('git ', 'dim'), T(`${pre}uncommitted in this folder: ${files} · `, 'dim'),
    T(`+${git.added}`, 'green'), T(' '), T(`−${git.removed}`, 'red'),
    ...(untracked ? [T(` · ${untracked}`, 'dim')] : []),
  ];
}

// The rows of one hunk: { sign, num, text } with old numbers for removed
// lines and new numbers for the rest. With `context`, unchanged lines farther
// than that from a change are dropped and each gap becomes a { gap } row.
export function hunkRows(h, context = null) {
  let o = h.oldStart || 0, n = h.newStart || 0;
  const rows = [];
  for (const raw of h.lines || []) {
    const s = raw[0];
    const text = raw.slice(1);
    if (s === '-') { rows.push({ sign: '−', num: o, text }); o++; }
    else if (s === '+') { rows.push({ sign: '+', num: n, text }); n++; }
    else { rows.push({ sign: ' ', num: n, text }); o++; n++; }
  }
  if (context == null) return rows;
  const keep = rows.map(() => false);
  rows.forEach((r, i) => {
    if (r.sign === ' ') return;
    for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = true;
  });
  const out = [];
  let gap = false;
  rows.forEach((r, i) => {
    if (!keep[i]) { gap = true; return; }
    if (gap && out.length) out.push({ gap: true, num: r.num });
    gap = false;
    out.push(r);
  });
  return out;
}

function rowParts(r, width, numbers) {
  if (r.gap) return [T(`${numbers ? '     ' : '  '}·· line ${r.num}`, 'faint')];
  const tone = r.sign === '+' ? 'green' : r.sign === '−' ? 'red' : 'dim';
  const gutter = numbers ? `${String(r.num).padStart(5)} ` : '  ';
  const sign = r.sign === ' ' ? '  ' : `${r.sign} `;
  const room = Math.max(1, width - gutter.length - sign.length);
  const code = cleanCodeLine(r.text);
  return [T(gutter, 'faint'), T(sign, tone), T(stringWidth(code) > room ? trunc(code, room) : code, r.sign === ' ' ? 'dim' : tone)];
}

// One edit's rows: its hunks, a gap row between hunks.
function editBody(e, width, numbers, context) {
  return diffBody(e.hunks, width, numbers, context);
}

// 0514: the rows of any list of hunks (also the git file view's body).
export function diffBody(hunks, width, numbers, context) {
  const out = [];
  (hunks || []).forEach((h, i) => {
    const rows = hunkRows(h, context);
    if (i > 0 && rows.length && !rows[0].gap) out.push(rowParts({ gap: true, num: rows[0].num }, width, numbers));
    for (const r of rows) out.push(rowParts(r, width, numbers));
  });
  return out;
}

function notes(e) {
  return [
    ...(e.created ? [T(' · new file', 'dim')] : []),
    ...(e.userModified ? [T(' · changed by you before it was accepted', 'yellow')] : []),
  ];
}

// Every row fits the width: cut part by part.
export function fitRows(lines, W) {
  return lines.map(parts => {
    let left = W;
    const out = [];
    for (const p of parts) {
      if (left <= 0) break;
      const t = stringWidth(p.text) > left ? trunc(p.text, left) : p.text;
      left -= stringWidth(t);
      out.push({ ...p, text: t });
    }
    return out;
  });
}

// changesBrowse — list mode. The newest edits share the rows; the rest fold
// into one "+ N older" row.
export function changesBrowse({ agent, git, width = 80, rows = 20, now = Date.now() }) {
  const W = Math.max(10, width | 0);
  const R = Math.max(1, rows | 0);
  const numbers = W >= NUM_MIN_W;
  const cwd = agent?.cwd;
  const out = [
    [T('CHANGES', 'accent', { bold: true }), T('  '), ...summaryParts(agent, now)],
    [T('  '), ...gitParts(git)],
  ];
  const edits = Array.isArray(agent?.edits) ? agent.edits : [];
  const newest = [...edits].reverse();
  let i = 0;
  for (; i < newest.length; i++) {
    const e = newest[i];
    const after = newest.length - i - 1;
    const room = R - out.length - (after ? 1 : 0);       // keep a row for "+ N older"
    // Up to three edits share the room; each one shown gets its header and
    // at least one line. One that does not fit at all folds into "+ N older".
    const share = Math.max(3, Math.floor(room / Math.min(3, after + 1)));
    const head = [
      T('  '), T(fitPath(relPath(e.file, cwd), Math.max(8, W - 30)), 'white', { bold: true }), T('  '),
      T(`+${e.added}`, 'green'), T(' '), T(`−${e.removed}`, 'red'), T(` · ${ago(e.ts, now)}`, 'dim'), ...notes(e),
    ];
    const body = editBody(e, W, numbers, BROWSE_CONTEXT);
    const want = 1 + body.length;
    if (want <= Math.min(share, room)) {
      out.push(head, ...body);
    } else if (room >= 3) {
      const keep = Math.min(share, room) - 2;
      out.push(head, ...body.slice(0, keep));
      out.push([T(`${numbers ? '       ' : '  '}… ${plural(body.length - keep, 'more line')} · ↵ to read all`, 'faint')]);
    } else break;
  }
  const older = newest.length - i;
  if (older > 0 && out.length < R) out.push([T(`  + ${plural(older, 'older edit')} · ↵ to read ${older === 1 ? 'it' : 'them'}`, 'dim')]);
  return { lines: fitRows(out.slice(0, R), W) };
}

// The file row in read mode: the selected file inverse, windowed so it shows.
function fileRow(files, sel, W, cwd) {
  const chips = files.map((f) => `${fitPath(relPath(f.file, cwd), 28)} +${f.added} −${f.removed}`);
  const wid = (a, b) => chips.slice(a, b + 1).reduce((n, c) => n + stringWidth(c) + 4, 0);
  let start = sel, end = sel;
  while (start > 0 && wid(start - 1, end) + 4 <= W) start--;
  while (end < chips.length - 1 && wid(start, end + 1) + 4 <= W) end++;
  const parts = [];
  if (start > 0) parts.push(T('‹ ', 'faint'));
  for (let k = start; k <= end; k++) {
    parts.push(k === sel ? T(` ${chips[k]} `, 'fg', { inverse: true }) : T(` ${chips[k]} `, 'dim'));
    if (k < end) parts.push(T('  '));
  }
  if (end < chips.length - 1) parts.push(T(' ›', 'faint'));
  return parts;
}

// changesRead — stepped in. One file at a time, its edits newest first, with
// the context claude recorded. Returns the visible rows plus what the key
// handler needs to clamp: files, total body rows, page height, the scroll
// and file index actually used.
// `filePath` wins over `file` when that file is still listed: a new edit to
// another file moves it to the front, and the view must stay on its file.
export function changesRead({ agent, git, width = 80, rows = 20, file = 0, filePath = null, scroll = 0, now = Date.now() }) {
  const W = Math.max(10, width | 0);
  const R = Math.max(1, rows | 0);
  const numbers = W >= NUM_MIN_W;
  const cwd = agent?.cwd;
  const files = changedFiles(Array.isArray(agent?.edits) ? agent.edits : []);
  if (!files.length) {
    const lines = fitRows([
      [T('CHANGES', 'accent', { bold: true }), T('  '), ...summaryParts(agent, now)],
      [T('  '), ...gitParts(git)],
      [T('  nothing to read · Esc back to the list', 'dim')],
    ].slice(0, R), W);
    return { lines, files: 0, file: 0, paths: [], total: 0, page: Math.max(1, R - 2), scroll: 0 };
  }
  const byPath = filePath ? files.findIndex(f => f.file === filePath) : -1;
  const fi = byPath >= 0 ? byPath : Math.max(0, Math.min(files.length - 1, file | 0));
  const f = files[fi];
  const body = [];
  for (const e of f.edits) {
    const hunks = (e.hunks || []).length;
    body.push([T(`edit ${ago(e.ts, now)} · ${plural(hunks, 'hunk')}`, 'accent'), ...notes(e)]);
    body.push(...editBody(e, W, numbers, null));
    if (e.cut) body.push([T(`${numbers ? '       ' : '  '}… cut: mc keeps 200 lines an edit`, 'faint')]);
  }
  const page = Math.max(1, R - 2);
  const maxScroll = Math.max(0, body.length - page);
  const sc = Math.max(0, Math.min(maxScroll, scroll | 0));
  const shown = body.slice(sc, sc + page);
  const range = body.length > page ? `lines ${sc + 1}–${sc + shown.length} of ${body.length}` : '';
  const headLeft = [
    T(fitPath(relPath(f.file, cwd), Math.max(8, W - 40)), 'white', { bold: true }),
    T(`  ${plural(f.edits.length, 'edit')} by this session · `, 'dim'),
    T(`+${f.added}`, 'green'), T(' '), T(`−${f.removed}`, 'red'),
  ];
  const leftW = headLeft.reduce((n, p) => n + stringWidth(p.text), 0);
  const gapW = Math.max(2, W - leftW - stringWidth(range));
  const head = range && leftW + 2 + stringWidth(range) <= W
    ? [...headLeft, T(' '.repeat(gapW)), T(range, 'faint')]
    : headLeft;
  const lines = fitRows([fileRow(files, fi, W, cwd), head, ...shown].slice(0, R), W);
  return { lines, files: files.length, file: fi, paths: files.map(x => x.file), total: body.length, page, scroll: sc };
}
