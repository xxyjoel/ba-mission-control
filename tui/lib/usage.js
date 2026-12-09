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
// We avoid imports beyond fs/os/path so this module loads
// before Ink is ready.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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
