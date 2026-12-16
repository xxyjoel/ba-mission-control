// tui/lib/planRate.js — 0520: an estimate of what a Claude account spent this
// plan week on every device, from the plan % and this Mac's own spending.
//
// Anthropic gives no dollar figure for a plan's use. It gives the plan % for
// the whole account (every device, cloud scheduled tasks, claude.ai). This Mac
// knows its own dollars (server/costLedger.mjs). mc puts the two together:
//
//   1. Each time the plan % rises, mc saves the reading (time, %, window).
//   2. For each pair of readings at least MIN_POINTS apart in one window:
//        rate = this Mac's $ between them ÷ (points gained + 1).
//      Use elsewhere (cloud tasks, other devices) only adds points, so every
//      such rate is at or below the true $ per point, and the highest one is
//      the closest. The % comes in whole points, so the real gain between two
//      readings can be up to 1 point more than shown; the + 1 covers that.
//      Pairs under MIN_POINTS are skipped: that + 1 would swamp them.
//      NOT VERIFIED: this holds only if the plan counts use in proportion to
//      API-price dollars across models and token kinds. If it weighs them
//      differently, a stretch with an unusual mix gives a high rate, and the
//      highest rate over 4 weeks then overstates the week.
//   3. The rate belongs to the plan, not the week, so the best rate of each
//      of the last RATE_WINDOWS weeks counts.
//   4. estimate = plan % × best rate, never below this Mac's own $.
//
// So the estimate is meant as a floor (the account spent at least about
// this much), with the caveat in step 2. With no pair yet (a new install, or the first hours of a week) there is no
// rate, and mc shows this Mac's dollars, labelled as such. Nothing is made up.
//
// Measured 2026-12-16 (Fri 10:00 → Wed 10:29 of one week, before the + 1):
// $ per point over three stretches was $3.93, $5.00 and $2.41, against about
// $258 spent on the Mac itself.

import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getConfigDir } from './configDir.js';
import { isReadOnlyMode } from './instanceLock.js';

export const MIN_POINTS = 4;
export const KEEP_WINDOWS = 6;
export const RATE_WINDOWS = 4;
export const WEEK_MS = 7 * 24 * 3600_000;

export function emptyHistory() {
  return { windows: {} };
}

// Save a reading when the plan % rose (or it is the window's first).
// Returns the same object when nothing changed, else a new one.
export function recordReading(hist, { t, pct, resetsAt }) {
  if (!hist || typeof hist !== 'object' || !hist.windows) hist = emptyHistory();
  if (!Number.isFinite(t) || !Number.isFinite(pct) || !Number.isFinite(resetsAt) || resetsAt <= 0) return hist;
  const key = String(resetsAt);
  const w = hist.windows[key] || { readings: [], best: null };
  const last = w.readings[w.readings.length - 1];
  if (last && pct <= last.pct) return hist;
  const windows = { ...hist.windows, [key]: { ...w, readings: [...w.readings, { t, pct }] } };
  const keys = Object.keys(windows).sort((a, b) => Number(a) - Number(b));
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_WINDOWS))) delete windows[k];
  return { ...hist, windows };
}

// The highest $ per point over reading pairs ≥ minPoints apart.
// costBetween(t0, t1) → this Mac's $ in [t0, t1).
export function bestRate(readings, costBetween, minPoints = MIN_POINTS) {
  let best = null;
  const r = Array.isArray(readings) ? readings : [];
  for (let i = 0; i < r.length; i++) {
    for (let j = i + 1; j < r.length; j++) {
      const points = r[j].pct - r[i].pct;
      if (points < minPoints) continue;
      const usd = costBetween(r[i].t, r[j].t);
      if (!(usd > 0)) continue;
      const rate = usd / (points + 1);
      if (!best || rate > best.rate) best = { rate, usd, points, t0: r[i].t, t1: r[j].t };
    }
  }
  return best;
}

// Store this window's best rate in the history (for later weeks). Returns the
// same object when it did not change.
export function withBest(hist, resetsAt, best) {
  const key = String(resetsAt);
  const w = hist?.windows?.[key];
  if (!w) return hist;
  const same = (a, b) => (a == null && b == null) || (a && b && a.rate === b.rate && a.t0 === b.t0 && a.t1 === b.t1);
  if (same(w.best, best)) return hist;
  return { ...hist, windows: { ...hist.windows, [key]: { ...w, best: best || null } } };
}

// The week the total covers: the plan's week when there is a live reading.
// Right after a reset the reading is gone (mergeUsage drops an expired
// window) until a claude on this Mac writes a new one; the history still
// knows when the last window ended, and the new week started then.
// Else Monday 00:00 local to now.
export function planWeekStart(usage, now = Date.now(), hist = null) {
  const r = usage?.sevenDay?.resetsAt;
  if (Number.isFinite(r) && r > now && r - now <= WEEK_MS) return r - WEEK_MS;
  let ended = -Infinity;
  for (const k of Object.keys(hist?.windows || {})) {
    const t = Number(k);
    if (Number.isFinite(t) && t <= now && now - t < WEEK_MS && t > ended) ended = t;
  }
  if (ended > -Infinity) return ended;
  const d = new Date(now);
  const back = (d.getDay() + 6) % 7;       // days since Monday
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
}

export function localMidnight(now = Date.now()) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// weekFigure → what the header shows.
//   { kind: 'est', usd, localUsd, rate, pct }  estimated, whole account
//   { kind: 'mac', usd, localUsd }             this Mac only (no rate yet)
// `best` is this window's best rate (bestRate over its readings); the
// history adds the best rates of earlier windows.
export function weekFigure({ usage, localUsd = 0, hist, best = null }) {
  const pct = usage?.sevenDay?.usedPct;
  const resetsAt = usage?.sevenDay?.resetsAt;
  const local = Number.isFinite(localUsd) ? localUsd : 0;
  if (!Number.isFinite(pct)) return { kind: 'mac', usd: local, localUsd: local };
  let rate = best?.rate || 0;
  // Earlier windows that ended within the last RATE_WINDOWS weeks.
  const oldest = resetsAt - RATE_WINDOWS * WEEK_MS;
  const keys = Object.keys(hist?.windows || {})
    .map(Number)
    .filter(k => Number.isFinite(k) && k < resetsAt && k > oldest);
  for (const k of keys) {
    const b = hist.windows[String(k)]?.best;
    if (b && b.rate > rate) rate = b.rate;
  }
  if (!(rate > 0)) return { kind: 'mac', usd: local, localUsd: local };
  return { kind: 'est', usd: Math.max(local, pct * rate), localUsd: local, rate, pct };
}

const FILE = 'plan-rate.json';
export function loadPlanHistory() {
  try {
    const p = join(getConfigDir(), FILE);
    if (!existsSync(p)) return emptyHistory();
    const h = JSON.parse(readFileSync(p, 'utf8'));
    return h && typeof h === 'object' && h.windows && typeof h.windows === 'object' ? h : emptyHistory();
  } catch {
    return emptyHistory();
  }
}
export function savePlanHistory(h) {
  if (!h || isReadOnlyMode()) return;   // a second mc must not write (0365)
  try {
    const dir = getConfigDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const p = join(dir, FILE);
    writeFileSync(p + '.tmp', JSON.stringify(h), { mode: 0o600 });
    renameSync(p + '.tmp', p);
  } catch { /* best effort: losing it only delays the estimate */ }
}
