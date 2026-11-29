// server/deriveStatus.mjs — the one status function (0285/0286, W1).
//
// deriveStatus(signals, now) turns one slot's signal bundle into the status
// fields the card reads: status, stuckMin, bgCount/bgStatus, activeSubagents.
// It used to live inline in PtyAgent.toJSON(); it moved here verbatim so a
// second provider (Cursor, 0420) derives status with the same tested rules
// instead of a copy that drifts.
//
// Pure: no I/O, no timers, no Date.now(). The caller reads the clock once and
// passes it as `now`. Terminal-buffer detectors arrive as thunks
// (scanApproval / scanWorking / liveSubAgents) rather than values for two
// reasons: they stay lazy — the scrapes run per painted frame per agent (0364)
// and most branches never need them — and each provider supplies its own
// detectors (claude's "esc to interrupt" is not cursor-agent's spinner). A
// thunk that throws reads as false / [] (fails closed), matching the old
// try/catch wrappers in PtyAgent.
//
// signals (see PtyAgent#collectSignals):
//   hookStatus        'working'|'waiting'|'idle'|null — null = un-hooked
//   hookStatusTs      ms of the last status-mapping hook event
//   connectorStatus   the stored transcript-derived status (_statusValue || 'idle')
//   lastConnectorTs   ms of the last transcript event (JSONL-only clock)
//   lastPtyTs         ms of the last PTY byte (PTY-only clock)
//   lastEventTs       ms of the last real event (transcript, send, spawn,
//                     resume, auto-restart, markUserSubmitted) — the stuck
//                     clock. 0450: on claude slots PTY bytes no longer bump
//                     it; screen repaints are not events. (Cursor slots still
//                     count PTY bytes: no hooks, no tool_result line.)
//   lastSubHookTs     ms of the last SUB-tagged hook event (0398)
//   awaitingPrompt    connector's blocking-prompt object or null
//   awaitingPromptTs  ms it was set (collected; not read by the rules yet)
//   pendingSubagents  Map<id,{label,type,startTs}> of outstanding Task/Workflow
//   hasPty            a live process is attached
//   paused, errored   connectorStatus === 'paused' / 'error'
//   scanApproval()    → bool: a permission prompt is on screen
//   scanWorking()     → bool: an active-turn indicator is on screen
//   liveSubAgents({withinMs, now}) → [{id, lastGrowTs}] sub-agent files still growing
//   scanTrust()       → bool: the CLI's folder-trust dialog is on screen (0468)
//
// Returns { status, approvalWaiting, stuckMin, bgCount, bgStatus,
// activeSubagents, reason }. `reason` names the branch that decided status
// (W5 explainability); nothing reads it for behavior.

import { BG_SUB_ACTIVE_MS } from './bgSessions.mjs';
import { liveOpenAgents } from './bgShellJobs.mjs';

// How recently claude must have written PTY bytes for the idle→working overlay
// to trust a lingering "esc to interrupt" hint. A live spinner repaints well
// inside this window; a session that finished (or stalled) stops writing, so
// its frozen last frame won't keep the card 'working'. Generous enough to ride
// out a slow spinner refresh between tool calls.
export const WORKING_FRESH_MS = 2500;

// 0403: an outstanding Task/Workflow older than this is treated as abandoned and
// stops counting toward bgCount. Mirrors SUBAGENT_STALE_MS in jsonlConnector,
// which sweeps the same Map — kept as its own constant so ptyAgent does not
// import a private value across the connector boundary.
export const BG_ABANDON_MS = 30 * 60 * 1000;

export const STUCK_MIN_THRESHOLD = 5;

// 0489: after claude's turn-end record, its status file may still say busy
// for a moment before it is rewritten to idle. Within this window a busy file
// is not yet read as "background agents live".
export const FILE_SETTLE_MS = 3000;

// 0491: a tool call claude limits (input.timeout) ends at that limit. One
// still open this long past it is flagged.
export const OVER_LIMIT_GRACE_MS = 30_000;

// runningToolOf — 0491. The main thread's oldest open tool call that is not
// a foreground agent (those show in the agents list), as facts: its name, how
// long it has run, and its own limit when the input set one.
function runningToolOf(openTools, pendingSubagents, now) {
  if (!(openTools instanceof Map) || openTools.size === 0) return null;
  let oldest = null;
  for (const [id, t] of openTools) {
    if (pendingSubagents?.has?.(id)) continue;
    if (!t || !Number.isFinite(t.startTs)) continue;
    if (!oldest || t.startTs < oldest.startTs) oldest = t;
  }
  if (!oldest) return null;
  const elapsedMs = Math.max(0, now - oldest.startTs);
  const limitMs = Number.isFinite(oldest.limitMs) ? oldest.limitMs : null;
  return {
    name: oldest.name,
    elapsedMs,
    limitMs,
    overLimit: limitMs != null && elapsedMs > limitMs + OVER_LIMIT_GRACE_MS,
  };
}

function tryBool(fn) {
  try { return !!fn?.(); } catch { return false; }
}

export function deriveStatus(signals, now) {
  // Clocks are NOT defaulted: an absent clock must compare exactly as the raw
  // agent field did (undefined > x is false, now - undefined is NaN → not
  // fresh / not stuck), which a 0 default would silently change.
  const {
    hookStatus = null,
    hookStatusTs,
    connectorStatus = 'idle',
    lastConnectorTs,
    lastPtyTs,
    lastEventTs,
    lastSubHookTs,
    awaitingPrompt = null,
    pendingSubagents = new Map(),
    hasPty = false,
    paused = false,
    errored = false,
    scanApproval,
    scanWorking,
    liveSubAgents,
    scanTrust,
    bgAgents = null,
    agentLastGrowth = null,
    // 0489: claude's own status file ({status, waitingFor, statusTs}) and the
    // main turn's state from the transcript. 0490: a pending tool permission
    // request from the PermissionRequest hook. 0491: open tool calls.
    claudeState = null,
    mainTurnOpen = false,
    turnEndTs = 0,
    permissionPending = null,
    openTools = null,
  } = signals || {};

  // 0180: the JSONL has no permission-prompt event, so when the connector
  // still reads 'working', overlay 'waiting' if the rendered terminal shows
  // claude blocked on a tool-permission prompt. Derived on read, so it clears
  // by itself the moment the prompt leaves the buffer (no state to unwind).
  // 0198: bridge the turn-boundary idle window. claude emits end_turn /
  // turn_duration mid-work and keeps streaming, so jsonlConnector reads
  // 'idle' for 3-14s while the session is still active (worse on cloud-synced
  // session files behind the 1500ms stat-poll).
  //
  // TWO signals, both required, because each alone is wrong:
  //   • scanWorking() — the "esc to interrupt" hint is in the rendered
  //     buffer. Alone this FALSE-POSITIVES: an idle session emits no bytes,
  //     so its last working frame's hint lingers and pins the card to
  //     'working' forever (the cloud-eff / linkedin / crm-helper bug).
  //   • fresh PTY output — claude wrote bytes within WORKING_FRESH_MS. Alone
  //     this would flicker 'working' for that window after every clean finish
  //     (the completion redraw is itself PTY output).
  // Together: live spinner (hint + bytes flowing) → working; frozen frame
  // (hint but silent) → idle; clean finish (bytes but hint cleared) → idle.
  // Derived on read; STUCK is unaffected (keys off _statusValue, stays idle).
  //
  // 0248/0250/0253: status source-of-truth. When the session is HOOKED
  // (statusHookTailer has seen ≥1 event → hookStatus != null), Claude's own
  // lifecycle events ARE the truth and the xterm regex scrapers are gated OUT
  // — except detectApprovalPrompt, kept as the instant-INPUT fast-path while a
  // tool is outstanding (permission_prompt is a delayed ~10-20s hook). When
  // UN-hooked (legacy FLEET_USE_PTY=0 Agent, or a PTY session before its first
  // hook event), fall back to the pre-hook connector + scanWorking/scanApproval
  // overlay, unchanged — that path still needs the scrapers.
  const ptyFresh = (now - lastPtyTs) < WORKING_FRESH_MS;
  let status;
  let reason;
  let approvalWaiting = false;
  // 0489: true when the status came from claude's own file. Then no screen
  // check and no text rule takes part, and STUCK is replaced by runningTool.
  const fromClaudeFile = !!(claudeState && hasPty);
  // busy with the main turn over means a background agent, workflow,
  // teammate or cloud agent is live (claude's own rule). Set below.
  let claudeBusyBehind = false;
  if (fromClaudeFile) {
    const cs = claudeState.status;
    const turnRunning = cs === 'busy' || cs === 'waiting';
    // The file changed to busy after the last turn ended: a new turn started
    // before mc read its first record.
    const busySinceTurnEnd = (claudeState.statusTs ?? 0) > (turnEndTs || 0);
    if (cs === 'waiting') {
      status = 'waiting';
      reason = `claude-waiting:${claudeState.waitingFor || 'unknown'}`;
    } else if (turnRunning && permissionPending) {
      // 0490: claude is about to ask for a tool permission. The status file
      // stays busy for these dialogs; the hook is the exact source.
      status = 'waiting';
      approvalWaiting = true;
      reason = 'hook-permission-request';
    } else if (turnRunning && hookStatus === 'waiting') {
      // claude's own permission_prompt notice (arrives later than the hook).
      status = 'waiting';
      approvalWaiting = true;
      reason = 'hook-permission-prompt';
    } else if (turnRunning && mainTurnOpen && awaitingPrompt?.tool) {
      // An open AskUserQuestion / ExitPlanMode call in the transcript.
      status = 'waiting';
      reason = 'tool-prompt';
    } else if (cs === 'busy' && (mainTurnOpen || busySinceTurnEnd)) {
      // The turn runs until claude's turn-end record, which comes after every
      // Stop hook. mc's own Stop hook runs first, so hookStatus 'idle' here
      // means the other Stop hooks are still running.
      status = 'working';
      reason = hookStatus === 'idle' ? 'claude-busy-stop-hooks' : 'claude-busy';
    } else {
      status = 'idle';
      reason = cs === 'busy' ? 'claude-busy-turn-over' : `claude-${cs}`;
      claudeBusyBehind = cs === 'busy' && now - (turnEndTs || 0) >= FILE_SETTLE_MS;
    }
  } else if (hookStatus != null) {
    if (hookStatus === 'waiting') {
      status = 'waiting';                       // permission_prompt confirmed
      reason = 'hook-waiting';
    } else if (hookStatus === 'working' && awaitingPrompt?.tool) {
      // 0384: a human-blocking TOOL prompt (AskUserQuestion / ExitPlanMode)
      // outranks sticky-working. The ask fires PreToolUse on launch and then
      // NO hook fires for the entire human-wait — no Stop (the turn isn't
      // over), no notification (it's not a permission prompt) — so the hook
      // channel reads 'working' indefinitely (13h in the 2026-08-27
      // auto-job-applier incident). The connector sets awaitingPrompt from
      // the tool_use and clears it on the answering tool_result, and the
      // turn CANNOT run other tools while the ask is pending, so a set
      // tool-sourced prompt means claude is blocked on the user no matter
      // how fresh the last PreToolUse is. Gated on `.tool` — text-heuristic
      // prompts (detectPrompt end_turn questions) stay out of this override
      // because they're guesses, not protocol.
      status = 'waiting';
      reason = 'hook-tool-prompt';
    } else if (hookStatus === 'working') {
      // A tool is outstanding (PreToolUse, no Stop yet). Sticky 'working' until
      // Stop — covers the intra-turn end_turn flash (0198) with NO scanWorking.
      // Run ONLY the gated approval scraper as the instant-INPUT fast-path.
      //
      // 0256: gate the scrape on the PTY having SETTLED (!ptyFresh). A real
      // permission box BLOCKS the session — PreToolUse fires, then output goes
      // quiet while the box sits, so within WORKING_FRESH_MS the buffer stops
      // changing. But a session that is genuinely WORKING streams bytes the whole
      // time AND may render approval-SHAPED content it doesn't own — its own
      // approvalPrompt.test.mjs / this detector's source, a web page with
      // "Do you want to… / 1. Yes / No,…". Without the freshness gate that
      // content false-flipped actively-working cards to INPUT? (repro: this MC
      // session + auto-job-applier + crm-helper, all editing/browsing approval-
      // shaped text). A genuine prompt still qualifies ~WORKING_FRESH_MS after
      // the box paints — far ahead of the ~10-20s permission_prompt hook.
      approvalWaiting = !ptyFresh && tryBool(scanApproval);
      status = approvalWaiting ? 'waiting' : 'working';
      reason = approvalWaiting ? 'hook-working-approval-scrape' : 'hook-working';
    } else {
      // hookStatus === 'idle' (Stop/idle_prompt). Idle wins when the Stop is
      // fresher than the last JSONL event (lastConnectorTs — JSONL-only, so PTY
      // repaint chatter can't keep the connector looking fresher; real-app
      // verify, 2026-07-01). If the connector is freshly 'working' (a text-only
      // turn with no PreToolUse), the connector wins so streaming reads working.
      const hookFresher = hookStatusTs > lastConnectorTs;
      status = hookFresher ? 'idle' : connectorStatus;
      reason = hookFresher ? 'hook-idle' : 'hook-idle-connector-fresher';
    }
  } else {
    // UN-hooked fallback — the 0180/0198/0200 overlay, unchanged. scanWorking
    // bridges the turn-boundary idle window (needs BOTH the "esc to interrupt"
    // hint AND fresh PTY output, else an idle frozen frame pins 'working'
    // forever); scanApproval overlays 'waiting' on a rendered prompt.
    const workingOverlay = connectorStatus === 'idle' && ptyFresh && tryBool(scanWorking);
    const baseStatus = workingOverlay ? 'working' : connectorStatus;
    approvalWaiting = baseStatus === 'working' && tryBool(scanApproval);
    status = approvalWaiting ? 'waiting' : baseStatus;
    reason = approvalWaiting ? 'connector-approval-scrape'
      : workingOverlay ? 'connector-working-scrape' : 'connector';
  }
  // 0398: BACKGROUND agents keep an idle card on 'working'. A background
  // Agent launch returns its tool_result instantly and the main thread then
  // Stops — so the sub-tagged hook events (0395: invisible to hookStatus)
  // are the only remaining evidence of work. While that clock is fresh, an
  // 'idle' verdict is a lie in the "safe to ignore" direction (focus-duck
  // read IDLE with three builders running). Never overrides 'waiting' — a
  // permission prompt while background agents run still needs the user.
  // 0403 SUPERSEDES the 0398 override. Merging background work into `status`
  // made the card lie in both directions, and the 15s clock was too tight for
  // either: measured on gtm-gov-miner 2026-09-16, sub-agent tool events arrive
  // 166s apart, so the card flickered WORKING/IDLE every gap. Worse, the main
  // thread had ended its turn at 4:18 (end_turn, no transcript record since)
  // while orphaned sub-agents kept firing — so the card read a flat WORKING on
  // a conversation that was done. Report background work SEPARATELY instead:
  // `status` stays the main thread's own truth, and bgCount/bgStatus let the
  // card show "IDLE · 2bg WORKING". Count outstanding Task/Workflow calls
  // rather than the clock — a sub-agent that thinks for three minutes between
  // tools is still working, and an entry that never returned its tool_result
  // is dropped by the same staleness cutoff the connector sweeps with.
  // 0411 CONNECTOR → SUMMARY. The pairing map below tracks a FOREGROUND
  // fan-out correctly, but is always empty for BACKGROUND agents: their
  // tool_result is the launch receipt (claude prints "Backgrounded agent"),
  // not the finish, so each entry is added and deleted in the same turn.
  // The countable source is the one the usage tailer already reads — every
  // sub-agent writes its own agent-<id>.jsonl, and a file still being written
  // is an agent still working.
  let liveSubFiles = [];
  try {
    liveSubFiles = liveSubAgents?.({ withinMs: BG_SUB_ACTIVE_MS, now }) || [];
  } catch { liveSubFiles = []; }
  let bgCount = 0;
  const bgCutoff = now - BG_ABANDON_MS;
  for (const s of pendingSubagents.values()) {
    if ((s?.startTs ?? 0) >= bgCutoff) bgCount++;
  }
  // 0486: background agents opened by their launch receipt stay counted until
  // their finish notice, however long they go quiet. The cap is quiet time:
  // an open agent whose file has not grown for BG_ABANDON_MS is not counted
  // (a stop from claude's task list leaves no finish notice).
  const openAgents = liveOpenAgents(bgAgents, agentLastGrowth, now, BG_ABANDON_MS);
  bgCount += openAgents.length;
  // Agents mc never saw launch (it started after them) still show by their
  // files. Each live file is also one of the agents above, so the larger
  // number wins rather than the sum.
  if (liveSubFiles.length > bgCount) bgCount = liveSubFiles.length;
  // Fall back to the hook clock when the transcript never showed the Task
  // (a background fork's sub events land in the status file with no matching
  // parent-transcript record — the gtm-gov-miner shape above).
  // 0408/D1: the 15s SUB_ACTIVE_MS window dropped the bg chip 12-43% of
  // fan-out time (sub-agent tool events arrive up to 166s apart, measured
  // gtm-gov-miner 2026-09-16). Use bgSessions' 60s window for the chip;
  // SUB_ACTIVE_MS still serves its other, tighter callers.
  // Real count first: one per live agent file.
  // Last resort — a background fork whose sub events reach the status file
  // with no transcript record and no per-agent file. Work IS happening but is
  // not countable, so report it as uncounted instead of inventing a number.
  // The card renders an uncounted-but-live chip as '?bg', never as '1bg'.
  if (bgCount === 0 && now - (lastSubHookTs || 0) < BG_SUB_ACTIVE_MS) bgCount = null;
  // 0489: claude itself says background work is live (busy after its turn
  // ended). When mc counted none, report it as live but uncounted.
  if (bgCount === 0 && claudeBusyBehind) bgCount = null;
  const bgStatus = (bgCount === null || bgCount > 0) ? 'working' : null;

  // A slot whose claude is GONE must never report idle. #onExit sets
  // this.status = 'error' when auto-restart is exhausted, but that value was
  // then thrown away: toJSON derives `status` fresh from the hook and
  // transcript clocks, and none of those branches look at the stored error.
  // The last signals a dead session left behind are a Stop hook and a quiet
  // transcript, which read exactly like a healthy idle session.
  //
  // Seen on crm-helper 2026-09-19: the fleet log said "auto-restart
  // exhausted (3 attempts) — leaving slot errored", no claude process for
  // that slot existed, and the card still showed IDLE while the header
  // counted err 0. An errored slot that looks idle is worse than a visibly
  // broken one — the user has no reason to press K and recover it.
  if (!hasPty && errored) { status = 'error'; reason = 'error-no-pty'; }
  // 0450: a SIGSTOPped slot is paused, whatever the hook channel last said.
  // The hooked branches above never read the stored 'paused', so a paused
  // card kept showing WORKING. A frozen PTY also reads as settled, which let
  // the approval scrape flip it to INPUT? — clear that too.
  else if (paused) { status = 'paused'; reason = 'paused'; approvalWaiting = false; }
  // 0468: a live process parked on its folder-trust dialog is waiting on the
  // user. No hook fires and no transcript exists yet, so nothing above sees it.
  else if (hasPty && tryBool(scanTrust)) { status = 'waiting'; reason = 'trust-dialog'; }
  // STUCK is a wedge signal: claude alive but no real event for ≥5 min.
  // 0450: the clock is real events only — the transcript (lastEventTs) and,
  // when hooked, the last status-bearing hook (hookStatusTs). PTY bytes are
  // not read here: claude repaints its spinner while wedged, and those
  // repaints used to keep resetting the clock. Never on a card parked on the
  // user (waiting, any branch — 0295 inv.5), paused, or done (idle). Hooked:
  // only a stuck outstanding tool (hookStatus==='working') can wedge.
  // Un-hooked: key off the connector _statusValue so an overlay-bridged
  // 'working' (real status idle) never accrues stuck.
  // Active sub-agents run on sidechains the tailer never reads, so the
  // main-thread lastEventTs goes stale while they work — that must NOT read as
  // wedged. Suppress STUCK whenever fan-out is outstanding.
  const subagentsActive = pendingSubagents.size > 0;
  let stuckMin = 0;
  // 0491: with claude's own status file, a long tool call shows its facts
  // (runningTool) instead of a STUCK guess. The rule below stays for the
  // fallback path only.
  const stuckEligible = !fromClaudeFile && !subagentsActive && status !== 'waiting' && status !== 'paused'
    && (hookStatus != null ? hookStatus === 'working' : connectorStatus === 'working');
  if (stuckEligible) {
    // An absent clock stays absent (NaN → not stuck); a 0 hookStatusTs is
    // "never", not the epoch.
    const lastReal = hookStatus != null && hookStatusTs > 0 && !(hookStatusTs <= lastEventTs)
      ? hookStatusTs : lastEventTs;
    const m = Math.floor((now - lastReal) / 60000);
    if (m >= STUCK_MIN_THRESHOLD) stuckMin = m;
  }
  // Snapshot in-flight fan-out for the card / Zoom. Elapsed derived at read.
  // 0486: foreground calls, then open background agents, both named; then
  // live files no named agent accounts for, so the list length matches bgCount.
  const named = [...pendingSubagents.values()]
    .filter((s) => (s?.startTs ?? 0) >= bgCutoff)
    .sort((a, b) => a.startTs - b.startTs)
    .map((s) => ({ label: s.label, type: s.type, elapsedMs: now - s.startTs }))
    .concat(openAgents.map((a) => ({ label: a.label, type: a.type, elapsedMs: now - a.startTs })));
  const openIds = new Set(openAgents.map((a) => a.id));
  // 0411: name the background fan-out from its files so the zoom list and
  // the card chip agree instead of the list sitting empty beside a count.
  const extra = liveSubFiles
    .filter((a) => !openIds.has(a.id))
    .slice(0, Math.max(0, liveSubFiles.length - named.length))
    .map((a) => ({ label: `agent ${String(a.id).slice(0, 8)}`, type: 'agent', elapsedMs: now - a.lastGrowTs }));
  const activeSubagents = named.concat(extra);

  // 0491: facts about the open tool call, only while the main turn runs.
  const runningTool = fromClaudeFile && status === 'working'
    ? runningToolOf(openTools, pendingSubagents, now) : null;

  return {
    status, approvalWaiting, stuckMin, bgCount, bgStatus, activeSubagents, reason, runningTool,
    exact: fromClaudeFile,
  };
}
