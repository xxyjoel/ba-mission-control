// tui/lib/sideLayout.js — 0499: geometry for the side-panel layout.
//
//   ┌ header (1) ─────────────────────────────────────────────────────────┐
//   │ ┌ SESSIONS ─────┐ ┌ session · details ───────────┐ ┌ POWER ───────┐  │
//   │ │ card (5 rows) │ │ info line                    │ │ Mac, battery │  │
//   │ │ card          │ │ claude's own screen (PTY)    │ │ sessions     │  │
//   │ │ …             │ │                              │ │ top apps     │  │
//   │ │ ▾ N more      │ │ footer hint                  │ │              │  │
//   │ └───────────────┘ └──────────────────────────────┘ └──────────────┘ ·│
//   │ feedback strip (1 + toasts)                                          │
//   └ status bar (1) ──────────────────────────────────────────────────────┘
//
// The power column (0503) shows only on wide terminals, and the setting can
// turn it off. The last column (·) always stays blank: see SIDE_EDGE.
//
// Pure functions only, so the row math is testable (ink-testing-library cannot
// set terminal rows). Two rules carried over from the grid and zoom:
//   - The frame never renders past the terminal's last row (0388, 0408): Ink
//     cannot erase a frame taller than the screen, so it tears and scrolls.
//   - Every session's PTY has ONE size, fixed per terminal size and layout
//     (0404). sidePtyDims sizes it for the largest body the pane can show;
//     toasts only make the rendered slice smaller (PtyPane anchors on claude's
//     last written row), never the PTY. Moving the selection never resizes.

import { zoomBodyDims, clampPtyDims } from './zoomGeometry.js';
import { MAX_TOAST_ROWS } from './gridLayout.js';

// Below these the side panel cannot show a usable card column AND a claude
// pane, so mc draws today's grid and zoom instead.
export const SIDE_MIN_COLS = 115;
export const SIDE_MIN_ROWS = 24;

// The card column, border included. A card's third row
// ("ctx ██▌····· 31% ⧗6h12m ⇄:5173 mcp 3✓ 1✗") needs 42 inner cells.
export const SIDE_LIST_W = 46;
export const SIDE_GAP = 1;
// One compact card: 3 content rows + 2 border rows.
export const SIDE_CARD_H = 5;
// The list column spends: 2 border + 1 title row + 1 "more" row.
const LIST_CHROME_ROWS = 4;
// The rows around the side body: header 1 + status bar 1 (0502: the header is
// one row for every provider set; the old aggregate row is gone).
// The feedback strip is added on top: 1 header + max(1, toasts) rows.
export const FRAME_FIXED_ROWS = 2;
// 0502: the terminal's last column stays blank. Ink rewrites a changed row as
// "row text + erase to end of line". After a character lands in the last
// column the cursor stays ON that column (VT100 pending wrap), so the erase
// wiped it: the pane's right border vanished on every rewritten row. The
// test emulator (xterm.js) does not show this, so tests pin the width rule
// instead: no side row is wider than cols - SIDE_EDGE.
export const SIDE_EDGE = 1;
// 0503: the power column, border included, and the terminal width it needs.
// At 180 columns the session pane keeps 180 - 46 - 1 - 46 - 1 - 1 = 85,
// so claude still gets 81 columns.
export const SIDE_POWER_W = 46;
export const SIDE_POWER_MIN_COLS = 180;
// The right pane spends: 2 border + tab row 1 + info row 1 + footer 1.
export const SIDE_PANE_CHROME_ROWS = 5;
// … and 2 border + 1 padding each side.
export const SIDE_PANE_CHROME_COLS = 4;

export function feedbackRows(toastCount = 0) {
  return 1 + Math.max(1, Math.min(MAX_TOAST_ROWS, toastCount | 0));
}

// Is the side panel drawn at this size? The setting alone is not enough: a
// narrow or short terminal falls back to the grid.
export function sideActive(layout, termCols, termRows) {
  return layout === 'side' && (termCols | 0) >= SIDE_MIN_COLS && (termRows | 0) >= SIDE_MIN_ROWS;
}

// Height of the row that holds the card column and the pane, for the toasts
// on screen now.
export function sideBodyH(termRows, toastCount = 0) {
  return Math.max(0, (termRows | 0) - FRAME_FIXED_ROWS - feedbackRows(toastCount));
}

// 0503: is the power column drawn? The setting and the terminal width only.
// Never whether Wattchdog runs or its file is fresh: the PTY size follows
// from this, and a session must not resize when Wattchdog starts or stops.
export function sidePowerOn(powerSetting, termCols) {
  return powerSetting !== 'off' && (termCols | 0) >= SIDE_POWER_MIN_COLS;
}

// Width of the session pane, border included. Cards, gap, pane, then (when
// shown) gap and the power column; the last column stays blank (SIDE_EDGE).
export function sidePaneW(termCols, power = false) {
  const powerW = power ? SIDE_GAP + SIDE_POWER_W : 0;
  return Math.max(0, (termCols | 0) - SIDE_LIST_W - SIDE_GAP - powerW - SIDE_EDGE);
}

// The PTY size for every session while the side panel is on: the pane's
// inner width, and its inner height with the feedback strip at its minimum.
export function sidePtyDims(termCols, termRows, power = false) {
  return clampPtyDims(
    sidePaneW(termCols, power) - SIDE_PANE_CHROME_COLS,
    sideBodyH(termRows, 0) - SIDE_PANE_CHROME_ROWS,
  );
}

// The ONE answer to "how big is every session's PTY": the side pane when the
// side panel is drawn, else the zoom body (0404). Boot (main.jsx) and the
// resize path (App.jsx) both call this, so the first side-panel frame never
// resizes a session. powerSetting is settings.powerColumn ('on' | 'off').
export function fleetViewportDims(layout, termCols, termRows, powerSetting = 'on') {
  return sideActive(layout, termCols, termRows)
    ? sidePtyDims(termCols, termRows, sidePowerOn(powerSetting, termCols))
    : zoomBodyDims(termCols, termRows);
}

// sideListWindow — which cards the column shows. Pages like the grid (the
// page follows the selection, so moving IS paging).
//   bodyH          the body row's height (sideBodyH)
//   count          live cards
//   selectedIndex  index of the selected card in the list
// Returns { perPage, start, end, above, below }: above/below are the cards
// off screen before and after the page.
export function sideListWindow({ bodyH, count, selectedIndex = 0 }) {
  const n = Math.max(0, count | 0);
  const perPage = Math.max(1, Math.floor(((bodyH | 0) - LIST_CHROME_ROWS) / SIDE_CARD_H));
  const sel = Math.max(0, Math.min(n - 1, selectedIndex | 0));
  const start = n === 0 ? 0 : Math.floor(sel / perPage) * perPage;
  const end = Math.min(n, start + perPage);
  return { perPage, start, end, above: start, below: Math.max(0, n - end) };
}

// Rows the pane's body (claude's screen or the details tab) may draw now.
export function sidePaneBodyRows(termRows, toastCount = 0) {
  return Math.max(1, sideBodyH(termRows, toastCount) - SIDE_PANE_CHROME_ROWS);
}
