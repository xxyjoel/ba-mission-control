// server/claudeStatusFile.mjs — 0489. The state claude writes about itself.
//
// claude keeps one file per running process at ~/.claude/sessions/<pid>.json
// and rewrites it on every state change. In claude 2.1.327 the `status` field
// comes from claude's own interface state, not from its screen:
//
//   waiting  a dialog with a reason is open, an MCP input form is queued, or a
//            sandbox or worker request is pending. `waitingFor` names it
//            ("input needed" for AskUserQuestion and MCP forms, "dialog open",
//            "sandbox request", "worker request", "goal proposal", …).
//   busy     a turn is running, OR a background agent, workflow, teammate or
//            cloud agent is still live. busy alone does not say the main turn
//            is running: deriveStatus checks the transcript's turn-end record.
//   shell    idle, and a background shell is still running.
//   idle     nothing runs.
//
// Tool permission prompts (Bash, file, web, skill, plan approval) set no
// `waitingFor`, so the file stays busy during them (0490 reads those from the
// PermissionRequest hook).
//
// This is an internal claude file, not a documented interface. Anything this
// module does not recognise reads as "no file", and mc falls back to its older
// rules.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const CLAUDE_STATUSES = new Set(['busy', 'shell', 'idle', 'waiting']);

// claudeSessionStatusPath(pid) → the file path, or null for a bad pid.
// homedir() honours HOME, so the test runner's temporary HOME applies.
export function claudeSessionStatusPath(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return join(homedir(), '.claude', 'sessions', `${pid}.json`);
}

// parseClaudeStatus(text, pid) → { status, waitingFor, statusTs, sessionId }
// or null when the text is not a status record for this pid. Pure.
export function parseClaudeStatus(text, pid) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  // A file for another process (pid reuse) is not ours.
  if (j.pid !== undefined && j.pid !== pid) return null;
  if (!CLAUDE_STATUSES.has(j.status)) return null;
  return {
    status: j.status,
    waitingFor: typeof j.waitingFor === 'string' ? j.waitingFor.slice(0, 60) : null,
    statusTs: Number.isFinite(j.statusUpdatedAt) ? j.statusUpdatedAt : null,
    sessionId: typeof j.sessionId === 'string' ? j.sessionId.slice(0, 64) : null,
  };
}

// createClaudeStatusReader() → read(pid) for one slot. Each call returns:
//   { state }   the parsed record (the last good one if this read was cut
//               short by a half-written file)
//   null        no file for this pid, or nothing recognisable in it
// A stat check skips the read when the file has not changed, so a quiet slot
// costs one stat per tick.
export function createClaudeStatusReader({ stat = statSync, read = readFileSync } = {}) {
  let lastPid = null;
  let lastMtime = -1;
  let lastSize = -1;
  let last = null;
  return function readClaudeStatus(pid) {
    const path = claudeSessionStatusPath(pid);
    if (!path) { lastPid = null; last = null; return null; }
    if (pid !== lastPid) { lastPid = pid; lastMtime = -1; lastSize = -1; last = null; }
    let st;
    try { st = stat(path); } catch { last = null; lastMtime = -1; return null; }
    if (st.mtimeMs === lastMtime && st.size === lastSize) return last;
    let text;
    try { text = read(path, 'utf8'); } catch { return last; }
    const parsed = parseClaudeStatus(text, pid);
    // A file claude is rewriting can read short; keep the last good value
    // and try again next tick (mtime stays unrecorded).
    if (!parsed) return last;
    lastMtime = st.mtimeMs;
    lastSize = st.size;
    last = parsed;
    return last;
  };
}
