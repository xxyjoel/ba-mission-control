// tui/Header.jsx — the one-line header (0502), and FleetInfo, the line the
// dashboard shows with what left the header.
//
//   ▶ bluearch-mc  █ 7 live  work 1  wait 0  idle 6  err 0     plan 5h 18% ↻2h · 7d 44% ↻3d  cost·week $96/$250  CST 15:43
//
// tui/lib/headerModel.js picks what fits; this file only draws it. The row is
// height 1 with overflow hidden, and the model never returns more than the
// width it is given, so the header can never wrap onto a second row.

import React from 'react';
import { Box, Text } from 'ink';
import { fmtK, localZoneName } from './lib/format.js';
import { headerModel } from './lib/headerModel.js';

function toneColor(tone, theme) {
  return {
    red: theme.red, yellow: theme.yellow, green: theme.green, accent: theme.accent,
    dim: theme.dim, faint: theme.faint, fg: theme.fg, white: theme.white,
  }[tone] || theme.fg;
}

function Segments({ list, theme }) {
  return list.map((s, i) => (
    <Text key={s.key}>
      {i > 0 ? '  ' : ''}
      {s.parts.map((p, j) => <Text key={j} color={toneColor(p.tone, theme)} bold={!!p.bold}>{p.text}</Text>)}
    </Text>
  ));
}

export default function Header({
  agents, nowStr, theme, width = 120,
  // 0500: ports still listening after their session's claude ended (the side
  // panel's scan; 0 when the side panel is off).
  orphanPorts = 0,
  // Claude's plan use (abtop's file) and the reset formatter.
  usage = null, fmtReset = null,
  weekCost = 0,
  // 0520: 'est' (whole account, estimated) or 'mac' (this Mac only), and the
  // weeklyBudgetUSD setting.
  weekKind = 'mac', weekBudget = 0,
  // Connected subscriptions; Cursor gets one short cell when signed in.
  subscriptions = null,
}) {
  const m = headerModel({
    agents, orphanPorts, usage, fmtReset, weekCost, weekKind, weekBudget, providers: subscriptions,
    zone: localZoneName(), nowStr,
  }, Math.max(0, (width | 0) - 2));
  return (
    <Box flexDirection="row" paddingX={1} height={1} flexShrink={0} overflow="hidden">
      <Box flexShrink={0}><Text wrap="truncate"><Segments list={m.left} theme={theme} /></Text></Box>
      <Box flexGrow={1} />
      <Box flexShrink={0}><Text wrap="truncate"><Segments list={m.right} theme={theme} /></Text></Box>
    </Box>
  );
}

// FleetInfo — 0502: the header items the one-line header dropped, for the
// dashboard: version, session time, sign-in and plan name, the over-context
// count and the status word. (Tokens, session cost, the week bar, the
// activity graph and the background count come from Aggregate below it.)
export function FleetInfo({ agents, threshold, sessionStr, theme, auth, version = '', subscriptions = null }) {
  const live = agents.filter(a => a.status !== 'empty');
  const waiting = live.filter(a => a.status === 'waiting').length;
  const errors = live.filter(a => a.status === 'error').length;
  const over = live.filter(a => (a.context || 0) >= threshold).length;
  const status = errors ? 'DEGRADED' : waiting ? 'AWAITING' : 'NOMINAL';
  const statusColor = errors ? theme.red : waiting ? theme.yellow : theme.green;
  const multiSubs = Array.isArray(subscriptions) && subscriptions.length >= 2;
  const sep = <Text color={theme.faint}>{' │ '}</Text>;
  return (
    <Box flexDirection="row" paddingX={1} height={1} flexShrink={0} overflow="hidden">
      <Text wrap="truncate">
        <Text color={theme.accent}>bluearch-mc </Text>
        <Text color={theme.dim}>{version ? `[${version}]` : ''}</Text>
        {sep}
        <Text color={theme.dim}>session </Text>
        <Text color={theme.accent}>{sessionStr}</Text>
        {live.length > 0 && (
          <>
            {sep}
            <Text color={theme.dim}>ctx≥{fmtK(threshold)} </Text>
            <Text color={over ? theme.yellow : theme.fg}>{over}/{live.length}</Text>
          </>
        )}
        {sep}
        <Text color={theme.dim}>status </Text>
        <Text color={statusColor}>{status}</Text>
        {!multiSubs && auth ? (
          <>
            {sep}
            <Text color={auth.ok ? theme.green : theme.red}>{auth.ok ? '◆ ' : '✕ '}</Text>
            <Text color={auth.ok ? theme.fg : theme.red}>
              {auth.ok ? (auth.email || auth.method || 'authed') : 'not signed in'}
            </Text>
            {auth.ok && auth.subscription && <Text color={theme.dim}> · {auth.subscription}</Text>}
          </>
        ) : null}
      </Text>
    </Box>
  );
}
