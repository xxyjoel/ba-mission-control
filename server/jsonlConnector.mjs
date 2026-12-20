// server/jsonlConnector.mjs — pure event parser for claude's native
// session JSONL format. The PTY-canonical rewrite uses this as the
// single connector: every fleet-state field (status, activity,
// tokensIn/Out, context, costSession, tail, todos, resolvedModel,
// permissionMode) is derived from JSONL events parsed here.
//
// Stream-json had per-token deltas, an explicit `result` turn-marker,
// and a `total_cost_usd` field. JSONL has none of those. We derive
// cost from `message.usage` + the model pricing table, and we
// approximate turn boundaries via the `system/turn_duration` subtype
// (when claude writes one). Status decay is handled by callers via a
// short timer — see `sessionFileTailer.mjs` for the polling shape.
//
// This module is PURE — no file I/O, no timers, no event emission.
// `parseEvent(ev, agent)` mutates the agent fields directly and
// returns true if anything changed. Callers decide when to
// emit('change').

import { MODELS, estimatedPricingFor } from '../tui/lib/models.js';
import { summarizeToolInput, SUBAGENT_TOOLS, subagentLabel } from './eventShapes.mjs';
import { detectPrompt, promptFromToolUse } from './detectPrompt.mjs';
import { updateSpark } from './spark.mjs';
import { knownClaudeMode } from './permissionModes.mjs';
import { noteBashUse, trackJobStart, trackJobEnds, trackJobStop, trackAgentLaunch, trackAgentEnds } from './bgShellJobs.mjs';
import { applyFact, noteHealth } from './transcriptFacts.mjs';
// Ring size + text ceilings are derived from SETTINGS_SCHEMA's `fleetLogLines`
// max, so the log can always be supplied with as many lines as it may be set to
// (see the FLEET-LOG SUPPLY BUDGET block in tui/lib/settings.js). This used to
// be a `const TAIL_MAX = 40` copied into four modules.
import { TAIL_MAX, TAIL_TEXT_MAX, TAIL_PREVIEW_MAX, TAIL_CHARS_MAX } from '../tui/lib/settings.js';

// Memory-hygiene caps (found while investigating #18). Both maps grew unbounded
// within a single no-/clear session. Sized so a normal session never reaches them.
// USAGE_BY_MSG_MAX: retained message.id dedup entries. Generous — only the recent
// ids still receiving streaming snapshots matter; a final message's entry is dead
// weight. FIFO eviction keeps the newest, so the ~3.5x token dedup is preserved.
const USAGE_BY_MSG_MAX = 512;
// pendingSubagents: an entry leaks if a subagent's tool_result never lands. Drop
// anything older than this (a real fan-out rarely runs 30 min) + a hard ceiling.
const SUBAGENT_STALE_MS = 30 * 60 * 1000;
const PENDING_SUBAGENT_MAX = 256;

// Evict oldest insertion-order entries until `map.size <= max`. O(overflow), and
// overflow is 0 in steady state. Map preserves insertion order, so keys().next()
// is the oldest.
function capMap(map, max) {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

// entryChars — the characters one tail entry keeps alive. Only the string
// fields; everything else in an entry is a number/short enum.
function entryChars(e) {
  if (!e) return 0;
  return (e.text?.length || 0) + (e.preview?.length || 0) + (e.tool?.length || 0);
}

// pushTail — THE append path for every tail entry, from this connector and from
// each agent class's appendTail(). Exported so all four share one set of caps;
// it was duplicated per-class and only the connector ever bounded entry text.
//
// Adds `ts` so callers don't have to. Direct array mutation rather than
// agent.appendTail() so this module stays usable with a plain-object agent
// (tests, and mockAgent's replay harness).
//
// Two independent bounds, both required:
//   • count  — TAIL_MAX entries, what the fleet log is supplied from.
//   • chars  — TAIL_CHARS_MAX per agent. Without this, a 5× larger ring would
//     be a 5× larger memory ceiling, and this project has a known long-uptime
//     memory problem. The running total lives on the agent so eviction is O(1).
export function pushTail(agent, entry) {
  if (!Array.isArray(agent.tail)) agent.tail = [];
  const e = { ...entry, ts: entry.ts ?? Date.now() };
  if (typeof e.text === 'string' && e.text.length > TAIL_TEXT_MAX) e.text = e.text.slice(0, TAIL_TEXT_MAX);
  if (typeof e.preview === 'string' && e.preview.length > TAIL_PREVIEW_MAX) e.preview = e.preview.slice(0, TAIL_PREVIEW_MAX);
  agent.tail.push(e);
  agent._tailChars = (agent._tailChars || 0) + entryChars(e);
  while (agent.tail.length > TAIL_MAX
    || (agent.tail.length > 1 && agent._tailChars > TAIL_CHARS_MAX)) {
    // `length > 1` keeps the newest entry even when it alone blows the budget —
    // dropping it would make the log lose the event it was just told about.
    agent._tailChars -= entryChars(agent.tail.shift());
  }
  if (agent._tailChars < 0) agent._tailChars = 0;
}

// Track Task/Workflow tool_use → tool_result as a live pending map (NOT the
// bounded tail, which can't pair a use with its result). Keyed by tool_use_id;
// entries are added on tool_use and removed when the matching tool_result lands.
// Drives the ⋔{n} card indicator + Zoom list of active sub-agents.
function trackSubagentStart(agent, part) {
  if (!SUBAGENT_TOOLS.has(part.name) || typeof part.id !== 'string') return;
  const map = (agent.pendingSubagents ??= new Map());
  // Sweep orphaned entries (subagent whose tool_result never landed) before
  // adding — runs only on a new start, not per frame.
  const cutoff = Date.now() - SUBAGENT_STALE_MS;
  for (const [id, s] of map) if ((s?.startTs ?? 0) < cutoff) map.delete(id);
  map.set(part.id, {
    label: subagentLabel(part.name, part.input),
    type: part.name === 'Workflow' ? 'workflow' : (part.input?.subagent_type || 'agent'),
    startTs: Date.now(),
  });
  capMap(map, PENDING_SUBAGENT_MAX);   // hard ceiling as a backstop
}
function trackSubagentEnd(agent, toolUseId) {
  if (typeof toolUseId === 'string') agent.pendingSubagents?.delete(toolUseId);
}

// 0483: end the background shell jobs a finish notice names, and note each in
// the fleet log. Returns true when a tracked job ended.
// 0485: a record's own time (claude stamps every record), else now. The
// background-job match needs the tool_use time, not the time mc read it: the
// startup replay and a slow tail read records long after they were written.
function recordTs(ev) {
  const t = Date.parse(ev?.timestamp || '');
  return Number.isFinite(t) ? t : Date.now();
}

// 0489/0491: the main turn's own state, from records claude writes. A turn is
// open from its prompt (or any main-thread record after it) until claude's
// turn_duration record, which claude writes after every Stop hook has
// finished. openTools holds the main thread's tool calls that have no result
// yet: Map<tool_use_id, {name, startTs, limitMs}>.
// 0497: ts is the opening record's time. turnStartTs marks when the open
// turn began, so the card's worked time can count the running turn too.
function openMainTurn(agent, ts) {
  if (!agent.mainTurnOpen && Number.isFinite(ts)) agent.turnStartTs = ts;
  agent.mainTurnOpen = true;
}

// ts: the record time of what ended the turn (turn_duration, an interrupt,
// /clear). deriveStatus compares claude's status-file time with it.
function closeMainTurn(agent, ts) {
  agent.mainTurnOpen = false;
  agent.turnStartTs = null;
  agent.openTools?.clear?.();
  if (Number.isFinite(ts)) agent.turnEndTs = ts;
}

// The limit claude enforces on a Bash call, in milliseconds, when the input
// states one. Only Bash: other tools (MCP tools above all) may use a
// `timeout` field in other units. A background call returns at once (its
// result is the launch receipt), so it has no limit to show. No default is
// assumed when the input has none.
function toolLimitMs(name, input) {
  if (name !== 'Bash') return null;
  if (!input || typeof input !== 'object' || input.run_in_background === true) return null;
  const t = input.timeout;
  return Number.isFinite(t) && t > 0 ? t : null;
}

function trackToolOpen(agent, p, ts) {
  if (typeof p?.id !== 'string') return;
  if (!(agent.openTools instanceof Map)) agent.openTools = new Map();
  agent.openTools.set(p.id, { name: String(p.name).slice(0, 60), startTs: ts, limitMs: toolLimitMs(p.name, p.input) });
  // A turn holds a handful of calls; this only guards a transcript that
  // never returns results.
  capMap(agent.openTools, 64);
}

function noteJobEnds(agent, text) {
  const ended = trackJobEnds(agent, text);
  for (const j of ended) {
    pushTail(agent, { kind: 'sys', text: `background job ${j.status || 'ended'}: ${j.label}`.slice(0, 240) });
  }
  // 0486: the same notice ends a background agent (its task-id is the agentId).
  const agentsEnded = trackAgentEnds(agent, text);
  for (const a of agentsEnded) {
    pushTail(agent, { kind: 'sys', text: `background agent ${a.status || 'ended'}: ${a.label}`.slice(0, 240) });
  }
  return ended.length > 0 || agentsEnded.length > 0;
}

// Pull whatever text is in a claude message.content payload. The
// shape varies by event — strings in user events, arrays of
// {type:text|tool_use|...} in assistant events. Returns null when
// there's no surfaceable text.
function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  let text = '';
  for (const p of content) {
    if (typeof p === 'string') text += p;
    else if (p?.type === 'text' && typeof p.text === 'string') text += p.text;
    else if (p?.type === 'thinking' && typeof p.thinking === 'string') text += p.thinking;
  }
  text = text.trim();
  return text || null;
}

// First non-empty line, capped at maxLen. Used for activity preview.
function firstLine(text, maxLen = 200) {
  if (!text) return '';
  const line = text.split('\n').find((l) => l.trim()) || text;
  return line.slice(0, maxLen);
}

// deriveCost — compute a per-turn USD cost from the JSONL
// `assistant.message.usage` block + the model pricing table.
//
// Math:
//   inputPrice          × input_tokens
// + cacheCreationPrice  × cache_creation_input_tokens   (1.25 × inputPrice typical)
// + cacheReadPrice      × cache_read_input_tokens       (0.10 × inputPrice typical)
// + outputPrice         × output_tokens
// all divided by 1_000_000.
//
// Returns 0 (not null) only when usage or modelId is missing, so the
// caller can do `agent.costSession += deriveCost(...)` without guarding.
//
// modelId can be the friendly id ('opus-4.7') OR the CLI model name
// ('claude-opus-4-7') — JSONL events carry the CLI form in
// `message.model` so we accept both.
//
// 0408-M2: an UNKNOWN model no longer prices at $0. $0 silently disabled
// costSession, costCapUSD and dailyBudgetUSD for exactly the newest (most
// expensive) models (a Fable 5.1 turn on the 1.1.13 catalog: $0.00 shown,
// ~$0.51 real). Fall back to the newest same-family rate, flagged
// estimatedPricing (estimatedPricingFor in tui/lib/models.js).
//
// 0519: an advisor call is a second model reading the whole conversation. Its
// tokens are NOT in the top-level usage counts: they sit in
// `usage.iterations[]` as `type: "advisor_message"` with their own `model`.
// They are added here, so every cost path counts them. The main model's own
// iterations (`type: "message"`) are already in the top-level counts.
export function deriveCost(usage, modelId) {
  if (!usage || !modelId) return 0;
  let advisor = 0;
  if (Array.isArray(usage.iterations)) {
    for (const it of usage.iterations) {
      if (it && it.type === 'advisor_message') advisor += priceUsage(it, it.model || modelId);
    }
  }
  return priceUsage(usage, modelId) + advisor;
}

// advisorCost — the advisor part of one usage block alone (0519).
export function advisorCost(usage, modelId) {
  if (!usage || !Array.isArray(usage.iterations)) return 0;
  let advisor = 0;
  for (const it of usage.iterations) {
    if (it && it.type === 'advisor_message') advisor += priceUsage(it, it.model || modelId);
  }
  return advisor;
}

// 0520: a cache write is priced by how long it lives. The models.js rate
// (costPerMTokCacheCreation) is the 5-minute write, 1.25x input. A 1-hour
// write costs 2x input, and Claude Code mostly writes the 1-hour cache.
// claude splits the count in `usage.cache_creation`; without the split every
// write is priced as 5-minute, as before.
export const CACHE_1H_INPUT_MULT = 2;

function priceUsage(usage, modelId) {
  const m = MODELS[modelId] || lookupByCliModel(modelId) || estimatedPricingFor(modelId);
  if (!m) return 0;
  const inTok = usage.input_tokens || 0;
  const ccAll = usage.cache_creation_input_tokens || 0;
  const cc1h = Math.min(ccAll, Number(usage.cache_creation?.ephemeral_1h_input_tokens) || 0);
  const ccTok = ccAll - cc1h;
  const crTok = usage.cache_read_input_tokens || 0;
  const outTok = usage.output_tokens || 0;
  return (
    inTok  * (m.costPerMTokIn || 0) +
    ccTok  * (m.costPerMTokCacheCreation || (m.costPerMTokIn || 0) * 1.25) +
    cc1h   * (m.costPerMTokIn || 0) * CACHE_1H_INPUT_MULT +
    crTok  * (m.costPerMTokCacheRead     || (m.costPerMTokIn || 0) * 0.10) +
    outTok * (m.costPerMTokOut || 0)
  ) / 1_000_000;
}

function lookupByCliModel(cliModel) {
  for (const m of Object.values(MODELS)) {
    if (m.cliModel === cliModel) return m;
  }
  return null;
}

// parseEvent — interpret one JSONL event and mutate agent state.
// Returns true if anything material changed (caller should emit
// 'change' if true). Unknown/noise events return false silently.
//
// Mutations are confined to fields that agent.toJSON() exposes, so
// the existing 100+ UI read sites keep working unchanged. Match the
// stream-json #handle() contract from agent.mjs so swap is
// behavior-preserving.
export function parseEvent(ev, agent) {
  if (!ev || typeof ev !== 'object' || !ev.type) return false;
  // 0515: every record goes to the session-health accumulator first. A side
  // effect only, and it never throws (noteHealth catches).
  noteHealth(agent, ev);

  // Noise we intentionally drop: ai-title, last-prompt, attachment,
  // file-history-snapshot, queue-operation, agent-name, and anything unknown.
  // (0483: queue-operation and queued_command attachments are read for one
  // thing only, background-job finish notices, just below — still without
  // touching the clocks.)
  // CRITICAL (0394): noise must return BEFORE the clock bumps below. The old
  // order bumped lastConnectorTs on every line — so a metadata write (bridge
  // marker, title refresh) HOURS after a turn ended made the connector look
  // "fresher" than the Stop hook, and the idle-branch arbitration handed the
  // card back to a stale connector 'working' (gtm-gov-miner, 2026-08-29:
  // idle session showed WORKING after a 17:23 title touch vs a 16:52 Stop).
  // 0483: claude was busy when a background job finished, so the notice was
  // queued: a queue-operation record, repeated as a queued_command
  // attachment. Read the finish from either one. Both record types are
  // otherwise noise, so this returns BEFORE the clock bumps (0394).
  if (ev.type === 'queue-operation') return noteJobEnds(agent, ev.content);
  // 0498: the MCP tool and skill listings are attachments too. They update the
  // session's facts only, so they also return before the clock bumps.
  if (ev.type === 'attachment') {
    if (ev.attachment?.type === 'queued_command') return noteJobEnds(agent, ev.attachment.prompt);
    return applyFact(agent, ev);
  }

  // 0505: an Edit or Write result carries its patch; keep it for the changes
  // tab. A side effect only: what the user record reports is unchanged.
  if (ev.type === 'user' && ev.toolUseResult && typeof ev.toolUseResult === 'object') applyFact(agent, ev);

  const handler = {
    'user': handleUser,
    'assistant': handleAssistant,
    'system': handleSystem,
    'permission-mode': handlePermissionMode,
  }[ev.type];
  if (!handler) return false;

  // 0399: client-side records never start a turn — no hooks fire, so no Stop
  // will ever clear a status they fabricate. Local slash commands (/model,
  // /compact, …) land as user events opening with <command-name> /
  // <local-command-caveat> / <local-command-stdout>, and claude's paired
  // synthetic echo is an assistant record with model:"<synthetic>" (its
  // stop_reason "stop_sequence" hits the mid-turn else branch → 'working',
  // pinned forever: bluearch-website 2026-09-01, auto-job-applier 2026-09-09;
  // the echo would also clobber resolvedModel with "<synthetic>"). Same
  // principle as the 0394 gate above — return BEFORE the clock bump so noise
  // can't out-fresh a real Stop hook. /clear is the exception (reset semantics
  // in handleUser). A skill command that DOES start a turn still shows working
  // via its UserPromptSubmit hook (hooked) or the PTY scraper (legacy).
  if (ev.type === 'assistant' && ev.message?.model === '<synthetic>') return false;
  if (ev.type === 'user' && !Array.isArray(ev.message?.content)) {
    const text = extractMessageText(ev.message?.content);
    if (text && /^\s*<(?:command-name|local-command-caveat|local-command-stdout)\b/.test(text)
        && !/<command-name>\s*\/clear\b/.test(text)) {
      const cmd = text.match(/<command-name>\s*(\/[^\s<]+)/)?.[1];
      if (cmd) pushTail(agent, { kind: 'sys', text: `local command: ${cmd}` });
      // 0439: the line still reports claude's current mode — keep it.
      const modeChanged = applyPermissionMode(agent, ev.permissionMode);
      return Boolean(cmd) || modeChanged;
    }
  }

  // 0474: the summary claude writes after a compaction is a user record too
  // (isCompactSummary, plain-string content), but nobody typed it. claude
  // ≥2.1.29x compacts idle sessions on its own ("Compacted while idle, before
  // the prompt cache expired"), with no turn and so no Stop hook after it —
  // reading the summary as a prompt pinned idle cards to WORKING for hours
  // (outbound-orchestrator, gtm-gov-miner, 2026-10-15). Same skip as 0399.
  if (ev.type === 'user' && ev.isCompactSummary) {
    return applyPermissionMode(agent, ev.permissionMode);
  }

  agent.lastEventTs = Date.now();
  // 0229-fix: JSONL-only activity clock. lastEventTs above is also bumped by
  // spawn, send, resume and auto-restart (and, on Cursor slots only, by every
  // PTY byte; 0450 stopped claude PTY bytes from bumping it). This one
  // advances ONLY on a status-bearing JSONL event (comment fixed in 0467). toJSON()'s hook-vs-connector freshness merge
  // compares against THIS, so terminal chatter can't keep the connector looking
  // "fresher" than a real Stop hook and pin an idle card to 'working'.
  agent.lastConnectorTs = Date.now();

  return handler(ev, agent);
}

function handleUser(ev, agent) {
  // 0439: every user line claude writes carries the session's CURRENT
  // permission mode (`permissionMode`), so a Shift+Tab inside claude reaches
  // mc here even when no permission-mode record follows. Applied before the
  // tool_result / prompt split; a mode change alone still counts as a change.
  const modeChanged = applyPermissionMode(agent, ev.permissionMode);
  return handleUserContent(ev, agent) || modeChanged;
}

function handleUserContent(ev, agent) {
  const content = ev.message?.content;

  // Tool results land as user events with array content carrying
  // {type:'tool_result', tool_use_id, content}. Surface those as
  // 'sys' entries so Ctrl+T sees the round-trip.
  if (Array.isArray(content)) {
    let changed = false;
    let interrupted = false;
    let jobsEnded = false;
    for (const p of content) {
      // 0483: a finish notice delivered as a text block of a user record.
      if (p?.type === 'text' && noteJobEnds(agent, p.text)) jobsEnded = true;
      if (p?.type === 'tool_result') {
        // 0486: keep the Agent call's label for a background launch receipt.
        const pendingSub = agent.pendingSubagents?.get(p.tool_use_id);
        trackSubagentEnd(agent, p.tool_use_id);
        agent.openTools?.delete?.(p.tool_use_id); // 0491
        const text = typeof p.content === 'string'
          ? p.content
          : Array.isArray(p.content) ? p.content.map(c => c.text || '').join('\n') : '';
        // 0408-P4: an Esc interrupt is recorded as a tool_result whose content
        // starts with '[Request interrupted by user' — and NO Stop hook ever
        // fires for it (0 of 24 recorded interrupts saw a Stop within 10s).
        // Without this the card read WORKING while claude sat idle until the
        // next prompt or the 60s idle_prompt; un-hooked sessions went STUCK.
        if (/^\s*\[Request interrupted by user/.test(text)) interrupted = true;
        // 0483: a Bash call that went to the background. Only the receipt
        // that OPENS the result counts, and only for a call seen as Bash.
        trackJobStart(agent, p.tool_use_id, text, recordTs(ev));
        // 0486: an Agent call whose receipt says it went to the background.
        if (pendingSub) trackAgentLaunch(agent, text, pendingSub, recordTs(ev));
        pushTail(agent, {
          kind: 'sys',
          text: `← tool_result ${p.is_error ? '(error)' : ''}\n${text.slice(0, 4000)}`,
          preview: `← tool_result ${p.is_error ? '(error)' : ''} ${text.slice(0, 160).replace(/\s+/g, ' ')}`,
        });
        changed = true;
      }
    }
    if (changed) {
      // A tool_result means claude received what it was blocked on — either a
      // tool's output OR the user's answer to AskUserQuestion / a plan
      // approval — and is now processing it, i.e. working again. Without this,
      // a card sat on 'waiting' (INPUT) from when the question was asked until
      // claude's NEXT assistant record landed — observed ~14s of stale "INPUT
      // shows after I already answered". Clearing awaitingPrompt drops the
      // chips at the same instant.
      // 0408-P4 exception: an interrupt tool_result ENDS the turn — claude
      // will not act on it; the session is back at the prompt.
      agent.status = interrupted ? 'idle' : 'working';
      // 0489: an interrupt ends the turn with no turn_duration after it.
      if (interrupted) closeMainTurn(agent, recordTs(ev)); else openMainTurn(agent, recordTs(ev));
      agent.awaitingPrompt = null;
      if (interrupted && agent.hookStatus != null) {
        // The interrupt is the Stop that never fires: no Stop hook followed
        // any of the 24 recorded interrupts, so the hook channel stays
        // sticky-'working' (PreToolUse with no Stop) and ptyAgent's merge
        // keeps the card WORKING forever. Write the idle the missing Stop
        // would have written. Guarded on hookStatus != null so an un-hooked
        // session is never flipped into hooked mode by a transcript event.
        agent.hookStatus = 'idle';
        agent.hookStatusTs = Date.now();
      }
    }
    return changed || jobsEnded;
  }

  // Plain user prompt.
  const text = extractMessageText(content);
  if (!text) return false;

  // 0483: claude was idle when a background job finished, so the notice
  // arrives as a user record and starts a turn. End the job; the record is
  // still read as a prompt below, as before.
  noteJobEnds(agent, text);

  // /clear resets the conversation. It arrives as a user message wrapped in
  // `<command-name>/clear</command-name>` (the local_command system event only
  // carries stdout, so it can't be detected there). Reset the ctx gauge AND the
  // per-session consumption summaries: a clear starts a fresh conversation, so
  // in/out/cost no longer describe what's on screen and re-accumulate from 0 on
  // the next turn. Lifetime totals survive only a proper quit+save, never /clear.
  if (/<command-name>\s*\/clear\b/.test(text)) {
    agent.context = 0;
    agent.tokensIn = 0;
    agent.tokensCacheRead = 0;
    agent.tokensOut = 0;
    agent.costSession = 0;
    agent.pendingSubagents?.clear();
    // Drop the per-message usage-dedup map so it can't grow unbounded across many
    // /clears in one process, and reset the throughput rate for the fresh convo.
    agent._usageByMsg?.clear?.();
    agent.lastTokRate = 0;
    agent.activity = '';
    agent.status = 'idle';
    closeMainTurn(agent, recordTs(ev)); // 0489
    agent.unreadSince = 0; // 0492: nothing left to read in a cleared conversation
    agent.awaitingPrompt = null; // 0390: fresh conversation — no pending ask
    pushTail(agent, { kind: 'sys', text: 'context cleared (/clear)' });
    return true;
  }

  pushTail(agent, { kind: 'user', text: text.slice(0, 8000), preview: firstLine(text, 240) });
  agent.messageCount = (agent.messageCount || 0) + 1;
  agent.status = 'working';
  openMainTurn(agent, recordTs(ev)); // 0489
  // 0390: a plain user message IS the human acting — an ask answered by
  // TYPING (or dictation committed on ⏎, or an Esc-then-type) lands here as
  // a user event with NO tool_result, so the tool_result clear never fires
  // and the stale prompt pinned INPUT? while claude worked (focus-duck
  // repro, 2026-08-28). Any pending prompt is moot once the user speaks.
  agent.awaitingPrompt = null;
  agent.activity = firstLine(text, 200);
  return true;
}

function handleAssistant(ev, agent) {
  const msg = ev.message;
  if (!msg) return false;
  let changed = false;

  // Resolved model name — claude reports the resolved cli model in
  // every assistant event. Capture on the first one so the card can
  // surface alias drift.
  if (msg.model && agent.resolvedModel !== msg.model) {
    agent.resolvedModel = msg.model;
    changed = true;
  }

  // 0489: a main-thread assistant record means the main turn is running. A
  // turn_duration written mid-work (0198) is undone by the next record.
  if (!ev.isSidechain) openMainTurn(agent, recordTs(ev));

  const parts = Array.isArray(msg.content) ? msg.content : [];
  // Track the last assistant text in this message so an end_turn can be
  // classified as a question/needs-input prompt (→ 'waiting') below.
  let lastText = '';
  // A human-blocking tool_use (AskUserQuestion / ExitPlanMode) means claude
  // is BLOCKED on the user even though stop_reason is 'tool_use', not
  // 'end_turn'. When set, it overrides the working/idle logic → 'waiting'.
  let blockingPrompt = null;
  for (const p of parts) {
    if (p.type === 'text' && p.text) {
      const text = p.text;
      lastText = text;
      pushTail(agent, {
        kind: 'asst',
        text: text.slice(0, 8000),
        preview: firstLine(text, 240),
      });
      agent.activity = firstLine(text, 200);
      changed = true;
    } else if (p.type === 'thinking' && p.thinking) {
      pushTail(agent, {
        kind: 'think',
        text: p.thinking.slice(0, 8000),
        preview: firstLine(p.thinking, 240),
      });
      changed = true;
    } else if (p.type === 'tool_use' && typeof p.name === 'string') {
      const summary = summarizeToolInput(p.name, p.input);
      pushTail(agent, { kind: 'tool', tool: p.name, text: summary });
      agent.activity = `${p.name}: ${summary}`.slice(0, 200);
      trackSubagentStart(agent, p);
      if (!ev.isSidechain) trackToolOpen(agent, p, recordTs(ev)); // 0491
      // 0483: pair a Bash call with its background-start receipt, and end a
      // job that TaskStop names (a stop leaves no finish notice).
      noteBashUse(agent, p, recordTs(ev));
      trackJobStop(agent, p);
      // Does this tool block on the user? (AskUserQuestion / ExitPlanMode)
      const tp = promptFromToolUse(p.name, p.input);
      if (tp) blockingPrompt = tp;
      // TodoWrite snapshot — same shape as the stream-json branch
      // in agent.mjs.
      if (p.name === 'TodoWrite' && Array.isArray(p.input?.todos)) {
        agent.todos = p.input.todos
          .filter((t) => t && typeof t.content === 'string')
          .map((t) => ({
            content: String(t.content).slice(0, 200),
            status: t.status === 'in_progress' || t.status === 'completed' ? t.status : 'pending',
            activeForm: typeof t.activeForm === 'string' ? t.activeForm.slice(0, 200) : '',
          }));
      }
      changed = true;
    }
  }

  // Token + cost accounting from `usage`. JSONL events carry the
  // same shape as stream-json (`input_tokens`, `cache_creation_input_tokens`,
  // `cache_read_input_tokens`, `output_tokens`).
  const u = msg.usage;
  if (u) {
    // Fresh input (input + cache_creation) is counted separately from cache
    // reads: cache_read_input_tokens re-counts the same context window on every
    // message, so folding it into tokensIn inflates the headline ~100x.
    const incIn    = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    const incCache = u.cache_read_input_tokens || 0;
    const incOut   = u.output_tokens || 0;
    const incCost  = deriveCost(u, msg.model);
    // De-dupe by message.id. Claude Code persists MULTIPLE JSONL lines for a
    // single assistant message (streaming snapshots share `message.id` but each
    // gets a fresh line uuid). Summing every record over-counted tokens AND cost
    // ~3.5x on real sessions (measured: 346 records / 142 unique messages, in↓
    // 4.8M vs true 1.38M). Apply only the DELTA vs what this message.id has
    // already contributed, so each message lands its FINAL usage exactly once —
    // correct for identical duplicates and for partial→final growth alike.
    const mid = msg.id;
    if (mid) {
      if (!agent._usageByMsg) agent._usageByMsg = new Map();
      const p = agent._usageByMsg.get(mid) || { in: 0, cache: 0, out: 0, cost: 0 };
      const dIn = incIn - p.in, dCache = incCache - p.cache, dOut = incOut - p.out, dCost = incCost - p.cost;
      agent.tokensIn        = (agent.tokensIn        || 0) + dIn;
      agent.tokensCacheRead = (agent.tokensCacheRead || 0) + dCache;
      agent.tokensOut       = (agent.tokensOut       || 0) + dOut;
      agent.costSession     = (agent.costSession     || 0) + dCost;
      // Throughput (tok/min) is FRESH work only: dIn (input + cache_creation) +
      // dOut. cache_read is EXCLUDED — it re-counts the whole cached context on
      // every message (~100-200k), so folding it in inflated the rate ~100×
      // (a routine turn read as "more than the model's entire context window per
      // minute"). Same reasoning the headline uses to keep cache reads out of tokensIn.
      if (dIn + dOut !== 0) updateSpark(agent, dIn + dOut);
      agent._usageByMsg.set(mid, { in: incIn, cache: incCache, out: incOut, cost: incCost });
      // Bound the dedup map by FIFO (oldest message.id first). Safe for the dedup
      // because every streaming snapshot for one message arrives within the same
      // turn (seconds) — a mid is finalized long before 512 newer ids accumulate,
      // so an entry that could still receive a duplicate line is never evicted.
      capMap(agent._usageByMsg, USAGE_BY_MSG_MAX);
    } else {
      // No message.id (shouldn't occur for assistant records) — additive
      // fallback rather than dropping the usage.
      if (incIn)    agent.tokensIn        = (agent.tokensIn        || 0) + incIn;
      if (incCache) agent.tokensCacheRead = (agent.tokensCacheRead || 0) + incCache;
      if (incOut)   agent.tokensOut       = (agent.tokensOut       || 0) + incOut;
      agent.costSession = (agent.costSession || 0) + incCost;
      updateSpark(agent, incIn + incOut);   // fresh throughput only — cache reads excluded (see above)
    }
    // Context = the live conversation window, which is ONLY the main thread.
    // Sub-agent (Task) turns carry `isSidechain:true` and their own, smaller
    // `usage` — letting one overwrite agent.context makes the ctx gauge dive to
    // the sub-agent's size mid-turn. `=` overwrite (not +=), so duplicate records
    // just re-set the same value — no dedup needed here.
    if (!ev.isSidechain && u.input_tokens != null) agent.context = incIn + incCache;
    // TODO(dedup-tail): the same duplicate records also re-push assistant text /
    // tool rows to the tail (triplicate fleet-log lines on real sessions). Guard
    // the tail pushes on the same message.id — deferred to keep this fix scoped
    // to the token/cost accounting the user reported.
    changed = true;
  }

  // stop_reason='end_turn' means the turn finished. But "finished" splits
  // two ways: claude answered (→ 'idle'), or claude asked the user a
  // question / posed an option list and is BLOCKED on their reply
  // (→ 'waiting', a.k.a. needs-input). Without this, the PTY pipeline only
  // ever produced working/idle/error and the 'waiting' state never showed
  // on a card. detectPrompt is the same conservative classifier the
  // stream-json path uses (agent.mjs); awaitingPrompt is stored so the
  // Zoom modal can render selectable chips. tool_use (no end_turn) means
  // claude wants to run another tool — stay 'working'.
  if (blockingPrompt) {
    // A tool that blocks on the user (e.g. AskUserQuestion) — claude is
    // 'waiting', not 'working', even though this isn't an end_turn.
    agent.awaitingPrompt = blockingPrompt;
    agent.awaitingPromptTs = Date.now();
    agent.status = 'waiting';
  } else if (msg.stop_reason === 'end_turn') {
    const prompt = detectPrompt(lastText);
    agent.awaitingPrompt = prompt || null;
    if (prompt) agent.awaitingPromptTs = Date.now();
    agent.status = prompt ? 'waiting' : 'idle';
  } else {
    // Mid-turn continuation (tool_use / streaming segment) — claude is
    // demonstrably not blocked on a prompt, so drop any stale one. Belt-and-
    // suspenders for the 0384 waiting-override in ptyAgent.toJSON(): a prompt
    // that somehow missed its tool_result clear must not pin 'waiting'.
    agent.awaitingPrompt = null;
    agent.status = 'working';
  }
  return changed;
}

function handleSystem(ev, agent) {
  const sub = ev.subtype;
  if (sub === 'api_error') {
    // A JSONL api_error is claude's TRANSIENT-retry signal: it carries
    // retryAttempt/maxRetries and a cause code (ECONNRESET, overloaded, …)
    // and claude keeps working through the retry. Flipping the card to a
    // terminal 'error' on every one of these made active sessions flash red
    // while they were merely retrying (user-reported; 1200+ transient
    // ECONNRESETs seen across the on-disk session logs). Stay 'working'
    // until retries are actually exhausted; genuine terminal failure surfaces
    // separately via PTY exit → ptyAgent.#onExit (auto-restart, then 'error').
    const attempt = Number(ev.retryAttempt) || 0;
    const max = Number(ev.maxRetries) || 0;
    const code = ev.error?.cause?.code || ev.cause?.code || ev.error?.type || '';
    // Track api-error rate so the fleet header can show a "N retrying (api)"
    // heartbeat — transport noise (ECONNRESET/502) that claude auto-retries,
    // so the user reads it as retrying, not as failed work.
    agent.apiErrorCount = (agent.apiErrorCount || 0) + 1;
    agent.lastApiErrorTs = Date.now();
    if (max > 0 && attempt >= max) {
      // Retries exhausted — a real, terminal error. Red 'err' line + errored card.
      pushTail(agent, {
        kind: 'err',
        text: `api error${code ? ' · ' + code : ''} — retries exhausted (${attempt}/${max})`,
      });
      agent.status = 'error';
    } else {
      // Still retrying — claude is alive and working. Emit a CALM 'sys' line, not
      // a red 'err' one: a transient ECONNRESET/overload claude auto-retries isn't
      // failed work, and painting every one red flooded the log with alarming
      // "api error" lines (1200+ ECONNRESETs seen in a single session). The retry
      // also shows in the activity line so the card explains the slowdown.
      pushTail(agent, {
        kind: 'sys',
        text: `api retry${code ? ' · ' + code : ''}${attempt ? ` (${attempt}/${max || '?'})` : ''}`,
      });
      agent.status = 'working';
      agent.activity = `retrying api · ${code || 'error'} ${attempt || '?'}/${max || '?'}`.slice(0, 200);
    }
    return true;
  }
  if (sub === 'turn_duration') {
    // claude marks the end of a turn with this; align status to idle
    // so the card doesn't sit on 'working' forever. Per-call boundary —
    // matches the `result` event on the stream-json pipeline, so this
    // is the canonical turnCount increment point on the PTY path.
    agent.turnCount = (agent.turnCount || 0) + 1;
    agent.status = 'idle';
    // 0497: the card's ⧗ is the sum of these durations (time claude worked).
    applyFact(agent, ev);
    // 0489: claude writes this after every Stop hook has finished, so the main
    // turn is over here, not at mc's own Stop hook (which runs first).
    const ts = recordTs(ev);
    closeMainTurn(agent, ts);
    // 0492: a reply the user has not opened yet. A record older than the last
    // time the user opened the slot (or than this agent object, for the
    // startup replay) was already seen; a tailer restart replays those too.
    if (ts > (agent.seenTs || agent.spawnedAt || 0)) agent.unreadSince = ts;
    return true;
  }
  if (sub === 'compact_boundary') {
    // /compact summarized the conversation — context just dropped sharply. We
    // don't know the post-compact size until the next turn's `usage`, so reset
    // the ctx gauge to 0 now (it self-corrects on the next turn) rather than
    // leaving it pinned at the stale pre-compact value. `agent.context` is the
    // ONLY source of the ctx bar (set from usage.input_tokens elsewhere), so
    // without this the bar didn't move on /compact.
    const pre = ev.compactMetadata?.preTokens;
    agent.context = 0;
    // 0498: claude re-sends its full tool and skill listings after this.
    applyFact(agent, ev);
    pushTail(agent, { kind: 'sys', text: `context compacted${pre ? ` (was ${Math.round(pre / 1000)}k)` : ''}` });
    return true;
  }
  if (sub === 'local_command' && ev.content) {
    // The user ran a slash or `!`-shell command inside claude.
    // Surface so the FleetLog has visibility.
    const raw = typeof ev.content === 'string' ? ev.content : JSON.stringify(ev.content);
    pushTail(agent, { kind: 'sys', text: `! ${raw.slice(0, 4000)}` });
    // NOTE: /clear is NOT detected here. This `local_command` system event's
    // `content` is only the command's STDOUT (`<local-command-stdout>…`), never
    // the command name. /clear arrives as a `type:"user"` message wrapped in
    // `<command-name>/clear</command-name>` and is handled in handleUser().
    return true;
  }
  // stop_hook_summary and away_summary are housekeeping; ignore.
  return false;
}

function handlePermissionMode(ev, agent) {
  return applyPermissionMode(agent, ev.permissionMode);
}

// applyPermissionMode — 0439. The transcript is untrusted: only a mode claude
// accepts is applied (an arbitrary string would be saved by sessionStore and
// passed to `claude --permission-mode` on the next resume). Returns true when
// agent.permissionMode moved.
function applyPermissionMode(agent, value) {
  const mode = knownClaudeMode(value);
  if (!mode || agent.permissionMode === mode) return false;
  agent.permissionMode = mode;
  pushTail(agent, { kind: 'sys', text: `permission mode → ${mode}` });
  return true;
}

// reportedPermissionMode(ev) — 0439: the known claude mode a transcript record
// reports, or null. sessionFileTailer's prime uses it to tell which replayed
// records reported a mode.
export function reportedPermissionMode(ev) {
  if (ev?.type !== 'user' && ev?.type !== 'permission-mode') return null;
  return knownClaudeMode(ev.permissionMode);
}
