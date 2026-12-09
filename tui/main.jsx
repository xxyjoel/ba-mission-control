// tui/main.jsx — boot. Construct the Fleet, render the Ink app, wire shutdown.
//
// Run by bin/mc.mjs (which sets up the tsx JSX loader before importing this).
// The Fleet stays alive in-process — there's no HTTP layer anymore; the TUI
// talks to it directly via shared object references.

import React from 'react';
import { render } from 'ink';
import { execFileSync } from 'node:child_process';

import App from './App.jsx';
import { Fleet } from '../server/fleet.mjs';
import { startHeapProbe } from '../server/heapProbe.mjs';
import { fixNodePty } from '../scripts/fix-node-pty.mjs';
import { probeAuth, authSummary } from './lib/auth.js';
import { versionLine } from './lib/version.js';
import { isSandboxed, getConfigDir } from './lib/configDir.js';
import { loadSettings } from './lib/settings.js';
import { fleetViewportDims } from './lib/sideLayout.js';
import { syncFromSnapshot, setQuitMode, pruneSessions, setStoreReadOnly } from './lib/sessionStore.js';
import { acquireInstanceLock, releaseInstanceLock, tightenStateModes } from './lib/instanceLock.js';
import { reapOrphanedPaused, createPausedWatcher } from './lib/pausedPids.js';
import { MODELS } from './lib/models.js';
import { loadModelCache, applyCacheToCatalog, autoProbeOnVersionChange, syncModelsFromApi } from './lib/modelProbe.js';
import { dlog } from './lib/debugLog.js';
import { killShellSession } from '../server/shellSession.mjs';
import { createCursorAgent } from '../server/providers/cursor/index.mjs';

// Preflight: print one-line status BEFORE Ink takes over the screen. We don't
// abort on failure — the user might still want to explore the UI — but the
// first launch will fail visibly if claude is missing. execFileSync (not exec)
// keeps CLAUDE_BIN argv-only so a malicious env var can't shell-inject.
function preflight() {
  // First line: which build of mc is running. The user has hit "is my
  // running mc the version with my fix?" enough times that this is
  // worth the boot banner real estate (audit #383). Also surfaces when
  // we're operating against a sandboxed config dir so dev-on-mc never
  // silently writes to the wrong place (audit #380-382).
  process.stdout.write(`[mc] ${versionLine()}\n`);
  if (isSandboxed()) {
    process.stdout.write(`[mc] CONFIG_DIR: ${getConfigDir()}  (sandboxed)\n`);
  }
  // Mock mode short-circuits the claude / auth probes — fixtures replay
  // canned events with zero subprocess footprint.
  if (process.env.MC_MOCK) {
    process.stdout.write(`[mc] MOCK MODE: fixture=${process.env.MC_MOCK} (no real claude subprocess will spawn)\n`);
    return { ok: true, mock: true };
  }
  const claudeBin = process.env.CLAUDE_BIN || 'claude';
  let claudeOk = false, claudeVer = '?';
  try {
    claudeVer = execFileSync(claudeBin, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 })
      .toString().trim().split('\n')[0];
    claudeOk = true;
  } catch {}
  if (!claudeOk) {
    process.stderr.write(`[mc] WARN: \`${claudeBin}\` not found on PATH. Install Claude Code or set CLAUDE_BIN. New sessions will fail to launch.\n`);
    return null;
  }
  process.stdout.write(`[mc] claude: ${claudeVer}\n`);

  // Auth probe — runs `claude auth status` and tells the user exactly which
  // account they're about to launch sessions under. Loud red banner if
  // logged out.
  const auth = probeAuth();
  if (!auth.ok) {
    process.stderr.write(`[mc] WARN: not signed in — run \`claude auth login\`. Sessions will fail until you do.\n`);
  } else {
    process.stdout.write(`[mc] auth · ${authSummary(auth)}\n`);
  }
  return auth;
}

const auth = preflight();

// Read settings.maxSlots up-front so the Fleet is sized correctly on boot.
// App.jsx also applies live changes at runtime via fleet.setSlots() (grow
// freely; shrink only above the highest occupied slot), so a mid-session
// edit takes effect without a restart.
const bootSettings = loadSettings();

// Overlay any cached model probe onto the static catalog BEFORE the app
// renders, so per-card ctx% uses the real context window (e.g. opus-4.8's
// 1M window, not the 200k placeholder). This is offline + cheap — it just
// reads ~/.config/claude-mc/models-cache.json. The live (billed) probe
// only runs on `:model refresh`. See tui/lib/modelProbe.js.
try {
  const cache = loadModelCache();
  if (cache) applyCacheToCatalog(MODELS, cache);
} catch { /* a bad cache must never block boot */ }

// Model discovery from the sources of truth (tasks 0368/0369), background,
// never blocks boot. Two complementary sources feed the live catalog
// (modelIds() is a live view, so anything merged is immediately selectable):
//   1. The Models API inventory (GET /v1/models — what the SDK's
//      client.models.list() wraps). FREE, complete, diffed against mc's
//      catalog every boot: adds unknown models, updates real ctx/output
//      limits, marks models the API no longer serves as retired. Needs an
//      API credential in the env; silently skipped without one.
//   2. The claude CLI alias probe — resolves what opus/sonnet/haiku point
//      at TODAY (the API can't say) and works with CLI-only logins. Billed,
//      so it fires only when `claude --version` changed since the stamp.
// Skipped in sandbox mode (dev:sandbox + pty recipe tests): a throwaway
// MC_CONFIG_DIR never has a stamped cache, so every sandbox boot would
// trigger real billed probes. MC_SYNC_MODELS=1 overrides the sandbox skip
// for human-run user-experience tests (a real fresh install DOES probe on
// first boot — a sandbox without the flag misrepresents that; 2026-08-22).
// Also user-gated by the `syncModelsOnBoot` setting (boot-time network
// egress must be declinable — security review 2026-08-10); `:model refresh`
// stays available either way.
if ((!isSandboxed() || process.env.MC_SYNC_MODELS === '1') && bootSettings.syncModelsOnBoot !== false) {
  syncModelsFromApi(MODELS)
    .then((r) => { if (r?.ok) dlog('models', 'models-API sync', r); })
    .catch(() => { /* discovery must never block or crash boot */ });
  autoProbeOnVersionChange(MODELS)
    .then((r) => { if (r?.probed) dlog('models', 'auto-probe on claude version change', r); })
    .catch(() => { /* discovery must never block or crash boot */ });
}

// Self-heal node-pty's spawn-helper exec bit BEFORE any PTY spawn (agents or the
// `!` shell). npx skips the postinstall that normally does this, which otherwise
// surfaces as "posix_spawnp failed" the first time a PTY is spawned. Best-effort.
try { fixNodePty(); } catch { /* never block boot */ }

// 0408/S4: one-time boot pass over existing on-disk state — dirs to 0700,
// files to 0600. New writes carry explicit modes; this tightens what older
// versions already left at umask defaults (settings.json can hold the Slack
// webhook; ~/.local/state/claude-mc holds whole transcripts).
try {
  const tightened = tightenStateModes();
  if (tightened.dirs || tightened.files) dlog('store', 'tighten-modes', tightened);
} catch { /* hygiene must never block boot */ }

// 0365/0408-F4: single-writer guard FIRST, then session-store hygiene —
// acquiring the lock before pruneSessions means a second instance is already
// read-only when prune would otherwise persist, so two concurrent boots can't
// interleave prune writes on one sessions.json. (acquireInstanceLock arms
// read-only mode itself on ok:false; every store's persist honours it.)
const lock = acquireInstanceLock();
if (!lock.ok) {
  setStoreReadOnly(true);
  // eslint-disable-next-line no-console
  console.error(
    // 0445: ok:false now also covers "the lock could not be created" (error set,
    // or a racer mid-write with no readable pid yet) — don't print "pid undefined".
    (lock.error
      ? `mc: could not create the instance lock (${lock.error}) — `
      : `mc: another instance${lock.holderPid ? ` (pid ${lock.holderPid})` : ''} owns this config dir — `)
    + `session/settings/cost saving is DISABLED in this one. Close the other `
    + `mc, or use MC_CONFIG_DIR for an isolated sandbox / MC_ALLOW_MULTI=1 to override.`,
  );
}
try {
  const { dropped, deduped, closed } = pruneSessions({ maxSlots: bootSettings.maxSlots });
  if (dropped || deduped || closed) dlog('store', 'prune', { dropped, deduped, closed });
} catch { /* hygiene must never block boot */ }

// 0443: a slot paused (SIGSTOP) when the last mc died hard is still frozen
// under pid 1. End it before any slot launches or auto-resumes. Only the lock
// holder does this — a second instance must not act on the owner's records.
if (lock.ok) {
  try {
    // Awaited: SIGTERM, a grace period, then SIGKILL, and auto-resume must not
    // start until the old claude has let go of its session. Costs nothing
    // when no record is orphaned.
    const { reaped, killed, skipped } = await reapOrphanedPaused();
    if (reaped.length || skipped.length) dlog('store', 'paused-reap', { reaped, killed, skipped });
  } catch { /* hygiene must never block boot */ }
}

// 0404: fix every agent's PTY geometry to the zoom body size BEFORE the first
// spawn. A claude that is resized later reprints its whole frame and leaves the
// pre-resize copy in the emulator's scrollback, which is what made zoom text
// print twice (once narrow, once full width). See tui/lib/zoomGeometry.js.
const fleet = new Fleet({
  slots: bootSettings.maxSlots,
  // 0499: the side layout sizes every PTY to its pane instead (one size per
  // terminal size and layout, still fixed before the first spawn).
  viewport: fleetViewportDims(bootSettings.layout, process.stdout.columns || 180, process.stdout.rows || 50, bootSettings.powerColumn),
  // 0420: Cursor slots — factory minting create-chat when sessionId is absent.
  agentFactories: { cursor: createCursorAgent },
});

// Opt-in memory instrumentation for the long-uptime OOM (#18). Inert in normal
// use: only arms an on-demand SIGUSR2 heap snapshot unless MC_HEAP_LOG is set,
// in which case it logs rss/heap + per-structure counts every 60s. Never keeps
// mc alive (unref'd) and never throws into the app.
const stopHeapProbe = startHeapProbe(fleet);

// 0443: save {pid, startTime} of every paused slot so the next boot can end a
// slot that is still frozen after a crash. 'change' fires synchronously from
// pause() / resume() / kill(), so the record is on disk before any later
// SIGKILL of mc. The watcher writes only when the paused set moves.
const onPausedChange = createPausedWatcher();
fleet.on('change', () => { try { onPausedChange(fleet.agents); } catch {} });

// Enter the terminal alt-screen so mc's render lives in a dedicated
// buffer that the OS restores on exit. Without this, mc draws inline
// in the normal buffer — its last frame persists in scrollback after
// quit, the shell prompt appears below it, and anything the user
// types at the shell (e.g. an accidental `yes please`) looks like an
// mc bug. Standard convention for full-screen TUIs (vim, htop, less).
// Preflight banner stays in the normal buffer so the user can still
// see it in scrollback after mc exits.
const altScreen = process.stdout.isTTY === true;
if (altScreen) process.stdout.write('\x1b[?1049h');

// 0464: incrementalRendering rewrites only the lines that changed instead of
// erasing and redrawing the whole frame (the review measured -73% terminal
// output with it).
const app = render(<App fleet={fleet} auth={auth} />, {
  exitOnCtrlC: true,
  incrementalRendering: true,
});

// Capture the open-set to the resume store at the LAST possible moment before
// teardown — while the children are still LIVE — so `:resume-all` restores
// exactly the sessions that were open when the terminal closed. The in-app
// sync (App.jsx) is debounced/throttled, so without this the persisted set is
// whatever a stale in-operation tick last wrote, NOT the state at close. Runs
// exactly once (guard), at the earliest exit path, BEFORE any killAll().
let openSetPersisted = false;
function persistOpenSet() {
  if (openSetPersisted) return;
  openSetPersisted = true;
  try {
    const snap = fleet.snapshot();
    syncFromSnapshot(snap.agents, { historyLimit: loadSettings()?.sessionHistoryLimit ?? 20 });
  } catch {}
}

let shutdownStarted = false;
const shutdown = () => {
  // Signal-driven exits (terminal close / cmd+W = SIGHUP, Ctrl-C, SIGTERM) are an
  // IMPLICIT quit, not a request to throw work away. Leave the persist mode at its
  // default ('save') so the final write keeps each live slot's FULL resumable
  // record (sessionId + in/out/cost totals); claude rehydrates the conversation
  // from its own on-disk transcript when `:resume-all` relaunches it. The ONLY
  // exit that discards is the explicit in-app [d] quit-no-save, which sets
  // 'clear' in QuitConfirm before Ink tears down. (Previously this handler forced
  // 'clear' on every signal exit, so closing the terminal silently dropped every
  // session's sessionId — the "mc did not save my sessions" data loss.)
  if (shutdownStarted) return;
  shutdownStarted = true;
  persistOpenSet();          // capture live set BEFORE killing
  // 0445: the instance lock is released LAST (in the reaper below, and in the
  // 'exit' net when the loop drains first) — not here. Releasing before the
  // children are dead let a new mc claim the config dir while this one's
  // final persists and wedged claudes were still live.
  try { stopHeapProbe(); } catch {}
  try { killShellSession(); } catch {}
  try { fleet.stopPolling(); } catch {}
  try { fleet.killAll(); } catch {}
  try { app.unmount(); } catch {}
  // 0408/P5: escalate instead of exiting immediately. `process.exit(0)` right
  // after killAll() gave a SIGTERM-ignoring claude (wedged on a permission
  // prompt / daemon entanglement) no follow-up — it was reparented to launchd
  // and kept running. Same shape as the clean-quit path below: give SIGTERM a
  // short grace, then SIGKILL stragglers and exit. unref() keeps the timer
  // from holding the loop open — when every child dies promptly the loop
  // drains and the synchronous 'exit' net (which also hardKills) fires at
  // once; a wedged child's open PTY handle keeps the loop alive until the
  // reaper lands the SIGKILL.
  const reaper = setTimeout(() => {
    try { fleet.hardKillAll(); } catch {}
    try { releaseInstanceLock(); } catch {} // 0445: last, after every kill
    process.exit(0);
  }, 1500);
  reaper.unref?.();
};
process.on('SIGINT',  shutdown);
process.on('SIGTERM', shutdown);
// SIGHUP = the controlling terminal was closed (a cmd+W / window close is the
// common source). persistOpenSet() runs with the default 'save' quit mode, so the
// resume store keeps each live slot's FULL record — `:resume-all` rehydrates the
// real conversations, not fresh stubs. Closing the terminal must not lose work.
process.on('SIGHUP',  shutdown);

// SIGTSTP (Ctrl+Z) / SIGCONT — a full-screen fleet controller must never be
// suspended mid-flight. A stop freezes every session at once (indistinguishable
// from a crash) and, because raw mode + the alt-screen are never torn down,
// strands the process with no cleanup — the origin of the multi-day suspended
// `mc` zombies we found (each an abandoned Ctrl+Z'd instance holding its slots).
// In raw mode Ctrl+Z arrives as byte 0x1a and is handled/forwarded in-app, NOT
// as a signal, so SIGTSTP only fires in the cooked-mode gaps: before Ink takes
// over the tty, inside a `!`-shell child, or after an error dropped raw mode.
// Registering ANY SIGTSTP listener overrides Node's default stop (verified), so
// we simply swallow it — Ctrl+Z becomes a no-op instead of a fleet-freezing trap.
// Quit is q / Ctrl+C, which stay wired above.
process.on('SIGTSTP', () => { dlog('app', 'sigtstp-swallowed', {}); });
// Defense in depth: if the process is stopped by some OTHER means (`kill -STOP`)
// and later resumed (`kill -CONT` / `fg`), re-enter the alt-screen so the fleet
// view isn't left painted into the normal buffer. 0464: App's own SIGCONT
// listener (registered after this one) then forces Ink's full redraw — with
// incrementalRendering and an idle fleet, no tick would repaint the cleared
// screen.
process.on('SIGCONT', () => {
  if (altScreen) { try { process.stdout.write('\x1b[?1049h'); } catch {} }
  dlog('app', 'sigcont-reinit', {});
});

// Global crash net. An uncaught exception or rejection must NOT dump a raw
// stack over the alt-screen and strand the terminal (raw mode + cursor hidden)
// — the "posix_spawnp broke the app" class. Registering these listeners also
// suppresses Node's default stack dump, so we restore the screen first, log the
// full detail (MC_DEBUG), print one concise line, and exit cleanly (the 'exit'
// net below then reaps child PTYs). Per-feature failures should be caught at
// their boundary (e.g. shell spawn in getShellSession); this is the backstop.
const crashBail = (kind, err) => {
  try { app?.unmount?.(); } catch {}
  if (altScreen) { try { process.stdout.write('\x1b[?1049l'); } catch {} }
  try { process.stdout.write('\x1b[?25h'); } catch {} // restore cursor
  try { dlog('app', 'uncaught', { kind, msg: err?.message, stack: err?.stack }); } catch {}
  try {
    process.stderr.write(
      `\nmc: fatal ${kind}: ${err?.message || err}\n` +
      `The terminal has been restored. Set MC_DEBUG=1 for the full trace.\n` +
      `Please report: https://github.com/xxyjoel/ba-mission-control/issues\n`,
    );
  } catch {}
  process.exit(1);
};
process.on('uncaughtException',  (err) => crashBail('exception', err));
process.on('unhandledRejection', (err) => crashBail('rejection', err));

// Final safety net for paths the explicit handlers miss (uncaught
// exception, beforeExit timeout, abnormal termination). process.exit
// fires synchronously before the OS frees the process, and
// fleet.killAll() is synchronous (signals SIGTERM to every child PTY
// / subprocess), so this is the last chance to avoid orphaned claude
// processes — relevant for PtyAgent slots where the PTY would
// otherwise persist past mc's death.
process.on('exit', () => {
  persistOpenSet();          // safety net for paths that bypass shutdown()
  try { killShellSession(); } catch {}
  try { fleet.stopPolling(); } catch {}
  try { fleet.killAll(); } catch {}
  // 0408/P5: 'exit' is synchronous — no timer can run after it — so escalate
  // to SIGKILL immediately. A child that ignores SIGTERM must not outlive mc
  // on ANY exit path (crash, exception, early loop drain).
  try { fleet.hardKillAll(); } catch {}
  // Restore the normal terminal buffer on every exit path (clean quit,
  // SIGINT, SIGTERM, uncaught exception). Skip if we never entered.
  if (altScreen) {
    try { process.stdout.write('\x1b[?1049l'); } catch {}
  }
  // 0445: release the instance lock LAST on every exit path (clean drain,
  // crash, signal) — after the kills above. releaseInstanceLock only unlinks
  // a lock that names this pid, so a read-only second instance never removes
  // the owner's lock.
  try { releaseInstanceLock(); } catch {}
});

// Wait for the Ink render to exit (Ctrl-C or `q` → useApp().exit()).
await app.waitUntilExit();
persistOpenSet();            // capture live set BEFORE killing on clean quit
try { killShellSession(); } catch {}
try { fleet.killAll(); } catch {}
// Quit-stall guard (2026-08-12 incident): this path previously ended here
// with NO process.exit — node waited for the event loop to drain. A child
// that ignores SIGTERM (wedged on a permission prompt / entangled with
// claude's daemon) keeps its PTY handle open, so the loop never drains and
// mc hangs after `q → save`; the user's force-close then orphans that child
// into claude's daemon as a background agent, which blocks resuming the
// session on the next boot ("currently running as a background agent").
// Give SIGTERM a short grace, SIGKILL stragglers, and exit explicitly —
// matching the signal path's semantics. unref() keeps the timer from
// holding the loop open itself: a clean drain still exits immediately.
// 0445: the clean quit used to never release the lock (only the signal path
// did). It is released last here, after hardKillAll, and by the 'exit' net
// when the loop drains before this timer fires.
const reapTimer = setTimeout(() => {
  try { fleet.hardKillAll(); } catch {}
  try { releaseInstanceLock(); } catch {}
  process.exit(0);
}, 1500);
reapTimer.unref?.();
