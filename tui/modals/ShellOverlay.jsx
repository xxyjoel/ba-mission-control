// tui/modals/ShellOverlay.jsx — overlay shell terminal viewport.
//
// Attaches a VIEW to the keep-warm singleton (server/shellSession.mjs).
// Never owns the PTY — unmounting only detaches the render subscriptions.
// Chrome: bordered box matching Zoom; header `shell · <shell> · <cwd>`;
// footer `⌃Q close · PgUp/PgDn scroll history · other keys → shell`, where
// the middle field reads `PgUp/PgDn → app` while the child holds the
// alternate screen and that key belongs to the child (see the key handler).
//
// Reuses:
//   - tui/zoom/ptyCells.js rowToRuns (cell → Ink <Text> runs)
//   - tui/zoom/ptyKeys.js keyToBytes (Ink key events → PTY byte sequences)
//   - server/shellSession.mjs getShellSession() (attach to singleton)
//   - tui/shell/shellKeys.js classifyShellKey (Ctrl+Q close only)
//
// Security: dlog logs lifecycle metadata only — never PTY stdin or buffer
// contents (overlay-terminal.md §2, secrets in scope).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { basename } from 'node:path';
import { homedir } from 'node:os';
import { getShellSession, resizeShellSession } from '../../server/shellSession.mjs';
import { rowToRuns } from '../zoom/ptyCells.js';
import { throttleDecision } from '../lib/leadingThrottle.js';
import { keyToBytes } from '../zoom/ptyKeys.js';
import { classifyShellKey } from '../shell/shellKeys.js';
import { dlog } from '../lib/debugLog.js';

// ~30fps burst coalesce. A shell can flood output (a build, `yes`, `find /`);
// at 60fps that reconcile pressure — on top of the fleet's own work — can starve
// the event loop enough that the Ctrl+Q keypress is serviced late, reading as a
// frozen overlay you "can't exit". 30fps halves it and is imperceptible for text.
// Mirrors the same cap on PtyPane.
const RENDER_INTERVAL_MS = 33;

export default function ShellOverlay({ onClose, theme, width, height }) {
  const { stdout } = useStdout();

  // Dimensions: caller may pass explicit width/height (from App resize state);
  // fall back to stdout. The bordered box's INNER viewport must subtract ALL
  // chrome — otherwise the term rows overflow the border (the right edge breaks)
  // and the whole overlay runs taller than the terminal, so Ink can't overwrite
  // the previous frame → the fleet view + overlay stack ("inception" ghosting)
  // and the prompt is pushed off-screen.
  //   width  chrome: 2 border + 4 paddingX (paddingX=2)                    = 6
  //   height chrome: 2 border + 2 paddingY + header(1) + marginTop(1) + footer(1) = 7
  const outerW = Math.max(24, Math.floor(width  || stdout?.columns || 80));
  const outerH = Math.max(8,  Math.floor(height || stdout?.rows    || 24));
  const cols = Math.max(10, outerW - 6);
  const rows = Math.max(3,  outerH - 7);

  const [tick, setTick] = useState(0);
  // Rows the view is scrolled back. 0 = following the live output.
  const [scrollBack, setScrollBack] = useState(0);
  const [error, setError] = useState(null); // set when the shell PTY can't spawn
  const writeSubRef  = useRef(null);
  const scrollSubRef = useRef(null);
  const cursorSubRef = useRef(null);
  const renderTimerRef = useRef(null);
  const renderLastRef = useRef(0); // last committed paint — drives leading-edge scheduling
  const termRef = useRef(null);
  const cellRef = useRef(null);
  const ptyRef  = useRef(null);

  // Attach view on mount; dispose render subs on unmount. Never kill the PTY.
  useEffect(() => {
    // getShellSession is hardened to return a degraded {pty:null,error} rather
    // than throw, but wrap defensively so nothing here can crash the whole TUI.
    let session;
    try { session = getShellSession(); }
    catch (e) { setError(e?.message || String(e)); return; }
    if (!session || session.error || !session.pty) {
      setError(session?.error || 'shell unavailable');
      return; // no PTY to attach — render the error banner, stay closable (Ctrl+Q)
    }
    const { pty, term, cell } = session;
    termRef.current = term;
    cellRef.current = cell;
    ptyRef.current  = pty;

    // dlog: lifecycle metadata only (overlay-terminal.md §2).
    dlog('shell', 'overlay-attach', { pid: pty?.pid });

    // Leading-edge + trailing-coalesce: the first change after an idle gap paints
    // immediately (snappy keystroke echo), bursts coalesce to <=1 frame/interval.
    // Same throttle as PtyPane (tui/lib/leadingThrottle.js).
    const paint = () => { renderLastRef.current = Date.now(); setTick(n => (n + 1) | 0); };
    const scheduleRender = () => {
      if (renderTimerRef.current) return;
      const { paintNow, scheduleIn } = throttleDecision(Date.now(), renderLastRef.current, RENDER_INTERVAL_MS);
      if (paintNow) { paint(); return; }
      renderTimerRef.current = setTimeout(() => { renderTimerRef.current = null; paint(); }, scheduleIn);
    };

    // Subscribe to term buffer changes — view only, no data pump.
    // The singleton already wires pty.onData → term.write (shellSession:89).
    try { writeSubRef.current  = term?.onWriteParsed(() => scheduleRender()); } catch {}
    try { scrollSubRef.current = term?.onScroll(()      => scheduleRender()); } catch {}
    try { cursorSubRef.current = term?.onCursorMove(()  => scheduleRender()); } catch {}

    scheduleRender(); // paint current buffer immediately on mount

    return () => {
      // Dispose ONLY render subscriptions. PTY and term stay alive (keep-warm).
      if (renderTimerRef.current) { clearTimeout(renderTimerRef.current); renderTimerRef.current = null; }
      try { writeSubRef.current?.dispose?.();  } catch {}
      try { scrollSubRef.current?.dispose?.(); } catch {}
      try { cursorSubRef.current?.dispose?.(); } catch {}
      writeSubRef.current = scrollSubRef.current = cursorSubRef.current = null;
      termRef.current = null;
      cellRef.current = null;
      ptyRef.current  = null;
      dlog('shell', 'overlay-detach', { pid: pty?.pid });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Resize: forward new dims to PTY + emulator when viewport changes ──
  // Mirrors PtyPane resize effect (tui/zoom/PtyPane.jsx:281-288).
  // App already subscribes to process.stdout 'resize' and mirrors new
  // dimensions into state — that re-renders ShellOverlay with new
  // width/height props. We forward to resizeShellSession (which issues
  // both pty.resize and term.resize) then nudge a re-render so the
  // viewport reflects the new buffer dimensions.
  // Clamped cols/rows (same Math.max floors as PtyPane) are forwarded —
  // these are the inner-viewport dims that match what rowToRuns renders.
  useEffect(() => {
    resizeShellSession(cols, rows);
    setTick(n => (n + 1) | 0);
    // dlog: lifecycle metadata only (overlay-terminal.md §2).
    dlog('shell', 'overlay-resize', { cols, rows });
  }, [cols, rows]);

  // Close chord: Ctrl+Q (classifyShellKey === 'EXIT') closes the overlay.
  // All other keystrokes are forwarded verbatim to the PTY via keyToBytes.
  // Security: keystrokes are never logged (overlay-terminal.md §2).
  // Bracketed-paste guard mirrors PtyPane: wrap multi-char input in CSI 200~/201~
  // when the shell has enabled bracketed paste mode, to prevent auto-execution.
  useInput((input, key) => {
    const action = classifyShellKey(input, key);
    // MC_DEBUG trace to diagnose "Ctrl+Q didn't close the shell" reports: shows
    // whether the chord arrived and how it classified. Security (overlay-terminal.md
    // §2): metadata ONLY — never the literal key or any typed/PTY bytes (secrets in
    // scope), so we log key flags + the action, never `input`.
    if (key.ctrl || key.escape) {
      dlog('shell', 'key', { action, ctrl: !!key.ctrl, escape: !!key.escape });
    }
    if (action === 'EXIT') { dlog('shell', 'exit→onClose', {}); onClose?.(); return; }

    // 0413: the overlay captured TERM_SCROLLBACK rows of history and gave the
    // user no way to reach any of it — the window was pinned to the live
    // viewport and the file's own note said the history was "inaccessible".
    // Scrolling is the emulator's job: it holds a scrolled position across new
    // output and across scrollback eviction, which hand-rolled arithmetic in
    // the zoom pane got wrong twice. PageUp / PageDown, and NOT a Ctrl chord:
    // Ctrl+Y, Ctrl+E, Ctrl+U and Ctrl+D are all readline bindings (yank,
    // end-of-line, kill-line-backward, end-of-file) and must reach the shell.
    // An existing test caught this exact mistake when Ctrl+U was taken for
    // page-up, so there is deliberately no Ctrl+Y / Ctrl+E binding here.
    //
    // 0416: scroll ONLY while the child is on the normal buffer. xterm's
    // alternate buffer has no scrollback — scrollLines() is a no-op there and
    // baseY - viewportY is identically 0 — but 0413 returned anyway, so inside
    // less, man, vim or htop the key reached neither the emulator nor the
    // child. Measured with a spy on pty.write: on the alternate buffer the
    // child received [] where before 0413 it received CSI 5~ / CSI 6~ (the []
    // on the normal buffer is correct — the emulator scrolls there instead).
    // On the alternate buffer the key now falls through to keyToBytes.
    const termNow = termRef.current;
    const onAlt = termNow?.buffer?.active?.type === 'alternate';
    if (termNow && !onAlt && (key.pageUp || key.pageDown)) {
      const page = Math.max(1, Math.floor(rows / 2));
      termNow.scrollLines(key.pageUp ? -page : page);
      const b = termNow.buffer.active;
      setScrollBack(Math.max(0, b.baseY - b.viewportY));
      return;
    }

    const pty = ptyRef.current;
    if (!pty) return;
    // Typing snaps back to the live output, like a real terminal — but not
    // while the child is on the alternate buffer. scrollToBottom() there moves
    // a buffer that cannot scroll, while the normal buffer keeps its position
    // across the ?1049h/?1049l round trip; zeroing the count would leave the
    // indicator disagreeing with the view the moment the pager exits.
    if (scrollBack > 0 && termNow && !onAlt) { termNow.scrollToBottom(); setScrollBack(0); }

    // Bracketed-paste guard (mirrors PtyPane.jsx:361-374).
    if (
      input && input.length > 1 &&
      !key.ctrl && !key.meta && !key.shift &&
      !key.return && !key.escape && !key.tab &&
      !key.backspace && !key.delete &&
      !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow &&
      !key.home && !key.end && !key.pageUp && !key.pageDown
    ) {
      const term = termRef.current;
      if (term?.modes?.bracketedPasteMode) {
        try { pty.write('\x1b[200~' + input + '\x1b[201~'); } catch {}
        return;
      }
    }

    const bytes = keyToBytes(input, key);
    if (bytes != null) {
      try { pty.write(bytes); } catch {}
    }
  });

  // Cursor style matches PtyPane (hard-painted accent block).
  const cursorStyle = useMemo(() => ({
    backgroundColor: theme?.accent || 'cyan',
    color: theme?.bg || 'black',
  }), [theme?.accent, theme?.bg]);

  const view = useMemo(() => {
    const term = termRef.current;
    const cell = cellRef.current;
    if (!term || !cell) return null;
    const buf = term.buffer.active;
    const cursorX = buf.cursorX;
    // The emulator owns the scroll position; render whatever it is showing.
    const startY  = buf.viewportY;
    // 0416: buf.cursorY is relative to baseY (the top of the LIVE viewport),
    // while y indexes the rendered window, whose buffer row is viewportY + y.
    // Comparing the two directly painted the cursor block on an arbitrary row
    // as soon as the view was scrolled back — measured at baseY=188,
    // viewportY=182, cursorY=0 the block landed on L182 instead of L188. Put
    // the cursor in the window's own coordinates; one that has scrolled out
    // falls outside 0..rows and simply does not paint.
    const cursorRow = Number.isInteger(buf.cursorY) ? (buf.baseY + buf.cursorY) - startY : -1;
    const out = [];
    for (let y = 0; y < rows; y++) {
      const line = buf.getLine(startY + y);
      const cxForRow = (y === cursorRow) ? cursorX : -1;
      out.push(rowToRuns(line, cell, cols, cxForRow, cursorStyle));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, cols, rows, cursorStyle, scrollBack]);

  // Which buffer the child is on decides where PgUp/PgDn goes (see the key
  // handler), so the footer has to read it to stay honest. tick drives the
  // re-render — the alt-screen switch arrives as term output like any other.
  const altScreen = useMemo(
    () => termRef.current?.buffer?.active?.type === 'alternate',
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick],
  );

  // Header: `shell · <shell-basename> · <spawn-cwd>`
  const shellName = basename(process.env.SHELL || '/bin/bash');
  // TODO(shell-osc7): spawnCwd is hardcoded to $HOME; live cwd tracking via OSC 7
  // escape sequences would let the header reflect the shell's current directory
  // after cd commands. Deferred — requires parsing PTY output for ESC]7;... sequences.
  const spawnCwd  = homedir();

  return (
    <Box
      flexDirection="column"
      borderStyle="bold"
      borderColor={theme?.accent}
      // 0512: a pop-up (App.jsx). The fill covers the main view behind it.
      backgroundColor={theme?.bg}
      paddingX={2}
      paddingY={1}
      width={outerW}
      flexShrink={0}
    >
      {/* Header */}
      {/* 0512: one row. A long folder ends in … instead of wrapping: in the
          pop-up's narrower box, a wrapped path squeezed "shell" to "shel". */}
      <Box flexWrap="nowrap" overflow="hidden">
        <Box flexShrink={0}>
          <Text color={theme?.accent}>shell</Text>
          <Text color={theme?.faint}> · </Text>
          <Text color={theme?.fg}>{shellName}</Text>
          <Text color={theme?.faint}> · </Text>
        </Box>
        <Text color={theme?.dim} wrap="truncate">{spawnCwd}</Text>
      </Box>

      {/* Terminal viewport */}
      <Box marginTop={1} flexDirection="column" width={cols} height={rows} overflow="hidden">
        {error ? (
          <Box flexDirection="column">
            <Text color={theme?.red || 'red'}>⚠ {error}</Text>
            <Text color={theme?.dim}>Check $SHELL, then press Ctrl+Q to close.</Text>
          </Box>
        ) : view ? view.map((runs, y) => (
          <Text key={y} wrap="truncate">
            {runs.length === 0 ? ' ' : runs.map((r, i) => (
              <Text
                key={i}
                color={r.props.color}
                backgroundColor={r.props.backgroundColor}
                bold={r.props.bold}
                italic={r.props.italic}
                underline={r.props.underline}
                dimColor={r.props.dimColor}
                inverse={r.props.inverse}
                strikethrough={r.props.strikethrough}
              >{r.text}</Text>
            ))}
          </Text>
        )) : (
          <Text color={theme?.dim}>(launching shell…)</Text>
        )}
      </Box>

      {/* Footer hint row */}
      {/* TODO(nested-fullscreen): a full-screen program run INSIDE this overlay
          (vim / less / htop / top — anything using the alt-screen) emits cursor
          + alt-screen control into our xterm-headless buffer, which we then
          re-render line-by-line through Ink. That nesting ghosts / loses the
          cursor and can look frozen (the c1f1029 fix only corrected viewport
          SIZING, not this). Options: detect DECSET ?1049h in the PTY stream and
          show a "fullscreen app — press ^Q to exit, or run it in a real terminal"
          notice, or accept the limitation and document it in the README. */}
      <Box>
        <Text color={theme?.accent} bold>⌃Q</Text>
        <Text color={theme?.dim}> close  ·  </Text>
        <Text color={theme?.accent} bold>PgUp/PgDn</Text>
        <Text color={theme?.dim}>{altScreen ? ' → app' : ' scroll history'}  ·  other keys → shell</Text>
        {scrollBack > 0 && !altScreen && <Text color={theme?.yellow}>  ▲ {scrollBack} back · type to return</Text>}
      </Box>
    </Box>
  );
}
