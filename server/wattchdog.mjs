// server/wattchdog.mjs — 0503: read Wattchdog's snapshot for the power column.
//
// Wattchdog (a separate menu bar app) rewrites
//   ~/Library/Application Support/Wattchdog/snapshot.json
// while it runs (every 10–11 s, measured on one Mac on 2026-12-08): system
// watts and their history, the SoC share, battery detail, and the 10 apps drawing the most power, each with
// watts, CPU and a history. mc only reads the file.
//
// What mc keeps (parseWattchdog): those numbers and the app names. What it
// drops on read: `accessories` (Bluetooth device names, personal) and each
// app's `services` (process groups mc does not show). Names are outside text:
// cleaned (humanize) and cut (trunc) before anything draws them.
//
// Wattchdog counts power per app (the kernel's coalition), by name, with no
// process ids. mc's sessions run inside the terminal app's coalition, so this
// file alone cannot split power by session; estimateWatts below shares the
// terminal app's watts out by CPU, and the screen marks that ≈.
//
// Cost: one stat() per read; the file is read and parsed only when its mtime
// changed. The TUI reads it only while the power column is drawn.

import { stat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { humanize, trunc } from '../tui/lib/format.js';

export const WATTCHDOG_SNAPSHOT = join(homedir(), 'Library', 'Application Support', 'Wattchdog', 'snapshot.json');
export const WATTCHDOG_READ_EVERY_MS = 5_000;
// Older than this: shown as stale ("45 s old"). Older than GONE: "isn't running".
export const WATTCHDOG_STALE_MS = 30_000;
export const WATTCHDOG_GONE_MS = 5 * 60_000;
const MAX_HISTORY = 240;
const MAX_APPS = 10;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const history = (v) => (Array.isArray(v) ? v.slice(-MAX_HISTORY).map(x => (Number.isFinite(x) ? x : 0)) : []);
const cleanName = (v) => trunc(humanize(String(v ?? '')).trim(), 24) || '?';

// parseWattchdog — the snapshot's text → the fields mc uses, or null when the
// text is not a snapshot. Never throws.
export function parseWattchdog(text) {
  let raw;
  try { raw = JSON.parse(String(text)); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const takenAtMs = Date.parse(raw.takenAt);
  const systemWatts = num(raw.systemWatts);
  if (systemWatts == null && !Array.isArray(raw.topApps)) return null;
  const b = raw.battery && typeof raw.battery === 'object' ? raw.battery : null;
  return {
    takenAtMs: Number.isFinite(takenAtMs) ? takenAtMs : null,
    systemWatts,
    socWatts: num(raw.socWatts),
    systemHistory: history(raw.systemHistory),
    onBattery: raw.onBattery === true,
    batteryPercent: num(raw.batteryPercent),
    battery: b ? {
      percent: num(b.percent),
      isCharging: b.isCharging === true,
      externalConnected: b.externalConnected === true,
      minutesLeft: num(b.minutesLeft),
      watts: num(b.watts),
      temperatureC: num(b.temperatureC),
      cycleCount: num(b.cycleCount),
      healthPercent: num(b.healthPercent),
      sessionWattHours: num(b.sessionWattHours),
    } : null,
    topApps: (Array.isArray(raw.topApps) ? raw.topApps : []).slice(0, MAX_APPS)
      .filter(a => a && typeof a === 'object')
      .map(a => ({
        name: cleanName(a.name),
        watts: num(a.watts),
        cpuPercent: num(a.cpuPercent),
        history: history(a.history),
      })),
    // accessories and services: deliberately not copied.
  };
}

// readWattchdog — stat, then read + parse only when the mtime moved.
// Returns { data, mtimeMs } (data null when the file is missing or bad).
// Returns `prev` itself when nothing changed — also while the file stays
// missing — so the caller can skip a render by comparing identity.
export async function readWattchdog(prev = null, { path = WATTCHDOG_SNAPSHOT, statFn = stat, readFn = readFile } = {}) {
  const missing = () => (prev && prev.data === null && prev.mtimeMs === null ? prev : { data: null, mtimeMs: null });
  let st;
  try { st = await statFn(path); } catch { return missing(); }
  if (prev && prev.mtimeMs === st.mtimeMs) return prev;
  let text;
  try { text = await readFn(path, 'utf8'); } catch { return missing(); }
  return { data: parseWattchdog(text), mtimeMs: st.mtimeMs };
}

// wattchdogState — 'fresh' | 'stale' | 'gone' from the snapshot's own clock.
export function wattchdogState(data, now = Date.now()) {
  if (!data || !Number.isFinite(data.takenAtMs)) return 'gone';
  const age = now - data.takenAtMs;
  if (age >= WATTCHDOG_GONE_MS) return 'gone';
  return age >= WATTCHDOG_STALE_MS ? 'stale' : 'fresh';
}

// terminalAppName — the app mc runs in, as Wattchdog names apps, from
// TERM_PROGRAM. null when unknown (tmux, ssh, an unlisted terminal).
const TERMINALS = {
  apple_terminal: 'Terminal',
  'iterm.app': 'iTerm2',
  ghostty: 'Ghostty',
  wezterm: 'WezTerm',
  warpterminal: 'Warp',
  vscode: 'Code',
  hyper: 'Hyper',
  kitty: 'kitty',
  alacritty: 'Alacritty',
  tabby: 'Tabby',
};
export function terminalAppName(env = process.env) {
  const key = String(env?.TERM_PROGRAM || '').toLowerCase();
  return TERMINALS[key] || null;
}

// findApp — the topApps entry for an app name (case-insensitive), or null
// when it is not in Wattchdog's top 10.
export function findApp(data, name) {
  if (!data || !name) return null;
  const n = String(name).toLowerCase();
  return data.topApps.find(a => a.name.toLowerCase() === n) || null;
}

// estimateWatts — a share of the terminal app's watts, by CPU. Both CPU
// numbers are per-core percent (100 = one core): ps's pcpu, and Wattchdog's
// cpuCores × 100 summed over the app. null when it cannot be estimated:
// the app is not in the top 10, or its CPU or watts are unknown or zero.
// The share is capped at 1.
export function estimateWatts(app, sessionCpu) {
  if (!app || !Number.isFinite(app.watts) || !Number.isFinite(app.cpuPercent) || app.cpuPercent <= 0) return null;
  if (!Number.isFinite(sessionCpu) || sessionCpu < 0) return null;
  return app.watts * Math.min(1, sessionCpu / app.cpuPercent);
}
