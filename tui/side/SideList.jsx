// tui/side/SideList.jsx — 0499: the side panel's card column.
//
// One compact card per live session (sideCard.js builds the rows). The page
// follows the selection (sideListWindow), so moving the selection IS paging.
// Every row is height 1 + overflow hidden: a row can never wrap and push the
// column past the terminal (0459). Dimmed while the user types into a session.

import React from 'react';
import { Box, Text } from 'ink';
import { sideCardModel } from './sideCard.js';
import { SIDE_LIST_W, SIDE_CARD_H, sideListWindow } from '../lib/sideLayout.js';

function toneColor(tone, theme) {
  return {
    red: theme.red, yellow: theme.yellow, green: theme.green, cyan: theme.cyan, orange: theme.orange, accent: theme.accent,
    blue: theme.blue, dim: theme.dim, faint: theme.faint, fg: theme.fg, white: theme.white,
  }[tone] || theme.fg;
}

function SideCard({ agent, selected, theme, threshold, warnPct, ports, dim }) {
  const innerW = SIDE_LIST_W - 4 - 2;   // list border + card border + card padding
  const m = sideCardModel(agent, { innerW, threshold, warnPct, ports });
  const c = (tone) => (dim ? theme.faint : toneColor(tone, theme));
  const border = selected ? theme.white
    : m.statusTone === 'red' ? theme.red
    : m.statusTone === 'yellow' ? theme.yellow
    : theme.faint;
  return (
    <Box flexDirection="column" borderStyle={selected ? 'bold' : 'round'} borderColor={dim ? theme.faint : border}
      paddingX={1} height={SIDE_CARD_H} width={SIDE_LIST_W - 2} flexShrink={0}>
      <Box height={1} overflow="hidden">
        <Text color={dim ? theme.faint : selected ? theme.accent : theme.dim}>{m.slotText}</Text>
        <Text color={dim ? theme.faint : selected ? theme.white : theme.fg} bold={selected} wrap="truncate">{m.name}</Text>
        <Box flexGrow={1} />
        <Text color={c(m.statusTone)}>{m.statusText}</Text>
      </Box>
      <Box height={1} overflow="hidden">
        <Text color={c(m.nextTone)} wrap="truncate">{m.nextText}</Text>
      </Box>
      <Box height={1} overflow="hidden">
        <Text wrap="truncate">
          {m.vitals.map((p, i) => <Text key={i} color={c(p.tone)}>{p.text}</Text>)}
        </Text>
      </Box>
    </Box>
  );
}

export default function SideList({
  agents, selectedSlot, theme, bodyH, threshold, warnPct, portsBySlot = {}, dim = false, filterMatches,
}) {
  const selIdx = Math.max(0, agents.findIndex(a => a.slot === selectedSlot));
  const win = sideListWindow({ bodyH, count: agents.length, selectedIndex: selIdx });
  const page = agents.slice(win.start, win.end);
  // 0502: in session mode the status bar and the pane say how to get back.
  const titleRight = dim ? '' : '↑↓ move · ↵ type';
  return (
    <Box flexDirection="column" width={SIDE_LIST_W} height={bodyH} flexShrink={0}
      borderStyle="round" borderColor={theme.faint} overflow="hidden">
      <Box height={1} overflow="hidden" paddingX={1}>
        <Text color={theme.dim}>SESSIONS {agents.length}</Text>
        <Box flexGrow={1} />
        <Text color={dim ? theme.accent : theme.faint}>{titleRight}</Text>
      </Box>
      {agents.length === 0 ? (
        <Box paddingX={1}><Text color={theme.dim}>no sessions · n to launch one</Text></Box>
      ) : page.map(a => {
        const matched = filterMatches ? filterMatches(a) : true;
        return (
          <SideCard key={a.id} agent={a} selected={a.slot === selectedSlot}
            theme={matched ? theme : { ...theme, fg: theme.dim, accent: theme.faint, white: theme.dim }}
            threshold={threshold} warnPct={warnPct} ports={portsBySlot[a.slot] || []} dim={dim && a.slot !== selectedSlot} />
        );
      })}
      <Box flexGrow={1} />
      <Box height={1} overflow="hidden" paddingX={1} justifyContent="center">
        {win.above + win.below > 0 ? (
          <Text color={theme.dim}>
            {win.above > 0 ? `▴ ${win.above} above` : ''}{win.above > 0 && win.below > 0 ? '  ' : ''}{win.below > 0 ? `▾ ${win.below} more` : ''}
            <Text color={theme.faint}>  [ ] page</Text>
          </Text>
        ) : <Text> </Text>}
      </Box>
    </Box>
  );
}
