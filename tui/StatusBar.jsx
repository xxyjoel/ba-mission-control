// tui/StatusBar.jsx — vim-style status line at the bottom.
//
// Left chip = current mode (NORMAL / BROADCAST / COMMAND / FOCUSED). When
// the user opens the command bar with `/` (filter) or `:` (command) we
// switch to live-input mode and render the typed buffer with a blinking
// caret. An active filter is shown as a chip even when not typing.

import React, { useEffect, useState } from 'react';
import { Box, Text, useStdout } from 'ink';
import { isSandboxed } from './lib/configDir.js';
import { cellWidth, trunc } from './lib/format.js';
import { isDebugKeysActive, subscribeDebugKeys } from './lib/debugKeys.js';
import { isStoreReadOnly } from './lib/sessionStore.js';

// Computed once at import time — the env var is fixed for the process.
const SANDBOXED = isSandboxed();


// React hook — re-renders the status bar whenever the runtime flag
// flips so the REC chip appears/disappears immediately on :debug-keys.
function useDebugKeys() {
  const [on, setOn] = useState(isDebugKeysActive());
  useEffect(() => subscribeDebugKeys(setOn), []);
  return on;
}

const MODES = {
  normal:    { label: '─ NORMAL ─',    bg: 'accent', fg: 'bg' },
  broadcast: { label: '─ BROADCAST ─', bg: 'yellow', fg: 'bg' },
  command:   { label: '─ COMMAND ─',   bg: 'magenta', fg: 'bg' },
  focused:   { label: '─ FOCUSED ─',   bg: 'brBlue', fg: 'bg' },
  filter:    { label: '─ FILTER ─',    bg: 'cyan',    fg: 'bg' },
  cmdInput:  { label: '─ : ─',         bg: 'magenta', fg: 'bg' },
  // 0499: the side panel's two modes.
  list:      { label: '─ LIST ─',      bg: 'accent',  fg: 'bg' },
  session:   { label: '─ SESSION ─',   bg: 'white',   fg: 'bg' },
  // 0505: stepped into the changes tab to read the diff.
  read:      { label: '─ READ ─',      bg: 'white',   fg: 'bg' },
};

// Local blink so we don't need to thread a `now` prop just for the caret.
// `enabled` gates the interval entirely: the caret is only rendered while the
// command bar is open, and an always-on 500ms interval forces 2 full Ink
// frames/sec at idle whose output is byte-identical and discarded — the
// largest single idle-CPU term in the 2026-08 energy reviews.
function useBlink(enabled, intervalMs = 500) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!enabled) { setOn(true); return; }
    const t = setInterval(() => setOn(o => !o), intervalMs);
    return () => clearInterval(t);
  }, [enabled, intervalMs]);
  return on;
}

const KEY_HINTS = 'esc settings · ? keymap · n new · b bcast · / filter · : cmd';
const NAV_HINTS = '← ↑ ↓ → move  ↵ open  n new  b bcast  esc settings';
// 0499: side panel. List mode moves the selection; session mode hands every
// key to claude except the few zoom keeps.
const SESSION_HINTS = 'keys go to claude · Ctrl+Q back to list · Ctrl+F scroll';
// 0505: the right pane has three tabs; Tab goes to the next one, and ↵ on the
// changes tab steps in to read instead of to type.
const NEXT_TAB = { session: 'details', details: 'changes', changes: 'session' };
export function listNavParts(tab = 'session') {
  return [['↑ ↓', 'move'], ['↵', tab === 'changes' ? 'read' : 'type'], ['Tab', NEXT_TAB[tab] || 'details'], ['esc', 'settings']];
}
const partsText = (parts) => parts.map(([k, w]) => `${k} ${w}`).join('  ');
export const READ_HINTS = '↑ ↓ PgUp PgDn scroll · ← → file · Esc back to list';

// 0479: which hint strings fit the room left after the chips and the slot
// label. Ink shrank both strings a little at once, so they ran together on a
// narrow terminal ("? keym← ↑ ↓ → move"). Now the nav hints show only with
// room for both and a gap; the key hints are cut with an ellipsis last.
export function fitHints(room, keyHints = KEY_HINTS, navHints = NAV_HINTS) {
  const keysW = 4 + cellWidth(keyHints); // '  : ' + hints
  if (navHints && keysW + 2 + cellWidth(navHints) <= room) return { keys: keyHints, nav: true };
  if (keysW <= room) return { keys: keyHints, nav: false };
  return { keys: room - 4 >= 3 ? trunc(keyHints, room - 4) : '', nav: false };
}

export default function StatusBar({ mode = 'normal', focused, cmdMode = 'normal', cmdBuffer = '', filterActive = '', theme, cols, tab = 'session', readHints }) {
  const storeReadOnly = isStoreReadOnly();
  // When the user is typing in the command bar, override the mode chip so
  // the focus is unambiguous.
  const effectiveMode = cmdMode === 'filter'  ? 'filter'
                     : cmdMode === 'command' ? 'cmdInput'
                     : mode;
  const m = MODES[effectiveMode] || MODES.normal;
  const caret = useBlink(cmdMode !== 'normal');
  const debugKeys = useDebugKeys();
  const { stdout } = useStdout();
  const width = cols || stdout?.columns || 100;
  // Room for the hints: the bar's width less paddingX and everything drawn
  // before them. Mirrors the JSX below.
  const usedW = 2
    + (storeReadOnly ? 13 : 0) + (SANDBOXED ? 17 : 0) + (debugKeys ? 12 : 0)
    + cellWidth(` ${m.label} `) + cellWidth(`  [${focused ? focused.slot : '-'}] ${focused?.name || 'empty'}`)
    + (filterActive ? cellWidth(`  filter /${filterActive} (/ to clear)`) : 0);
  // 0514: the changes tab's git view passes its own read hints per level.
  const keyHints = mode === 'session' ? SESSION_HINTS : mode === 'read' ? (readHints || READ_HINTS) : KEY_HINTS;
  const listParts = listNavParts(tab);
  const navHints = mode === 'session' || mode === 'read' ? '' : mode === 'list' ? partsText(listParts) : NAV_HINTS;
  const hints = fitHints(width - usedW, keyHints, navHints);

  return (
    // 0389: pinned to ONE row and clipped. This bar is the last thing on
    // screen, so any child that wraps grows it and pushes the whole Ink frame
    // past the terminal's height — the "UI jumped upward" report. Typing crept
    // up on that threshold; a dictated phrase arrives all at once and crosses
    // it immediately. height + overflow makes it structural rather than
    // relying on every child remembering to truncate.
    <Box paddingX={1} height={1} overflow="hidden">
      {/* 0389: the warning chips and the mode/slot label do not shrink. Pinning
          the bar to one row means SOMETHING has to give when the content
          exceeds the width, and Ink's default is to shrink every child a
          little — which truncated the sandbox banner to "DEV ·" and the slot
          label to "[]". The trailing hints (truncated, and hidden entirely
          while a command is being typed) are what should absorb it. */}
      {storeReadOnly && (
        <Box flexShrink={0}>
          <Text backgroundColor={theme.yellow || 'yellow'} color={theme.bg || 'black'} bold>
            {' NOT SAVING '}
          </Text>
          <Text> </Text>
        </Box>
      )}
      {SANDBOXED && (
        <Box flexShrink={0}>
          <Text backgroundColor={theme.red || 'red'} color={theme.bg || 'black'} bold>
            {' DEV · SANDBOXED '}
          </Text>
        </Box>
      )}
      {debugKeys && (
        <Box flexShrink={0}>
          <Text backgroundColor={theme.yellow || 'yellow'} color={theme.bg || 'black'} bold>
            {' ● REC keys '}
          </Text>
        </Box>
      )}
      <Box flexShrink={0}>
        <Text backgroundColor={theme[m.bg]} color={theme[m.fg]}> {m.label} </Text>
        <Text color={theme.dim}>  [</Text>
        <Text color={theme.fg}>{focused ? focused.slot : '-'}</Text>
        <Text color={theme.dim}>] {focused?.name || 'empty'}</Text>
      </Box>

      {/* Command-bar buffer takes over the middle when active */}
      {cmdMode !== 'normal' ? (
        <>
          <Text color={cmdMode === 'filter' ? theme.cyan : theme.magenta}>  {cmdMode === 'filter' ? '/' : ':'}</Text>
          {/* 0389: truncate-start, never wrap. The status bar is ONE row and it
              is the last thing on screen, so a buffer long enough to wrap grew
              the bar to two or three rows and pushed the whole frame past the
              terminal's height — the "UI jumped upward while I dictated"
              report. Dictation reaches this bar as a whole phrase in one write,
              so it hits the wrap threshold immediately where typing crept up on
              it. truncate-start keeps the END of the buffer visible, next to
              the caret, matching TextField's caret row. */}
          <Text color={theme.fg} wrap="truncate-start">{cmdBuffer}</Text>
          <Text color={theme.accent}>{caret ? '█' : ' '}</Text>
          <Text color={theme.dim} wrap="truncate">  ↵ run · esc cancel</Text>
        </>
      ) : (
        <>
          {filterActive && (
            <>
              <Text color={theme.dim}>  filter </Text>
              <Text color={theme.cyan}>/{filterActive}</Text>
              <Text color={theme.faint}> (/ to clear)</Text>
            </>
          )}
          {hints.keys !== '' && (
            <Box flexShrink={0}>
              <Text color={theme.accent}>  : </Text>
              <Text color={theme.dim}>{hints.keys}</Text>
            </Box>
          )}
        </>
      )}

      <Box flexGrow={1} />
      {/* 0389: the nav hints are dead weight while the user is typing a
          command — and they were taking the width the buffer needs, so a
          dictated phrase showed as a few characters between two ellipses.
          Hidden while the bar is active; the bar's own "↵ run · esc cancel"
          stays. */}
      {/* 0479: shown only when fitHints found room for it beside the key hints. */}
      {cmdMode === 'normal' && hints.nav && (
        <Box flexShrink={0}>
          {mode === 'list' ? (
            <Text color={theme.dim}>
              {listParts.map(([k, w], i) => (
                <Text key={k}>{i ? '  ' : ''}<Text color={theme.accent}>{k}</Text> {w}</Text>
              ))}
            </Text>
          ) : (
            <Text color={theme.dim}>
              <Text color={theme.accent}>← ↑ ↓ →</Text> move  <Text color={theme.accent}>↵</Text> open  <Text color={theme.accent}>n</Text> new  <Text color={theme.accent}>b</Text> bcast  <Text color={theme.accent}>esc</Text> settings
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}
