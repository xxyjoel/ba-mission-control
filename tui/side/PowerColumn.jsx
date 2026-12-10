// tui/side/PowerColumn.jsx — 0503: the side layout's third column.
//
//   ╭ POWER ───────────────────────── mc ╮   ← title row: the source ('mc' or
//                                              'Wattchdog'; "45s old" when stale)
//   │ SYSTEM ─────────────────────────── │   ← the whole Mac
//   │ total 14.2 W ▃▃▄▄▃▃▄▅▆▅▄▄▃▃▃▄▄▅▅▄  │
//   │ …                                  │
//   │ SESSION IMPACT ─────────────────── │   ← the sessions' share of it
//   │ ≈ 0.94 W of 14.2 W ██░░░░░░░░░ 7%  │
//   │ …                                  │
//   │ ≈ an estimate: Ghostty's watts …   │   ← footer
//   ╰────────────────────────────────────╯
//
// It draws only; the rows come from powerModel.js (pure, tested). It never
// changes the PTY size: that depends on the setting and the terminal width.

import React from 'react';
import { Box, Text } from 'ink';
import { powerLines } from './powerModel.js';

function toneColor(tone, theme) {
  return {
    red: theme.red, yellow: theme.yellow, green: theme.green, accent: theme.accent,
    blue: theme.blue, dim: theme.dim, faint: theme.faint, fg: theme.fg, white: theme.white,
  }[tone] || theme.fg;
}

// "2s", "45s", "3m" — how old the snapshot is.
export function snapAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`;
}

export default function PowerColumn({
  width, height, theme, wd, wdState, agents, selectedId, scan, hist, termApp, now = Date.now(),
}) {
  const inner = Math.max(10, width - 4);           // border 2 + padding 2
  const rows = Math.max(1, height - 4);            // border 2 + title + footer
  const { lines, footer } = powerLines({ wd, wdState, agents, selectedId, scan, hist, termApp, width: inner, rows });
  // The age shows only when the snapshot is stale: a seconds counter would
  // change on every render and make Ink rewrite the row for nothing.
  const age = wd && Number.isFinite(wd.takenAtMs) ? snapAge(now - wd.takenAtMs) : '';
  // 0508: 'mc' when the numbers are mc's own reading (server/macPower.mjs).
  const source = !wd || wdState === 'gone' ? '' : wd.source === 'mc' ? 'mc' : wdState === 'stale' ? `Wattchdog ${age} old` : 'Wattchdog';
  return (
    <Box flexDirection="column" width={width} height={height} flexShrink={0}
      borderStyle="round" borderColor={theme.faint} overflow="hidden">
      <Box height={1} overflow="hidden" paddingX={1}>
        <Text bold color={theme.accent}>POWER</Text>
        <Box flexGrow={1} />
        <Text color={wdState === 'stale' ? theme.yellow : theme.faint} wrap="truncate">{source}</Text>
      </Box>
      <Box flexDirection="column" paddingX={1} height={rows} overflow="hidden">
        {lines.map((parts, i) => (
          <Box key={i} height={1} overflow="hidden">
            <Text wrap="truncate">
              {parts.map((p, j) => (
                <Text key={j} color={toneColor(p.tone, theme)} bold={!!p.bold}>{p.text}</Text>
              ))}
            </Text>
          </Box>
        ))}
      </Box>
      <Box height={1} overflow="hidden" paddingX={1}>
        <Text color={theme.faint} wrap="truncate">{footer}</Text>
      </Box>
    </Box>
  );
}
