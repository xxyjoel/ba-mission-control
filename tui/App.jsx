// tui/App.jsx — top-level Ink component.
//
// Owns: hotkeys, focus, modal routing, settings persistence, fleet
// subscription, toast queue, command-bar state. The Fleet (passed in as a
// prop) is the authoritative source of agent state — we mirror its snapshot
// into React state on every 'change' event. All actions (launch, pause,
// resume, kill, broadcast, message) round-trip through the fleet so the
// in-card tails and the bottom fleet log always reflect what's actually
// happening to the underlying claude subprocesses.

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Box, Text, useInput, useApp, useStdout } from 'ink';
import { homedir } from 'node:os';
import { join, resolve as pathResolve } from 'node:path';
import { existsSync, readFileSync, realpathSync } from 'node:fs';

import Header, { FleetInfo } from './Header.jsx';
import Aggregate from './Aggregate.jsx';
import Card     from './Card.jsx';
import FleetLog, { deriveFleetLog } from './FleetLog.jsx';
import StatusBar from './StatusBar.jsx';

import Help        from './modals/Help.jsx';
import QuitConfirm from './modals/QuitConfirm.jsx';
import Broadcast   from './modals/Broadcast.jsx';
import Dashboard   from './modals/Dashboard.jsx';
import BackgroundSessions from './modals/BackgroundSessions.jsx';
import NewSession  from './modals/NewSession.jsx';
import Settings    from './modals/Settings.jsx';
import Zoom        from './modals/Zoom.jsx';
import RepoPicker  from './modals/RepoPicker.jsx';
import ShellOverlay from './modals/ShellOverlay.jsx';
import SubscriptionLogin from './modals/SubscriptionLogin.jsx';

import { cdToCwd } from '../server/shellSession.mjs';
import { listProviders, enabledProviders, getProvider, cursorModeFor } from '../server/providers/index.mjs';

import { THEMES, DEFAULT_THEME } from './lib/themes.js';
import { MODELS, resolveModelId, modelIds, modelIds as catalogModelIds } from './lib/models.js';
import { probeAll, saveModelCache, applyCacheToCatalog, getClaudeVersion, autoProbeOnVersionChange, loadModelCache } from './lib/modelProbe.js';
import { loadSettings, saveSettings, FLEET_LOG_LINES_MAX } from './lib/settings.js';
import { nextLaunchSlot } from './lib/slots.js';
import { computeGridLayout, chunkRows, MAX_TOAST_ROWS } from './lib/gridLayout.js';
import { zoomModalWidth } from './lib/zoomGeometry.js';
import { fleetViewportDims, sideActive, sideBodyH, sidePaneW, sidePtyDims, sideListWindow, sidePowerOn, SIDE_POWER_W, SIDE_PANE_CHROME_COLS } from './lib/sideLayout.js';
import { gitListOn, gitFileIndex, TWO_COL_MIN_W, GIT_READ_HINTS } from './side/gitFilesLines.js';
import SideList from './side/SideList.jsx';
import SidePane from './side/SidePane.jsx';
import { ProcWatch, SCAN_EVERY_MS } from '../server/procTree.mjs';
import { readWattchdog, terminalAppName, WATTCHDOG_READ_EVERY_MS } from '../server/wattchdog.mjs';
import { PowerFeed } from '../server/powerFeed.mjs';
import PowerColumn from './side/PowerColumn.jsx';
import Popup from './lib/Popup.jsx';
import { pushPowerSample } from './side/powerModel.js';
import { orphanConfirmParts } from './side/detailsLines.js';
import { normalizeTypedText } from './lib/typedText.js';
import { CostLedger } from '../server/costLedger.mjs';
import {
  recordReading, bestRate, withBest, weekFigure, planWeekStart, localMidnight,
  loadPlanHistory, savePlanHistory,
} from './lib/planRate.js';
import { fmtWeek } from './lib/headerModel.js';
import { syncFromSnapshot, getResumeRecord, listOpenResumeRecords, clearResumeRecord, listHistory, setQuitMode } from './lib/sessionStore.js';
import { getTemplate, listTemplates, templateSessionProvider } from './lib/templateStore.js';
import { probeAuth, authSummary } from './lib/auth.js';
import { versionLine, VERSION } from './lib/version.js';
import { removeSession } from '../server/claudeSessions.mjs';
import { probeClaudeVersion } from './lib/claudeVersion.js';
import { watchInstall } from './lib/installWatch.js';
import { readUsage, fmtReset, mergeUsage, loadHeldUsage, saveHeldUsage } from './lib/usage.js';
import { dlog } from './lib/debugLog.js';
import { postSlack } from './lib/slack.js';
import { listRecentRepos } from '../server/repos.mjs';
import { claudeSessionPath } from '../server/sessionFileTailer.mjs';
import { gitChangeSummary, gitFilePatch } from '../server/gitChanges.mjs';
import { findTranscriptPath as findCursorTranscriptPath } from '../server/providers/cursor/transcriptTailer.mjs';
import { getConfigDir, isSandboxed } from './lib/configDir.js';
import { isDebugKeysActive, setDebugKeysActive, clearDebugKeysLog, DEBUG_KEYS_PATH } from './lib/debugKeys.js';
import { appendMemoryNote, readProjectMemory, injectMemoryIntoPrompt, memoryPathFor } from './lib/projectMemory.js';
import { isPluginEnabled } from './lib/plugins.js';
import { listIssuesForCwd } from './lib/tasks.js';
import { fmtClock, fmtDuration, fmtMoney, fmtMoneyMeasured, humanize, trunc } from './lib/format.js';
import { resolveKillTarget } from './lib/killTarget.js';
import { wireCursorUsageSync } from './lib/cursorUsage.js';

// Permission modes claude CLI accepts. Source: `claude --help`.
//   default              — prompt on every potentially-mutating tool
//   acceptEdits          — auto-approve file edits, prompt on bash/etc.
//   auto                 — model decides; light-touch prompts
//   plan                 — read-only planning; no edits issued
//   dontAsk              — never prompt; for safe/observed sessions
//   bypassPermissions    — no guardrails. Scratch dirs only.
// TODO(0439): import CLAUDE_PERMISSION_MODES from server/permissionModes.mjs — this copy can drift from the list the hook/transcript validators accept.
const PERMISSION_MODES = ['default', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'];

// 0420: which CLI runs a slot. Snapshots and records from before providers
// existed carry no field and are Claude.
function providerOf(agentOrRecord) {
  return agentOrRecord?.provider || 'claude';
}

// 0462: the session's REAL transcript — the file the CLI writes and the tailer
// follows — for `:transcript` / `:where`. These verbs used to print mc's legacy
// stream-json log (~/.local/state/claude-mc/sessions/<sid>.jsonl, which a PTY
// slot never writes) or `null` for a non-UUID sid. Claude: the tailer re-points
// agent.sessionId when claude rotates its file (/clear), so cwd + sessionId at
// command time name the live file. Cursor: whatever findTranscriptPath finds.
// Returns null when there is no file to name.
const CLAUDE_PROJECTS_DIR = join(homedir(), '.claude', 'projects');
function transcriptPathOf(agent) {
  if (providerOf(agent) === 'cursor') {
    try { return findCursorTranscriptPath(agent.sessionId) || null; } catch { return null; }
  }
  if (providerOf(agent) !== 'claude') return null;
  // claudeSessionPath throws on a non-UUID sid (path-traversal guard). It only
  // builds the path, so check the disk too: a fresh --session-id launch has no
  // file until claude writes its first line.
  try {
    const p = claudeSessionPath({ cwd: agent.cwd, sessionId: agent.sessionId });
    return existsSync(p) ? p : null;
  } catch { return null; }
}
// 0462: a path toast must stay copyable, so it skips humanize() (which turns
// HOME into `~`, cuts any path over 60 chars to `…/leaf` and UUIDs to 8 chars)
// but keeps its terminal-safety half: no C0/C1 control bytes, no line breaks.
// A Cursor path carries readdir-derived names, so this is not optional.
function pathSafe(p) {
  return String(p ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

// Launch defaults for a non-Claude provider: its own settings when they name a
// valid value, else the Claude default mapped across (D4) / the vendor's auto.
function providerDefaultMode(provider, settings) {
  const p = getProvider(provider);
  const own = p && settings?.[p.defaultModeSetting];
  if (own && p.permissionModes.includes(own)) return own;
  return cursorModeFor(settings?.defaultPermission);
}
function providerDefaultModel(provider, settings) {
  const p = getProvider(provider);
  const own = (p && settings?.[p.defaultModelSetting]) || 'auto';
  return String(own).startsWith(`${provider}:`) ? own : `${provider}:${own}`;
}

// Toast kinds drive color. Auto-dismissed by a timer in App.
const TOAST_COLORS = { error: 'red', warn: 'yellow', info: 'accent', ok: 'green' };

// Feedback strip — always rendered above the status bar so the affordance
// is visible. Shows queued toasts (actions, errors, command output) or a
// short idle hint when empty. Multiple toasts stack vertically.
// Module-level on purpose: defined inside App it got a fresh component
// identity every render, so React unmounted + remounted the subtree (Yoga
// node churn) on every single frame (energy review 2026-08, finding 8).
function FeedbackStrip({ toasts, theme }) {
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        <Text color={theme.accent}>▸ FEEDBACK</Text>
        <Text color={theme.dim}> · </Text>
        <Text color={theme.faint}>{toasts.length === 0 ? 'idle' : `${toasts.length} message${toasts.length === 1 ? '' : 's'}`}</Text>
      </Box>
      {toasts.length === 0 ? (
        <Box>
          <Text color={theme.faint}>  ready · </Text>
          <Text color={theme.dim}>press </Text>
          <Text color={theme.accent}>?</Text>
          <Text color={theme.dim}> for help · </Text>
          <Text color={theme.accent}>n</Text>
          <Text color={theme.dim}> new session · </Text>
          <Text color={theme.accent}>:</Text>
          <Text color={theme.dim}> command bar</Text>
        </Box>
      ) : toasts.map(t => (
        <Box key={t.id}>
          <Text color={theme[TOAST_COLORS[t.kind] || 'accent']}>  ● </Text>
          <Text color={theme.fg} wrap="truncate">{t.text}</Text>
        </Box>
      ))}
    </Box>
  );
}

// Frame budget for coalescing fleet 'change' events into re-renders. Agents
// emit 'change' at high frequency (every JSONL line across ~11 sessions);
// without coalescing the whole App re-rendered + re-snapshotted per event,
// pinning a CPU core. 100ms ≈ 10fps — well above the readable rate for status
// text, and leading-edge (below) keeps the first change of a burst instant.
const RENDER_COALESCE_MS = 100;
// When the whole fleet is idle (no working/waiting agent), the derived-stats
// clock backs off to this cadence instead of the active tickRate — no
// per-second CPU wakeups when nothing is happening.
const IDLE_TICK_MS = 3000;

// 0464: a string signature of everything a fleet snapshot can draw. Two
// snapshots with the same signature draw the same screen. The top-level `now`
// stamp differs on every snapshot() call and is not drawn, so it is left out.
// A string, not a structural compare against the previous object: a field a
// toJSON returns by reference (and later mutates in place) would be the SAME
// object in both snapshots and hide a real change.
// The sampled process stats are compared at the resolution the card shows
// (whole % and MiB, the same rounding Fleet uses to decide whether to emit):
// raw ps samples jitter every few seconds on an idle claude.
const sigReplacer = (k, v) => {
  if (k === 'procCpu' && typeof v === 'number') return Math.round(v);
  if (k === 'procMemKb' && typeof v === 'number') return Math.round(v / 1024);
  // 0505: the edits list can hold thousands of lines of code. A new edit
  // always changes its count or its newest entry, so sign it by those: the
  // signature stays small, and is built on every fleet change.
  if (k === 'edits' && Array.isArray(v)) {
    const e = v[v.length - 1];
    return `${v.length}:${e?.ts ?? ''}:${e?.file ?? ''}:${e?.added ?? ''}:${e?.removed ?? ''}`;
  }
  return v;
};
export const snapshotSig = (snap) => JSON.stringify(snap ? { ...snap, now: 0 } : null, sigReplacer);
// 0464: the fleet is "active" while any agent is working or waiting. Only then
// does the header clock tick in seconds; at idle it shows minutes, so an idle
// screen changes at most once a minute.
const fleetActive = (agents) => (agents || []).some(a => a.status === 'working' || a.status === 'waiting');
const clockStamp = (active, ms = Date.now()) => (active ? ms : Math.floor(ms / 60_000) * 60_000);
// How long a terminal resize must be quiet before the fleet's PTY geometry
// follows it. A window drag emits a stream of intermediate sizes and each one
// applied would make every session's claude reprint its whole frame, leaving
// the pre-resize copy in the scrollback. 250ms is below the threshold where a
// deliberate resize feels unresponsive and well above a drag's event spacing.
const VIEWPORT_SETTLE_MS = 250;
// 0499: how long the side panel must show a session before its new reply
// counts as read. Moving the selection past a card does not clear it.
const SIDE_SEEN_MS = 2000;
// 0505: the git row. Read GIT_DELAY_MS after a session's details or changes
// tab comes on screen (or after its next edit), then every GIT_EVERY_MS.
const GIT_DELAY_MS = 400;
const GIT_EVERY_MS = 10_000;
// 0514: the selected file's diff is read this long after the selection
// settles, so holding ↓ through the list starts one git, not one per row.
const PATCH_DELAY_MS = 150;

// Height budget for the full-screen overlays (zoom, shell). The frame is:
//   wrapper paddingY (2) + overlay body + FeedbackStrip (1 header +
//   max(1, toasts)) + StatusBar (1)
// so the body may take at most termRows - (3 + feedbackRows). 0408/I6+R2:
// this used to be floored at 10 rows, which on a short terminal PUSHED the
// frame past the last screen row — Ink cannot erase a frame taller than the
// terminal, so the view tore and scrolled. Clamp instead: the body shrinks
// to as little as 1 row, but the frame never exceeds the screen.
export function overlayHeight(termRows, toastCount) {
  const feedbackRows = 1 + Math.max(1, toastCount);
  return Math.max(1, termRows - (3 + feedbackRows));
}

// Model ids New Session cycles for a provider. Claude keeps the live catalog;
// other providers only see their own namespaced (`<id>:…`) entries.
// TODO(provider-models): simplify once models.js ships modelIds(provider).
function modelsForProvider(id) {
  if (id === 'claude') return modelIds();
  try { return (modelIds(id) || []).filter(k => typeof k === 'string' && k.startsWith(`${id}:`)); } catch { return []; }
}
const providerModelLabel = (id) => {
  if (!id) return '—';
  return MODELS[id]?.label || String(id).replace(/^[a-z]+:/, '') || '—';
};

// `providers`, `loginSpawn` and the onProvider* callbacks are test seams;
// main.jsx passes none of them.
export default function App({
  fleet, auth: initialAuth,
  providers: providerList = listProviders(), loginSpawn,
  onProviderConnected: onProviderConnectedProp, onProviderDisconnected: onProviderDisconnectedProp,
  // 0520: the spending recount (server/costLedger.mjs). Tests pass a stand-in.
  costLedger: costLedgerProp = null,
}) {
  const { exit, suspendTerminal } = useApp();
  const { stdout } = useStdout();

  const [snapshot, _setSnapshot] = useState(() => fleet.snapshot());
  // Mirror snapshot into a ref so background loops (tick interval,
  // resize handlers, etc.) can read the current value without listing
  // `snapshot` in their effect deps. Listing it would tear down + rebuild
  // the interval every time the fleet emits a change → re-render loop
  // (audit #57). The ref read is sync and always points to the last
  // committed render's snapshot.
  const snapshotRef = useRef(snapshot);
  // 0464: an equal snapshot is dropped before it reaches React. The idle tick
  // used to hand React a new object every 3 s, so App re-rendered and Ink
  // rewrote the whole screen with nothing changed.
  const snapshotSigRef = useRef(null);
  if (snapshotSigRef.current === null) snapshotSigRef.current = snapshotSig(snapshot);
  const setSnapshot = (snap) => {
    const sig = snapshotSig(snap);
    if (sig === snapshotSigRef.current) return;
    snapshotSigRef.current = sig;
    snapshotRef.current = snap;
    _setSnapshot(snap);
  };
  const [settings, setSettingsState] = useState(loadSettings);
  const [theme, setTheme] = useState(() => THEMES[settings.theme] || THEMES[DEFAULT_THEME]);
  const [auth, setAuth] = useState(initialAuth || null);
  // 0513: never readUsage() alone — mergeUsage keeps the highest reading per
  // plan window, so an idle claude's stale write cannot pull the % down.
  const [usage, setUsage] = useState(() => mergeUsage(loadHeldUsage(), readUsage()));

  const [focusedSlot, setFocusedSlot] = useState(1);
  const [modal, setModal] = useState(null);  // null | 'help' | 'bcast' | 'new' | 'settings' | 'zoom' | 'shell' | 'login'
  // 0499: side-panel layout. 'list': keys move the selection and the right
  // pane shows the selected session read-only. 'session': every key goes to
  // that session's claude (Ctrl+Q steps back). sideTab: the right pane's tab.
  const [sideMode, setSideMode] = useState('list');
  const [sideTab, setSideTab] = useState('session');
  // 0505: sideMode 'read' — stepped into the changes tab to read the diff.
  // changesView: the session stepped into, and its file and scroll.
  // changesMeasureRef: the counts the last draw used (the keys clamp by it).
  // gitSummary: the git row, kept with the session and folder it was read for.
  // 0514: kind 'git' (the folder's changed files) or 'edits' (the session's
  // own edits), fixed at step-in so a commit mid-read does not swap the
  // layout. open: a git file's whole diff is on screen.
  const [changesView, setChangesView] = useState({ id: null, kind: 'edits', file: 0, filePath: null, scroll: 0, open: false });
  const changesMeasureRef = useRef(null);
  const [gitSummary, setGitSummary] = useState(null);
  // 0514: { key, base, path, result } — the diff of the file the git view shows.
  const [gitPatch, setGitPatch] = useState(null);
  // 0500: the last process/port scan ({ bySlot, ports, orphans }) while the
  // side panel is on, and an orphan-port stop waiting for y / n.
  const [procScan, setProcScan] = useState(null);
  const [orphanConfirm, setOrphanConfirm] = useState(null);
  const procWatchRef = useRef(null);
  // 0503: the power column — Wattchdog's last snapshot ({data, mtimeMs}) and
  // each session's CPU / memory history from the process scans.
  const [wattchdog, setWattchdog] = useState(null);
  // 0518: mc's own reading of the Mac (battery watts, CPU, memory, every
  // app's energy through top). PowerColumn listens to it; App starts it.
  const powerFeedRef = useRef(null);
  const [powerHist, setPowerHist] = useState(() => new Map());
  const termAppRef = useRef(terminalAppName());
  const [helpView, setHelpView] = useState('main'); // which section Help should highlight
  const [newSlot, setNewSlot] = useState(null);
  const [zoomedId, setZoomedId] = useState(null);
  const [repos, setRepos] = useState([]);
  // 0464: `now` is minute-floored while the fleet is idle (see clockStamp).
  // The refs let the tick skip a setter whose value would not change.
  // The zoom view keeps the seconds clock even at idle: its "in <status>" and
  // "session age" rows read Date.now() at render, so they only move when App
  // re-renders (review of 0464, finding 3).
  const zoomOpenRef = useRef(false);
  zoomOpenRef.current = modal === 'zoom';
  const secondsClock = (agents) => fleetActive(agents) || zoomOpenRef.current;
  const [now, _setNow] = useState(() => clockStamp(fleetActive(snapshot.agents)));
  const nowRef = useRef(now);
  const setNow = (t) => { if (t === nowRef.current) return; nowRef.current = t; _setNow(t); };
  // Opening or closing zoom switches the clock resolution straight away.
  useEffect(() => {
    setNow(clockStamp(secondsClock(snapshotRef.current.agents)));
  }, [modal]);
  // 0464 (review finding 2): after `kill -STOP` / `kill -CONT` main.jsx
  // re-enters the alternate screen, which comes back blank. With
  // incrementalRendering Ink rewrites only CHANGED lines, and an idle fleet
  // may not commit at all for a minute, so the screen would stay blank. A
  // suspend/resume round trip is Ink's own forced full redraw (it also
  // re-asserts raw mode). main.jsx registers its SIGCONT listener first, so
  // the alt-screen switch is written before this redraw.
  useEffect(() => {
    const onCont = () => {
      (async () => {
        try { const s = await suspendTerminal(); await s.resume(); } catch {}
      })();
    };
    process.on('SIGCONT', onCont);
    return () => { process.off('SIGCONT', onCont); };
  }, [suspendTerminal]);
  const [aggSpark, _setAggSpark] = useState(() => Array(22).fill(0)); // 0 = idle (blank spark), not fill(1) which pinned a full block (M2)
  const aggSparkRef = useRef(aggSpark);

  // Force re-render bumper, used by SIGWINCH listener so cardW recomputes
  // when the user resizes the terminal.
  const [resizeTick, bumpResize] = useState(0);
  // Re-render after the post-resize repaint (0478) so zoom re-places the
  // terminal's real cursor; Ink's forced redraw forgets it.
  const [, bumpRepaint] = useState(0);
  const [termSize, setTermSize] = useState({ cols: stdout.columns || 180, rows: stdout.rows || 50 });

  // Toast queue. Each entry: { id, kind: 'error'|'warn'|'info'|'ok', text, expiresAt }
  const [toasts, setToasts] = useState([]);
  const toastIdRef = useRef(1);

  // 0520: spending. The ledger recounts every Claude Code reply on this Mac
  // from claude's saved conversations; the plan % history turns that into
  // an estimate for the whole account (tui/lib/planRate.js). It replaced
  // CostStore, whose running tally of session costs drifted (days of $12k).
  const ledgerRef = useRef(null);
  if (!ledgerRef.current) ledgerRef.current = costLedgerProp || new CostLedger();
  const planHistRef = useRef(null);
  if (!planHistRef.current) planHistRef.current = loadPlanHistory();
  const [costTick, setCostTick] = useState(0);
  const [weekFig, setWeekFig] = useState({ kind: 'mac', usd: 0, localUsd: 0 });
  const [dayCost, setDayCost] = useState(0);
  const weekCost = weekFig.usd;

  // Command bar state.
  //  mode: 'normal' | 'filter' | 'command'
  //  buffer: typed text
  //  filterActive: latched query (set on Enter; cleared on / again or Esc-on-empty)
  const [cmdMode, setCmdMode] = useState('normal');
  const [cmdBuffer, setCmdBuffer] = useState('');
  const [filterActive, setFilterActive] = useState('');

  // Destructive-action arming: K and :kill require a second confirmation
  // press within 3s. The ref form (not useState) keeps the read/write
  // path inside the useInput closure synchronous — a React state update
  // wouldn't be visible to the keypress arriving 50ms later.
  const pendingKillRef = useRef(null);     // { id, slot, timer } | null
  const KILL_ARM_MS = 3000;

  // ── Fleet subscription (coalesced) ──────────────────────
  // fleet emits payload-less 'change' at high frequency. We coalesce into a
  // RENDER_COALESCE_MS frame budget and compute fleet.snapshot() INSIDE the
  // flush — so the expensive snapshot (toJSON + buffer scans over all agents)
  // runs once per painted frame, not once per event. Leading-edge: the first
  // change of a burst flushes immediately, so instant transitions (e.g.
  // markUserSubmitted's synchronous flip to 'working' on submit) still paint
  // with no perceptible lag; trailing ticks drain the rest at the frame rate.
  const changeTimerRef = useRef(null);
  const changePendingRef = useRef(false);
  useEffect(() => {
    const flush = () => {
      changePendingRef.current = false;
      const snap = fleet.snapshot();
      setSnapshot(snap);
      // 0464: an idle → working transition switches the clock to seconds now,
      // not on the next tick, so it never shows a minute-floored ":00".
      setNow(clockStamp(secondsClock(snap.agents)));
    };
    const onChange = () => {
      if (changeTimerRef.current) { changePendingRef.current = true; return; }
      flush(); // leading edge — first change paints now
      const tick = () => {
        if (changePendingRef.current) { flush(); changeTimerRef.current = setTimeout(tick, RENDER_COALESCE_MS); }
        else { changeTimerRef.current = null; }
      };
      changeTimerRef.current = setTimeout(tick, RENDER_COALESCE_MS);
    };
    fleet.on('change', onChange);
    setSnapshot(fleet.snapshot());
    dlog('app', 'boot', { slots: fleet.slots });
    return () => {
      fleet.off('change', onChange);
      if (changeTimerRef.current) { clearTimeout(changeTimerRef.current); changeTimerRef.current = null; }
      dlog('app', 'shutdown', {});
    };
  }, [fleet]);

  // ── Settings persistence + theme application ────────────
  useEffect(() => {
    saveSettings(settings);
    setTheme(THEMES[settings.theme] || THEMES[DEFAULT_THEME]);
  }, [settings]);

  // ── Slow clock for header/aggregate derived stats ───────
  // Also refreshes the fleet snapshot every tick so DERIVED fields
  // (stuckMin, time-since-anything) keep advancing even when no agent
  // is actively emitting events. Without this re-fetch, a silently-
  // stuck slot never re-renders and the user never sees the STUCK chip.
  // Self-adjusting cadence (setTimeout loop, not setInterval, so the delay can
  // change per tick): fast (tickRate) while any agent is working/waiting, slow
  // (IDLE_TICK_MS) when the whole fleet is idle. The interval exists only to
  // advance DERIVED time fields (stuckMin, time-since-*) when no events fire —
  // an idle fleet needs no per-second wakeups. A real transition still repaints
  // instantly via the coalesced 'change' subscription above; the next tick then
  // re-measures and speeds the clock back up.
  useEffect(() => {
    const activeMs = Math.max(300, settings.tickRate);
    let timer = null;
    const tick = () => {
      const fresh = fleet.snapshot();
      const active = fleetActive(fresh.agents);
      // 0464: both setters skip a value equal to the current one, so an idle
      // tick with an unchanged fleet causes no render at all.
      setNow(clockStamp(secondsClock(fresh.agents)));
      setSnapshot(fresh);
      // Read `fresh` directly (snapshot isn't in our deps — listing it would
      // tear down + rebuild this timer on every change; audit #57).
      // Aggregate throughput sample = sum of each WORKING agent's true last-sample
      // rate (a.lastTokRate), matching fleetTpm. NOT the per-card spark array's
      // last value — that carries a 0.5 idle floor (spark.mjs, intentional
      // decoration) which, summed and normalized, pinned the aggregate spark at a
      // solid full-height block even for an idle fleet (M2). Real 0 at idle lets
      // sparkLine's all-zero guard render nothing.
      const rate = fresh.agents.reduce((s, a) =>
        a.status === 'working' ? s + (a.lastTokRate || 0) : s, 0);
      // 0464: an all-zero spark that would shift in another 0 is unchanged.
      const sample = Math.max(0, rate);
      const prevSpark = aggSparkRef.current;
      if (!prevSpark.every(v => v === sample)) {
        const next = [...prevSpark.slice(1), sample];
        aggSparkRef.current = next;
        _setAggSpark(next);
      }
      timer = setTimeout(tick, active ? activeMs : IDLE_TICK_MS);
    };
    timer = setTimeout(tick, activeMs);
    return () => { if (timer) clearTimeout(timer); };
  }, [settings.tickRate, fleet]);

  // ── Resize handling ─────────────────────────────────────
  // Node's process.stdout emits 'resize' on SIGWINCH; Ink doesn't re-flow
  // automatically. We mirror the new dimensions into state so the per-card
  // width computation re-runs and the Box width=... below picks up.
  useEffect(() => {
    if (!stdout || typeof stdout.on !== 'function') return;
    const onResize = () => {
      setTermSize({ cols: stdout.columns || 180, rows: stdout.rows || 50 });
      bumpResize(n => n + 1);
    };
    stdout.on('resize', onResize);
    return () => stdout.off?.('resize', onResize);
  }, [stdout]);

  // 0404: the fleet's PTY geometry follows the REAL terminal, and nothing else.
  // Every resize makes claude reprint its whole frame and leaves the
  // pre-resize copy in the emulator's scrollback (measured: one extra copy per
  // widening), so zoom enter/exit, toasts, and the optional zoom panels must
  // never trigger one. A genuine terminal resize does — the user expects a
  // repaint then. Runs on mount too, which is a no-op when main.jsx already
  // seeded the same geometry at boot.
  // Dragging a terminal window emits a BURST of intermediate sizes, and the
  // handler above mirrors every one into state. Applying each of them would
  // resize all 10 agents, and every resize costs claude a full frame reprint
  // whose predecessor stays in the scrollback. Let the drag settle, then apply
  // once. main.jsx already seeded the boot geometry, so the delay costs
  // nothing at startup.
  useEffect(() => {
    if (typeof fleet?.setViewport !== 'function') return;
    const t = setTimeout(() => {
      // 0499: the side layout sizes every PTY to its pane (one size per
      // terminal size and layout, so moving the selection never resizes).
      // 0503: the power column narrows the pane, so its setting is an input.
      try { fleet.setViewport(fleetViewportDims(settings.layout, termSize.cols, termSize.rows, settings.powerColumn)); } catch {}
    }, VIEWPORT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [fleet, termSize.cols, termSize.rows, settings.layout, settings.powerColumn]);

  // 0478: a resize left rows of the old frame on screen — a second status bar,
  // card edges at the top. Ink draws each frame with cursor moves relative to
  // the last one and, with incrementalRendering, rewrites only changed lines.
  // By the time Ink runs, the terminal has already trimmed or re-flowed the
  // old frame, so those moves land on the wrong rows. Ink clears only when the
  // width shrinks, and that erase is relative too. Once the resize settles,
  // wipe the whole screen and paint the frame in full: the suspend/resume
  // round trip is Ink's own forced full redraw (as on SIGCONT above).
  useEffect(() => {
    if (resizeTick === 0) return;
    const t = setTimeout(() => {
      suspendTerminal(() => { stdout.write('\x1b[2J\x1b[H'); })
        .then(() => bumpRepaint((n) => n + 1))
        .catch(() => {});
    }, VIEWPORT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [resizeTick, suspendTerminal, stdout]);

  // ── One-shot auth-status banner ────────────────────────
  // Convert the preflight result into a toast on first render so the user
  // sees their account inside the TUI (the stdout banner scrolls past
  // once Ink takes over the screen).
  useEffect(() => {
    if (!auth) return;
    if (auth.ok) {
      pushToast(authSummary(auth), 'ok');
    } else {
      pushToast(authSummary(auth), 'error');
      pushToast(`run :auth to re-probe, or quit and \`claude auth login\``, 'warn');
    }
    // Run exactly once on boot; subsequent re-probes happen via :auth/:whoami.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Repo discovery (refreshed when opening NewSession) ──
  // settings.repoParents (when set) replaces the built-in scan dirs; passed
  // through so a folder picked in RepoPicker takes effect immediately.
  const refreshRepos = async () => {
    try {
      const r = await listRecentRepos({ limit: 30, parents: settings.repoParents });
      setRepos(r);
    } catch { /* best-effort */ }
  };
  useEffect(() => { refreshRepos(); }, []);
  useEffect(() => { if (modal === 'new') refreshRepos(); }, [modal]);

  // ── Subscriptions (0420) ────────────────────────────────
  // New Session offers a provider when it is enabled. Claude is always on.
  // Auth is probed as soon as a provider is enabled (boot / toggle / Settings
  // discovery) — not deferred until New Session — so the subscription row is
  // present on the first paint. Enabled + not-yet-probed is shown optimistically;
  // a failed probe removes it. Settings → SUBSCRIPTIONS still refreshes the cache.
  const [providerAuth, setProviderAuth] = useState({}); // id → { ok }
  const [loginProviderId, setLoginProviderId] = useState(null);
  const [settingsTab, setSettingsTab] = useState(null);
  const lastProviderRef = useRef(null);   // last provider launched this run
  const pendingConnectRef = useRef(null); // provider whose login PTY ran
  const probingRef = useRef(new Set());
  const enabledIds = new Set(enabledProviders(settings).map(p => p.id));
  const enabledList = providerList.filter(p => enabledIds.has(p.id));
  const enabledKey = enabledList.map(p => p.id).join(',');
  const usableProviders = enabledList.filter((p) => {
    if (p.id === 'claude') return true;
    const auth = providerAuth[p.id];
    // Unknown → show now (avoids the half-second pop-in). Hide only after ok:false.
    if (!auth) return true;
    return !!auth.ok;
  });
  useEffect(() => {
    for (const p of enabledList) {
      if (p.id === 'claude' || providerAuth[p.id] || probingRef.current.has(p.id)) continue;
      probingRef.current.add(p.id);
      Promise.resolve()
        .then(() => p.probeAuth())
        .then((r) => ({ ok: !!r?.ok }), () => ({ ok: false }))
        .then((r) => { probingRef.current.delete(p.id); setProviderAuth(a => ({ ...a, [p.id]: r })); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledKey]);
  const providerLabel = (id) => providerList.find(p => p.id === id)?.label || id;
  // Aggregate / Header strip: every ENABLED subscription, including Cursor
  // before/without a successful probe (shows ✕ until connected). Filtering to
  // auth-ok only made the Cursor row vanish and collapsed Aggregate to the
  // Claude-only classic line — no connection distinction at all.
  const headerSubscriptions = enabledList.map((p) => {
    if (p.id === 'claude') {
      return {
        id: 'claude',
        short: p.short || 'CC',
        label: p.label || 'Claude Code',
        ok: !!auth?.ok,
        detail: auth?.ok
          ? (auth.subscription || auth.email || auth.method || null)
          : 'not signed in',
      };
    }
    const st = providerAuth[p.id];
    const ok = !!st?.ok;
    return {
      id: p.id,
      short: p.short || p.id,
      label: p.label || p.id,
      ok,
      detail: ok
        ? (st.email || st.plan || 'connected')
        : (st ? 'not signed in' : 'checking…'),
    };
  });
  const onSubscriptionProbed = (id, st) => {
    const ok = st?.state === 'connected';
    setProviderAuth(a => ({ ...a, [id]: { ok } }));
    // Seamless: a successful connect (or Settings discovering an already-
    // logged-in CLI) turns the subscription on for New Session. The toggle
    // stays available to hide it again without logging out.
    if (ok && id !== 'claude') {
      const key = `subscriptions_${id}_enabled`;
      setSettingsState(s => (s[key] ? s : { ...s, [key]: true }));
    }
    if (pendingConnectRef.current !== id) return;
    pendingConnectRef.current = null;
    if (!ok) return;
    if (id === 'claude') setAuth(probeAuth());
    pushToast(`${providerLabel(id)} connected`, 'ok');
    onProviderConnectedProp?.(id);
  };
  const onSubscriptionDisconnected = (id) => {
    pushToast(`${providerLabel(id)} disconnected`, 'ok');
    onProviderDisconnectedProp?.(id);
  };
  const newSessionDefaultModel = (id) => (id === 'claude'
    ? resolveModelId(settings.defaultModel)
    : `${id}:${settings[getProvider(id)?.defaultModelSetting] || 'auto'}`);

  // ── Saved-session hint (or auto-resume) on boot ─────────
  // If there are any persisted sessions and every slot is currently
  // empty, either surface a `:resume-all` toast (default) or actually
  // bulk-resume them (when settings.autoResumeOnStart is true). Run once
  // on mount; defer slightly so the initial fleet snapshot and toast
  // system are both ready.
  useEffect(() => {
    let waitReady = null;
    const t = setTimeout(function boot() {
      // 0520: with a daily budget set, auto-resume waits for the first count
      // of today's spending (about a second), else budgetBlocked refuses.
      const ledger = ledgerRef.current;
      if (settings.autoResumeOnStart && (settings.dailyBudgetUSD || 0) > 0 && !ledger.ready && !waitReady) {
        waitReady = () => boot();
        ledger.once('ready', waitReady);
        return;
      }
      // Hint/auto-resume reflect the open-at-close set — the same set
      // `:resume-all` will restart — so the count the user sees matches.
      const recs = listOpenResumeRecords();
      if (recs.length === 0) return;
      const snap = fleet.snapshot();
      const anyLive = snap.agents.some(a => a.status !== 'empty');
      if (anyLive) return;
      if (settings.autoResumeOnStart) {
        const { scheduled, total, blocked } = resumeAllSessions(snap.agents);
        // 0447: when blocked the budget toast already says why.
        if (!blocked) pushToast(`auto-resuming ${scheduled}/${total} saved session${total === 1 ? '' : 's'}`, scheduled ? 'ok' : 'info');
      } else {
        pushToast(`${recs.length} saved session${recs.length === 1 ? '' : 's'} — :resume-all to restore`, 'info');
      }
    }, 500);
    return () => { clearTimeout(t); if (waitReady) ledgerRef.current.off('ready', waitReady); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Re-scan whenever the configured locations change (join → stable dep so
  // we don't loop on array identity).
  useEffect(() => { refreshRepos(); }, [settings.repoParents.join(':')]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Toast auto-dismiss ──────────────────────────────────
  useEffect(() => {
    if (toasts.length === 0) return;
    const next = Math.min(...toasts.map(t => t.expiresAt));
    const t = setTimeout(() => {
      const cutoff = Date.now();
      setToasts(prev => prev.filter(x => x.expiresAt > cutoff));
    }, Math.max(50, next - Date.now()));
    return () => clearTimeout(t);
  }, [toasts]);

  const pushToast = (text, kind = 'info', { path } = {}) => {
    const id = toastIdRef.current++;
    const expiresAt = Date.now() + (settings.toastDurationMs || 4000);
    // 0408/S3+R5: toast text can carry session-derived content (agent names,
    // error causes, api strings) — sanitize at push time so escape sequences
    // never reach the terminal and the strip's one-row-per-toast budget holds.
    // 0462: `path` is appended verbatim (control bytes stripped) so the user
    // can copy it; humanize would abbreviate it past use.
    text = humanize(String(text ?? '')) + (path != null ? pathSafe(path) : '');
    // Keep at most MAX_TOAST_ROWS alive — that number IS the height the grid
    // layout reserves for the strip (gridLayout.FEEDBACK_H). Letting more
    // through would render rows nothing budgeted for, which pushes the frame
    // past the last screen row and tears the view.
    setToasts(prev => [...prev.slice(-(MAX_TOAST_ROWS - 1)), { id, kind, text, expiresAt }]);
  };

  // 0447: the ONE fleet-wide daily-budget gate. Every path that starts a
  // claude — launchSession, launchFromRecord (:resume, multi-restore,
  // :resume-all, boot auto-resume), :clear/:restart and :cr — calls this
  // first. Before 0447 only launchSession checked, so the others spent past
  // the budget. Reads settings through a ref so a delayed launch (resume-all
  // stagger, :cr after the summary) sees the CURRENT budget, not the one in
  // the closure that scheduled it. Existing sessions keep running; this only
  // blocks NEW work. :budget 0 disables. Returns true (and toasts) when blocked.
  const budgetSettingsRef = useRef(settings);
  budgetSettingsRef.current = settings;
  const budgetBlocked = () => {
    const budget = budgetSettingsRef.current.dailyBudgetUSD || 0;
    if (!(budget > 0)) return false;
    // 0520: the first count takes about a second; until then today's
    // spending is unknown, so a budget refuses rather than guesses.
    if (!ledgerRef.current.ready) {
      pushToast(`counting today's spending · try again in a moment`, 'warn');
      return true;
    }
    const spent = ledgerRef.current.total(localMidnight());
    if (spent < budget) return false;
    pushToast(
      `daily budget reached · $${spent.toFixed(2)} / $${budget.toFixed(2)} · :budget <usd> to raise`,
      'error',
    );
    return true;
  };

  // ── Spending (0520) ─────────────────────────────────────
  // The ledger keeps replies from the earlier of the plan week's start and
  // today's local midnight. It re-checks the active files every 15 s.
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const ledgerSince = (now = Date.now()) => Math.min(planWeekStart(usageRef.current, now, planHistRef.current), localMidnight(now));
  // Redraw only when a figure can have moved: new replies, the first count
  // done, a new day or a new window start (0464: an idle mc must not redraw).
  const costSigRef = useRef('');
  useEffect(() => {
    const ledger = ledgerRef.current;
    const bump = () => {
      const sig = `${ledger.ready ? 1 : 0}:${ledger.version}:${ledger.since}:${localMidnight()}`;
      if (sig === costSigRef.current) return;
      costSigRef.current = sig;
      setCostTick(n => n + 1);
    };
    ledger.setSince(ledgerSince());
    ledger.on('change', bump);
    ledger.start();
    // A new day (or plan week) moves the window even while nothing is spent.
    const t = setInterval(() => { ledger.setSince(ledgerSince()); bump(); }, 60_000);
    t.unref?.();
    return () => { clearInterval(t); ledger.off('change', bump); ledger.stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Each rise of the plan % is a reading (planRate.recordReading).
  useEffect(() => {
    const s = usage?.sevenDay;
    if (!s || !Number.isFinite(s.usedPct)) return;
    ledgerRef.current.setSince(ledgerSince());
    const next = recordReading(planHistRef.current, {
      t: usage.updatedAt > 0 ? usage.updatedAt : Date.now(), pct: s.usedPct, resetsAt: s.resetsAt,
    });
    if (next !== planHistRef.current) { planHistRef.current = next; savePlanHistory(next); }
  }, [usage]); // eslint-disable-line react-hooks/exhaustive-deps
  // The figures: this Mac's week and day, this window's best rate, the estimate.
  useEffect(() => {
    const ledger = ledgerRef.current;
    if (!ledger.ready) return;
    const now = Date.now();
    const localUsd = ledger.total(planWeekStart(usage, now, planHistRef.current));
    setDayCost(ledger.total(localMidnight(now)));
    const resetsAt = usage?.sevenDay?.resetsAt;
    const w = planHistRef.current.windows?.[String(resetsAt)];
    const best = w ? bestRate(w.readings, (a, b) => ledger.between(a, b)) : null;
    if (w) {
      const next = withBest(planHistRef.current, resetsAt, best);
      if (next !== planHistRef.current) { planHistRef.current = next; savePlanHistory(next); }
    }
    const f = weekFigure({ usage, localUsd, hist: planHistRef.current, best });
    setWeekFig(prev => (prev.kind === f.kind && prev.usd === f.usd && prev.localUsd === f.localUsd ? prev : f));
  }, [costTick, usage]);

  // Propagate the per-slot cost cap from settings down to the fleet
  // whenever it changes. The fleet pushes the value to every live
  // Agent and uses it as the default for new launches.
  useEffect(() => {
    fleet.setCostCap(settings.costCapUSD || 0);
  }, [settings.costCapUSD, fleet]);

  // Cursor dashboard usage → live agent token/cost fields while any Cursor slot runs.
  useEffect(() => {
    const ctl = wireCursorUsageSync({
      fleet,
      enabled: !!settings.cursorUsageSync,
      onError: (e) => {
        if (!e?.status) return;
        if (e.status === 'no-credential') {
          pushToast('Cursor usage sync: no keychain token — sign in to Cursor on this Mac', 'warn');
        } else if (e.status === 'auth') {
          pushToast('Cursor usage sync: session expired — sign in to Cursor again', 'warn');
        } else if (e.status !== 'network') {
          pushToast(`Cursor usage sync: ${e.status}`, 'warn');
        }
      },
    });
    const onFleetChange = () => ctl.sync();
    fleet.on('change', onFleetChange);
    ctl.sync();
    return () => {
      fleet.off('change', onFleetChange);
      ctl.stop();
    };
  }, [fleet, settings.cursorUsageSync]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply "Maximum live sessions" (maxSlots) to the live fleet the moment it
  // changes — no restart needed. The fleet grows freely and refuses to shrink
  // below the highest occupied slot; if the request was clamped, tell the user.
  useEffect(() => {
    const want = settings.maxSlots || 10;
    const got = fleet.setSlots(want);
    if (got !== want) {
      pushToast(`max sessions kept at ${got} — close sessions in higher slots to shrink further`, 'warn');
    }
  }, [settings.maxSlots, fleet]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Session persistence (for resume) ───────────────────
  // Mirror the snapshot into ~/.config/claude-mc/sessions.json so sessions can be
  // resumed later. THROTTLED to ~2s: each syncFromSnapshot() does a readFileSync +
  // JSON.parse, plus a persist() (copyFileSync + writeFileSync + renameSync) when
  // a record really changed (0464: save mode used to persist on EVERY sync). Keyed on
  // snapshot (frame rate while active, every 3s idle) that was a full read+write
  // disk cycle up to ~10×/s. Nothing needs sub-2s persistence (lastSeen only moves
  // every 60s), and shutdown calls persistOpenSet() DIRECTLY (main.jsx), bypassing
  // this throttle, so the final save at quit is never dropped. Leading + trailing:
  // run immediately if >2s elapsed, else schedule one trailing flush of the latest
  // snapshot (via snapshotRef) so we never persist a stale set.
  const lastSyncRef = useRef(0);
  const syncTimerRef = useRef(null);
  useEffect(() => {
    const THROTTLE_MS = 2000;
    const run = () => {
      lastSyncRef.current = Date.now();
      syncFromSnapshot(snapshotRef.current.agents, { historyLimit: settings.sessionHistoryLimit ?? 20 });
    };
    const since = Date.now() - lastSyncRef.current;
    if (since >= THROTTLE_MS) {
      run();
    } else if (!syncTimerRef.current) {
      syncTimerRef.current = setTimeout(() => { syncTimerRef.current = null; run(); }, THROTTLE_MS - since);
    }
    // 0464: `now` is a dep so an idle fleet (whose snapshot no longer changes)
    // still syncs once a minute and the >60 s lastSeen refresh keeps running.
    // The store writes only when a record changed or lastSeen is >60 s old.
  }, [snapshot, now, settings.sessionHistoryLimit]);
  // Clear the trailing timer on unmount only (not on every dep change — that would
  // starve the trailing flush during a burst).
  useEffect(() => () => { if (syncTimerRef.current) clearTimeout(syncTimerRef.current); }, []);

  // ── Stuck-detection toast ─────────────────────────────
  // Toast exactly once when a slot enters the stuck state (stuckMin
  // transitions from 0 → >0). Re-fire suppressed until the slot clears
  // (which happens automatically when the agent emits its next event).
  const stuckAlertRef = useRef(new Set());
  useEffect(() => {
    const fired = stuckAlertRef.current;
    for (const a of snapshot.agents) {
      if (a.status === 'empty') continue;
      const key = `${a.slot}`;
      if (a.stuckMin > 0) {
        if (!fired.has(key)) {
          fired.add(key);
          pushToast(`slot ${a.slot} · stuck ${a.stuckMin}m · no events while ${a.status}`, 'warn');
        }
      } else {
        fired.delete(key);
      }
    }
  }, [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Context-pressure warnings ──────────────────────────
  // Track which slot crossed which threshold so we toast exactly once
  // per crossing (not on every snapshot the agent is over the line).
  // Keys: `${slot}:80` / `${slot}:90`. Reset for a slot when it drops
  // back under the threshold — re-arming for the next compaction cycle.
  const ctxAlertRef = useRef(new Set());
  useEffect(() => {
    const fired = ctxAlertRef.current;
    for (const a of snapshot.agents) {
      if (a.status === 'empty') continue;
      const model = MODELS[a.model];
      if (!model) continue;
      const pct = (a.context || 0) / model.maxCtx;
      const k80 = `${a.slot}:80`;
      const k90 = `${a.slot}:90`;
      if (pct >= 0.9) {
        if (!fired.has(k90)) {
          fired.add(k90);
          pushToast(`slot ${a.slot} · context 90%+ · /compact or restart soon`, 'error');
        }
      } else if (pct >= 0.8) {
        if (!fired.has(k80)) {
          fired.add(k80);
          pushToast(`slot ${a.slot} · context 80% · consider /compact`, 'warn');
        }
        // Crossed back under 90% — re-arm the 90 trigger.
        fired.delete(k90);
      } else {
        // Dropped under 80% (post-compaction usually) — re-arm both.
        fired.delete(k80);
        fired.delete(k90);
      }
    }
    // GC entries for slots that no longer exist.
    const liveSlots = new Set(snapshot.agents.filter(a => a.status !== 'empty').map(a => a.slot));
    for (const key of [...fired]) {
      const slot = parseInt(key.split(':')[0], 10);
      if (!liveSlots.has(slot)) fired.delete(key);
    }
  }, [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Plan-side usage poller ─────────────────────────────
  // Re-read claude's rate-limit telemetry every 8s. The file is written
  // by claude itself on each turn, so this is cheap (small JSON on local
  // disk) and gives us near-real-time 5h / 7d quota visibility.
  useEffect(() => {
    const t = setInterval(() => {
      const u = readUsage();
      // 0513: mergeUsage returns `prev` itself when nothing changed (and for
      // a stale lower write), so a quiet poll does not force an Ink frame.
      setUsage(prev => mergeUsage(prev, u));
    }, 8000);
    return () => clearInterval(t);
  }, []);
  // 0513: keep the held reading across restarts of mc.
  useEffect(() => { saveHeldUsage(usage); }, [usage]);

  // ── Claude CLI upgrade → re-probe aliases ───────────────
  // Upgrades do not restart mc. Boot already runs autoProbeOnVersionChange;
  // a CLI bump while mc is open still refreshes the model list without a
  // relaunch. 0428: no timer — the check runs once here, then only when the
  // install on disk changes (watchInstall). Skip in a sandboxed config dir
  // (tests / MC_CONFIG_DIR) unless MC_SYNC_MODELS=1 — same gate as boot.
  useEffect(() => {
    if (settings.syncModelsOnBoot === false) return undefined;
    if (isSandboxed() && process.env.MC_SYNC_MODELS !== '1') return undefined;
    let busy = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        const stamped = loadModelCache()?.claudeVersion || null;
        const version = await getClaudeVersion();
        if (!version || version === stamped) return;
        // New spawns stamp this cached value; refresh it so `:update` drift
        // reports compare against the binary now on disk.
        probeClaudeVersion(true);
        pushToast(`claude ${stamped || '?'} → ${version} · probing models…`, 'info');
        const r = await autoProbeOnVersionChange(MODELS);
        if (r?.probed) {
          const n = (r.added?.length || 0) + (r.updated?.length || 0);
          pushToast(
            n ? `models refreshed · ${n} change${n === 1 ? '' : 's'}` : `models probed · claude ${version}`,
            'ok',
          );
        }
      } catch { /* never block the UI */ }
      finally { busy = false; }
    };
    check();
    return watchInstall(process.env.CLAUDE_BIN || 'claude', check);
  }, [settings.syncModelsOnBoot]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Derived ─────────────────────────────────────────────
  // 0520: weekCost is the plan week's total (weekFig). It is shown once, in
  // the header and the Aggregate bar; a session's own cost is in its
  // details tab and zoom.
  const agents = snapshot.agents;

  // Filter pass — when filterActive is set, dim non-matching cards. We
  // don't reflow the grid; the slot index is part of the user's muscle
  // memory.
  const filterMatches = (a) => {
    if (!filterActive) return true;
    if (a.status === 'empty') return false;
    const q = filterActive.toLowerCase();
    return [a.name, a.branch, a.model, a.status]
      .some(v => (v || '').toString().toLowerCase().includes(q));
  };

  const focusedAgent = agents.find(a => a.slot === focusedSlot) || agents[0];
  // 0499: is the side panel drawn now? The setting, AND a terminal big enough.
  const sideOn = sideActive(settings.layout, termSize.cols, termSize.rows);
  const sideSelected = sideOn && focusedAgent && focusedAgent.status !== 'empty' ? focusedAgent : null;
  // 0520: the details tab's COST section — the selected session's share of
  // the plan week, from the recount.
  const sideSessionId = sideSelected?.sessionId || null;
  const sideCost = useMemo(() => (sideSessionId
    ? { ready: ledgerRef.current.ready, week: ledgerRef.current.sessionSummary(sideSessionId) }
    : null), [sideSessionId, costTick]);
  // For zoom we MUST pass the live Agent / PtyAgent instance, not the
  // toJSON snapshot in `agents`. PtyPane duck-types on
  // agent.attachZoomView === 'function'; a plain snapshot object has no
  // such method, so the zoom would show "zoom is not supported" instead.
  // (0444: before, PtyPane fell back to startZoomSession and spawned a
  // SECOND claude against the same session file. That fallback and
  // server/zoomSession.mjs are gone.)
  // 0417: the zoom view and the card must not read status from different
  // places. `fleet.agentById()` hands back the LIVE PtyAgent, and on that
  // object `.status` is only the connector's opinion — ptyAgent.mjs:1161
  // passes it into the derivation as `connectorStatus`, one input among
  // several. The status a reader is meant to see is computed in toJSON()
  // from the hook feed, the approval scrape and the freshness gates, and it
  // is never written back to the instance. The card renders the derived
  // value and zoom rendered the raw one, so the two disagreed exactly when
  // the derivation overrode the connector — which is the whole point of it.
  // Reported repeatedly as "zoom says WORKING, the card says IDLE".
  //
  // Zoom still needs the live instance for its methods (attachZoomView,
  // markUserSubmitted, the pty handle), so the snapshot travels beside it
  // and Zoom reads its displayed status from there.
  const zoomedSnap   = zoomedId ? agents.find(a => a.id === zoomedId) || null : null;
  const zoomedAgent  = zoomedId
    ? (fleet.agentById(zoomedId) || zoomedSnap)
    : null;

  // 0492: a slot shown in zoom has been read. Mark it when zoom opens, when a
  // turn ends while zoom shows it, and once more when zoom closes.
  const zoomShowingId = modal === 'zoom' && zoomedId ? zoomedId : null;
  const zoomedUnread = !!zoomedSnap?.unread;
  useEffect(() => {
    if (!zoomShowingId) return undefined;
    fleet.markSeen?.(zoomShowingId);
    return () => { fleet.markSeen?.(zoomShowingId); };
  }, [zoomShowingId, zoomedUnread]);

  // 0499: the side panel shows the selected session live. A new reply counts
  // as read once it has been on screen SIDE_SEEN_MS (moving the selection past
  // a card does not clear it), or at once when the user steps in to type.
  const sideShowingId = sideSelected && !modal && sideTab === 'session' ? sideSelected.id : null;
  const sideUnread = !!sideSelected?.unread;
  useEffect(() => {
    if (!sideShowingId) return undefined;
    if (sideMode === 'session') {
      fleet.markSeen?.(sideShowingId);
      return () => { fleet.markSeen?.(sideShowingId); };
    }
    if (!sideUnread) return undefined;
    const t = setTimeout(() => fleet.markSeen?.(sideShowingId), SIDE_SEEN_MS);
    return () => clearTimeout(t);
  }, [sideShowingId, sideUnread, sideMode]);

  // 0500: scan processes and listening ports every SCAN_EVERY_MS, only while
  // the side panel is drawn (idle cost, 0470). ProcWatch keeps its memory of
  // which slot a port came from across scans — that is how orphans are found.
  useEffect(() => {
    if (!sideOn || typeof fleet?.claudePids !== 'function') { setProcScan(null); setOrphanConfirm(null); return undefined; }
    if (!procWatchRef.current) procWatchRef.current = new ProcWatch();
    let stopped = false;
    let inflight = false;
    const scan = () => {
      if (inflight) return;
      inflight = true;
      procWatchRef.current.scan(fleet.claudePids())
        .then((r) => { if (!stopped) setProcScan(r); })
        .catch(() => {})
        .finally(() => { inflight = false; });
    };
    scan();
    const t = setInterval(scan, SCAN_EVERY_MS);
    return () => { stopped = true; clearInterval(t); };
  }, [sideOn, fleet]);

  // 0503: one CPU / memory sample per session from each process scan.
  useEffect(() => {
    if (!procScan) { setPowerHist(new Map()); return; }
    setPowerHist(prev => pushPowerSample(prev, procScan, agents));
  }, [procScan]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0503: read Wattchdog's snapshot every WATTCHDOG_READ_EVERY_MS, only while
  // the power column is drawn. readWattchdog stats the file and parses it
  // only when it changed.
  const powerDrawn = sideOn && !modal && sidePowerOn(settings.powerColumn, termSize.cols);
  useEffect(() => {
    if (!powerDrawn) { setWattchdog(null); return undefined; }
    let stopped = false;
    let inflight = false;
    let last = null;
    const read = () => {
      if (inflight) return;
      inflight = true;
      readWattchdog(last)
        .then((r) => { if (stopped) return; if (r !== last) { last = r; setWattchdog(r); } })
        .catch(() => {})
        .finally(() => { inflight = false; });
    };
    read();
    const t = setInterval(read, WATTCHDOG_READ_EVERY_MS);
    return () => { stopped = true; clearInterval(t); };
  }, [powerDrawn]);

  // 0508/0518: mc's own reading of the Mac, only while the power column is
  // drawn: CPU and memory every 1 s, the battery gauge every 5 s, and a
  // `top` child for every app's energy (1 s on mains power, 5 s on battery,
  // or the powerRefresh setting). The feed keeps the sessions' history
  // across hide/show.
  if (!powerFeedRef.current) {
    powerFeedRef.current = new PowerFeed({
      sessionsFn: () => (typeof fleet?.claudePids === 'function' ? fleet.claudePids() : []),
    });
  }
  // Hidden (a pop-up, another view): release() stops the clock at once and
  // keeps top for RELEASE_GRACE_MS, so a pop-up opened for a few seconds
  // does not restart top. Unmount stops it all.
  useEffect(() => {
    const feed = powerFeedRef.current;
    if (!feed) return;
    if (powerDrawn) feed.start({ mode: settings.powerRefresh });
    else feed.release();
  }, [powerDrawn, settings.powerRefresh]);
  useEffect(() => () => { powerFeedRef.current?.stop(); }, []);

  const stopOrphan = (o) => {
    setOrphanConfirm(null);
    procWatchRef.current?.stop(o).then((r) => {
      if (r.ok) pushToast(`stopped ${trunc(humanize(o.name), 16)} (pid ${o.pid}) on :${o.port}`, 'ok');
      else pushToast(`not stopped: ${trunc(humanize(String(r.reason)), 80)}`, 'warn');
      return procWatchRef.current?.scan(fleet.claudePids());
    }).then((r) => { if (r) setProcScan(r); }).catch(() => {});
  };

  // 0499: session mode needs a session on screen. If the terminal shrinks
  // below the side panel's size, or the selected session goes away, step
  // back to list mode — otherwise App would keep ignoring every key.
  // 0505: read mode the same, and also when the selection lands on another
  // session (the card read went away and the focus slid on) or the tab moved.
  useEffect(() => {
    if (sideMode === 'session' && (!sideOn || !sideSelected)) setSideMode('list');
    if (sideMode === 'read' && (!sideOn || !sideSelected || sideSelected.id !== changesView.id || sideTab !== 'changes')) setSideMode('list');
  }, [sideMode, sideOn, sideSelected, changesView.id, sideTab]);

  // 0505: the git row on the details and changes tabs. git runs only while
  // one of them shows a session: GIT_DELAY_MS after it comes on screen or
  // after a new edit (fast ↑↓ through cards starts nothing), then every
  // GIT_EVERY_MS. A result that comes back for another session is dropped.
  const gitTarget = sideSelected && !modal && (sideTab === 'changes' || sideTab === 'details') ? sideSelected : null;
  const gitKey = gitTarget ? `${gitTarget.id}\0${gitTarget.cwd || ''}` : null;
  const gitEdits = gitTarget?.edits;
  const gitEditSig = Array.isArray(gitEdits) ? `${gitEdits.length}:${gitEdits[gitEdits.length - 1]?.ts ?? ''}` : '';
  useEffect(() => {
    if (!gitKey) return undefined;
    const cwd = gitKey.slice(gitKey.indexOf('\0') + 1);
    let stopped = false;
    const read = () => {
      gitChangeSummary(cwd)
        // 0514: one slow read keeps the last good list on screen, so a
        // timeout does not pull the file list out from under a read.
        .then((r) => { if (!stopped) setGitSummary(prev => (r.state === 'timeout' && prev?.key === gitKey && prev.result?.state === 'ok') ? prev : { key: gitKey, result: r }); })
        .catch(() => {});
    };
    const first = setTimeout(read, GIT_DELAY_MS);
    const every = setInterval(read, GIT_EVERY_MS);
    return () => { stopped = true; clearTimeout(first); clearInterval(every); };
  }, [gitKey, gitEditSig]);
  const gitShown = gitSummary && gitSummary.key === gitKey ? gitSummary.result : null;

  // 0514: the diff of the file the git view shows — the first (newest) file
  // in browse when the pane is wide enough for the preview, the selected
  // file once stepped in. Read PATCH_DELAY_MS after the selection settles,
  // then every GIT_EVERY_MS; a change to that file's counts or time reads it
  // again. While a new read runs, the last diff of the same file stays up.
  const gitPaneWide = sideOn && (sidePaneW(termSize.cols, sidePowerOn(settings.powerColumn, termSize.cols)) - SIDE_PANE_CHROME_COLS) >= TWO_COL_MIN_W;
  const gitReading = sideMode === 'read' && changesView.kind === 'git';
  let patchEntry = null;
  if (gitKey && sideTab === 'changes' && gitListOn(gitShown) && (gitReading ? (changesView.open || gitPaneWide) : (sideMode === 'list' && gitPaneWide))) {
    patchEntry = gitShown.list[gitReading ? gitFileIndex(gitShown.list, changesView.file, changesView.filePath) : 0];
  }
  const patchBase = patchEntry ? `${gitKey}\0${patchEntry.path}` : null;
  const patchKey = patchEntry ? `${patchBase}\0${patchEntry.added}/${patchEntry.removed}/${patchEntry.mtime}/${patchEntry.deleted}` : null;
  const patchArgs = useRef(null);
  patchArgs.current = patchEntry ? { cwd: gitKey.slice(gitKey.indexOf('\0') + 1), path: patchEntry.path, untracked: !!patchEntry.untracked, noCommits: !!gitShown?.noCommits } : null;
  useEffect(() => {
    if (!patchKey) return undefined;
    const a = patchArgs.current;
    let stopped = false;
    const read = () => {
      gitFilePatch(a.cwd, a.path, { untracked: a.untracked, noCommits: a.noCommits })
        .then((r) => { if (!stopped) setGitPatch({ key: patchKey, base: patchBase, path: a.path, result: r }); })
        .catch(() => {});
    };
    const first = setTimeout(read, PATCH_DELAY_MS);
    const every = setInterval(read, GIT_EVERY_MS);
    return () => { stopped = true; clearTimeout(first); clearInterval(every); };
  }, [patchKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const patchShown = gitPatch && patchBase && gitPatch.base === patchBase ? { path: gitPatch.path, result: gitPatch.result } : null;

  // If the focused slot is empty (e.g., the user just killed it) and
  // there's another live agent, slide focus to the nearest live one so
  // hotkeys keep working without an extra arrow press.
  useEffect(() => {
    if (!focusedAgent || focusedAgent.status !== 'empty') return;
    const live = agents.filter(a => a.status !== 'empty');
    if (live.length === 0) return;
    const before = live.filter(a => a.slot < focusedSlot).pop();
    const after  = live.find(a => a.slot > focusedSlot);
    setFocusedSlot((before || after || live[0]).slot);
  }, [focusedSlot, agents]); // eslint-disable-line react-hooks/exhaustive-deps
  const threshold = settings.ctxThreshold;
  // NOTE: fleetLogLines passed here is the LOWER bound; the actual
  // render uses dynamicFleetLogLines computed below. We derive the
  // largest window the SETTINGS SCHEMA allows here (was a hardcoded 40 —
  // correct only by coincidence, and silently wrong the moment the schema
  // max moves) so the FleetLog has rows to draw from when the terminal is
  // tall. Supply comes from each agent's shipped tail (TAIL_SHIP).
  const fleetLog = useMemo(
    () => deriveFleetLog(agents, Math.max(FLEET_LOG_LINES_MAX, settings.fleetLogLines), settings.fleetLogMode),
    [agents, settings.fleetLogLines, settings.fleetLogMode]
  );
  // Fleet tok/min = sum of each WORKING agent's true last-sample rate. Was a
  // mean-of-last-3 spark buckets × SPARK_SCALE, which inherited the same cache-
  // read inflation + 0.5 floor as the per-card number; lastTokRate is the honest
  // unfloored rate and matches what each card now shows.
  const fleetTpm = useMemo(() => {
    return Math.round(agents.reduce((s, a) =>
      a.status === 'working' ? s + (a.lastTokRate || 0) : s, 0));
  }, [agents]);
  // 0464: minutes only while idle — a seconds digit would change the screen on
  // every tick and defeat Ink's identical-frame skip.
  // Must match the predicate the tick uses to floor `now`. The session length
  // is clamped at 0: an idle `now` is floored to the minute and can be earlier
  // than a sessionStart taken just before boot (review finding 1: "-1:-1").
  const clockSeconds = secondsClock(agents);
  const sessionStr = fmtDuration(Math.max(0, now - snapshot.sessionStart), { seconds: clockSeconds });
  const nowStr = fmtClock(now, settings.clock24, { seconds: clockSeconds });

  // ── Command bar processing ──────────────────────────────
  // Run `:cmd args` against a tiny dispatch table. Returns a status string
  // for the toast (or null to swallow).
  const runCommand = (line) => {
    const [cmd, ...rest] = line.trim().split(/\s+/);
    const arg = rest.join(' ');
    if (!cmd) return null;
    // 0420: a Claude-only verb aimed at another provider's slot. Returns true
    // (and toasts) when the slot's provider lacks `capability` — or, with no
    // capability named, whenever the slot is not Claude.
    const refusedFor = (agent, capability) => {
      const provider = providerOf(agent);
      if (provider === 'claude') return false;
      const p = getProvider(provider);
      if (capability && p?.capabilities?.[capability]) return false;
      pushToast(`not available for ${p?.label || provider} slots`, 'warn');
      return true;
    };
    switch (cmd) {
      case 'q':
      case 'quit':
        exit();
        return null;
      case 'theme': {
        if (!arg) { pushToast(`current theme: ${settings.theme}`, 'info'); return null; }
        const match = Object.keys(THEMES).find(k => k.toLowerCase().includes(arg.toLowerCase()));
        if (!match) { pushToast(`no theme matches "${arg}"`, 'warn'); return null; }
        setSettingsState(s => ({ ...s, theme: match }));
        pushToast(`theme → ${match}`, 'ok');
        return null;
      }
      case 'cols': {
        const n = parseInt(arg, 10);
        if (![3, 4, 5].includes(n)) { pushToast(`cols must be 3, 4, or 5`, 'warn'); return null; }
        setSettingsState(s => ({ ...s, gridCols: n }));
        pushToast(`grid → ${n} columns`, 'ok');
        return null;
      }
      // Slot jump for caps > 10 — `:goto 12` focuses slot 12. Hotkeys
      // 1-9/0 still cover slots 1-10; this is the escape hatch for
      // higher cap values where there's no single-digit hotkey.
      case 'goto':
      case 'jump': {
        const n = parseInt(arg, 10);
        if (!Number.isFinite(n) || n < 1 || n > (snapshot.slots || 10)) {
          pushToast(`slot out of range — fleet has ${snapshot.slots || 10} slots`, 'warn');
          return null;
        }
        setFocusedSlot(n);
        return null;
      }
      case 'model': {
        // :model <id>            — switch focused session's model (live)
        // :model default <id>    — change fleet default for new launches
        // :model refresh         — programmatically probe live models (billed)
        // :model                 — toast the focused session's resolved + requested model
        const [maybeDefault, ...modelRest] = rest;

        // :model refresh — the programmatic "pull available models" path.
        // Each alias probe is a real billed turn (~$0.10–0.15), so this is
        // manual-only; the result is cached and overlaid on boot offline.
        if (maybeDefault === 'refresh') {
          pushToast('probing models (opus · sonnet · haiku) — ~$0.10/ea, ~5s…', 'info');
          (async () => {
            const [results, cliVersion] = await Promise.all([probeAll(), getClaudeVersion()]);
            // Stamp the CLI version so boot's autoProbeOnVersionChange knows
            // this claude has already been discovered (no double-billing).
            const cache = saveModelCache(results, Date.now(), cliVersion);
            const { updated, added } = applyCacheToCatalog(MODELS, cache);
            const failed = results.filter(r => r.error);
            const bits = [];
            if (updated.length) bits.push(`updated ${updated.join(', ')}`);
            if (added.length)   bits.push(`discovered ${added.join(', ')}`);
            if (failed.length)  bits.push(`${failed.length} failed (${failed.map(f => f.alias).join(', ')})`);
            pushToast(
              `model refresh: ${results.length - failed.length}/${results.length} probed${bits.length ? ' · ' + bits.join(' · ') : ''}`,
              failed.length ? 'warn' : 'ok',
            );
          })();
          return null;
        }

        // Live id list for the focused slot's provider (Claude by default).
        // Cursor slots list cursor:* ids; :model default stays Claude-only.
        const slotProvider = focusedAgent && focusedAgent.status !== 'empty'
          ? providerOf(focusedAgent) : 'claude';
        const modelIds = catalogModelIds(slotProvider);
        if (!maybeDefault) {
          if (!focusedAgent || focusedAgent.status === 'empty') {
            pushToast(`available · ${catalogModelIds('claude').join(' · ')}  ·  :model refresh to re-probe`, 'info');
            return null;
          }
          const reqId = focusedAgent.model;
          const reqCli = MODELS[reqId]?.cliModel || reqId;
          const resolved = focusedAgent.resolvedModel || '(pending init)';
          const mismatch = focusedAgent.resolvedModel && focusedAgent.resolvedModel !== reqCli;
          pushToast(
            `slot ${focusedAgent.slot} · ${slotProvider} · requested ${reqId} (${reqCli}) · resolved ${resolved}${mismatch ? ' ⚠ MISMATCH' : ''}`,
            mismatch ? 'warn' : 'info',
          );
          return null;
        }
        const isDefault = maybeDefault === 'default';
        const newId = isDefault ? modelRest[0] : maybeDefault;
        // 'auto' is valid for the Claude DEFAULT only (follows discovery).
        // A live agent needs a concrete id in its provider's catalog.
        const listForValidate = isDefault ? catalogModelIds('claude') : modelIds;
        if (!listForValidate.includes(newId) && !(isDefault && newId === 'auto')) {
          pushToast(`unknown model · use one of: ${isDefault ? 'auto · ' : ''}${listForValidate.join(' · ')}`, 'warn');
          return null;
        }
        if (isDefault) {
          setSettingsState(s => ({ ...s, defaultModel: newId }));
          pushToast(`default model → ${newId}`, 'ok');
          return null;
        }
        if (!focusedAgent || focusedAgent.status === 'empty') {
          pushToast(`no live session focused — use :model default <id> for new launches`, 'warn');
          return null;
        }
        const a = fleet.agentById(focusedAgent.id);
        if (!a) { pushToast(`session not found`, 'warn'); return null; }
        if (typeof a.changeModel !== 'function') {
          pushToast(`not available for ${getProvider(slotProvider)?.label || slotProvider} slots`, 'warn');
          return null;
        }
        const changed = a.changeModel(newId);
        if (!changed) pushToast(`slot ${focusedAgent.slot} already on ${newId}`, 'info');
        else pushToast(`model: ${newId} (restarting session)`, 'ok');
        return null;
      }
      case 'perm':
      case 'permission': {
        // Two forms:
        //   :perm <mode>            — change the focused live session
        //   :perm default <mode>    — change the Claude default for new launches
        const [maybeDefault, ...modeRest] = rest;
        const isDefault = maybeDefault === 'default';
        const mode = isDefault ? modeRest[0] : maybeDefault;
        const liveProvider = (!isDefault && focusedAgent && focusedAgent.status !== 'empty')
          ? providerOf(focusedAgent) : 'claude';
        const modes = getProvider(liveProvider)?.permissionModes || PERMISSION_MODES;
        if (!modes.includes(mode)) {
          pushToast(`usage: :perm <mode>  or  :perm default <mode>  ·  modes: ${modes.join(', ')}`, 'warn');
          return null;
        }
        if (isDefault) {
          setSettingsState(s => ({ ...s, defaultPermission: mode }));
          pushToast(`default permission → ${mode}`, mode === 'bypassPermissions' ? 'warn' : 'ok');
          return null;
        }
        if (!focusedAgent || focusedAgent.status === 'empty') {
          pushToast(`no live session focused — use :perm default <mode> for new launches`, 'warn');
          return null;
        }
        const a = fleet.agentById(focusedAgent.id);
        if (!a) { pushToast(`session not found`, 'warn'); return null; }
        if (typeof a.changePermissionMode !== 'function') {
          pushToast(`not available for ${getProvider(liveProvider)?.label || liveProvider} slots`, 'warn');
          return null;
        }
        const changed = a.changePermissionMode(mode);
        if (!changed) pushToast(`slot ${focusedAgent.slot} already in ${mode}`, 'info');
        else pushToast(`permission: ${mode}`, (mode === 'bypassPermissions' || mode === 'force') ? 'warn' : 'ok');
        return null;
      }
      // /clear — kill the focused session and immediately relaunch a
      // fresh one in the same slot with the same cwd/model/permission.
      // New sessionId; the prior transcript is preserved on disk.
      // Closest in-mc equivalent of `/clear` in the Claude Code REPL.
      case 'clear':
      case 'restart': {
        const target = focusedAgent;
        if (!target || target.status === 'empty') {
          pushToast(`no live session focused`, 'warn');
          return null;
        }
        // 0447: check BEFORE the kill — over budget, keep the session we
        // could not replace instead of killing it and refusing the relaunch.
        if (budgetBlocked()) return null;
        const cfg = {
          slot: target.slot,
          cwd: target.cwd,
          branch: target.branch,
          model: target.model,
          name: target.name,
          permissionMode: target.permissionMode,
          provider: providerOf(target),
        };
        try { fleet.kill(target.id); } catch {}
        // Defer the relaunch one tick so the kill's snapshot emit lands
        // first; otherwise the launch races with the empty-slot update.
        setTimeout(() => {
          try { fleet.launch(cfg); pushToast(`slot ${cfg.slot} cleared — fresh session`, 'ok'); }
          catch (e) { pushToast(`relaunch failed: ${e.message}`, 'error'); }
        }, 50);
        return null;
      }
      // /compact — ask claude for a concise summary of the conversation
      // so far. Does NOT auto-restart (the user reviews the summary,
      // then can /clear if they want a fresh slate with that context in
      // mind). Future enhancement TODO(compact-restart): one-shot
      // summarize-then-restart-with-summary.
      case 'compact': {
        const target = focusedAgent;
        if (!target || target.status === 'empty') {
          pushToast(`no live session focused`, 'warn');
          return null;
        }
        if (refusedFor(target, 'compact')) return null;
        const a = fleet.agentById(target.id);
        if (!a) { pushToast(`session not found`, 'warn'); return null; }
        const prompt = arg && arg.trim()
          ? `Please summarize our conversation so far, focusing on: ${arg.trim()}. Be concise — 3-5 paragraphs covering decisions made, code state, and next steps.`
          : `Please provide a concise summary of our conversation so far in 3-5 paragraphs. Include key decisions, current code state, and next steps. After you reply, I'll consider running /clear to start fresh with this summary as my reference.`;
        a.send(prompt);
        pushToast(`compact: asked slot ${target.slot} for a summary — review then optionally /clear`, 'info');
        return null;
      }
      // /compact-restart — one-shot version of /compact + /clear. Asks
      // the session for a summary, watches the tail for the first
      // assistant reply that lands AFTER our prompt, then kills + relaunches
      // in the same slot with the summary as the new first user message.
      // Gated by plugin_compactRestart (Layer 1).
      case 'compact-restart':
      case 'compactrestart':
      case 'cr': {
        if (!isPluginEnabled(settings, 'plugin_compactRestart')) {
          pushToast(`/compact-restart is disabled — enable in settings (PLUGINS · L1)`, 'warn');
          return null;
        }
        const target = focusedAgent;
        if (!target || target.status === 'empty') {
          pushToast(`no live session focused`, 'warn');
          return null;
        }
        if (refusedFor(target, 'compact')) return null;
        const a = fleet.agentById(target.id);
        if (!a) { pushToast(`session not found`, 'warn'); return null; }
        // 0447: over budget, don't spend a summary turn on a relaunch we'd refuse.
        if (budgetBlocked()) return null;
        const cfg = {
          slot: target.slot,
          cwd: target.cwd,
          branch: target.branch,
          model: target.model,
          name: target.name,
          permissionMode: target.permissionMode,
          provider: providerOf(target),
        };
        const summaryPrompt = arg && arg.trim()
          ? `Please summarize our conversation so far, focusing on: ${arg.trim()}. 3-5 paragraphs covering decisions, code state, next steps. After your reply mc will auto-restart this session with your summary as the new first message.`
          : `Please provide a concise summary of our conversation so far in 3-5 paragraphs covering key decisions, current code state, and next steps. After your reply mc will auto-restart this session with your summary as the new first message.`;
        const tailLenAtSend = a.tail.length;
        a.send(summaryPrompt);
        pushToast(`compact-restart: waiting for summary on slot ${cfg.slot}…`, 'info');
        // Poll the tail for a NEW assistant message after our prompt.
        // Cap at 2 min to avoid leaking the timer when claude hangs.
        const start = Date.now();
        const poll = setInterval(() => {
          if (Date.now() - start > 120000) {
            clearInterval(poll);
            pushToast(`compact-restart: timed out waiting for slot ${cfg.slot}`, 'warn');
            return;
          }
          const live = fleet.agentById(target.id);
          if (!live) { clearInterval(poll); return; }
          const newEntries = live.tail.slice(tailLenAtSend);
          const reply = newEntries.find(e => e.kind === 'asst' && e.text && e.text.length > 50);
          if (!reply) return;
          clearInterval(poll);
          const summary = reply.text;
          // 0447: re-check at relaunch time (budget may have been crossed
          // while waiting); refuse before the kill so the session survives.
          if (budgetBlocked()) {
            pushToast(`compact-restart abandoned · slot ${cfg.slot} kept running, summary discarded`, 'warn');
            return;
          }
          try { fleet.kill(target.id); } catch {}
          setTimeout(() => {
            try {
              const agent = fleet.launch(cfg);
              setTimeout(() => {
                try {
                  agent.send(`── prior session summary ──\n${summary}\n── prior session summary ──\n\nContinue from where we left off.`);
                  pushToast(`compact-restart: slot ${cfg.slot} relaunched with summary`, 'ok');
                } catch (e) { pushToast(`compact-restart inject failed: ${e.message}`, 'error'); }
              }, 400);
            } catch (e) { pushToast(`compact-restart relaunch failed: ${e.message}`, 'error'); }
          }, 80);
        }, 600);
        return null;
      }
      // :remember "X" — append a dated note to <focused-cwd>/.mc/MEMORY.md.
      // The note is also visible in the session tail as a sys event so
      // the user gets immediate feedback. Layer 2.
      case 'remember':
      case 'rem': {
        if (!isPluginEnabled(settings, 'plugin_projectMemory')) {
          pushToast(`:remember is disabled — enable plugin_projectMemory in settings`, 'warn');
          return null;
        }
        const target = focusedAgent;
        if (!target || target.status === 'empty' || !target.cwd) {
          pushToast(`no live session focused (or no cwd) — :remember needs a target repo`, 'warn');
          return null;
        }
        if (!arg || !arg.trim()) {
          pushToast(`usage: :remember "<short note about the project>"`, 'warn');
          return null;
        }
        // Strip surrounding quotes the user may type.
        const clean = arg.trim().replace(/^["'`]|["'`]$/g, '');
        const r = appendMemoryNote(target.cwd, clean);
        if (!r.ok) {
          pushToast(`remember failed: ${r.error}`, 'error');
          return null;
        }
        const a = fleet.agentById(target.id);
        if (a) a.appendTail({ kind: 'sys', text: `remembered → ${memoryPathFor(target.cwd)}` });
        pushToast(`remembered (${r.bytes}b) · ${r.path}`, 'ok');
        return null;
      }
      // :memory — show the focused repo's project memory inline. No
      // arg → reads <cwd>/.mc/MEMORY.md.
      case 'memory':
      case 'mem': {
        const target = focusedAgent;
        if (!target || target.status === 'empty' || !target.cwd) {
          pushToast(`no live session focused — :memory reads <cwd>/.mc/MEMORY.md`, 'warn');
          return null;
        }
        const body = readProjectMemory(target.cwd);
        if (!body) {
          pushToast(`no project memory at ${memoryPathFor(target.cwd)} (use :remember "X" to seed)`, 'info');
          return null;
        }
        const a = fleet.agentById(target.id);
        if (a) a.appendTail({ kind: 'sys', text: `── project memory (${body.length}b) ──\n${body}` });
        pushToast(`project memory injected into slot ${target.slot} tail`, 'ok');
        return null;
      }
      // :mcp — list MCP servers attached to the focused session by
      // reading ~/.claude/.mcp.json + <cwd>/.mcp.json. Layer 3.
      // 0412: the sessions claude is running that are not in the fleet.
      case 'bg':
      case 'background': {
        setModal('bg');
        return null;
      }
      case 'mcp': {
        if (!isPluginEnabled(settings, 'plugin_mcpAware')) {
          pushToast(`:mcp is disabled — enable plugin_mcpAware in settings`, 'warn');
          return null;
        }
        const target = focusedAgent;
        if (!target || target.status === 'empty') {
          pushToast(`no live session focused — :mcp reads MCP config for the focused cwd`, 'warn');
          return null;
        }
        try {
          const candidates = [
            join(homedir(), '.claude', '.mcp.json'),
            target.cwd ? join(target.cwd, '.mcp.json') : null,
          ].filter(Boolean);
          const servers = new Set();
          for (const p of candidates) {
            if (!existsSync(p)) continue;
            try {
              const raw = JSON.parse(readFileSync(p, 'utf8'));
              const block = raw.mcpServers || raw.servers || raw;
              for (const name of Object.keys(block || {})) servers.add(name);
            } catch {}
          }
          if (servers.size === 0) {
            pushToast(`no MCP servers in ~/.claude/.mcp.json or ${target.cwd}/.mcp.json`, 'info');
            return null;
          }
          pushToast(`MCP servers (${servers.size}): ${[...servers].join(', ')}`, 'ok');
          return null;
        } catch (e) {
          pushToast(`mcp probe failed: ${e.message}`, 'warn');
          return null;
        }
      }
      case 'kill':
      case 'kill!': {
        // Target resolution is a pure, tested helper (tui/lib/killTarget.js).
        // It (B1) REJECTS an out-of-range/typo'd slot instead of silently
        // retargeting the focused session — previously `:kill !99` instantly
        // killed the focused session — and (M3) recognizes the `:kill!` verb
        // form (advertised by the arm-toast below) as a force-kill.
        const { force, slot, error } = resolveKillTarget(cmd, arg, { focusedSlot, slots: snapshot.slots || 10 });
        if (error) { pushToast(error, 'warn'); return null; }
        const target = agents.find(a => a.slot === slot);
        if (!target || target.status === 'empty') { pushToast(`no live session in slot ${slot ?? focusedSlot}`, 'warn'); return null; }
        const pending = pendingKillRef.current;
        if (force || (pending && pending.id === target.id)) {
          if (pending) { clearTimeout(pending.timer); pendingKillRef.current = null; }
          fleet.kill(target.id);
          pushToast(`killed slot ${target.slot}`, 'ok');
          return null;
        }
        if (pending) clearTimeout(pending.timer);
        const armId = target.id;
        const armSlot = target.slot;
        const timer = setTimeout(() => {
          if (pendingKillRef.current && pendingKillRef.current.timer === timer) {
            pendingKillRef.current = null;
          }
        }, KILL_ARM_MS);
        pendingKillRef.current = { id: armId, slot: armSlot, timer };
        pushToast(`press K (or :kill ${armSlot}) again to confirm · or :kill! ${armSlot}`, 'warn');
        return null;
      }
      case 'pause': {
        const target = focusedAgent;
        if (!target || target.status === 'empty') { pushToast(`no live session focused`, 'warn'); return null; }
        fleet.agentById(target.id)?.pause();
        pushToast(`pause slot ${target.slot}`, 'ok');
        return null;
      }
      case 'note':
      case 'n': {
        if (!arg.trim()) { pushToast(`usage: :note <text>  — drops a local annotation in the focused session's chat log`, 'warn'); return null; }
        if (!focusedAgent || focusedAgent.status === 'empty') { pushToast(`no live session focused`, 'warn'); return null; }
        const a = fleet.agentById(focusedAgent.id);
        if (!a) { pushToast(`session not found`, 'warn'); return null; }
        a.addNote(arg);
        pushToast(`note added to slot ${focusedAgent.slot}`, 'ok');
        return null;
      }
      case 'approve':
      case 'a': {
        const target = focusedAgent;
        if (!target || target.status === 'empty') { pushToast(`no live session focused`, 'warn'); return null; }
        // 0408/I1: approve() sends a billed "yes, please continue" turn that
        // authorises whatever claude last proposed. Only meaningful — and only
        // safe — when the session is actually waiting on input.
        if (target.status !== 'waiting') {
          pushToast(`slot ${target.slot} is ${target.status} — approve only applies when waiting for input`, 'warn');
          return null;
        }
        const a = fleet.agentById(target.id);
        if (!a) { pushToast(`session not found`, 'warn'); return null; }
        a.approve();
        pushToast(`approve → slot ${target.slot}`, 'ok');
        return null;
      }
      case 'resume': {
        // 0408/I3: this file used to carry TWO `case 'resume':` labels — the
        // first (a SIGCONT on the focused session) always won and this
        // selective-restore block was unreachable. One label now routes on the
        // argument:
        //   :resume             — SIGCONT the focused live session (the verb
        //                         paired with :pause); with no live focus,
        //                         restore the focused slot's saved record.
        //   :resume <slot ...>  — selective restore of saved sessions (single
        //                         slot, several, or a comma-separated list).
        // Distinct from `:resume-all` (whole open-set) and `:history`
        // (view-only reference list).
        // 0455: branch on whether an argument was GIVEN, not on whether any
        // token survived parsing. Invalid tokens used to be dropped silently,
        // so `:resume 99` fell into the bare-verb branch and resumed the
        // focused slot (default 1) with a success toast. Any invalid token now
        // warns with the valid range and nothing launches.
        const max = settings.maxSlots || 10;
        const raw = (arg || '').split(/[\s,]+/).filter(Boolean);
        const bad = raw.filter(s => !/^\d+$/.test(s) || +s < 1 || +s > max);
        if (bad.length) {
          pushToast(`resume: invalid slot ${bad.join(', ')} — use :resume <slot 1-${max}>`, 'warn');
          return null;
        }
        const tokens = raw.map(s => parseInt(s, 10));
        if (tokens.length === 0) {
          // Bare verb: un-pause the focused live session…
          if (focusedAgent && focusedAgent.status !== 'empty') {
            fleet.agentById(focusedAgent.id)?.resume();
            pushToast(`resume slot ${focusedAgent.slot}`, 'ok');
            return null;
          }
          // …or, with nothing live in focus, restore the focused slot.
          const slot = focusedSlot;
          const rec = getResumeRecord(slot);
          if (!rec) { pushToast(`no saved session for slot ${slot}`, 'warn'); return null; }
          resumeSession(slot, rec);
          return null;
        }
        if (tokens.length === 1) {
          const slot = tokens[0];
          const rec = getResumeRecord(slot);
          if (!rec) { pushToast(`no saved session for slot ${slot}`, 'warn'); return null; }
          if (agents.find(a => a.slot === slot && a.status !== 'empty')) {
            pushToast(`slot ${slot} is in use — kill first`, 'warn');
            return null;
          }
          resumeSession(slot, rec);
          return null;
        }
        // Multi-restore: iterate, skip slots in use or without records.
        let resumed = 0, fresh = 0, fallback = 0, skipped = 0, missing = 0, blocked = false;
        for (const slot of tokens) {
          const rec = getResumeRecord(slot);
          if (!rec) { missing++; continue; }
          if (agents.find(a => a.slot === slot && a.status !== 'empty')) { skipped++; continue; }
          try {
            const how = launchFromRecord(slot, rec);
            // 0447: over budget — the rest would be refused too; one toast is
            // enough. dayCost() can't move inside this synchronous loop, so a
            // refusal only ever happens on the first launch attempted.
            if (how === 'blocked') { blocked = true; break; }
            // 0454: only a real resume counts as "resumed".
            if (how === 'fresh') fresh++;
            else if (how === 'fallback') fallback++;
            else resumed++;
          } catch (e) {
            pushToast(`slot ${slot} failed: ${e?.message || String(e)}`, 'warn');
          }
        }
        if (blocked) return null; // 0447: budget toast says it all; nothing launched
        const parts = [`resumed ${resumed}/${tokens.length}`];
        if (fresh) parts.push(`${fresh} fresh`);
        if (fallback) parts.push(`${fallback} opened fresh (no saved transcript)`);
        if (skipped) parts.push(`${skipped} skipped (in use)`);
        if (missing) parts.push(`${missing} unknown`);
        pushToast(parts.join(' · '), (resumed + fresh + fallback) ? 'ok' : 'warn');
        return null;
      }
      case 'resume-all': {
        // Restart the sessions open at last close (the open-set in bySlot).
        // Cold starts are staggered (broadcastStaggerMs) to avoid opening every
        // streaming connection at once.
        const { scheduled, skipped, total, counts, blocked } = resumeAllSessions(agents);
        if (total === 0) { pushToast(`no saved sessions to resume`, 'info'); return null; }
        if (blocked) return null; // 0447: budget toast already shown
        const parts = [`resuming ${scheduled}/${total}`];
        if (counts?.fresh) parts.push(`${counts.fresh} fresh`);
        if (skipped) parts.push(`${skipped} skipped (slot in use)`);
        pushToast(parts.join(' · '), scheduled ? 'ok' : 'warn');
        return null;
      }
      case 'history':
      case 'hist': {
        // VIEW-ONLY rolling log of the last N sessions. Reference for
        // "what was that branch I was on last week?" — NOT a bulk
        // restore path. To revive an old one, copy the cwd into a new
        // NewSession or `:resume <slot>` after `:forget`ing.
        const recs = listHistory(settings.sessionHistoryLimit ?? 20);
        if (recs.length === 0) { pushToast(`no session history yet`, 'info'); return null; }
        const want = Math.min(recs.length, parseInt(arg, 10) || 6);
        pushToast(`history · ${recs.length} session${recs.length === 1 ? '' : 's'} (showing ${want})`, 'info');
        for (const r of recs.slice(0, want)) {
          const ago = Math.max(1, Math.round((Date.now() - (r.lastSeen || 0)) / 60000));
          pushToast(`${r.name || '—'} · ${r.branch || '?'} · ${r.model || '?'} · ${ago}m ago`, 'info');
        }
        return null;
      }
      case 'forget': {
        const max = settings.maxSlots || 10;
        const n = parseInt(arg, 10);
        if (!(n >= 1 && n <= max)) { pushToast(`forget <slot 1-${max}>`, 'warn'); return null; }
        clearResumeRecord(n);
        pushToast(`forgot saved session for slot ${n}`, 'ok');
        return null;
      }
      case 'sessions':
      case 'ls': {
        // Same set `:resume-all` restores — not every bySlot leftover.
        const recs = listOpenResumeRecords();
        if (recs.length === 0) { pushToast(`no saved sessions for resume-all`, 'info'); return null; }
        for (const r of recs.slice(0, 6)) {
          pushToast(`[${r.slot}] ${r.name} · ${r.branch} · ${r.model}`, 'info');
        }
        if (recs.length > 6) pushToast(`… +${recs.length - 6} more · :resume-all`, 'info');
        return null;
      }
      case 'help':
      case '?':
        setModal('help');
        return null;
      case 'version':
      case 'ver': {
        pushToast(`mc ${versionLine()}`, 'info');
        return null;
      }
      case 'update': {
        // 0333 slice 1: VERSION DRIFT report. Live processes keep the inode
        // they launched with, so an on-disk claude upgrade changes nothing
        // for running sessions — this verb makes that drift visible. The
        // staggered restart wave (converge without losing conversations) is
        // the task's next slice, behind its human checkpoint.
        const disk = probeClaudeVersion(true);
        if (!disk) { pushToast('claude not found on PATH (CLAUDE_BIN?)', 'error'); return null; }
        // 0420: claude drift says nothing about another provider's slots.
        const live = agents.filter(a => a.status !== 'empty' && providerOf(a) === 'claude');
        const drifted = live.filter(a => a.claudeVersion && a.claudeVersion !== disk);
        if (drifted.length === 0) {
          pushToast(`claude ${disk} — all ${live.length} session${live.length === 1 ? '' : 's'} current`, 'ok');
          return null;
        }
        for (const a of drifted) {
          fleet.agentById(a.id)?.appendTail?.({
            kind: 'sys',
            text: `claude drift: this session launched on ${a.claudeVersion}; disk now has ${disk} — restart the session to converge`,
          });
        }
        pushToast(
          `claude ${disk} on disk · ${drifted.length}/${live.length} session${live.length === 1 ? '' : 's'} on older builds (fleet log has details) — quit+relaunch mc to converge`,
          'warn',
        );
        return null;
      }
      // Where state lives — surface the on-disk paths for the focused
      // session's transcript and mc's config dir. Addresses the recurring
      // "does mc have a persistent conversation record?" question — yes,
      // it does, and this verb tells you exactly where.
      case 'transcript':
      case 'tx':
      case 'log': {
        const focused = focusedAgent;
        if (!focused || focused.status === 'empty') {
          pushToast('transcripts dir · ', 'info', { path: CLAUDE_PROJECTS_DIR });
          return null;
        }
        const p = transcriptPathOf(focused);
        if (p) pushToast('transcript · ', 'info', { path: p });
        else pushToast('transcript · none on disk yet for this session', 'info');
        return null;
      }
      // GitHub Issues for the focused session's repo. First step toward
      // the right-side task panel — for now we toast the top N open
      // issues so users have task visibility without leaving mc.
      case 'tasks':
      case 'todo':
      case 't': {
        const focused = focusedAgent;
        if (!focused || focused.status === 'empty') {
          pushToast('focus a live session first to see its tasks', 'warn');
          return null;
        }
        const cwd = focused.cwd;
        pushToast(`fetching tasks for ${focused.name}…`, 'info');
        listIssuesForCwd(cwd, { limit: 10 }).then(result => {
          if (!result.ok) {
            pushToast(`tasks · ${result.message}`, 'warn');
            return;
          }
          if (result.issues.length === 0) {
            pushToast(`tasks · no open issues for ${focused.name}`, 'info');
            return;
          }
          pushToast(`tasks · ${result.issues.length} open · top ${Math.min(4, result.issues.length)}:`, 'ok');
          for (const it of result.issues.slice(0, 4)) {
            pushToast(`  #${it.number} · ${it.title.slice(0, 70)}`, 'info');
          }
        });
        return null;
      }
      // Runtime key-event recorder. Useful when the user reports a
      // terminal-specific binding issue — flip on, repro, flip off,
      // hand over the log file. Forms:
      //   :debug-keys              → toast current state + path
      //   :debug-keys on  / start  → enable recording
      //   :debug-keys off / stop   → disable recording
      //   :debug-keys clear        → truncate the log
      //   :debug-keys path         → toast the log file path
      case 'debug-keys':
      case 'debugkeys':
      case 'dk': {
        const sub = (rest[0] || '').toLowerCase();
        if (!sub || sub === 'status') {
          const on = isDebugKeysActive();
          pushToast(`debug-keys · ${on ? 'ON' : 'off'} · log ${DEBUG_KEYS_PATH}`, on ? 'warn' : 'info');
          return null;
        }
        if (sub === 'on' || sub === 'start' || sub === 'enable') {
          setDebugKeysActive(true);
          pushToast(`debug-keys ON · logging to ${DEBUG_KEYS_PATH}`, 'warn');
          return null;
        }
        if (sub === 'off' || sub === 'stop' || sub === 'disable') {
          setDebugKeysActive(false);
          pushToast(`debug-keys OFF`, 'info');
          return null;
        }
        if (sub === 'clear' || sub === 'reset') {
          const ok = clearDebugKeysLog();
          pushToast(ok ? `debug-keys log cleared` : `couldn't clear debug-keys log`, ok ? 'ok' : 'warn');
          return null;
        }
        if (sub === 'path' || sub === 'where') {
          pushToast(`debug-keys log · ${DEBUG_KEYS_PATH}`, 'info');
          return null;
        }
        pushToast(`usage: :debug-keys [on|off|status|clear|path]`, 'warn');
        return null;
      }
      case 'where': {
        // One-stop "where does mc keep things?" report.
        const focused = focusedAgent;
        pushToast(`config · ${getConfigDir()}`, 'info');
        if (focused && focused.status !== 'empty') {
          const p = transcriptPathOf(focused);
          if (p) pushToast('transcript · ', 'info', { path: p });
          else pushToast('transcript · none on disk yet for this session', 'info');
        } else {
          pushToast('transcripts · ', 'info', { path: CLAUDE_PROJECTS_DIR });
        }
        return null;
      }
      case 'whoami':
      case 'auth': {
        const probe = probeAuth();
        setAuth(probe);
        pushToast(authSummary(probe), probe.ok ? 'ok' : 'error');
        if (probe.ok && probe.orgName) pushToast(`org · ${probe.orgName}`, 'info');
        return null;
      }
      case 'dash':
      case 'dashboard': {
        setModal('dash');
        return null;
      }
      case 'template':
      case 'tpl': {
        // :template                  — list available templates
        // :template <name>           — launch into next N empty slots,
        //                              using the focused agent's cwd (or
        //                              process.cwd) as the working dir
        // :template <name> <cwd>     — explicit cwd override
        if (!arg) {
          const list = listTemplates();
          if (list.length === 0) { pushToast(`no templates configured · see ~/.config/claude-mc/templates.json`, 'info'); return null; }
          pushToast(`templates: ${list.map(t => `${t.name}(${t.count})`).join(', ')}`, 'info');
          return null;
        }
        const [tplName, ...cwdParts] = rest;
        const t = getTemplate(tplName);
        if (!t) {
          pushToast(`no template "${tplName}" · :template lists available`, 'warn');
          return null;
        }
        const sessions = Array.isArray(t.sessions) ? t.sessions : [];
        const empties = agents.filter(a => a.status === 'empty').map(a => a.slot);
        if (empties.length < sessions.length) {
          pushToast(`template "${t.name}" needs ${sessions.length} empty slots, ${empties.length} free`, 'warn');
          return null;
        }
        const cwdRaw = cwdParts.join(' ').trim();
        const cwd = cwdRaw
          ? cwdRaw
          : (focusedAgent && focusedAgent.status !== 'empty' && focusedAgent.cwd) || process.cwd();
        sessions.forEach((s, i) => {
          const provider = templateSessionProvider(s);
          launchSession({
            slot: empties[i],
            repoPath: cwd,
            branch: 'main',
            provider,
            ...(provider === 'claude'
              ? {
                  model: s.model || resolveModelId(settings.defaultModel),
                  permissionMode: s.permissionMode || settings.defaultPermission || 'acceptEdits',
                }
              : { model: s.model, permissionMode: s.permissionMode }),
            prompt: s.prompt || null,
          });
        });
        pushToast(`launched template "${t.name}" · ${sessions.length} slots`, 'ok');
        return null;
      }
      case 'cap': {
        // :cap <slot> <usd>      — per-slot override
        // :cap default <usd>     — fleet-wide default (persisted)
        // :cap                   — show current state
        if (!arg) {
          pushToast(`cap default: $${(settings.costCapUSD || 0).toFixed(2)} · use :cap <slot> <usd> or :cap default <usd>`, 'info');
          return null;
        }
        const [first, ...restArgs] = rest;
        if (first === 'default') {
          const usd = parseFloat(restArgs[0]);
          if (isNaN(usd) || usd < 0) { pushToast(`usage: :cap default <usd>`, 'warn'); return null; }
          setSettingsState(s => ({ ...s, costCapUSD: usd }));
          pushToast(`default cost cap → ${usd === 0 ? 'disabled' : '$' + usd.toFixed(2)}`, 'ok');
          return null;
        }
        const n = parseInt(first, 10);
        const usd = parseFloat(restArgs[0]);
        // 0448: was hard-coded 1-10. Use the fleet's live slot count, which never
        // drops below the highest occupied slot (setSlots clamps), so a live
        // session above a lowered maxSlots can still be raised with :cap <slot>.
        const maxSlot = snapshot.slots || settings.maxSlots || 10;
        if (!(n >= 1 && n <= maxSlot) || isNaN(usd) || usd < 0) {
          pushToast(`usage: :cap <slot 1-${maxSlot}> <usd>  or  :cap default <usd>`, 'warn');
          return null;
        }
        const ok = fleet.setSlotCostCap(n, usd);
        if (!ok) pushToast(`slot ${n} is empty`, 'warn');
        else pushToast(`slot ${n} cap → ${usd === 0 ? 'disabled' : '$' + usd.toFixed(2)}`, 'ok');
        return null;
      }
      case 'budget': {
        // :budget <usd>  — set daily budget. :budget 0 disables. :budget alone shows status.
        if (!arg) {
          const b = settings.dailyBudgetUSD || 0;
          if (!ledgerRef.current.ready) { pushToast(`counting today's spending · try again in a moment`, 'info'); return null; }
          const sp = ledgerRef.current.total(localMidnight());
          pushToast(`today on this Mac: $${sp.toFixed(2)}${b > 0 ? ` / $${b.toFixed(2)}` : ' · no budget set'}`, 'info');
          return null;
        }
        const usd = parseFloat(arg);
        if (isNaN(usd) || usd < 0) { pushToast(`usage: :budget <usd>  (0 disables)`, 'warn'); return null; }
        setSettingsState(s => ({ ...s, dailyBudgetUSD: usd }));
        pushToast(`daily budget → ${usd === 0 ? 'disabled' : '$' + usd.toFixed(2)}`, 'ok');
        return null;
      }
      case 'cost': {
        // Slash `/cost` (and bar `:cost`) — toast the focused session's
        // running cost so the user doesn't have to expand the stats panel
        // just to peek.
        const a = focusedAgent;
        if (!a || a.status === 'empty') {
          pushToast(`no live session focused`, 'warn');
          return null;
        }
        pushToast(`cost · session ${fmtMoneyMeasured(a.costSession)}  ·  week ${fmtWeek(weekFig.usd, weekFig.kind)}`, 'info');
        return null;
      }
      case 'usage': {
        const u = mergeUsage(usage, readUsage());
        setUsage(u);
        if (!u) {
          pushToast(`no usage data — ~/.claude/abtop-rate-limits.json is missing (the abtop status-line script writes it)`, 'warn');
          return null;
        }
        const five = u.fiveHour?.usedPct;
        const seven = u.sevenDay?.usedPct;
        if (five == null) pushToast(`5h: —  (claude has not written a five-hour window yet)`, 'info');
        else pushToast(`5h: ${five.toFixed(0)}%  (resets in ${fmtReset(u.fiveHour.resetsAt) || '?'})`, five >= 85 ? 'warn' : 'ok');
        if (seven == null) pushToast(`7d: —`, 'info');
        else pushToast(`7d: ${seven.toFixed(0)}%  (resets in ${fmtReset(u.sevenDay.resetsAt) || '?'}) · from ~/.claude/abtop-rate-limits.json`, seven >= 85 ? 'warn' : 'ok');
        return null;
      }
      case 'repos': {
        // `:repos` — open the folder picker. `:repos clear` — reset to the
        // built-in scan locations.
        if (arg === 'clear' || arg === 'reset' || arg === 'off') {
          setSettingsState(s => ({ ...s, repoParents: [] }));
          pushToast(`repo locations reset to defaults`, 'ok');
          return null;
        }
        setModal('repoPicker');
        return null;
      }
      case 'slack': {
        // `:slack <url>` — set the webhook. `:slack clear` — remove it.
        if (!arg) {
          pushToast(settings.slackWebhook ? `slack webhook configured (use :slack clear to remove)` : `no slack webhook — usage: :slack <https://hooks.slack.com/...>`, 'info');
          return null;
        }
        if (arg === 'clear' || arg === 'off') {
          setSettingsState(s => ({ ...s, slackWebhook: '' }));
          pushToast(`slack webhook cleared`, 'ok');
          return null;
        }
        if (!arg.startsWith('https://hooks.slack.com/')) {
          pushToast(`webhook url must start with https://hooks.slack.com/`, 'warn');
          return null;
        }
        setSettingsState(s => ({ ...s, slackWebhook: arg }));
        pushToast(`slack webhook configured — try :feedback <message>`, 'ok');
        return null;
      }
      case 'feedback':
      case 'request': {
        if (!arg.trim()) {
          pushToast(`usage: :${cmd} <message>`, 'warn');
          return null;
        }
        if (!settings.slackWebhook) {
          pushToast(`no slack webhook — configure with :slack <url>`, 'warn');
          return null;
        }
        const ctx = { auth, agents, usage };
        pushToast(`sending ${cmd}…`, 'info');
        postSlack({ webhook: settings.slackWebhook, kind: cmd, text: arg, context: ctx })
          .then(r => {
            if (r.ok) pushToast(`${cmd} sent to Slack`, 'ok');
            else pushToast(`slack post failed · ${r.error}`, 'error');
          });
        return null;
      }
      default:
        pushToast(`unknown command: ${cmd}`, 'warn');
        return null;
    }
  };

  // ── Hotkeys ─────────────────────────────────────────────
  useInput((input, key) => {
    // 0499: side panel, session mode — every key belongs to claude. PtyPane is
    // the handler (Ink fans input to every useInput); Ctrl+Q there steps back.
    if (sideOn && sideMode === 'session' && !modal) return;

    // 0505: side panel, read mode — stepped into the changes tab. Only the
    // reading keys work. Every other key is ignored, so Esc can't open
    // settings, q can't quit and a digit can't jump to a card mid-read.
    // (Ctrl+C still quits: Ink handles it before any handler.)
    if (sideOn && sideMode === 'read' && !modal) {
      const vimR = settings.vimKeys;
      // 0514: the git view has two levels. The file list: ↑↓ pick a file,
      // ↵ or → open it, Esc back to the cards. An open file: ↑↓ PgUp PgDn
      // scroll, ← → another file, Esc back to the file list. Ctrl+Q leaves
      // read mode from either.
      if (changesView.kind === 'git') {
        const m = changesMeasureRef.current || {};
        const n = Math.max(0, m.files || 0);
        const cur = m.file | 0;
        if (key.ctrl && input === 'q') { setSideMode('list'); return; }
        if (!changesView.open) {
          if (key.escape) { setSideMode('list'); return; }
          const page = Math.max(1, m.page || 1);
          const pick = (d) => {
            const idx = Math.max(0, Math.min(Math.max(0, n - 1), cur + d));
            if (idx === cur) return;
            setChangesView(v => ({ ...v, file: idx, filePath: m.paths?.[idx] ?? null }));
          };
          if (key.upArrow || (vimR && input === 'k')) pick(-1);
          else if (key.downArrow || (vimR && input === 'j')) pick(1);
          else if (key.pageUp) pick(-page);
          else if (key.pageDown || input === ' ') pick(page);
          else if ((key.return || key.rightArrow || (vimR && input === 'l')) && n) {
            setChangesView(v => ({ ...v, open: true, scroll: 0, file: cur, filePath: m.paths?.[cur] ?? null }));
          }
          return;
        }
        if (key.escape) { setChangesView(v => ({ ...v, open: false, scroll: 0 })); return; }
        const page = Math.max(1, m.page || 1);
        const maxScroll = Math.max(0, (m.total || 0) - page);
        const scrollBy = (d) => setChangesView(v => ({ ...v, scroll: Math.max(0, Math.min(maxScroll, (v.scroll | 0) + d)) }));
        const fileBy = (d) => {
          const idx = Math.max(0, Math.min(Math.max(0, n - 1), cur + d));
          if (idx === cur) return;
          setChangesView(v => ({ ...v, file: idx, filePath: m.paths?.[idx] ?? null, scroll: 0 }));
        };
        if (key.upArrow || (vimR && input === 'k')) scrollBy(-1);
        else if (key.downArrow || (vimR && input === 'j')) scrollBy(1);
        else if (key.pageUp) scrollBy(-page);
        else if (key.pageDown || input === ' ') scrollBy(page);
        else if (key.leftArrow || (vimR && input === 'h')) fileBy(-1);
        else if (key.rightArrow || (vimR && input === 'l')) fileBy(1);
        return;
      }
      if (key.escape || (key.ctrl && input === 'q')) { setSideMode('list'); return; }
      const m = changesMeasureRef.current || {};
      const page = Math.max(1, m.page || 1);
      const maxScroll = Math.max(0, (m.total || 0) - page);
      const scrollBy = (d) => setChangesView(v => ({ ...v, scroll: Math.max(0, Math.min(maxScroll, (v.scroll | 0) + d)) }));
      // From the file on screen (m.file), kept by path: a new edit to another
      // file reorders the list, and the view stays on its file.
      const fileBy = (d) => {
        const idx = Math.max(0, Math.min(Math.max(0, (m.files || 0) - 1), (m.file | 0) + d));
        if (idx === (m.file | 0)) return;
        setChangesView(v => ({ ...v, file: idx, filePath: m.paths?.[idx] ?? null, scroll: 0 }));
      };
      const vim = settings.vimKeys;
      if (key.upArrow || (vim && input === 'k')) scrollBy(-1);
      else if (key.downArrow || (vim && input === 'j')) scrollBy(1);
      else if (key.pageUp) scrollBy(-page);
      else if (key.pageDown || input === ' ') scrollBy(page);
      else if (key.leftArrow || (vim && input === 'h')) fileBy(-1);
      else if (key.rightArrow || (vim && input === 'l')) fileBy(1);
      return;
    }

    // 0500: an orphan-port stop is waiting for an answer. Only y stops it.
    if (orphanConfirm) {
      if (input === 'y' || input === 'Y') stopOrphan(orphanConfirm);
      else if (input === 'n' || input === 'N' || key.escape) setOrphanConfirm(null);
      return;
    }

    // Command-bar input mode takes priority over everything else, including
    // modal hotkeys, because the user is actively typing.
    if (cmdMode !== 'normal') {
      if (key.escape) {
        setCmdMode('normal'); setCmdBuffer('');
        return;
      }
      if (key.return) {
        const text = cmdBuffer;
        if (cmdMode === 'filter') {
          setFilterActive(text.trim());
          if (text.trim()) pushToast(`filter: ${text.trim()}  (/ to clear)`, 'info');
        } else if (cmdMode === 'command') {
          runCommand(text);
        }
        setCmdMode('normal'); setCmdBuffer('');
        return;
      }
      if (key.backspace || key.delete) {
        setCmdBuffer(b => b.slice(0, -1));
        return;
      }
      // 0389: accept a whole text RUN, not just one character. Dictation and
      // paste hand Ink a multi-character chunk, and the old
      // `input.length === 1` gate dropped it outright — a dictated phrase
      // never appeared in the command or filter bar at all. Normalized to a
      // single line (this bar is one row) and appended functionally, so
      // several runs inside one terminal write compose in order.
      if (input && !key.ctrl && !key.meta) {
        const text = normalizeTypedText(input);
        if (text) setCmdBuffer(b => b + text);
      }
      return;
    }

    // Fallback exit for the shell overlay. ShellOverlay owns Ctrl+Q, but Ink
    // fans input to every active useInput, so a SECOND handler here means a
    // stale/mid-unmount overlay frame can't trap the user with no way out —
    // mirrors Zoom's belt-and-suspenders (Zoom.jsx has the same redundant EXIT).
    // Just closes the view; the shell stays keep-warm.
    if (modal === 'shell' && key.ctrl && input === 'q') { setModal(null); return; }

    if (modal) return;  // modal owns its own keys

    // 0499: side panel, list mode. Tab switches the right pane (Shift+Tab
    // still cycles the permission mode below); the selection moves through
    // one column; ↵ steps into the selected session.
    if (sideOn) {
      if (key.tab && !key.shift) {
        // 0505: three tabs now: session → details → changes → session.
        setSideTab(t => (t === 'session' ? 'details' : t === 'details' ? 'changes' : 'session'));
        return;
      }
      // 0500: x asks to stop the first orphan port (the details tab lists them).
      if (input === 'x') {
        const o = procScan?.orphans?.[0];
        if (o) setOrphanConfirm(o);
        else pushToast(procScan ? 'no orphan ports' : 'the port scan has not run yet', 'info');
        return;
      }
      const vis = agents.filter(a => a.status !== 'empty');
      if (vis.length > 0) {
        const cur = Math.max(0, vis.findIndex(a => a.slot === focusedSlot));
        const prev = key.upArrow || key.leftArrow || (settings.vimKeys && (input === 'k' || input === 'h'));
        const next = key.downArrow || key.rightArrow || (settings.vimKeys && (input === 'j' || input === 'l'));
        // Only a real move returns, as in the grid: a no-op k must not
        // shadow the keys below.
        if (prev && cur > 0) { setFocusedSlot(vis[cur - 1].slot); return; }
        if (next && cur < vis.length - 1) { setFocusedSlot(vis[cur + 1].slot); return; }
        if (input === '[' || input === ']') {
          const win = sideListWindow({ bodyH: sideBodyH(termSize.rows, toasts.length), count: vis.length, selectedIndex: cur });
          const target = input === ']' ? Math.min(vis.length - 1, win.end) : Math.max(0, win.start - win.perPage);
          if (target !== cur) setFocusedSlot(vis[target].slot);
          return;
        }
      }
      if (key.return && sideSelected) {
        // 0505: ↵ on the changes tab steps in to read, not to type.
        if (sideTab === 'changes') {
          // 0514: the git view when git found changed files, else the
          // session's edits. Fixed here for the whole read.
          const kind = gitListOn(gitShown) ? 'git' : 'edits';
          setChangesView({ id: sideSelected.id, kind, file: 0, filePath: null, scroll: 0, open: false });
          setSideMode('read');
          return;
        }
        setSideTab('session');
        setSideMode('session');
        return;
      }
    }

    // Shift+Tab — cycle the focused session through the three core dev
    // modes (plan → auto → acceptEdits → plan). Mirrors Claude Code's
    // own keymap so users have one fewer thing to remember. Per-session
    // change; transcript is preserved via the kill+resume respawn.
    if (key.shift && key.tab) {
      cyclePerm(focusedAgent);
      return;
    }

    if (key.escape) { setModal('settings'); return; }
    if (input === ',') { setModal('settings'); return; }
    if (input === '?') { setModal('help'); return; }
    if (input === 'b' || input === 'B') { setModal('bcast'); return; }
    if (input === 'd' || input === 'D') { setModal('dash'); return; }
    if (input === '!') {
      const fromCard = focusedAgent && focusedAgent.status !== 'empty';
      dlog('app', 'shell-overlay-open', { fromSlot: fromCard ? focusedAgent.slot : null });
      setModal('shell');
      // cd-on-focus: issue cd to the focused card's cwd when opened from a live
      // card. cdToCwd is a no-op when the shell is mid-command (!atFreshPrompt).
      // Called after setModal so ShellOverlay mounts first and getShellSession()
      // has already run — the singleton is warm when cdToCwd checks it.
      if (fromCard && focusedAgent.cwd) {
        setTimeout(() => cdToCwd(focusedAgent.cwd), 0);
      }
      return;
    }
    // Shift+L cycles fleet-log content: all → narrative → all. Only uppercase
    // (lowercase 'l' is taken by vim-right). Persisted to settings.json.
    if (input === 'L') {
      const next = settings.fleetLogMode === 'narrative' ? 'all' : 'narrative';
      setSettingsState(s => ({ ...s, fleetLogMode: next }));
      pushToast(`fleet log → ${next}`, 'ok');
      return;
    }
    // q opens the QuitConfirm modal. The modal owns y/n; the parent
    // hotkey layer never sees q-as-quit, so there's no self-conflicting
    // "press q to arm, but q already quits" ambiguity. Ctrl+C bypasses
    // (Ink's exitOnCtrlC).
    if (input === 'q' || input === 'Q') { setModal('quit'); return; }

    // Command bar entry
    if (input === '/') {
      if (filterActive) { setFilterActive(''); pushToast('filter cleared', 'info'); return; }
      setCmdMode('filter'); setCmdBuffer('');
      return;
    }
    if (input === ':') {
      setCmdMode('command'); setCmdBuffer('');
      return;
    }

    // Slot jumps 1..9, 0=10
    if (/^[0-9]$/.test(input)) {
      const slot = input === '0' ? 10 : parseInt(input, 10);
      setFocusedSlot(slot);
      return;
    }

    // 2D arrow nav across the VISIBLE cards. Empty slots are hidden from
    // the grid now, so navigation operates on `visibleAgents` and the
    // focused index walks that list — not the underlying 1..10 slot
    // space. focusedSlot still stores the real slot id of the highlighted
    // agent for hotkey paths that key off it (:resume <slot> etc.).
    //
    // We only `return` if the index ACTUALLY changes — otherwise a key
    // like vim `k` (up) on a single-card grid would silently swallow the
    // press and shadow the uppercase-K kill key. Falling through when the
    // nav is a no-op lets the same keystroke reach the kill / pause /
    // resume handlers below.
    const visList = agents.filter(a => a.status !== 'empty');
    if (visList.length > 0) {
      const curIdx = Math.max(0, visList.findIndex(a => a.slot === focusedSlot));
      // 0457: step by the columns the grid DRAWS, not settings.gridCols. On a
      // narrow terminal computeGridLayout drops columns, so a gridCols stride
      // skipped cards (50 cols: Down went 1 → 4). Same call as the [ / ]
      // handler below and the render path, so all three agree.
      const nl = computeGridLayout({
        termCols: termSize.cols,
        termRows: termSize.rows,
        gridCols: settings.gridCols,
        count: visList.length,
        fleetLogLines: settings.fleetLogLines,
        showFleetLog: settings.showFleetLog,
        windowsPerPane: settings.windowsPerPane,
        focusedIndex: curIdx,
      });
      const cols = nl.effectiveCols;
      // Rows are chunked per pane from pageStart (chunkRows in the render
      // path), so the column is relative to the pane, and a pane's last row
      // can be short when perPage is not a multiple of cols.
      const col = (curIdx - nl.pageStart) % cols;
      const lastIdx = visList.length - 1;
      let nextIdx = curIdx;
      if (key.leftArrow  || (settings.vimKeys && input === 'h')) nextIdx = (curIdx - 1 + visList.length) % visList.length;
      if (key.rightArrow || (settings.vimKeys && input === 'l')) nextIdx = (curIdx + 1) % visList.length;
      if (key.upArrow    || (settings.vimKeys && input === 'k')) {
        if (curIdx - cols >= nl.pageStart) nextIdx = curIdx - cols;
        else if (nl.pageIndex > 0) {
          // Top row of a pane → same column on the previous pane's last row.
          const prevStart = nl.pageStart - nl.perPage;
          const prevLastRow = prevStart + Math.floor((nl.perPage - 1) / cols) * cols;
          nextIdx = Math.min(prevLastRow + col, nl.pageStart - 1);
        } else nextIdx = 0;  // top row of the first pane: as before, go to card 1
      }
      if (key.downArrow  || (settings.vimKeys && input === 'j')) {
        // 0457: start of the pane's last (possibly short) row.
        const lastRowStart = nl.pageStart + Math.floor((nl.pageEnd - 1 - nl.pageStart) / cols) * cols;
        if (curIdx + cols < nl.pageEnd) nextIdx = curIdx + cols;
        else if (curIdx - col < lastRowStart) {
          // A row below exists in this pane but is short and lacks this
          // column → its last card, not a jump past it to the next pane.
          nextIdx = nl.pageEnd - 1;
        } else if (nl.pageEnd <= lastIdx) {
          // Bottom row of a pane → same column on the next pane's first row.
          nextIdx = Math.min(lastIdx, nl.pageEnd + col);
        } else nextIdx = lastIdx;  // last pane: as before, go to the last card
      }
      if (nextIdx !== curIdx) {
        setFocusedSlot(visList[nextIdx].slot);
        return;
      }
    }

    // Pane switch — `[` / `]` jump focus to the first card of the adjacent
    // pane. The active pane follows focus (single source of truth, no
    // separate page state to drift), so moving focus IS the page change.
    if (input === '[' || input === ']') {
      if (visList.length > 0) {
        const curIdx = Math.max(0, visList.findIndex(a => a.slot === focusedSlot));
        const pl = computeGridLayout({
          termCols: termSize.cols,
          termRows: termSize.rows,
          gridCols: settings.gridCols,
          count: visList.length,
          fleetLogLines: settings.fleetLogLines,
          showFleetLog: settings.showFleetLog,
          windowsPerPane: settings.windowsPerPane,
          focusedIndex: curIdx,
        });
        if (pl.pageCount > 1) {
          const targetPage = Math.max(0, Math.min(pl.pageCount - 1, pl.pageIndex + (input === ']' ? 1 : -1)));
          if (targetPage !== pl.pageIndex) {
            const targetIdx = Math.min(targetPage * pl.perPage, visList.length - 1);
            setFocusedSlot(visList[targetIdx].slot);
          }
          return;
        }
      }
    }

    if (key.return) {
      const cur = focusedAgent;
      if (cur && cur.status !== 'empty') {
        setZoomedId(cur.id);
        setModal('zoom');
      } else {
        // No live focus → fall through to "new session," same as `n`.
        const slot = nextLaunchSlot(agents);
        if (slot) { setNewSlot(slot); setModal('new'); }
        else pushToast(`all ${snapshot.slots ?? 10} slots occupied — kill one first`, 'warn');
      }
      return;
    }

    // New-session hotkeys: `n` from anywhere, plus `Ctrl+N` for users
    // who prefer a modifier-based shortcut (Cmd doesn't reach Ink
    // reliably on macOS — Ctrl is the portable choice). Shift+N is
    // intentionally NOT bound so it's free for a future overload.
    if (input === 'n' || (key.ctrl && (input === 'n' || input === 'N'))) {
      // Explicit focus on an empty slot is a deliberate placement choice —
      // honor it. Otherwise append below the last active card.
      const slot = focusedAgent?.status === 'empty'
        ? focusedAgent.slot
        : nextLaunchSlot(agents);
      if (slot) {
        setNewSlot(slot);
        setModal('new');
      } else {
        pushToast(`all ${snapshot.slots ?? 10} slots occupied — kill one first`, 'warn');
      }
      return;
    }

    if (input === 'p' || input === 'P') {
      if (focusedAgent && focusedAgent.status !== 'empty') {
        const a = fleet.agentById(focusedAgent.id);
        if (a) {
          a.pause();
          // 0408/I1: pause used to be silent — a stray keystroke SIGSTOPped a
          // session with no feedback at all. Say what just happened.
          pushToast(`paused slot ${focusedAgent.slot} · r to resume`, 'ok');
        }
      } else {
        pushToast(`no live session focused`, 'warn');
      }
      return;
    }
    if (input === 'r' || input === 'R') {
      if (focusedAgent && focusedAgent.status !== 'empty') {
        const a = fleet.agentById(focusedAgent.id);
        a && a.resume();
      }
      return;
    }
    // 0408/I1: kill arms on UPPERCASE K only. Lowercase 'k' is vim-up; when
    // that nav is a no-op (top row / single card) it falls through to here,
    // and with 'k' in the chord a doubled up-press armed AND killed a
    // session. Lowercase 'k' is now a plain no-op outside navigation.
    if (input === 'K') {
      if (!focusedAgent || focusedAgent.status === 'empty') {
        pushToast('no live session focused — arrow keys to pick one', 'warn');
        return;
      }
      const pending = pendingKillRef.current;
      // Second K within the arm window AND on the same target → confirm.
      if (pending && pending.id === focusedAgent.id) {
        clearTimeout(pending.timer);
        pendingKillRef.current = null;
        const wasError = focusedAgent.status === 'error';
        const slot = focusedAgent.slot;
        fleet.kill(focusedAgent.id);
        pushToast(wasError ? `cleared errored slot ${slot}` : `killed slot ${slot}`, 'ok');
        if (getResumeRecord(slot)) {
          pushToast(`saved session still on slot ${slot} · :forget ${slot} to drop it`, 'info');
        }
        return;
      }
      // First press — arm. If a stale arm exists for another slot,
      // discard it (only one arm at a time, no cross-slot confusion).
      if (pending) clearTimeout(pending.timer);
      const slot = focusedAgent.slot;
      const id = focusedAgent.id;
      const timer = setTimeout(() => {
        if (pendingKillRef.current && pendingKillRef.current.timer === timer) {
          pendingKillRef.current = null;
        }
      }, KILL_ARM_MS);
      pendingKillRef.current = { id, slot, timer };
      pushToast(`press K (shift+k) again to kill slot ${slot} · cancels in 3s`, 'warn');
      return;
    }
    if (input === 'a' || input === 'A') {
      if (focusedAgent && focusedAgent.status !== 'empty') {
        // 0408/I1: approve() sends a billed "yes, please continue" turn that
        // authorises claude's last proposal — gate it on the session actually
        // waiting for input, so a stray 'a' (dictation, muscle memory) on a
        // working/idle session cannot silently green-light anything.
        if (focusedAgent.status !== 'waiting') {
          pushToast(`slot ${focusedAgent.slot} is ${focusedAgent.status} — approve only applies when waiting for input`, 'warn');
          return;
        }
        const a = fleet.agentById(focusedAgent.id);
        if (a) { a.approve(); pushToast(`approve → slot ${focusedAgent.slot}`, 'ok'); }
      } else {
        pushToast(`no live session focused`, 'warn');
      }
      return;
    }
  });

  // ── Actions ────────────────────────────────────────────
  // `~` and `~/foo` expand to the real homedir before we hand the path to
  // the claude subprocess (which does not do shell expansion on cwd).
  const expandTilde = (p) => {
    if (!p) return p;
    if (p === '~') return homedir();
    if (p.startsWith('~/')) return join(homedir(), p.slice(2));
    return p;
  };

  const launchSession = (payload) => {
    try {
      // Fleet-wide daily budget guardrail (0447: shared gate, see budgetBlocked).
      if (budgetBlocked()) return;

      let { slot, repoPath, branch, model, permissionMode, prompt } = payload;
      const provider = providerOf(payload);
      repoPath = expandTilde(repoPath);

      if (!repoPath) {
        pushToast(`no path to launch`, 'warn');
        return;
      }

      // TODO(provider-usage-cost): with usage sync disabled a Cursor slot may
      // report no cost, so costCapUSD / dailyBudgetUSD cannot see it — warn at
      // when either limit is set (plan: "Cursor usage and cost → Budgets").
      if (provider !== 'claude' && !model) model = providerDefaultModel(provider, settings);
      const perm = provider === 'claude'
        ? permissionMode || settings.defaultPermission || 'acceptEdits'
        : permissionMode || providerDefaultMode(provider, settings);
      // Layer-2 memory: if plugin_projectMemory is enabled and the
      // launch cwd has a .mc/MEMORY.md, prepend its contents to the
      // first prompt. Silent no-op when memory file is absent.
      let finalPrompt = prompt && prompt.trim() ? prompt.trim() : null;
      if (isPluginEnabled(settings, 'plugin_projectMemory') && finalPrompt) {
        const memBody = readProjectMemory(repoPath);
        if (memBody) {
          finalPrompt = injectMemoryIntoPrompt(finalPrompt, memBody);
          pushToast(`project memory injected from ${memoryPathFor(repoPath)} (${memBody.length}b)`, 'info');
        }
      }
      fleet.launch({
        slot,
        cwd: repoPath,
        branch,
        model,
        name: (repoPath || '').split('/').filter(Boolean).pop() || 'session',
        permissionMode: perm,
        prompt: finalPrompt,
        provider,
        autoTrust: provider === 'cursor' ? !!settings.cursorAutoTrust : false,
      });
      setModal(null);
      setNewSlot(null);
      setFocusedSlot(slot);
      if (provider === 'claude') {
        pushToast(`launched slot ${slot} · ${model} · ${perm}`, perm === 'bypassPermissions' ? 'warn' : 'ok');
      } else {
        const label = MODELS[model]?.label || String(model || '').replace(/^[^:]+:/, '');
        pushToast(`launched slot ${slot} · ${getProvider(provider)?.label || provider} · ${label} · ${perm}`, perm === 'force' ? 'warn' : 'ok');
      }
      // Soft warn: two agents on the same checkout race the working tree.
      // Git commits are truth for history — not for concurrent mid-edit writers.
      try {
        const resolved = realpathSync(pathResolve(repoPath));
        const peer = (fleet.snapshot()?.agents || []).find((a) => {
          if (a.status === 'empty' || a.slot === slot || !a.cwd) return false;
          try { return realpathSync(pathResolve(a.cwd)) === resolved; }
          catch { return pathResolve(a.cwd) === pathResolve(repoPath); }
        });
        if (peer) {
          const short = String(peer.cwd || '').replace(homedir(), '~');
          pushToast(`slot ${peer.slot} already in ${short} — prefer a worktree or expect file races`, 'warn');
        }
      } catch { /* path unreadable — skip warn */ }
    } catch (e) {
      pushToast(`launch failed: ${e?.message || String(e)}`, 'error');
    }
  };

  const sendBroadcast = (text, targetIds) => {
    // 0070: broadcast() now returns { sent, skipped } — paused/empty targets are
    // skipped (a SIGSTOPped agent can't receive). Surface the skip so the user
    // knows a slot didn't get the message.
    const { sent, skipped } = fleet.broadcast(targetIds, text, settings.broadcastStaggerMs ?? 0);
    setModal(null);
    const tail = skipped ? ` · skipped ${skipped}` : '';
    pushToast(`broadcast → ${sent} session${sent === 1 ? '' : 's'}${tail}`, 'ok');
  };

  // Launch one slot from a saved record. Two modes, keyed off the record:
  //   - full record (has sessionId, !fresh) → fleet.resume → `claude --resume`
  //     rehydrates the conversation; seed the saved in/out/cost totals so they
  //     CONTINUE (new turns accumulate on top; ctx is restored separately by
  //     primeStatusFromDisk). This is what a proper quit+save preserves.
  //   - location-only ("fresh") record → fleet.launch a brand-new session in
  //     the repo, no history, totals at 0. This is what every non-save exit
  //     (don't-save, terminal close, crash) leaves behind.
  // Returns 'resumed' | 'fresh' | 'fallback' (0454: a resume opened fresh
  // because the transcript was missing) | 'blocked' (0447: daily budget
  // reached — budgetBlocked already toasted). Throws on launch failure.
  const launchFromRecord = (slot, rec) => {
    if (budgetBlocked()) return 'blocked';
    // 0365: identity trail — every record→slot mapping is logged so a future
    // crossover (wrong repo/sid landing on a slot) leaves evidence. The 2026-08-09
    // incident was undiagnosable because MC_DEBUG was off and no path logged this.
    dlog('store', 'launchFromRecord', {
      slot, name: rec.name, cwd: rec.cwd,
      sid: rec.sessionId ? String(rec.sessionId).slice(0, 8) : null, fresh: !!rec.fresh,
    });
    const provider = providerOf(rec);
    const permissionMode = rec.permissionMode
      || (provider === 'claude' ? settings.defaultPermission || 'acceptEdits' : providerDefaultMode(provider, settings));
    if (rec.fresh || !rec.sessionId) {
      fleet.launch({
        slot, cwd: rec.cwd, branch: rec.branch, model: rec.model,
        name: rec.name, permissionMode, prompt: null, provider,
        autoTrust: provider === 'cursor' ? !!settings.cursorAutoTrust : false,
      });
      return 'fresh';
    }
    const agent = fleet.resume({
      slot, sessionId: rec.sessionId, cwd: rec.cwd, branch: rec.branch,
      // A /model switch made inside claude lands in resolvedModel; prefer it
      // so a resume relaunches on the model the user actually chose. The
      // friendly launch id stays the fallback for records without one.
      model: rec.resolvedModel || rec.model, name: rec.name, permissionMode, provider,
      autoTrust: provider === 'cursor' ? !!settings.cursorAutoTrust : false,
    });
    // 0454: the agent falls back to a fresh `--session-id` when the transcript
    // is missing (resuming flips to false in start()). That is a new, empty
    // conversation — say so, and don't carry the old totals onto it.
    if (agent && agent.resuming === false) {
      dlog('store', 'launchFromRecord: transcript missing, opened fresh', {
        slot, sid: String(rec.sessionId).slice(0, 8),
      });
      return 'fallback';
    }
    if (agent) {
      if (rec.tokensIn != null) agent.tokensIn = rec.tokensIn;
      if (rec.tokensCacheRead != null) agent.tokensCacheRead = rec.tokensCacheRead;
      if (rec.tokensOut != null) agent.tokensOut = rec.tokensOut;
      if (rec.costSession != null) agent.costSession = rec.costSession;
    }
    return 'resumed';
  };

  const resumeSession = (slot, rec) => {
    try {
      const how = launchFromRecord(slot, rec);
      if (how === 'blocked') return; // 0447: budget toast already shown
      setModal(null);
      setNewSlot(null);
      setFocusedSlot(slot);
      if (how === 'fallback') {
        // 0454: same wording as :resume-all for the same event.
        pushToast(`slot ${slot}: no saved transcript — opened fresh · ${rec.name}`, 'warn');
      } else {
        pushToast(`${how === 'fresh' ? 'opened fresh' : 'resumed'} slot ${slot} · ${rec.name}`, 'ok');
      }
    } catch (e) {
      pushToast(`resume failed: ${e?.message || String(e)}`, 'error');
    }
  };

  // Bulk-resume every saved session whose slot is currently empty.
  // Called by the `:resume-all` command bar verb and the boot hook
  // (when settings.autoResumeOnStart is true). Pass the agents snapshot
  // explicitly so the boot path can use a fresh fleet.snapshot() result
  // instead of a stale closure value.
  const resumeAllSessions = (currentAgents) => {
    // Only the sessions that were OPEN at the last close — not every slot that
    // ever held a session (those stay in bySlot for manual `:resume <slot>`).
    const recs = listOpenResumeRecords();
    let skipped = 0;
    const toResume = [];
    for (const r of recs) {
      const inUse = currentAgents.find(a => a.slot === r.slot && a.status !== 'empty');
      if (inUse) { skipped++; continue; }
      toResume.push(r);
    }
    // Stagger the cold starts: resuming N sessions opens N streaming API
    // connections, and firing them at once is a self-induced ECONNRESET /
    // overload risk. Space them by broadcastStaggerMs (shared knob).
    const gap = Math.max(0, settings.broadcastStaggerMs ?? 0);
    // Planned fresh vs. resumed split, computed up-front so the toast is accurate
    // even though the actual launches are staggered (and thus async).
    const plannedFresh = toResume.filter(r => r.fresh || !r.sessionId).length;
    // 0447: the budget gate runs inside EACH delayed launch (launchFromRecord),
    // so a budget crossed mid-stagger stops the rest. After the first refusal
    // the remaining launches are dropped quietly — one budget toast, not N.
    let refused = false;
    toResume.forEach((r, i) => {
      const doResume = () => {
        if (refused) return;
        try {
          const how = launchFromRecord(r.slot, r);
          if (how === 'blocked') refused = true;
          // 0454: planned as a resume but the transcript was missing — the
          // up-front "resuming N" toast can't know, so say it per slot.
          else if (how === 'fallback') {
            pushToast(`slot ${r.slot}: no saved transcript — opened fresh`, 'warn');
          }
        } catch (e) {
          pushToast(`slot ${r.slot} failed: ${e?.message || String(e)}`, 'warn');
        }
      };
      if (gap === 0 || i === 0) doResume();
      else setTimeout(doResume, gap * i);
    });
    // `blocked`: the first (synchronous) launch was refused by the budget gate,
    // so nothing will start — callers skip their "resuming N" toast (0447).
    return { scheduled: toResume.length, skipped, total: recs.length, counts: { fresh: plannedFresh }, blocked: refused };
  };

  const sendOne = (text, id) => {
    const a = fleet.agentById(id);
    if (a) a.send(text);
  };

  // Cycle a session's permission mode. Claude: plan → auto → acceptEdits.
  // Cursor: its own permissionModes list. Zoom forwards Shift+Tab to the
  // embedded CLI, so this is the main-view path (and any Zoom chrome that
  // still calls onCyclePerm).
  const cyclePerm = (agentLike) => {
    if (!agentLike || agentLike.status === 'empty') {
      pushToast(`no live session focused`, 'warn');
      return;
    }
    const a = fleet.agentById(agentLike.id);
    if (!a || typeof a.changePermissionMode !== 'function') return;
    const provider = providerOf(agentLike);
    const cycle = provider === 'claude'
      ? ['plan', 'auto', 'acceptEdits']
      : (getProvider(provider)?.permissionModes || ['default']);
    const cur = agentLike.permissionMode || a.permissionMode || cycle[0];
    const i = cycle.indexOf(cur);
    const next = cycle[(i + 1) % cycle.length] || cycle[0];
    a.changePermissionMode(next);
    pushToast(`permission: ${next}`, (next === 'bypassPermissions' || next === 'force') ? 'warn' : 'ok');
  };

  // ── Layout ──────────────────────────────────────────────
  // Empty slots are hidden — the grid only renders agents that exist.
  // Card width fills the terminal evenly across however many are live,
  // capped at settings.gridCols columns so wide terminals don't end up
  // with a single huge card. AND auto-reduces column count when the
  // terminal is too narrow to fit gridCols cards at MIN_CARD_W (34 cols,
  // tui/lib/gridLayout.js; was 20 before 0459 — comment fixed in 0467)
  // (audit: cards used to spill past the right edge and overlap when
  // a 5-col grid was forced into an 80-col terminal).
  const termCols = termSize.cols;
  const termRows = termSize.rows;
  const visibleAgents = agents.filter(a => a.status !== 'empty');

  // Grid geometry + pagination is a pure function (tui/lib/gridLayout.js) so
  // the row math is testable — ink-testing-library can't set terminal rows.
  // The active pane follows the focused card; overflow beyond windowsPerPane
  // (or beyond what fits the terminal height) pages instead of clipping.
  const focusedGridIdx = visibleAgents.findIndex(a => a.slot === focusedSlot);
  const layout = computeGridLayout({
    termCols,
    termRows,
    gridCols: settings.gridCols,
    count: visibleAgents.length,
    fleetLogLines: settings.fleetLogLines,
    // Both call sites must pass this or they disagree about perPage: the
    // pane-switch handler above would step [ / ] by a stride the grid never
    // renders.
    showFleetLog: settings.showFleetLog,
    windowsPerPane: settings.windowsPerPane,
    focusedIndex: focusedGridIdx,
  });
  const { effectiveCols, cardW, pageCount, pageIndex, pageStart, pageEnd, dynamicFleetLogLines } = layout;
  const pageAgents = visibleAgents.slice(pageStart, pageEnd);
  const visibleRows = chunkRows(pageAgents, effectiveCols);

  // One element instance shared by every render branch below.
  const feedbackStrip = <FeedbackStrip toasts={toasts} theme={theme} />;
  // 0502: the one-line header (grid and side). What it dropped is on the
  // dashboard (FleetInfo + Aggregate, below).
  const headerRow = (
    <Header agents={agents} nowStr={nowStr} theme={theme} width={termCols}
      orphanPorts={procScan?.orphans?.length || 0}
      usage={usage} fmtReset={fmtReset} weekCost={weekCost} weekKind={weekFig.kind}
      weekBudget={settings.weeklyBudgetUSD || 0} subscriptions={headerSubscriptions} />
  );


  // Status-bar wrapper — passes command-bar state through so the bar can
  // render the live buffer when the user is typing `/` or `:`.
  const renderStatusBar = (mode = 'normal', focusedOverride) => (
    <StatusBar
      mode={mode}
      focused={focusedOverride !== undefined ? focusedOverride : (focusedAgent?.status === 'empty' ? null : focusedAgent)}
      cmdMode={cmdMode}
      cmdBuffer={cmdBuffer}
      filterActive={filterActive}
      theme={theme}
      cols={termSize.cols}
      tab={sideTab}
      readHints={changesView.kind === 'git' ? GIT_READ_HINTS[changesView.open ? 'open' : 'list'] : undefined}
    />
  );

  // Modals grow with the terminal so long content (cloud-storage paths,
  // claude tool output, etc.) fits without truncation. We clamp per-modal:
  //  - min keeps narrow terminals readable
  //  - max prevents lines so wide they're hard to scan
  //
  // The host Box pads 2 chars on each side (paddingX={2}), so we subtract
  // 4 from termCols to find the usable width inside the wrapper.
  const usable = Math.max(20, termCols - 4);
  const modalWidth = (min, max) => Math.min(max, Math.max(min, usable));

  // The modals below replace the main view when they are open. The status
  // bar stays visible so the user keeps the breadcrumbs. Settings, New
  // Session, `:repos` and the shell are pop-ups in front of the main view
  // instead (0509/0511/0512; see `popup` below and tui/lib/Popup.jsx). An overlay without
  // a solid fill lets the main view's characters show through it.
  if (modal === 'help') {
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        <Box flexShrink={0} paddingX={2} paddingY={1}><Help onClose={() => setModal(null)} theme={theme} width={modalWidth(64, 110)} view={sideOn ? 'side' : helpView} /></Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('normal')}
      </Box>
    );
  }
  if (modal === 'quit') {
    const liveCount = agents.filter(a => a.status !== 'empty').length;
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        <Box flexShrink={0} paddingX={2} paddingY={1}>
          <QuitConfirm onCancel={() => setModal(null)} onQuit={(mode) => setQuitMode(mode)} theme={theme} agentCount={liveCount} />
        </Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('normal')}
      </Box>
    );
  }
  if (modal === 'bcast') {
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        <Box flexShrink={0} paddingX={2} paddingY={1}><Broadcast agents={agents} onSend={sendBroadcast} onClose={() => setModal(null)} theme={theme} width={modalWidth(84, 160)} confirm={settings.broadcastConfirm !== false} rows={termRows} /></Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('broadcast')}
      </Box>
    );
  }
  if (modal === 'bg') {
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        <Box flexShrink={0} paddingX={2} paddingY={1}>
          <BackgroundSessions
            background={snapshot.background}
            theme={theme}
            width={modalWidth(90, 200)}
            height={termRows}
            onClose={() => setModal(null)}
            onRemove={async (shortId) => {
              const r = await removeSession(shortId);
              if (r.ok) pushToast(`removed background session ${shortId}`, 'ok');
              else pushToast(`could not remove ${shortId} — ${r.error}`, 'err');
            }}
          />
        </Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('normal')}
      </Box>
    );
  }
  if (modal === 'dash') {
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        {/* 0502: what left the header lives here: version, session time,
            sign-in, ctx-over count, status, then tokens, session cost, the
            week bar, plan, the activity graph and background sessions. */}
        <FleetInfo agents={agents} threshold={threshold} sessionStr={sessionStr} theme={theme} auth={auth} version={VERSION} subscriptions={headerSubscriptions} />
        <Aggregate agents={agents} fleetTpm={fleetTpm} aggSpark={aggSpark} theme={theme} usage={usage} fmtReset={fmtReset} weekCost={weekCost} weekKind={weekFig.kind} weekBudget={settings.weeklyBudgetUSD || 0} background={snapshot.background} providers={headerSubscriptions} cursorUsageSync={!!settings.cursorUsageSync} />
        <Box flexShrink={0} paddingX={2} paddingY={1}>
          <Dashboard
            agents={agents}
            threshold={threshold}
            theme={theme}
            weekCost={weekCost}
            weekKind={weekFig.kind}
            dayCost={dayCost}
            budget={settings.dailyBudgetUSD || 0}
            initialSlot={focusedSlot}
            onClose={() => setModal(null)}
            onFocus={(slot) => setFocusedSlot(slot)}
            onZoom={(id) => {
              // 0499: in the side panel, "zoom" is stepping into the session.
              const target = sideOn ? agents.find(x => x.id === id) : null;
              if (target) {
                setFocusedSlot(target.slot); setSideTab('session'); setSideMode('session'); setModal(null);
                return;
              }
              setZoomedId(id); setModal('zoom');
            }}
            width={modalWidth(90, 200)}
          />
        </Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('normal')}
      </Box>
    );
  }
  // 0509/0511: Settings, New Session (with its Ctrl+B folder browser) and
  // `:repos` are pop-ups in front of the main view (grid or side layout),
  // centered on the terminal. The pop-up is the last child of withPopup's
  // Box below, so Ink draws it last. See tui/lib/Popup.jsx for the two rules
  // a pop-up needs: a solid fill, and nothing behind it that takes keys.
  // App's key handler returns while `modal` is set.
  const popupW = (max) => Math.max(20, Math.min(max, termCols - 8));
  const popupBody = modal === 'settings' ? (
      <Settings
        settings={settings}
        setSettings={setSettingsState}
        onClose={() => { setSettingsTab(null); setModal(null); }}
        theme={theme}
        width={popupW(92)}
        rows={termRows}
        providers={providerList}
        initialTab={settingsTab}
        onConnect={(id) => { pendingConnectRef.current = id; setLoginProviderId(id); setModal('login'); }}
        onDisconnected={onSubscriptionDisconnected}
        onProbed={onSubscriptionProbed}
      />
  ) : modal === 'new' && newSlot ? (
      <NewSession
        slot={newSlot}
        repos={repos}
        defaultModel={settings.defaultModel}
        onLaunch={(payload) => { lastProviderRef.current = payload.provider; launchSession(payload); }}
        onClose={() => { setModal(null); setNewSlot(null); }}
        theme={theme}
        width={popupW(120)}
        // The most rows it may take: one row stays clear above and below.
        height={Math.max(1, termRows - 2)}
        providers={usableProviders}
        initialProvider={lastProviderRef.current || settings.defaultProvider}
        modelsFor={modelsForProvider}
        defaultModelFor={newSessionDefaultModel}
        modelLabel={providerModelLabel}
      />
  ) : modal === 'shell' ? (
      // 0512: the shell (`!`) is a pop-up too: about 80% of the window each
      // way, so the main view shows around it. ShellOverlay sizes its PTY
      // from these and paints its own cursor, so the box's place on screen
      // does not matter to it.
      <ShellOverlay
        onClose={() => setModal(null)}
        theme={theme}
        width={Math.max(24, Math.min(termCols - 8, Math.max(80, Math.round(termCols * 0.8))))}
        height={Math.max(8, Math.min(termRows - 4, Math.max(20, Math.round(termRows * 0.8))))}
      />
  ) : modal === 'repoPicker' ? (
      <RepoPicker
        current={settings.repoParents}
        onPick={(absPath) => {
          setSettingsState(s => ({ ...s, repoParents: [absPath] }));
          setModal(null);
          pushToast(`repo location → ${absPath}`, 'ok');
        }}
        onClose={() => setModal(null)}
        theme={theme}
        width={popupW(120)}
        rows={termRows}
      />
  ) : null;
  const popup = popupBody ? <Popup cols={termCols} rows={termRows}>{popupBody}</Popup> : null;
  // One wrapper around both layouts, the pop-up always its second child: a
  // resize across the side layout's minimum swaps grid and side, and the
  // pop-up must keep its place in the tree, or it remounts and loses its
  // state: Settings its tab, New Session what was typed (seen in a
  // 150→112-column resize, 2026-12-09).
  const withPopup = (view) => (
    <Box width={termCols} height={termRows} overflow="hidden">
      {view}
      {popup}
    </Box>
  );
  const loginProvider = loginProviderId && providerList.find(p => p.id === loginProviderId);
  if (modal === 'login' && loginProvider) {
    // Back to SUBSCRIPTIONS either way; Settings remounts there and re-probes.
    const backToSettings = () => { setLoginProviderId(null); setSettingsTab('subscriptions'); setModal('settings'); };
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        <Box flexShrink={0} paddingX={2} paddingY={1}>
          <SubscriptionLogin
            provider={loginProvider}
            spawn={loginSpawn}
            onExit={({ exitCode }) => {
              if (exitCode) pushToast(`${loginProvider.label} login exited with code ${exitCode}`, 'warn');
              backToSettings();
            }}
            onCancel={backToSettings}
            theme={theme}
            width={modalWidth(60, 160)}
            height={overlayHeight(termRows, toasts.length)}
          />
        </Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('normal')}
      </Box>
    );
  }
  if (modal === 'zoom' && zoomedAgent) {
    // Zoom needs to know its actual rendered height. The full termRows
    // is NOT what it has — the wrapper consumes paddingY=2 + FeedbackStrip
    // (1 row) + StatusBar (1 row) = 4 rows. Without this, Zoom sizes its
    // PTY body to (termRows - chrome) using the full terminal height,
    // and claude's bottom 2 rows of UI (status bar, update banner) bleed
    // past mc's footer.
    // FeedbackStrip renders a header row + ≥1 content row (idle "ready…"), and
    // grows one row per active toast; StatusBar is 1 row; the wrapper adds
    // paddingY=2. Subtract the strip's ACTUAL height so a burst of feedback
    // messages can't push the zoom modal past the screen and clip claude's
    // bottom rows — where claude's own Shift+Tab MODE SELECTOR renders. (Bug:
    // the selector "disappeared from view" whenever feedback was showing.)
    // 0408: was floored at 10 rows, which on a short terminal pushed the frame
    // past the last screen row. overlayHeight clamps to what actually fits.
    const zoomHeight = overlayHeight(termRows, toasts.length);
    // 0404: zoomHeight shrinks when toasts arrive, but the PTY does NOT follow
    // it — a resize duplicates claude's frame in the emulator. PtyPane renders
    // the bottom slice of the (taller) emulator instead. The width comes from
    // the same helper as the fleet viewport so the two cannot drift.
    return (
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        <Box flexShrink={0} paddingX={2} paddingY={1}>
          <Zoom
            agent={zoomedAgent}
            derived={zoomedSnap}
            threshold={threshold}
            onClose={() => { setModal(null); setZoomedId(null); }}
            onCyclePerm={() => cyclePerm(zoomedAgent)}
            theme={theme}
            width={zoomModalWidth(termCols)}
            height={zoomHeight}
            usage={usage}
            fmtReset={fmtReset}
            weekCost={weekCost}
            weekKind={weekFig.kind}
            hideUpdateBanner={settings.hideClaudeUpdateBanner !== false}
          />
        </Box>
        <Box flexGrow={1} />
        {feedbackStrip}
        {renderStatusBar('focused', zoomedAgent)}
      </Box>
    );
  }

  // 0499: side-panel layout — the card column on the left, the selected
  // session (or its details) on the right. Same header, aggregate, feedback
  // strip and status bar as the grid; the body is sized by tui/lib/sideLayout.js
  // so the frame can never grow past the terminal (0388/0408).
  if (sideOn) {
    const bodyH = sideBodyH(termRows, toasts.length);
    // 0503: the power column, when the setting is on and the terminal is wide.
    const powerOn = sidePowerOn(settings.powerColumn, termCols);
    const paneW = sidePaneW(termCols, powerOn);
    const ptyDims = sidePtyDims(termCols, termRows, powerOn);
    const liveSelected = sideSelected ? (fleet.agentById?.(sideSelected.id) || null) : null;
    return withPopup(
      <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
        {headerRow}
        <Box height={bodyH} flexShrink={0} overflow="hidden">
          <SideList
            agents={visibleAgents}
            selectedSlot={focusedSlot}
            theme={theme}
            bodyH={bodyH}
            threshold={threshold}
            warnPct={settings.warnPct}
            dim={sideMode !== 'list'}
            filterMatches={filterMatches}
            portsBySlot={procScan?.ports || {}}
          />
          <Box width={1} flexShrink={0} />
          <SidePane
            agent={sideSelected}
            liveAgent={liveSelected}
            // 0509: never typing behind the Settings pop-up. Settings cannot
            // open from session mode today; this keeps a later path from
            // sending its keys into claude.
            mode={popup && sideMode === 'session' ? 'list' : sideMode}
            tab={sideTab}
            width={paneW}
            height={bodyH}
            ptyCols={ptyDims.cols}
            ptyRows={ptyDims.rows}
            theme={theme}
            hideUpdateBanner={settings.hideClaudeUpdateBanner !== false}
            onExitSession={() => setSideMode('list')}
            git={gitShown}
            gitPatch={patchShown}
            changesView={changesView}
            onChangesMeasure={(r) => { changesMeasureRef.current = r; }}
            proc={procScan && sideSelected ? {
              processes: procScan.bySlot[sideSelected.slot] || [],
              running: Object.hasOwn(procScan.bySlot, sideSelected.slot),
            } : null}
            orphans={procScan?.orphans || []}
            cost={sideCost}
          />
          {powerOn && (
            <>
              <Box width={1} flexShrink={0} />
              <PowerColumn
                width={SIDE_POWER_W}
                height={bodyH}
                theme={theme}
                // 0508/0518: Wattchdog's snapshot while fresh, else the
                // feed's own reading; PowerColumn picks, every second.
                wattchdog={wattchdog}
                feed={powerFeedRef.current}
                agents={agents}
                selectedId={sideSelected?.id || null}
                scan={procScan}
                hist={powerHist}
                termApp={termAppRef.current}
              />
            </>
          )}
        </Box>
        {feedbackStrip}
        {orphanConfirm ? (
          // 0500: the full question before a destructive action, in place of
          // the status bar (one row, like it).
          <Box paddingX={1} height={1} overflow="hidden">
            <Text wrap="truncate">
              {orphanConfirmParts(orphanConfirm).map((p, i) => (
                p.tone === 'badge'
                  ? <Text key={i} backgroundColor={theme.yellow} color={theme.bg}>{p.text}</Text>
                  : <Text key={i} color={theme[p.tone] || theme.fg}>{p.text}</Text>
              ))}
            </Text>
          </Box>
        ) : renderStatusBar(sideMode === 'session' || sideMode === 'read' ? sideMode : 'list', sideSelected)}
      </Box>
    );
  }

  return withPopup(
    <Box flexDirection="column" width={termCols} height={termRows} overflow="hidden">
      {headerRow}

      {/* Grid of cards — empty slots are hidden; live cards autosize to
          fill the row. Filter pass dims non-matching slots. */}
      {visibleAgents.length === 0 ? (
        <Box flexDirection="column" paddingX={2} paddingY={2}>
          <Text color={theme.dim}>no sessions running</Text>
          <Box>
            <Text color={theme.faint}>press </Text>
            <Text color={theme.accent}>n</Text>
            <Text color={theme.faint}> (or </Text>
            <Text color={theme.accent}>ctrl+n</Text>
            <Text color={theme.faint}>) to launch one · </Text>
            <Text color={theme.accent}>?</Text>
            <Text color={theme.faint}> for help · </Text>
            <Text color={theme.accent}>q</Text>
            <Text color={theme.faint}> to quit</Text>
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column">
          {visibleRows.map((rowAgents, ri) => (
            <Box key={ri + pageStart}>
              {rowAgents.map(a => {
                const matched = filterMatches(a);
                return (
                  <Box key={a.id} width={cardW}>
                    <Card
                      agent={a}
                      cardWidth={cardW}
                      focused={a.slot === focusedSlot}
                      threshold={threshold}
                      warnPct={settings.warnPct}
                      borderStyle={settings.borderStyle}
                      showTools={settings.cardShowTools}
                      theme={matched ? theme : { ...theme, fg: theme.dim, accent: theme.faint, cyan: theme.faint, white: theme.dim }}
                    />
                  </Box>
                );
              })}
            </Box>
          ))}
          {pageCount > 1 && (
            // Pager strip — only when the grid spans more than one pane. The
            // active pane follows focus; [ / ] jump focus to the adjacent
            // pane (see the hotkey handler).
            <Box paddingX={1}>
              <Text color={theme.faint}>pane </Text>
              <Text color={theme.accent}>{pageIndex + 1}</Text>
              <Text color={theme.faint}>/{pageCount} · </Text>
              <Text color={theme.accent}>[</Text>
              <Text color={theme.faint} > </Text>
              <Text color={theme.accent}>]</Text>
              <Text color={theme.faint}> to switch panes</Text>
            </Box>
          )}
        </Box>
      )}

      {/* Fleet log — exactly the Settings line count (clamped by gridLayout
          only when the terminal is too short). 0388: the log no longer grows
          to fill leftover space; the spacer below absorbs it so the status
          bar stays pinned to the bottom edge. */}
      {/* Drop the log entirely — header included — when the layout has no rows
          left for it. A "▸ FLEET LOG · 0 events" header above nothing is one
          wasted row, and on a terminal short enough to reach zero that row is
          the difference between fitting the screen and tearing it. */}
      {settings.showFleetLog && dynamicFleetLogLines > 0 && (
        <FleetLog log={fleetLog} focusedId={focusedAgent?.id} theme={theme} maxLines={dynamicFleetLogLines} requestedLines={settings.fleetLogLines} mode={settings.fleetLogMode} width={termSize.cols} />
      )}
      <Box flexGrow={1} />

      {/* Toasts above the status bar */}
      {feedbackStrip}

      {/* Status bar */}
      {renderStatusBar('normal')}
    </Box>
  );
}
