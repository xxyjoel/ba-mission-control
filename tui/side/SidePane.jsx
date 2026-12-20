// tui/side/SidePane.jsx — 0499: the side panel's right pane.
//
//   session · details · changes    Tab switch      ← tab row
//   [1] api-server OPUS 5.5 ⎇ main ctx 96k/1M 10% ⧗1d05h worked · 61d old
//   claude's own screen (PtyPane), or the details tab
//   footer hint
//
// List mode: PtyPane is PASSIVE — it shows the session through
// agent.peekView(), takes no keys, and never revives a stopped claude.
// Session mode: PtyPane attaches as zoom does and every key goes to claude
// except the few zoom keeps (Ctrl+Q back to the list, Ctrl+F scroll).
// 0505: a third tab, changes — the session's recent code edits. In list mode
// it follows the selection; ↵ steps in (read mode: the border turns white,
// App's key handler scrolls and switches files, Esc steps back out).
// 0514: when git finds changed files in the session's folder, the tab shows
// them instead (gitFilesLines.js): the files in a column, the selected
// file's short diff beside them when the pane is wide; ↵ opens a file.

import React from 'react';
import { Box, Text } from 'ink';
import PtyPane from '../zoom/PtyPane.jsx';
import { resolveAgentModel, modelColor } from '../lib/models.js';
import { fmtK, fmtDurShort, workedTimeMs, conversationAgeMs, trunc, humanize, UNKNOWN } from '../lib/format.js';
import { detailsLines } from './detailsLines.js';
import { changesBrowse, changesRead } from './changesLines.js';
import { gitListView, gitFileView, gitListOn, GIT_HINTS } from './gitFilesLines.js';

function toneColor(tone, theme) {
  return {
    red: theme.red, yellow: theme.yellow, green: theme.green, accent: theme.accent,
    blue: theme.blue, dim: theme.dim, faint: theme.faint, fg: theme.fg, white: theme.white,
  }[tone] || theme.fg;
}

// "61d" for an old conversation; finer under two days.
export function fmtConvoAge(ms) {
  if (ms == null) return UNKNOWN;
  const d = Math.floor(ms / 86_400_000);
  return d >= 2 ? `${d}d` : fmtDurShort(ms);
}

// The pane's header line, as parts cut to `width` (lowest priority last).
export function infoParts(agent, width, now = Date.now()) {
  const model = resolveAgentModel(agent);
  const label = model?.label || (agent.resolvedModel ? trunc(humanize(String(agent.resolvedModel)), 18) : '—');
  const maxCtx = model && Number.isFinite(model.maxCtx) ? model.maxCtx : null;
  const ctx = agent.context;
  const pct = maxCtx && ctx != null ? ` ${Math.round((ctx / maxCtx) * 100)}%` : '';
  const worked = workedTimeMs(agent, now);
  const parts = [
    { text: `[${agent.slot}] `, tone: 'accent' },
    { text: trunc(humanize(agent.name || '—'), 24), tone: 'white', bold: true },
    { text: `  ${label}`, tone: 'model' },
    { text: `  ⎇ ${trunc(humanize(agent.branch || '—'), 24)}`, tone: 'dim' },
    { text: `  ctx ${ctx != null ? fmtK(ctx) : UNKNOWN} / ${maxCtx ? fmtK(maxCtx) : UNKNOWN}${pct}`, tone: 'dim' },
    { text: `  ⧗${worked != null ? fmtDurShort(worked) : UNKNOWN} worked`, tone: 'dim' },
    { text: ` · conversation ${fmtConvoAge(conversationAgeMs(agent, now))} old`, tone: 'dim' },
  ];
  const out = [];
  let used = 0;
  for (const p of parts) {
    if (used + p.text.length > width) break;
    out.push(p);
    used += p.text.length;
  }
  return { parts: out, modelId: model?.id || agent.model };
}

// 0505: the changes tab. Browse in list mode; read (one file, scrolled) once
// stepped in. onMeasure hands App the counts its key handler clamps with.
// 0514: the git view when it is the kind on screen (see changesKind).
export function changesKind(reading, view, git) {
  return reading ? (view?.kind === 'git' ? 'git' : 'edits') : (gitListOn(git) ? 'git' : 'edits');
}

function ChangesTab({ agent, git, gitPatch, reading, view, width, rows, theme, onMeasure }) {
  const sel = { file: view?.file || 0, filePath: view?.filePath || null };
  const r = changesKind(reading, view, git) === 'git'
    ? (reading && view?.open
      ? gitFileView({ agent, git, patch: gitPatch, width, rows, ...sel, scroll: view?.scroll || 0 })
      : gitListView({ agent, git, patch: gitPatch, width, rows, ...sel, stepped: reading }))
    : reading
      ? changesRead({ agent, git, width, rows, ...sel, scroll: view?.scroll || 0 })
      : changesBrowse({ agent, git, width, rows });
  onMeasure?.(r);
  return (
    <Box flexDirection="column" width={width} height={rows} overflow="hidden">
      {r.lines.map((parts, i) => (
        <Box key={i} height={1} overflow="hidden">
          <Text wrap="truncate">
            {parts.map((p, j) => (p.inverse
              ? <Text key={j} color={theme.bg} backgroundColor={theme.fg}>{p.text}</Text>
              : <Text key={j} color={toneColor(p.tone, theme)} bold={!!p.bold}>{p.text}</Text>))}
          </Text>
        </Box>
      ))}
    </Box>
  );
}

function DetailsTab({ agent, proc, orphans, git, cost, width, rows, theme }) {
  const lines = detailsLines({ agent, proc, orphans, git, cost, width });
  const shown = lines.length > rows ? lines.slice(0, Math.max(0, rows - 1)) : lines;
  return (
    <Box flexDirection="column" width={width} height={rows} overflow="hidden">
      {shown.map((parts, i) => (
        <Box key={i} height={1} overflow="hidden">
          <Text wrap="truncate">
            {parts.map((p, j) => <Text key={j} color={toneColor(p.tone, theme)}>{p.text}</Text>)}
          </Text>
        </Box>
      ))}
      {lines.length > rows && (
        <Text color={theme.faint} wrap="truncate">  … {lines.length - shown.length} more lines (a taller terminal shows them)</Text>
      )}
    </Box>
  );
}

export default function SidePane({
  agent, liveAgent, mode, tab, width, height, ptyCols, ptyRows, theme,
  hideUpdateBanner = true, onExitSession, proc, orphans = [],
  git = null, gitPatch = null, changesView = null, onChangesMeasure,
  // 0520: { week: costLedger.sessionSummary(sessionId), ready } for COST.
  cost = null,
}) {
  const typing = mode === 'session';
  const reading = mode === 'read';
  const innerW = Math.max(10, width - 4);
  const bodyRows = Math.max(1, height - 5);
  const tabs = ['session', 'details', 'changes'];
  const info = agent ? infoParts(agent, innerW) : { parts: [] };
  const hasOrphan = orphans.length > 0;
  // 0502: in session mode the keys are in the status bar and the tab-row
  // corner already; the footer stays empty (its row stays, so the PTY size
  // does not depend on the mode).
  const gitKind = tab === 'changes' && changesKind(reading, changesView, git) === 'git';
  const footer = !agent ? 'n to launch a session'
    : typing ? ''
    : reading && gitKind ? GIT_HINTS[changesView?.open ? 'open' : 'list']
    : reading ? '↑↓ PgUp PgDn scroll · ← → file · Esc back to the list'
    : tab === 'details' ? `Tab → changes · ↵ to type into this session${hasOrphan ? ' · x stop an orphan port' : ''}`
    : tab === 'changes' && gitKind ? GIT_HINTS.browse
    : tab === 'changes' ? '↑↓ another session · ↵ step in to read · Tab → session'
    : 'live view · ↵ to type into this session · Tab → details';
  const stepped = typing || reading;
  return (
    <Box flexDirection="column" width={width} height={height} flexShrink={0}
      borderStyle={stepped ? 'bold' : 'round'} borderColor={stepped ? theme.white : theme.faint} overflow="hidden">
      <Box height={1} overflow="hidden" paddingX={1}>
        {tabs.map((t, i) => (
          <Text key={t}>
            {i > 0 ? <Text color={theme.faint}>   </Text> : null}
            {t === tab
              ? <Text color={theme.bg} backgroundColor={theme.fg}>{` ${t} `}</Text>
              : <Text color={theme.dim}>{t}</Text>}
          </Text>
        ))}
        <Box flexGrow={1} />
        <Text color={theme.faint}>{typing ? 'Ctrl+Q back to list' : reading && gitKind && changesView?.open ? 'Esc back to files' : reading ? 'Esc back to list' : 'Tab switch'}</Text>
      </Box>
      <Box height={1} overflow="hidden" paddingX={1}>
        <Text wrap="truncate">
          {info.parts.map((p, i) => (
            <Text key={i} bold={!!p.bold}
              color={p.tone === 'model' ? modelColor(info.modelId, theme) : toneColor(p.tone, theme)}>{p.text}</Text>
          ))}
        </Text>
      </Box>
      <Box paddingX={1} height={bodyRows} overflow="hidden">
        {!agent ? (
          <Text color={theme.dim}>no session selected</Text>
        ) : tab === 'details' ? (
          <DetailsTab agent={agent} proc={proc} orphans={orphans} git={git} cost={cost} width={innerW} rows={bodyRows} theme={theme} />
        ) : tab === 'changes' ? (
          <ChangesTab agent={agent} git={git} gitPatch={gitPatch} reading={reading} view={changesView}
            width={innerW} rows={bodyRows} theme={theme} onMeasure={onChangesMeasure} />
        ) : (
          <PtyPane
            key={`${agent.id}:${typing ? 'session' : 'peek'}`}
            agent={liveAgent || agent}
            width={ptyCols}
            height={bodyRows}
            focus={typing}
            passive={!typing}
            onClose={typing ? onExitSession : undefined}
            theme={theme}
            hideUpdateBanner={hideUpdateBanner}
          />
        )}
      </Box>
      <Box height={1} overflow="hidden" paddingX={1}>
        <Text color={stepped ? theme.fg : theme.dim} wrap="truncate">{footer}</Text>
      </Box>
    </Box>
  );
}
