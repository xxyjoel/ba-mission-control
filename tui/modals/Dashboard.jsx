// tui/modals/Dashboard.jsx — single-screen fleet overview.
//
// Replaces "scan 10 cards visually" with a sortable table when triage
// matters more than per-slot detail. Built for the question "which of
// my 10 agents needs me right now?" — sort by status to surface
// waiting/error first, by cost to surface the spenders, by ctx % to
// surface the about-to-compact ones.
//
// Trigger: `D` from the main grid, or `:dash` from the command bar.
// Keys inside the dashboard:
//   ↑ ↓    move highlight (focuses the slot — closing dashboard preserves it)
//   S      cycle the sort column (slot → status → ctx → tpm → cost → age)
//   R      toggle sort direction
//   ↵      zoom the highlighted slot
//   K      kill the highlighted slot (still arm-then-confirm at App level)
//   D / esc close
//
// The dashboard is a READ overlay — it doesn't fork the snapshot. The
// table refreshes via the same fleet subscription that powers everything
// else, so a long-running session's age / cost ticks live in front of
// the user without leaving the view.

import React, { useState, useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import { modelColor, resolveAgentModel } from '../lib/models.js';
import { fmtK, fmtMoney, fmtMoneyMeasured, fmtDuration, trunc, padCol, humanize, UNMEASURED } from '../lib/format.js';
import { fmtWeek } from '../lib/headerModel.js';

// Ordered list of sortable columns — `S` cycles through these.
const SORT_KEYS = ['slot', 'status', 'ctx', 'tpm', 'cost', 'age'];

// Status sort priority: things that need user attention bubble first,
// then live work, then idle states. Used when sortKey === 'status'.
const STATUS_PRIORITY = {
  error: 0,
  waiting: 1,
  working: 2,
  paused: 3,
  idle: 4,
  empty: 5,
};

// Compact status pill used in the table — same vocabulary as Card but
// single-token width so columns align across rows.
const STATUS_LABEL = {
  working: '●WORK',
  waiting: '◉WAIT',
  idle:    '○IDLE',
  paused:  '⏸PAUS',
  error:   '✕ERR ',
  empty:   ' EMP ',
};

// 0420: a provider that cannot measure a figure ships it as null. These
// return null for "unmeasured" so the cells print UNMEASURED and the sorts put
// the slot last — never NaN, never a fabricated 0. A catalog entry without a
// maxCtx (non-Claude models) has no ctx % either.
// 0453: m is the RUNNING model (resolveAgentModel) — a CLI-form id in
// a.model or a mid-session /model switch must not read as unknown (CTX 0%).
function ctxFrac(a) {
  const m = resolveAgentModel(a);
  if (a.context === null || (m && !(m.maxCtx > 0))) return null;
  return m ? (a.context || 0) / m.maxCtx : 0;
}
function sparkRate(a) {
  if (a.spark === null) return null;
  const sp = a.spark || [];
  return sp.length ? sp.slice(-3).reduce((s, x) => s + x, 0) / 3 : 0;
}
const costOf = (a) => (a.costSession === null ? null : (a.costSession || 0));
// Descending, unmeasured last. Same sign as the old `b - a` for numbers.
function descBy(va, vb) {
  if (va === vb) return 0;
  if (va === null) return 1;
  if (vb === null) return -1;
  return vb - va;
}

function statusColor(s, theme) {
  if (s === 'error')   return theme.red;
  if (s === 'waiting') return theme.yellow;
  if (s === 'working') return theme.accent;
  if (s === 'paused')  return theme.faint;
  return theme.dim;
}

// Compact model badge — fixed-width so the column doesn't jitter.
function modelBadge(id) {
  if (id?.startsWith('opus'))   return 'OPS';
  if (id?.startsWith('sonnet')) return 'SON';
  if (id?.startsWith('haiku'))  return 'HAI';
  return '—  ';
}

export default function Dashboard({
  agents,
  threshold,
  theme,
  weekCost = 0,
  weekKind = 'mac',
  dayCost = 0,
  budget = 0,
  onClose,
  onZoom,
  onFocus,
  initialSlot = 1,
  width = 100,
}) {
  const [sortKey, setSortKey] = useState('slot');
  const [reverse, setReverse] = useState(false);
  const [hi, setHi] = useState(initialSlot);

  const live = useMemo(() => agents.filter(a => a.status !== 'empty'), [agents]);

  const sorted = useMemo(() => {
    const cmp = (a, b) => {
      switch (sortKey) {
        case 'status': return (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9);
        case 'ctx': return descBy(ctxFrac(a), ctxFrac(b)); // ctx desc — fuller first
        case 'tpm': return descBy(sparkRate(a), sparkRate(b)); // rate desc
        case 'cost': return descBy(costOf(a), costOf(b)); // cost desc
        case 'age': {
          // Oldest first (longest running). Slots that never entered
          // working state get a 0 timestamp → fall to the bottom.
          const ta = a.workingStartTs || Number.MAX_SAFE_INTEGER;
          const tb = b.workingStartTs || Number.MAX_SAFE_INTEGER;
          return ta - tb;
        }
        default: return a.slot - b.slot;
      }
    };
    const out = [...live].sort(cmp);
    return reverse ? out.reverse() : out;
  }, [live, sortKey, reverse]);

  // Keep the highlight valid as the list re-sorts. If the previously-
  // highlighted slot is still in the list we keep it; otherwise we
  // anchor to the top row.
  const hiInList = sorted.find(a => a.slot === hi) ? hi : (sorted[0]?.slot || initialSlot);

  useInput((input, key) => {
    if (key.escape || input === 'd' || input === 'D') { onClose?.(); return; }
    if (input === 's' || input === 'S') {
      setSortKey(k => SORT_KEYS[(SORT_KEYS.indexOf(k) + 1) % SORT_KEYS.length]);
      return;
    }
    if (input === 'r' || input === 'R') { setReverse(v => !v); return; }
    if (key.upArrow || key.downArrow) {
      const i = sorted.findIndex(a => a.slot === hiInList);
      const next = key.upArrow ? Math.max(0, i - 1) : Math.min(sorted.length - 1, i + 1);
      const nextSlot = sorted[next]?.slot;
      if (nextSlot) { setHi(nextSlot); onFocus?.(nextSlot); }
      return;
    }
    if (key.return) {
      const t = sorted.find(a => a.slot === hiInList);
      if (t) onZoom?.(t.id);
      return;
    }
  });

  // Column header — show sort arrow next to the active key.
  const colHeader = (label, key, w) => (
    <Text color={sortKey === key ? theme.accent : theme.dim} bold={sortKey === key}>
      {label.padEnd(w)}
    </Text>
  );

  const now = Date.now();

  return (
    <Box
      flexDirection="column"
      borderStyle="bold"
      borderColor={theme.accent}
      paddingX={2}
      paddingY={1}
      width={width}
    >
      <Box>
        <Text color={theme.accent}>━━ FLEET DASHBOARD </Text>
        <Text color={theme.dim}>· {sorted.length} live</Text>
        <Box flexGrow={1} />
        <Text color={theme.faint}>sort: </Text>
        <Text color={theme.accent}>{sortKey}</Text>
        <Text color={theme.faint}> {reverse ? '↑' : '↓'}</Text>
        <Text color={theme.dim}>  ·  </Text>
        <Text color={theme.faint}>day </Text>
        <Text color={budget > 0 && dayCost >= budget ? theme.red : theme.fg}>{fmtMoney(dayCost)}</Text>
        {budget > 0 && (
          <>
            <Text color={theme.faint}> / </Text>
            <Text color={theme.dim}>{fmtMoney(budget)}</Text>
          </>
        )}
        <Text color={theme.dim}>  ·  </Text>
        <Text color={theme.faint}>week </Text>
        <Text color={theme.fg}>{fmtWeek(weekCost, weekKind)}</Text>
      </Box>

      <Box marginTop={1}>
        {colHeader('SLOT', 'slot', 6)}
        <Text color={theme.dim}>{'NAME'.padEnd(18)}</Text>
        <Text color={theme.dim}>{'MODEL'.padEnd(6)}</Text>
        {colHeader('STATUS', 'status', 8)}
        {colHeader('CTX%', 'ctx', 7)}
        {colHeader('TOK/M', 'tpm', 8)}
        {colHeader('COST', 'cost', 9)}
        {colHeader('AGE', 'age', 8)}
        <Text color={theme.dim}>ACTIVITY</Text>
      </Box>

      {sorted.length === 0 ? (
        <Box marginTop={1}>
          <Text color={theme.faint}>  fleet empty — launch a session with </Text>
          <Text color={theme.accent}>n</Text>
        </Box>
      ) : sorted.map(a => {
        const sel = a.slot === hiInList;
        const runId = resolveAgentModel(a)?.id ?? a.model; // 0453: running model
        const frac = ctxFrac(a);
        const ctxPct = frac === null ? null : Math.round(frac * 100);
        const rate = sparkRate(a);
        const tpm = rate === null ? null : Math.round(rate * 8000);
        const ageMs = a.workingStartTs ? now - a.workingStartTs : 0;
        const ageStr = a.workingStartTs ? fmtDuration(ageMs) : '—';
        return (
          <Box key={a.id}>
            <Text color={sel ? theme.accent : theme.faint}>{sel ? '▶ ' : '  '}</Text>
            <Text color={sel ? theme.accent : theme.dim}>{`[${a.slot}]`.padEnd(4)}</Text>
            {/* 0460: pad in display cells (padCol), not code units — a wide-glyph
                name misaligned every column to its right. humanize() strips any
                escape a name could carry, same as Zoom; the '—' fallback comes
                after it so an escape-only name still shows a placeholder. */}
            <Text color={sel ? theme.fg : theme.dim} bold={sel}>{padCol(trunc(humanize(a.name || '') || '—', 17), 18)}</Text>
            <Text color={modelColor(runId, theme)}>{modelBadge(runId).padEnd(6)}</Text>
            <Text color={statusColor(a.status, theme)}>{(STATUS_LABEL[a.status] || a.status).padEnd(8)}</Text>
            <Text color={ctxPct >= 90 ? theme.red : ctxPct >= 80 ? theme.yellow : theme.fg}>{(ctxPct === null ? UNMEASURED : `${ctxPct}%`).padEnd(7)}</Text>
            <Text color={theme.fg}>{(tpm === null ? UNMEASURED : fmtK(tpm)).padEnd(8)}</Text>
            <Text color={theme.fg}>{fmtMoneyMeasured(a.costSession).padEnd(9)}</Text>
            <Text color={theme.faint}>{ageStr.padEnd(8)}</Text>
            <Box flexGrow={1} flexShrink={1} overflow="hidden">
              {/* 0460: activity is raw session text (a Bash command line); humanize()
                  strips OSC 8 / BEL / C1 so it cannot reach the terminal, as Card does
                  for its todo and subagent rows. */}
              <Text color={theme.faint} wrap="truncate">{humanize(a.activity || '')}</Text>
            </Box>
          </Box>
        );
      })}

      <Box marginTop={1}>
        <Text color={theme.dim}>
          <Text color={theme.accent}>↑↓</Text> select  ·  <Text color={theme.accent}>↵</Text> zoom  ·  <Text color={theme.accent}>S</Text> sort  ·  <Text color={theme.accent}>R</Text> reverse  ·  <Text color={theme.accent}>D</Text>/<Text color={theme.accent}>esc</Text> close
        </Text>
      </Box>
    </Box>
  );
}
