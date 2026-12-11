// tui/lib/Popup.jsx — 0509: a pop-up in front of the main view, centered on
// the whole terminal. Used by Settings, New Session, `:repos` (0511) and the
// shell overlay (0512).
//
// Put <Popup> as the LAST child of the screen's root Box, so Ink draws it
// after the main view and its cells win. The layer itself is transparent: it
// fills the screen only to center its child, and writes no cells.
//
// Two rules make a pop-up safe (CLAUDE.md, "Modals"):
//   1. The child needs a solid backgroundColor on its outer Box. Ink 7 paints
//      a Box's background over every cell it covers; without one, the main
//      view's text shows through every blank cell of the pop-up (measured on
//      Ink 7.1.1, 2026-12-09).
//   2. Nothing behind the pop-up may take keys or place the terminal cursor.
//      App's key handler returns while `modal` is set, and the side pane's
//      live claude view stays passive (no keys, no cursor) while one shows.

import React from 'react';
import { Box } from 'ink';

export default function Popup({ cols, rows, children }) {
  return (
    <Box
      position="absolute"
      top={0}
      left={0}
      width={cols}
      height={rows}
      justifyContent="center"
      alignItems="center"
      overflow="hidden"
    >
      {children}
    </Box>
  );
}
