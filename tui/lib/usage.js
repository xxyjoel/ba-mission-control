// tui/lib/usage.js — read claude's plan-side rate-limit telemetry.
//
// The numbers that drive `/usage`, from ~/.claude/abtop-rate-limits.json.
// Claude Code does NOT write that file (corrected 0499, 2026-12-08). The
// separate `abtop` tool installs a status-line script
// (~/.claude/abtop-statusline.sh) that claude runs; the script saves the
// rate-limit data claude passes it. So the file exists only where abtop is
// installed and wired into the user's status line, and it is only as fresh
// as the last status-line run of any claude on the machine. When present it
// gives the real Anthropic-side weekly usage (% of plan quota) and the
// 5-hour window, for every claude on this machine, not only mc's.
// TODO(usage-capture): mc could capture these numbers itself through the
// status line it passes with --settings, without abtop. Not built: a
// --settings statusLine may replace the user's own status line in mc's
// sessions. Decide only after that is confirmed (task 0499 Result).
//
// Shape (observed against Claude Code 2.1.x):
//   {
//     "source": "claude",
//     "updated_at": 1779829045,
//     "five_hour": { "used_percentage": 1,  "resets_at": 1779846600 },
//     "seven_day": { "used_percentage": 29, "resets_at": 1780070400 }
//   }
//
// Re-read on demand; usageAgeText() flags numbers older than 10 minutes.
// Never show readUsage() directly: run it through mergeUsage() (0513, below),
// which drops the stale lower numbers that idle claudes write.
// We avoid imports beyond fs/os/path so this module loads
// before Ink is ready.

import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getConfigDir } from './configDir.js';

const USAGE_FILE = join(homedir(), '.claude', 'abtop-rate-limits.json');

// Read the rate-limits JSON, or return null when it is missing (abtop not
// installed, or its status-line script has not run yet).
export function readUsage() {
  try {
    if (!existsSync(USAGE_FILE)) return null;
    const raw = JSON.parse(readFileSync(USAGE_FILE, 'utf8'));
    const fiveH = raw.five_hour || {};
    const sevenD = raw.seven_day || {};
    return {
      updatedAt: (raw.updated_at || 0) * 1000,
      fiveHour: {
        // Missing window → null (unknown), never fabricate a confident 0%.
        usedPct: fiveH.used_percentage == null ? null : Number(fiveH.used_percentage),
        resetsAt: (fiveH.resets_at || 0) * 1000,
      },
      sevenDay: {
        usedPct: sevenD.used_percentage == null ? null : Number(sevenD.used_percentage),
        resetsAt: (sevenD.resets_at || 0) * 1000,
      },
      source: raw.source || 'claude',
    };
  } catch {
    return null;
  }
}

// usageAgeText — "34m old" when the numbers are older than staleMs, else
// null (fresh, or no timestamp). The file only changes when a status line
// runs, so a quiet machine shows last hour's numbers as if they were live.
export const USAGE_STALE_MS = 10 * 60_000;
export function usageAgeText(updatedAtMs, now = Date.now(), staleMs = USAGE_STALE_MS) {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return null;
  const ms = now - updatedAtMs;
  if (ms < staleMs) return null;
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m old`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h old`;
  return `${Math.floor(hr / 24)}d old`;
}

// Compact "resets in 2d 14h" / "resets in 47m" string. Returns null when
// the timestamp is missing or in the past.
export function fmtReset(unixMs, now = Date.now()) {
  if (!unixMs) return null;
  const ms = unixMs - now;
  if (ms <= 0) return 'now';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  const d = Math.floor(hr / 24);
  return `${d}d ${hr % 24}h`;
}

// ── 0513: hold the highest reading per plan window ────────────────────────
// Why: abtop's status-line script runs inside EVERY claude on the machine.
// Each run writes that claude's LAST KNOWN rate limits, stamped with the
// current time (updated_at = write time, not data time). A claude idle since
// last night still holds last night's numbers, so when its status line
// redraws it overwrites today's 93% with yesterday's 80%, and the next busy
// claude writes 93% back: the header flipped 93 → 80 → 93 (2026-12-10). Last
// night's 80% carried the same seven_day resets_at as today's 94%.
//
// Within one window (same resets_at) the plan's used % only goes up until the
// reset, so the highest reading is the true one and a lower one is stale.
// Trade-off: if the plan's quota rises mid-window, the % really drops; mc then
// shows the higher old number until the reset.
//
// Rules, per window (fiveHour and sevenDay apart):
//   - a held window whose reset time has passed is dropped (unknown);
//   - a read with no value, or whose reset time has passed, is ignored;
//   - same window (resets_at within WINDOW_TOLERANCE_MS): keep the higher %;
//   - a later window: start over with the read; an earlier one: ignore it;
//   - a read that lacks a window never blanks a held one.
// updatedAt (the "Xm old" marker) moves forward only when the read is taken.
export const WINDOW_TOLERANCE_MS = 60_000;
const EMPTY_WIN = Object.freeze({ usedPct: null, resetsAt: 0 });

function mergeWindow(h, r, now) {
  const held = h && h.usedPct != null && !(h.resetsAt && now >= h.resetsAt) ? h : null;
  const read = r && r.usedPct != null && Number.isFinite(r.usedPct) && !(r.resetsAt && now >= r.resetsAt) ? r : null;
  if (!read) return { win: held || EMPTY_WIN, took: false };
  if (!held) return { win: read, took: true };
  if (!read.resetsAt || !held.resetsAt) return { win: held, took: false };
  const d = read.resetsAt - held.resetsAt;
  if (d > WINDOW_TOLERANCE_MS) return { win: read, took: true };        // a later window
  if (d < -WINDOW_TOLERANCE_MS) return { win: held, took: false };      // an earlier one
  if (read.usedPct >= held.usedPct) return { win: { usedPct: read.usedPct, resetsAt: held.resetsAt }, took: true };
  return { win: held, took: false };                                    // stale: lower
}

const sameWin = (a, b) => (a?.usedPct ?? null) === (b?.usedPct ?? null) && (a?.resetsAt || 0) === (b?.resetsAt || 0);

// mergeUsage(held, read, now) → the usage to show. `held` is what mc showed
// last (or loaded from disk), `read` is readUsage(). Returns `held` itself
// when nothing changed, so a poll that finds a stale write does not re-render.
export function mergeUsage(held, read, now = Date.now()) {
  if (!held && !read) return null;
  const five = mergeWindow(held?.fiveHour, read?.fiveHour, now);
  const seven = mergeWindow(held?.sevenDay, read?.sevenDay, now);
  const took = five.took || seven.took;
  const updatedAt = took ? (read?.updatedAt || 0) : (held?.updatedAt || 0);
  if (held && sameWin(held.fiveHour, five.win) && sameWin(held.sevenDay, seven.win) && held.updatedAt === updatedAt) return held;
  if (five.win === EMPTY_WIN && seven.win === EMPTY_WIN && !took && !read) return null;
  return {
    updatedAt,
    fiveHour: { usedPct: five.win.usedPct, resetsAt: five.win.resetsAt || 0 },
    sevenDay: { usedPct: seven.win.usedPct, resetsAt: seven.win.resetsAt || 0 },
    source: read?.source || held?.source || 'claude',
  };
}

// The held reading survives a restart of mc: the first read after a restart
// may be a stale write, and the user restarts mc often.
const HELD_FILE = 'usage-held.json';
export function loadHeldUsage() {
  try {
    const p = join(getConfigDir(), HELD_FILE);
    if (!existsSync(p)) return null;
    const u = JSON.parse(readFileSync(p, 'utf8'));
    return u && typeof u === 'object' && u.sevenDay && u.fiveHour ? u : null;
  } catch {
    return null;
  }
}
export function saveHeldUsage(u) {
  if (!u) return;
  try {
    const dir = getConfigDir();
    mkdirSync(dir, { recursive: true });
    const p = join(dir, HELD_FILE);
    writeFileSync(p + '.tmp', JSON.stringify(u));
    renameSync(p + '.tmp', p);
  } catch { /* best effort: a failed save only loses the hold across a restart */ }
}
