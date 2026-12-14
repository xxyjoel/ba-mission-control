// tests/sidePanel.test.mjs — 0499: the side-panel layout's pure parts.
//
// Pins the rules that keep the screen whole:
//   - the frame never runs past the terminal's last row, at any size and
//     with any number of toasts (0388/0408);
//   - the PTY size does not depend on the selection or on toasts (0404);
//   - every compact-card row fits its 42 cells, whatever the input;
//   - the details tab cleans outside text and points x at one orphan.
// Also: the passive view (peekView) never starts a stopped claude.

import test from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import {
  SIDE_MIN_COLS, SIDE_MIN_ROWS, SIDE_LIST_W, SIDE_GAP, SIDE_CARD_H, SIDE_PANE_CHROME_ROWS,
  SIDE_EDGE, SIDE_POWER_W, SIDE_POWER_MIN_COLS, FRAME_FIXED_ROWS,
  feedbackRows, sideActive, sideBodyH, sidePaneW, sidePtyDims, fleetViewportDims, sideListWindow, sidePaneBodyRows,
  sidePowerOn,
} from '../tui/lib/sideLayout.js';
import { zoomBodyDims } from '../tui/lib/zoomGeometry.js';
import { sideCardModel, portsText } from '../tui/side/sideCard.js';
import { detailsLines, orphanConfirmParts, ORPHAN_CONFIRM_MAX } from '../tui/side/detailsLines.js';
import { PtyAgent } from '../server/ptyAgent.mjs';

const textOf = (parts) => parts.map(p => p.text).join('');

test('the side panel needs 115 columns and 24 rows; below that the grid draws', () => {
  assert.equal(sideActive('side', SIDE_MIN_COLS, SIDE_MIN_ROWS), true);
  assert.equal(sideActive('side', SIDE_MIN_COLS - 1, 50), false);
  assert.equal(sideActive('side', 200, SIDE_MIN_ROWS - 1), false);
  assert.equal(sideActive('grid', 300, 80), false);
  assert.deepEqual(fleetViewportDims('side', 100, 30), zoomBodyDims(100, 30));
  assert.deepEqual(fleetViewportDims('grid', 200, 50), zoomBodyDims(200, 50));
  // 0503: the power column narrows the pane from 180 columns, unless it is off.
  assert.deepEqual(fleetViewportDims('side', 200, 50), sidePtyDims(200, 50, true));
  assert.deepEqual(fleetViewportDims('side', 200, 50, 'off'), sidePtyDims(200, 50, false));
  assert.deepEqual(fleetViewportDims('side', 179, 50, 'on'), sidePtyDims(179, 50, false));
});

test('the power column: setting and width only', () => {
  assert.equal(sidePowerOn('on', SIDE_POWER_MIN_COLS), true);
  assert.equal(sidePowerOn('on', SIDE_POWER_MIN_COLS - 1), false);
  assert.equal(sidePowerOn(undefined, 300), true, 'on by default');
  assert.equal(sidePowerOn('off', 300), false);
  // The PTY size has no other input (not whether Wattchdog runs): the same
  // arguments always give the same size.
  assert.deepEqual(fleetViewportDims('side', 240, 60, 'on'), fleetViewportDims('side', 240, 60, 'on'));
});

test('0502: no side row reaches the last column, with or without the power column', () => {
  // Ink rewrites a changed row as text + erase-to-end-of-line; a character in
  // the last column was erased by it (VT100 pending wrap), so the pane's right
  // border vanished. The body row must end one column short.
  for (let c = SIDE_MIN_COLS; c <= 320; c++) {
    for (const power of [false, true]) {
      if (power && c < SIDE_POWER_MIN_COLS) continue;
      const row = SIDE_LIST_W + SIDE_GAP + sidePaneW(c, power) + (power ? SIDE_GAP + SIDE_POWER_W : 0);
      assert.equal(row, c - SIDE_EDGE, `cols ${c} power ${power}: row ${row}`);
    }
  }
  assert.equal(SIDE_EDGE, 1);
  // At the threshold claude still gets a normal width.
  assert.ok(sidePtyDims(SIDE_POWER_MIN_COLS, 40, true).cols >= 80);
});

test('the frame never exceeds the terminal rows, for every size and toast count', () => {
  for (let rows = SIDE_MIN_ROWS; rows <= 90; rows++) {
    for (let toasts = 0; toasts <= 8; toasts++) {
      // 0502: header 1 (one row for every provider set) + body + feedback strip + status bar 1
      assert.equal(FRAME_FIXED_ROWS, 2);
      const frame = 1 + sideBodyH(rows, toasts) + feedbackRows(toasts) + 1;
      assert.ok(frame <= rows, `rows=${rows} toasts=${toasts} frame=${frame}`);
      // The pane's body fits inside the body row.
      assert.ok(sidePaneBodyRows(rows, toasts) + SIDE_PANE_CHROME_ROWS <= Math.max(SIDE_PANE_CHROME_ROWS + 1, sideBodyH(rows, toasts)));
      // The card column shows at least one card's worth of room at the minimum.
      const win = sideListWindow({ bodyH: sideBodyH(rows, toasts), count: 64, selectedIndex: 0 });
      assert.ok(4 + win.perPage * SIDE_CARD_H <= sideBodyH(rows, toasts) || win.perPage === 1);
    }
  }
});

test('the PTY fits the pane and does not change with toasts', () => {
  for (const [c, r] of [[115, 24], [120, 40], [200, 50], [320, 90]]) {
    const d = sidePtyDims(c, r);
    assert.ok(d.cols <= sidePaneW(c) - 4, `cols ${d.cols} at ${c}`);
    assert.ok(d.rows <= sideBodyH(r, 0) - SIDE_PANE_CHROME_ROWS, `rows ${d.rows} at ${r}`);
    assert.equal(SIDE_LIST_W + SIDE_GAP + sidePaneW(c) + SIDE_EDGE, c);
  }
});

test('the card page follows the selection, and above/below add up', () => {
  const bodyH = sideBodyH(40, 1);
  for (let sel = 0; sel < 23; sel++) {
    const w = sideListWindow({ bodyH, count: 23, selectedIndex: sel });
    assert.ok(sel >= w.start && sel < w.end, `sel ${sel} on page ${w.start}-${w.end}`);
    assert.equal(w.above + (w.end - w.start) + w.below, 23);
    assert.equal(w.start % w.perPage, 0);
  }
  assert.deepEqual(sideListWindow({ bodyH, count: 0 }), { perPage: sideListWindow({ bodyH, count: 0 }).perPage, start: 0, end: 0, above: 0, below: 0 });
});

const BASE = {
  slot: 3, id: 's3', name: 'web-app', status: 'idle', model: 'sonnet-4.6',
  context: 96000, workedMs: 22_320_000, todos: [], shellJobs: [], activeSubagents: [],
};

const NASTY = [
  BASE,
  { ...BASE, slot: 64, name: 'x'.repeat(200), status: 'working', stuckMin: 42, activity: 'y'.repeat(300) },
  { ...BASE, name: 'evil\x1b]52;c;ZXZpbA==\x07\x1b[31mred\nline', status: 'waiting' },
  { ...BASE, model: 'mystery-model', context: null, workedMs: null },
  { ...BASE, workedMs: 400 * 86_400_000, mcp: Array.from({ length: 30 }, (_, i) => ({ name: `s${i}`, state: i % 3 ? 'connected' : 'failed', tools: 9 })) },
  { ...BASE, health: { score: 100, verdict: 'HEALTHY — x', verdictWord: 'HEALTHY', arrow: '↑' } },
  { ...BASE, health: { score: null, verdict: '', verdictWord: '?', arrow: '' } },
  { ...BASE, status: 'error', context: 900_000 },
];
const PORTS = [[], [{ pid: 1, port: 5173 }], Array.from({ length: 40 }, (_, i) => ({ pid: i, port: 40000 + i }))];

test('every compact-card row fits its inner width, whatever the input', () => {
  for (const innerW of [42, 30, 16]) {
    for (const a of NASTY) {
      for (const ports of PORTS) {
        const m = sideCardModel(a, { innerW, ports, now: 1_000_000 });
        const row1 = stringWidth(m.slotText) + stringWidth(m.name) + 1 + stringWidth(m.statusText);
        assert.ok(row1 <= innerW, `row 1 ${row1} > ${innerW}: ${m.slotText}${m.name} ${m.statusText}`);
        assert.ok(stringWidth(m.nextText) <= innerW, `row 2: ${m.nextText}`);
        assert.ok(stringWidth(textOf(m.vitals)) <= innerW, `row 3 ${stringWidth(textOf(m.vitals))} > ${innerW}: ${textOf(m.vitals)}`);
        for (const s of [m.name, m.nextText, textOf(m.vitals)]) assert.ok(!/[\x00-\x1f\x7f]/.test(s), 'no control characters');
      }
    }
  }
});

test('the card shows worked time, session health and ports; MCP stays in the details tab', () => {
  const health = { score: 78.4, verdict: 'STABLE — holding steady', verdictWord: 'STABLE', arrow: '↑' };
  const m = sideCardModel({ ...BASE, health, mcp: [{ name: 'a', state: 'connected', tools: 3 }, { name: 'b', state: 'auth', tools: 0 }] },
    { ports: [{ pid: 1, port: 5173 }, { pid: 2, port: 3000 }], now: 0 });
  const v = textOf(m.vitals);
  assert.match(v, /^●78↑ ctx .*⧗6h12m ⇄:3000\+1$/, 'health first (bottom-left), ports last');
  assert.equal(m.vitals.find((p) => p.text.includes('●')).tone, 'cyan', 'STABLE is cyan');
  assert.doesNotMatch(v, /mcp/, 'the MCP chip is gone from the card');
  assert.equal(portsText([]), '');
});

test('the health chip: none before a scored turn, ? for an unmeasured score, never 0', () => {
  const none = textOf(sideCardModel({ ...BASE, health: null }, { now: 0 }).vitals);
  assert.doesNotMatch(none, /●/);
  assert.match(none, /^ctx /, 'no chip: the row starts with ctx');
  const v = textOf(sideCardModel({ ...BASE, health: { score: null, verdict: '', verdictWord: '?', arrow: '' } }, { now: 0 }).vitals);
  assert.match(v, /^●\? ctx /);
  assert.doesNotMatch(v, /●0/);
});

test('a narrow card drops ports before health, and both before the bar gets under 4 cells', () => {
  const health = { score: 64, verdict: 'AT RISK — multiple weak dimensions', verdictWord: 'AT RISK', arrow: '↓' };
  const ports = [{ pid: 1, port: 5173 }];
  const wide = textOf(sideCardModel({ ...BASE, health }, { innerW: 42, ports, now: 0 }).vitals);
  assert.match(wide, /^●64↓ ctx .* ⇄:5173$/);
  const mid = sideCardModel({ ...BASE, health }, { innerW: 26, ports, now: 0 });
  assert.match(textOf(mid.vitals), /^●64↓ ctx /);
  assert.doesNotMatch(textOf(mid.vitals), /⇄/);
  assert.equal(mid.vitals.find((p) => p.text.includes('●')).tone, 'red', 'AT RISK is red');
});

test('details: placeholders before the first scan and before the transcript is read', () => {
  const lines = detailsLines({ agent: { ...BASE, mcp: null, skills: null }, proc: null, width: 80 }).map(textOf);
  assert.ok(lines.some(l => /process scan starts with the side panel/.test(l)));
  // MCP, plugins and (0505) the CHANGES summary.
  assert.equal(lines.filter(l => /not read yet/.test(l)).length, 3);
  assert.ok(lines.some(l => /git checking…/.test(l)), 'the git row before its first read');
});

test('details: outside names are cleaned and every line fits the width', () => {
  const evil = 'srv\x1b]52;c;ZXZpbA==\x07\x1b[2J\nnext';
  const lines = detailsLines({
    agent: {
      ...BASE,
      mcp: [{ name: evil, state: 'failed', tools: 0, code: evil }, { name: 'ok', state: 'connected', tools: 4 }],
      skills: [{ plugin: evil, names: ['a', 'b'] }],
    },
    proc: { processes: [{ pid: 9, name: evil, cpu: 1, memKb: 2048, ports: [5173], depth: 1 }] },
    orphans: [],
    width: 70,
  });
  for (const l of lines) {
    const t = textOf(l);
    assert.ok(!/[\x00-\x1f\x7f]/.test(t), `control characters in: ${JSON.stringify(t)}`);
  }
});

test('details: x points at the first orphan only', () => {
  const orphans = [
    { pid: 10, port: 5173, name: 'node', slot: 1, sessionName: 'web', endedAt: 0 },
    { pid: 11, port: 8000, name: 'python3', slot: 2, sessionName: 'api', endedAt: 0 },
  ];
  const lines = detailsLines({ agent: BASE, proc: { processes: [] }, orphans, width: 120, now: 60_000 }).map(textOf);
  const rows = lines.filter(l => /⚠ :/.test(l));
  assert.equal(rows.length, 2);
  assert.match(rows[0], /x stop/);
  assert.doesNotMatch(rows[1], /x stop/);
  assert.match(rows[0], /ended 1m(00s)? ago/);
});

test('the stop question fits 115 columns with its keys first, and is cleaned', () => {
  const evil = 'n\x1b]52;c;ZXZpbA==\x07\x1b[2J' + 'z'.repeat(80);
  for (const o of [
    { pid: 10, port: 5173, name: 'node', slot: 1, sessionName: 'web' },
    { pid: 9_999_999, port: 65535, name: evil, slot: 64, sessionName: evil },
    { pid: 42, port: 80, name: '', slot: 2, sessionName: '' },
  ]) {
    const text = orphanConfirmParts(o).map(p => p.text).join('');
    assert.ok(stringWidth(text) <= ORPHAN_CONFIRM_MAX, `${stringWidth(text)} > ${ORPHAN_CONFIRM_MAX}: ${text}`);
    assert.ok(!/[\x00-\x1f\x7f]/.test(text), `control characters in: ${JSON.stringify(text)}`);
    // The answer keys come before any name, so a cut never hides them.
    assert.ok(text.indexOf(' y stop') < text.indexOf('Stop '));
    assert.match(text, /n\/Esc cancel/);
    assert.match(text, new RegExp(`:${o.port}\\?`));
  }
});

function makeFakeSpawn() {
  const spawned = [];
  const fake = () => {
    const pty = {
      pid: 4000 + spawned.length, write() {}, kill() {}, resize() {},
      onData() { return { dispose() {} }; }, onExit(fn) { pty._exit = fn; return { dispose() {} }; },
    };
    spawned.push(pty);
    return pty;
  };
  fake.spawned = spawned;
  return fake;
}

test('peekView never starts claude and never claims zoom', (t) => {
  const spawn = makeFakeSpawn();
  const a = new PtyAgent({
    slot: 1, id: 'peek', cwd: '/tmp/fake-cwd', model: 'sonnet-4.6', permissionMode: 'acceptEdits',
    sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', spawn,
  });
  t.after(() => { try { a.kill(); } catch {} });
  // Never started: nothing to show, and nothing spawned.
  assert.equal(a.peekView(), null);
  assert.equal(spawn.spawned.length, 0);
  assert.ok(!a.zoomAttached);
  // Started: the view shares the slot's own emulator.
  a.start();
  const v = a.peekView();
  assert.ok(v && v.term === a.term && v.pty === a.pty);
  assert.ok(!a.zoomAttached, 'a passive view does not take the bell or the clipboard');
  v.dispose();
  assert.equal(spawn.spawned.length, 1);
});
