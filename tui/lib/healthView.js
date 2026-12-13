// tui/lib/healthView.js — 0515: how a session's health reading is drawn.
//
// The reading is agent.health, which mc computes itself from the session's own
// transcript (server/sessionHealth.mjs). Shape:
//   { score: number|null, verdict, verdictWord, arrow: '↑'|'↓'|'·'|'' }
// Shared by the grid card, the side card and zoom, so all three spell the
// chip, its color and "unknown" the same way.

// The verdict's leading word(s): "AT RISK — multiple weak…" → "AT RISK".
export function verdictWordOf(verdict) {
  return String(verdict || '').split('—')[0].trim() || '?';
}

// healthTone — a tone NAME for the chip (the components map names to theme
// colors). By verdict first; the engine's words are HEALTHY, IMPROVING, STABLE,
// REGRESSING and AT RISK. A reading without a known word falls back to the
// score; an unmeasured score is dim, never a confident color (0409).
export function healthTone(h) {
  const w = String(h?.verdictWord || '').toUpperCase();
  if (w === 'HEALTHY' || w === 'IMPROVING') return 'green';
  if (w === 'STABLE') return 'cyan';
  if (w === 'REGRESSING') return 'yellow';
  if (w === 'AT RISK' || w === 'DRIFTING') return 'red';
  const s = h?.score;
  if (!Number.isFinite(s)) return 'dim';
  if (s >= 80) return 'green';
  if (s < 50) return 'red';
  return 'yellow';
}

export function healthColor(h, theme) {
  return theme[healthTone(h)] || theme.dim;
}

// healthScoreText — the `78` / `?` half of the chip. A reading whose score is
// not a number prints `?`, never 0 (0 is the worst health, not "unknown").
export function healthScoreText(h) {
  return Number.isFinite(h?.score) ? h.score.toFixed(0) : '?';
}

// healthChipText — `●78↑`. The arrow is '' until there are two scored turns.
export function healthChipText(h) {
  return `●${healthScoreText(h)}${h?.arrow || ''}`;
}
