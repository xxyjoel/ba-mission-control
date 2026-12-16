<h1 align="center">BlueArch Mission Control</h1>

<p align="center">
  <strong>Run a fleet of Claude Code agents. Know what every one of them costs.</strong><br>
  A keyboard-first terminal TUI for <strong>real</strong> <code>claude</code> CLI agents —
  10 slots by default (the setting goes up to 64), every conversation saved and brought back
  with one command, with spend measured per session and limits that refuse new work once reached.
  Each session shows exactly whose turn it is, a health score, and its own power, CPU and memory.<br>
  No GUI. No Electron. No prefix keys.
</p>

<p align="center">
  Designed and built by <a href="https://www.bluearch.io"><strong>BlueArch</strong></a>,
  a cloud governance and efficiency company.<br>
  <em>We make the cost of running software visible and controllable. This is that, for AI development.</em>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg"></a>
  <a href="https://www.npmjs.com/package/@bluearch/mission-control"><img alt="npm" src="https://img.shields.io/npm/v/@bluearch/mission-control.svg"></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg">
  <img alt="Platform: macOS | Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey.svg">
  <img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg">
</p>

<p align="center">
  <!-- Generated with VHS: `vhs tapes/hero.tape`. Absolute raw URL so it also renders on npmjs.com. -->
  <img alt="Mission Control demo" src="https://raw.githubusercontent.com/xxyjoel/ba-mission-control/main/assets/hero.gif" width="800">
</p>

This is not a mockup. Every session is a real `claude` CLI process in its own
pseudo-terminal. Tokens, context and git status are read from claude's own session
files and from `git` itself; cost is computed from those measured token counts against
a published per-model rate table, and a rate we have not verified is marked as an
estimate on the card rather than quietly presented as fact. Mission Control stores
nothing off your machine and reports nothing to us: **no telemetry, no analytics, no
BlueArch account, and nothing listening on a port.** `btop` × `lazygit` aesthetic, built on
[Ink](https://github.com/vadimdemedes/ink) (React for terminals) with **no build step**.

## What it does

**Bring the whole fleet back.** Close the terminal, reboot, come back tomorrow —
`:resume-all` restarts every session that was open, each one reattached to its own
conversation through `claude --resume`, in its own folder and branch, on the model it
was using, with the tokens and dollars it had already spent carried forward. Not empty
terminals in the right directories. The actual conversations.

**See the bill while it runs.** The header shows what Claude cost this plan week,
against a weekly budget you set. Anthropic gives no dollar figure for a plan, only the
plan %, and that counts every device and cloud task on the account. mc recounts this
Mac's spending from claude's saved conversations and learns the dollars per plan point
from it. The header then shows `≈$X`, an estimate for the whole account.
Each session's own cost is in its details tab (zoom, in the grid layout): by model,
with sub-agents and advisor calls counted once each.

**Stop a runaway agent, don't just watch it.** `:cap <slot> <usd>` refuses to send
another message once a session reaches its limit. `:budget <usd>` refuses new launches,
resumes, `:clear` / `:restart` and `:cr` once today's Claude Code spending on this Mac
reaches its daily figure. Both act on the
next message or launch: a turn that is already running finishes, so the final total can
end up a little past the figure. These refuse work; they do not just report it afterwards.

**Know whose turn it is.** Status comes from the state Claude Code writes about
itself and from its hooks. mc does not guess from a quiet pane or from claude's
text. Each card's last row says what the session needs:

- `needs approval` (red) or `needs input` (yellow): claude is waiting on you.
  Answer with one key from the grid.
- `new reply · read it →` (light orange): claude finished a turn you have not
  read yet.
- `your turn →` (green): claude is idle and nothing runs in the background.
- `check back`: work is still running, in the turn or in the background.
- `Bash · 8m of 10m`: a long tool call shows its own clock, not a guess that it
  is stuck.

Nothing that is still running ever reads green. Shell jobs and agents a session
left running in the background show on its card with their age.

**Watch the fleet and one session side by side.** The side layout puts compact
cards on the left and the selected session's live claude screen beside them.
`↵` types into it and `Ctrl+Q` steps back. The header is one row. Settings, New
Session, `:repos` and the shell open as pop-ups in front of the cards.

**See what each session costs your Mac.** From 180 columns, a power column shows
each session's energy, CPU and memory. Above it are the Mac's watts, CPU, memory,
compression and swap, and the 10 apps and services using the most energy. CPU
and memory refresh every second; the apps and sessions every second on mains
power and every 5 s on battery. On a Mac, mc reads all of it itself, with no
root and no extra app.

**Details and diffs for every session.** The details tab lists the processes and
listening ports under a session, its MCP servers and its background jobs, and
stops a port a finished session left open (`x`, then `y`). The changes tab lists
the folder's changed files from git, with lines added and removed, and shows the
diff beside the list.

**A health score for every session.** mc scores each session from its own
transcript: stuck loops, failed tools, token efficiency and how the prompts are
going. The 0–100 score and its trend sit on every card. Nothing extra to
install.

**A shell beside your agents.** `!` (Shift+1) opens a shell in a pop-up over the
fleet. Opened from a card, it moves to that session's folder. It keeps its
history and folder between uses. Run `git`, sign in to your cloud, or look at
the files an agent is changing, without leaving mc.

**Find the agents you forgot you were paying for.** `:bg` lists the conversations
claude is running outside your fleet — the ones a force-closed terminal left behind,
still open, still holding a session id you cannot resume. Measured on one machine:
six of them, the oldest blocked for 9.8 days, together holding 1875 MB across 13
processes. Two keystrokes clears one.

**Nothing leaves your machine.** No analytics, no account with us, no service
listening on a port. The tool ships five runtime dependencies and none of them is an
HTTP client or an analytics SDK.

## Who this is for

- **macOS or Linux developers using [Claude Code](https://claude.com/claude-code)** who run
  more than one agent at a time and lose track of which one needs them.
- People who want **fleet-level awareness** — cost, context pressure, sub-agent
  fan-out, stuck detection, approval prompts — without babysitting each tab.
- Terminal-first, keyboard-first users who'd rather not run a GUI app or Electron.
- Anyone who wants their agent tooling to be **open source and self-hosted** —
  auditable, local-first, and yours to theme.

## Why not tmux or cmux?

Mission Control isn't a generic multiplexer or a native app — it's a purpose-built
TUI that *understands* Claude Code agents. It happily runs **alongside** tmux and
over SSH.

Each row below describes what the three tools document about themselves; the
Mission Control column is the one we can prove from this repository.

| | **tmux** | **[cmux](https://github.com/manaflow-ai/cmux)** | **Mission Control** |
|---|:---:|:---:|:---:|
| What it is | terminal multiplexer | native macOS GUI app | terminal TUI |
| Runs anywhere (SSH, any terminal) | ✅ | local macOS | ✅ |
| Purpose-built for Claude Code agents | ❌ | ✅ | ✅ |
| Per-agent cost / context / token tracking | ❌ | ❌ | ✅ |
| Sub-agent fan-out awareness (`⋔`) | ❌ | ❌ | ✅ |
| Approval / permission routing | ❌ | partial | ✅ |
| Resume all active sessions | ❌ | ❌ | ✅ |
| Broadcast slash commands to all agents | ❌ | ❌ | ✅ |
| No prefix keys, zero config to start | ❌ | ✅ | ✅ |
| No GUI / no Electron | ✅ | native (no Electron) | ✅ |
| Open source & self-hosted | ✅ | ✅ | ✅ |

## Quick start

Requires **Node 20+** and platform build tools for the PTY layer (macOS:
Xcode Command Line Tools; Linux: `build-essential`).

```sh
# Run it now, no install:
npx @bluearch/mission-control

# …or install the `mc` command globally:
npm install -g @bluearch/mission-control
mc
```

> **npm ≥ 11.19 (allow-scripts):** newer npm blocks packages' install scripts
> until you allowlist them. mc self-heals at boot if its postinstall was
> skipped, but for a fully clean install allow the three that matter once:
> `npm config set allow-scripts=@bluearch/mission-control,node-pty,esbuild --location=user`
> (mc fixes node-pty's spawn-helper permissions; node-pty builds its native
> PTY binding; esbuild fetches the binary `tsx` runs on.)

> Installing from the repo also works (`npx github:xxyjoel/ba-mission-control`)
> and tracks `main` instead of the released version. A Homebrew tap is planned.

Prefer to hack on it? See [From source](#from-source) below and
[CONTRIBUTING.md](./CONTRIBUTING.md).

## Themes

<p align="center">
  <img alt="Cycling themes live — Tokyo Night, Gruvbox, Catppuccin, Amber, Matrix" src="https://raw.githubusercontent.com/xxyjoel/ba-mission-control/main/assets/themes.gif" width="800">
</p>

Seven built-in palettes ship out of the box — **BlueArch** (default), Tokyo Night,
Gruvbox Dark, Catppuccin Mocha, Solarized Dark, Amber (CRT), and the
green-phosphor **Matrix** theme. Switch live with `:theme <name>` (e.g.
`:theme matrix`) or in Settings → Colors. Self-hosted means it's yours to
re-theme — palettes live in `tui/lib/themes.js`.

The selected card's border is white in every theme (the theme's own white:
cream on Amber, pale green on Matrix). White is never a status color, so the
card you are on cannot be mistaken for a WORKING (cyan), waiting (yellow) or
done (green) card.

## Requirements

- macOS (uses POSIX signals for pause/resume — Linux works too; Windows untested)
- Node 20+
- `claude` CLI on `$PATH` (Claude Code 2.x). Verify with `claude --version`.
- A signed-in account — either `ANTHROPIC_API_KEY`, or a stored OAuth
  session from `claude auth login`. Mission Control runs `claude auth
  status` on startup and prints the account it found:

  ```
  [mc] claude: 2.1.142 (Claude Code)
  [mc] auth · you@example.com · max plan · claude.ai
  ```

  The same info shows on the dashboard (`D`) and
  can be re-probed at any time with `:whoami` (alias `:auth`). If the
  banner says `not signed in`, quit and run `claude auth login`.
- `git` on `$PATH`
- A terminal that supports 24-bit color + Unicode box-drawing (modern macOS
  Terminal / iTerm2 / Alacritty / Ghostty / wezterm all qualify)

## From source

For contributors, or to run the latest `main`:

```sh
git clone https://github.com/xxyjoel/ba-mission-control.git
cd ba-mission-control
npm install
npm start
```

The TUI takes over the terminal. To leave, press `q` (or `Ctrl-C`).

After `npm install`, you can also invoke the bin directly:

```sh
./bin/mc.mjs
```

…or link the `mc` command globally:

```sh
npm link
mc
```

**Scrolling back through output.** In the Zoom view press `Ctrl+F` to enter
scroll mode, then `w`/`s` for a line, `f`/`b` for half a page, `g` for the top
and `G` to return to the live output. In the `!` shell overlay use `PageUp` and
`PageDown`; typing anything returns you to the live output. Both views hold
your place while the session keeps printing, and both are limited by the
5,000 rows of history each session keeps — scroll past that and you are
clamped to the oldest row still held.

Configurable env vars:

| Var            | Default        | Effect |
| -------------- | -------------- | ------ |
| `CLAUDE_BIN`   | `claude`       | Path to the `claude` CLI |
| `REPO_PARENTS` | see `server/repos.mjs` | Colon-separated parent dirs scanned for the New Session repo picker. Recursive to depth 3. Overridden by a folder chosen in-app via `:repos` (which persists to settings). |
| `MC_MOCK`      | _unset_        | Fixture name (e.g. `approval-request`) — when set, every launched session replays a JSONL fixture from `server/fixtures/` instead of spawning a real `claude` subprocess. Use for deterministic Zoom UX iteration without API spend. |
| `MC_STATUS_DIR` | `~/.local/state/claude-mc/status` | Absolute path for the per-session hook status files. mc passes it to claude so the hook writes where mc reads. Used by the real-claude tests. |
| `MC_NO_TOP`    | _unset_        | `1` stops mc from running `top` for the power column. The column then shows no apps section, and the sessions' numbers come from the 10 s process scan. The test runner sets it. |
| `MC_HEAP_LOG`  | _unset_        | When set, logs memory (rss/heap) + per-structure counts every 60 s to `~/.local/state/claude-mc/heap/` for diagnosing long-uptime memory growth. Independent of this, `kill -USR2 <mc pid>` writes a heap snapshot on demand (owner-only, `0600`). Off by default. |

Settings (theme, density, grid columns, **max windows per pane**, ctx
threshold, etc) persist to `~/.config/claude-mc/settings.json` — open with
`Esc` in the TUI.

**Card anatomy.** Each grid tile is a pure-stats dashboard (fixed height, no
wrapping): title + status, model + branch + git, ctx bar, tok/min sparkline
(empty at zero throughput) with the claude subprocess's live **CPU% + memory**
right-aligned (`4% 182M`, one shared `ps` sample per fleet tick), a
**triage row** (`▸ 5/7 ██████░░ <next action>` — todo burndown from the
session's live `TodoWrite` list plus a status-driven next-action verb; blank
when there's nothing actionable — status and its duration already live in the
card's corners), the **current item** (`↳ <in-progress todo>`), session vitals
(small `●<score>` health dot + turns / messages / `⧗` worked time / time-in-state), and
a cost + tokens foot. It intentionally shows **no session text** — read the
running conversation by zooming (`↵`) or in the fleet log.

**Which conversation a card is showing.** The model row carries the first eight
characters of the session id — the same eight `:bg` and `claude agents` print —
so a card can be matched against them by eye. A yellow `!N` beside it means
claude is holding **N other live conversations in the same folder**. That is a
warning, not an error: your typing goes to the session the card names, and the
others cannot see it. Open `:bg` to look at them. No mark is drawn when the
count is zero, and none is drawn when claude's session list could not be read —
an absent mark never claims there is only one conversation.

The triage row answers the scan-10-cards question "is this ready for me":
- `new reply · read it →` (light orange): claude finished a turn you have not opened
  yet. Opening the slot in zoom marks it read. It comes before `check back`, so
  a reply that may ask you something is never hidden behind background work;
  the `↳` row still lists that work.
- `your turn →` (green): claude is idle, nothing runs in the background, and
  no plan is left open. Jump in.
- `ready to review →` (green): the same, with every planned step done.
- `check back`: not yet. claude is working through a plan, or its turn is
  over but background agents or shell jobs still run. The `↳` row says what.
- `needs a nudge →` (yellow): claude stopped with planned steps left.
- `Bash · 8m of 10m`: a tool call has run for a minute or more. The time limit
  shows when the call set one (Bash only). It turns into
  `Bash past its 10m limit · take a look →` (yellow) once the call runs 30 s
  past that limit.
- `take a look →` (yellow): only when mc cannot read claude's status file (see
  Status accuracy): working, but no progress for 5+ minutes (STUCK).
- `needs input · answer to continue` (yellow) and
  `needs approval · answer to proceed` (red): claude is waiting on you.

A working card with no plan and no long tool call leaves the row blank; its
status already says WORKING. Nothing that is still running ever reads green.

**Paging.** The grid shows at most **Max windows per pane** cards at once
(Settings → LAYOUT, `windowsPerPane`, default 9 — a 3×3); when more sessions
are live, or the terminal is too short to fit them, the extra cards spill onto
additional panes instead of being clipped. `[` / `]` switch panes; the active
pane follows the focused card. `↑` / `↓` move by the columns the grid actually
draws.

**Card width.** A card is never narrower than 34 columns, the narrowest width
where every row keeps its figures. When the *Grid columns* setting asks for
more cards than fit, the grid draws fewer columns: a 120-column terminal draws
3 columns whether the setting is 3, 4 or 5, and an 80-column terminal draws 2.
On a terminal narrower than 36 columns one card takes the full width. No row
on a card ever wraps.

## What's actually running

Each slot runs a real interactive `claude` in its own pseudo-terminal — the same
binary and the same interface you get in a normal shell — spawned with
`--session-id`, `--model`, `--permission-mode` and a status hook Mission Control
installs for that session. It does not drive claude through a wire protocol. It
reads what claude already writes: the session JSONL under `~/.claude/projects/`
for tokens, cost and tool activity, and the hook's own status stream for whether
a session is working, idle, or blocked on a prompt.

A legacy path still exists behind `FLEET_USE_PTY=0`. It drives
`claude --print --input-format stream-json --output-format stream-json` over
stdin and stdout and maps those events onto the same UI state. It is kept as a
rollback and is not what you get by default. Zoom does not work on that path: it
shows "zoom is not supported for this session" instead. The table below
describes that path:

| stream-json event (legacy path only) | UI effect |
| --- | --- |
| `system.init` | session attached; appended to tail |
| `stream_event.content_block_delta` (text) | live activity line during a turn |
| `assistant` (text) | activity line + log entry, usage → tokens, `input_tokens` → context |
| `assistant` (tool_use) | log entry `▸ <tool>: <summary>` |
| `user` (tool_result) | log entry `← tool_result <preview>` |
| `result` | `total_cost_usd` → cost, status back to `idle` |

Verifiability — every action is observable:

- The **per-session log tail** (shown in the zoom overlay and merged into the
  fleet log) records every spawn / SIGSTOP / SIGCONT / user message / tool call
  / tool result / turn-complete event with timestamps. (The grid **card** is a
  pure-stats tile — it no longer renders the tail; see *Card anatomy* below.)
- The **fleet log pane** at the bottom is a chronological merge of all live
  agents' tails — like `tail -f` over the whole fleet. Its height is exactly
  the *Fleet log lines* setting (clamped only on terminals too short to fit).
- **Costs** are computed from the `usage` token counts claude records for each
  assistant message, priced against the per-model rate table in `tui/lib/models.js`
  and deduplicated by message id. They are an accurate estimate at published rates,
  not a copy of your invoice. A model whose rate we have not verified inherits the
  newest rate in its family and is marked `~` on the card, and an unknown model is
  never priced at $0.
- **Context window** (`ctx`) tracks the *main thread* only: sub-agent (Task)
  turns carry `isSidechain` and are excluded so the gauge never dips to a
  sub-agent's smaller context mid-turn. `in` / `out` / `cost` are cumulative
  session totals (sub-agent spend included) and **reset on `/clear`** alongside
  `ctx`; they persist across a relaunch only through a proper save & quit.
- **Tokens `in` counts fresh input only** (`input_tokens + cache_creation`).
  With prompt caching on, claude re-reads the whole context window from cache on
  *every* assistant message, so `cache_read_input_tokens` re-counts the same
  tokens each turn and, if summed into `in`, dwarfs it ~100× (e.g. 67M "in" on a
  60k window). Those re-reads are broken out as **`cache`** (shown in Zoom,
  billed at the 0.1× cache-read rate in `cost`). `ctx` still reflects the full
  live window (fresh + cache read), which is the real size on the wire.
- **Parallel sub-agents** (`Task` / `Workflow` fan-out) are surfaced on the
  card: when any are in flight the current-item row shows `⋔{n}` (the count, or
  the single agent's label), and Zoom lists each with its elapsed time. The
  server pairs each `tool_use` with its returning `tool_result` to know what's
  live. A **background** agent counts from its launch notice until its finish
  notice, however long it goes quiet; an agent whose file has not grown for 30
  minutes stops counting (a stop from claude's task list leaves no notice).
  Agents that started before mc did are counted from their files while they
  write. STUCK is suppressed while sub-agents run — they work on sidechains the
  main thread can't see, so the parent's activity clock legitimately goes quiet.
- **Background shell jobs** (a Bash command claude runs in the background, or
  one it moves there when it runs too long) are shown too. claude's turn ends
  while they run, so the status still reads IDLE, but the current-item row
  shows `job 36m: <description>` or `2 jobs · oldest 2d18h`, the
  triage row says `check back`, the zoom header shows `N jobs running`, and
  Zoom's `Ctrl+U` panel lists each job with its age. The fleet log notes when
  each one ends.
  - Names and start times come from claude's session log, including jobs a
    sub-agent starts.
  - Every 6–12 seconds mc also lists the shells claude has running for its
    Bash commands. A job whose shell is gone has ended (a stop from claude's
    task list leaves no notice). A shell no logged job claims (one started
    before mc did) shows as an unnamed job once claude's turn is over.
  - A restarted claude starts with no jobs.
- **Sub-agent token + cost consumption is counted.** Sub-agent turns are written
  to a separate tree (`<sessionId>/subagents/agent-*.jsonl`) the main tailer
  never reads, so their tokens, `cost`, and **tok/min** used to be invisible — a
  fan-out session read near-zero throughput. A dedicated sidechain tailer folds
  that usage into the parent's `in` / `cache` / `out` / `cost` / tok-min (not
  `ctx` — sidechains keep their own window). On resume, pre-existing sub-agent
  files are primed at EOF so historical spend isn't double-counted.
- **Git state** (branch, dirty count, ahead/behind) is read via `git` calls
  in the session's cwd when the slot starts or restarts (the legacy
  `FLEET_USE_PTY=0` path also re-reads it after each turn). When git fails or
  times out the card shows `?` instead of a count, never a clean `●`. A folder
  that is not a git repo shows no git chips.

### Session states

Each agent has exactly one status from this six-value enum (derived in `server/deriveStatus.mjs`):

| State     | Meaning |
| ---       | --- |
| `idle`    | attached, no current activity |
| `working` | actively processing — streaming text, calling tools, thinking |
| `waiting` | model delivered a prompt awaiting user approval (a.k.a. "needs input") |
| `paused`  | claude and every process it started frozen via SIGSTOP (user pressed pause). Paused always wins over the other statuses while it lasts. |
| `error`   | crashed or API failure — auto-restart may retry |
| `empty`   | slot is vacant, no agent assigned |

The fleet header (`Header.jsx`) is **one row**, in the grid and the side
layout, whatever subscriptions are connected:

```
▶ bluearch-mc  █ 4 live  work 1  wait 1  err 0  ⚠ 1 orphan port · x     plan 5h 18% ↻2h · 7d 44% ↻3d  cost·week ≈$345/$500  CST 15:43
```

- Left: the live count; `work`, `wait` and `err` always; `paused` and `idle`
  only when there are any; the orphan-port and API-retry warnings only when
  there are any.
- Right: Claude's plan use (5h and 7d, with their resets), the plan week's
  cost against your weekly budget (see [Plan week cost](#plan-week-cost)),
  and the local clock labelled with your time zone. With
  Cursor signed in, a short `cursor $x` cell shows Cursor's own cost; it is
  never added to Claude's numbers.
- On a narrow terminal the header shortens cells first (the resets go, then
  `cost·week` becomes `wk`), then drops the least important ones. The clock,
  the counts and the warnings stay.

The rest moved to the dashboard (`D`): the version, session time, sign-in and
plan name, tokens in and out, session cost, the activity graph, the
background count, how many sessions are over the context threshold
(`ctx≥600k 0/3` = zero of three sessions above 600k tokens of context), and
the `NOMINAL / AWAITING / DEGRADED` status. With several subscriptions the
dashboard keeps one meter row per subscription. Metrics are never blended
across providers whose baselines do not match.

Two live slots may share a project path; transcripts and PTYs stay
isolated, but the working tree and git index are shared. Prefer
`git worktree` (or careful sequencing) for parallel writers — git commits
are the source of truth for history, not for concurrent mid-edit races.
Launching into a cwd already used by another live slot shows a soft warn
toast.

**Not states (derived indicators):**

- `STUCK Nm` — only when mc cannot read claude's status file (an older claude,
  or before claude writes it). With the file, a long tool call shows its time
  and limit on the triage row instead. A red chip on the card when an agent is
  `working` and nothing real has happened for ≥ 5 minutes: no transcript line and no hook event
  (`agent.stuckMin`). Claude redrawing its spinner does not count, so a tool
  or thinking phase that runs longer than 5 minutes with no output also shows
  STUCK. Never shown beside `waiting` (the session is waiting on you) or
  `paused`, and not while sub-agents run. Not a status — the underlying state
  is still `working`.
- `ctx high` / `ctx full` — derived from `agent.context` vs the
  warn-band / threshold settings, not from `status`.
- **Session health dot** — `●<score><trend>`, 0 to 100, on every card's
  vitals row and in a `health` segment on the zoom stats line. mc scores
  each session itself, from that session's own transcript, so two sessions
  in one folder have their own scores. Nothing else needs to be installed.
  See *Session health* below for what it measures. The dot's color follows
  the verdict: green HEALTHY or IMPROVING, cyan STABLE, yellow REGRESSING,
  red AT RISK. The dot is omitted until the session has a scored turn, and an
  unmeasured score shows `●?`, never `●0`.

**Status accuracy — claude's own state first.** claude writes its state to
`~/.claude/sessions/<pid>.json` each time it changes: `busy`, `shell`, `idle`
or `waiting` (with what it waits for). When mc can read that file, the card
status comes from it and from exact records, with no screen check and no text
rule:

- `waiting` in the file → **`waiting`**: claude's question tool, MCP input
  forms, sandbox network requests and claude's own dialogs.
- Tool permission prompts (Bash, file edits, web fetches …) do not show in that
  file. mc registers the `PermissionRequest` hook, which claude runs only when
  it is about to ask you, so the card turns red at once. It clears when the
  tool finishes or fails, the turn ends, you send a prompt, or, for Bash, a new
  claude shell starts after the request (no hook reports an approval).
- `busy` means a turn is running *or* a background agent or workflow is live.
  The transcript's `turn_duration` record, which claude writes after every Stop
  hook has finished, says which: before it the card reads **`working`** (a slow
  Stop hook no longer shows IDLE early); after it, **`idle`** with the
  background work on the `↳` row.
- `idle` and `shell` (turn over, background shells running) → **`idle`**.

The file is internal to claude, not a documented interface. Without it (an
older claude, or before claude writes it), mc uses the hook rules below
unchanged.

**Fallback — hook-driven status.** The session JSONL has no
permission-prompt event and marks `end_turn` *mid-work*, so a JSONL-only status
misreads: it shows `working` when the agent is actually blocked on a tool-approval
prompt, or `idle` mid-turn. mc fixes this by injecting Claude Code's own lifecycle
hooks into every spawned session (`--settings` → `server/hooks/emit-status.mjs`
writes `PreToolUse` / `Notification` / `Stop` events to
`~/.local/state/claude-mc/status/<sid>.ndjson`; `server/statusHookTailer.mjs`
tails it). `PtyAgent.toJSON` then derives status from those events:

- `Notification:permission_prompt` → **`waiting`** (the connector is blind to
  prompts — this is the "working when it's actually asking for input" fix);
- `PreToolUse` → **`working`**, held until `Stop` (covers the mid-turn `end_turn`
  flash without terminal scraping);
- `Stop` / `Notification:idle_prompt` → **`idle`**, winning over a stale connector
  `working` (compared against a JSONL-only clock, `lastConnectorTs`, so Claude's
  constantly-repainting TUI can't keep a finished session pinned to `working`).

`detectApprovalPrompt` is kept as an **instant-INPUT fast-path** while a tool is
outstanding (the `permission_prompt` hook is delayed ~10–20s). Sessions with **no
hook events yet** — the legacy `FLEET_USE_PTY=0` `Agent`, or a PTY session before
its first event — fall back to the older terminal-scrape overlay
(`detectWorking` / `detectApprovalPrompt` in `server/ptyAgent.mjs`). Hooks are
auto-injected; nothing to configure. *(Takes effect per session on next spawn —
a session already running when mc updated keeps its old status source until
relaunched.)*

A new claude in a folder it has not been told to trust opens with a
folder-trust dialog. mc shows that slot as `waiting` and holds any queued
messages until you answer the dialog in zoom, so your first message is not
typed into the dialog.

**Session summaries** (`/compact`, `/compact-restart`) are manual,
user-invoked actions — they're not bound to a state transition. There is
no automatic stage-bound summary today.

### Session health

mc scores every session from 0 to 100 from that session's own transcript.
It reads every record once when it attaches, then each new one as claude
writes it, and takes a new score at the end of each turn
(`server/sessionHealth.mjs`). Nothing else needs to be installed.

The score is a weighted mean of four parts. A part with nothing to measure
yet is left out:

| Part | Weight | What pulls it down |
|---|---|---|
| stuck | 2.5 | the same file edited again and again, the same error repeated, edit → test → edit cycles, the same command re-run, a test file edited right after a failing test, an edit undone in the same turn, edits never run or tested, a narrowing tool mix |
| efficiency | 0.6 | many tokens per turn, few cache hits, frequent compactions, answers cut off at the token limit |
| execution | 0.6 | failed tool calls, many iterations per turn |
| prompts | 1.5 | prompts that restate the previous one with correction words ("no", "still", "again"), and the share of prompts with correction words |

The verdict follows the score and its change since the last turn:
HEALTHY (80 or more, not falling), IMPROVING (up 8 or more), STABLE (65 or
more), REGRESSING (down 8 or more) and AT RISK (below 65). The arrow compares
with the previous turn's score; the first score after mc starts has none.

The scoring is a port of the session-benchmarking engine's session scoring,
checked number for number against it on synthetic transcripts. It differs in
three ways:

- It reads prompts and tool results where claude writes them
  (`message.content`). The engine reads a field real transcripts don't have,
  so it never counts failed tools, repeated errors or prompts.
- Past 10 prompts, the penalty for restated prompts follows their share of
  the session. The engine takes 10 points for each, so a long session drops
  to 0 on that part.
- It reads no files and runs no git commands, so it never says DRIFTING (that
  verdict needs the engine's repository checks).

If the session-health plugin also runs, its own score and mc's can differ.
mc does not read the plugin's `.project-health/` files.

## Hotkeys

| Keys | Action |
| --- | --- |
| `← ↑ ↓ →`  (or `h j k l`) | Move focus across the grid |
| `↵` | Zoom focused session — or open New Session if nothing is live |
| `1`–`9`, `0` | Jump to slot 1–10 (slots 11+ via arrow nav or `:goto <slot>`) |
| `[` / `]` | Switch to the previous / next **pane** — only when the grid pages (see LAYOUT → *Max windows per pane*) |
| `Esc` | Open the settings menu, a pop-up centered on the window in front of the cards (or close the current overlay) |
| `,` | Settings menu |
| `B` | Broadcast modal — types the message into each targeted session **and submits it** (no manual Enter per session) |
| `D` | Fleet dashboard — sortable one-row-per-slot table for at-scale triage |
| `n` / `Ctrl+N` | New session, a pop-up centered on the window (`Ctrl+B` inside it browses folders) — appended below the last active card (fills a killed-slot hole only when there's no room to append) |
| `P` / `R` | Pause (SIGSTOP) / Resume (SIGCONT) |
| `K` | Kill — **uppercase only** (lowercase `k` stays vim-up and never kills); armed by first press (3s window); confirms on second `K`. `:kill <slot>` follows the same arm/confirm flow; `:kill! <slot>` bypasses. |
| `A` | Approve — send a generic "continue" message to the focused session. Only accepted while the session is **waiting** for input (a warn toast explains otherwise) |
| `Shift+Tab` | Cycle focused session's permission mode: `plan → auto → acceptEdits` |
| `!` | Open shell overlay — a persistent `$SHELL` pane for `aws sso login`, `git`, `kubectl`, etc. A pop-up about 80% of the window, centered, with the cards around it. `Ctrl+Q` closes it. |
| `?` | Help |
| `/` | Filter — type a substring (matches name/branch/model/status); non-matches dim. Press `/` again to clear. |
| `:` | Command bar (see below) |
| `q` | Quit — opens a confirm: **`[q]` save & quit**, so `q` `q` saves (`s`, `y` and `Enter` also save, unlisted) vs **`[d]` quit, no save** vs `[n]`/`Esc` cancel |
| `Ctrl-C` | Quit immediately and save, the same as `q` `q` (see below) |
| `Tab`, `x`, `↵` / `Ctrl+Q` | Side panel layout only: switch the right pane, stop an orphan port, step into / out of a session or the changes tab (see *Side panel layout*) |

### Session save / restore

**Every exit saves except `[d]`.** `q` `q` (save & quit), `Ctrl-C`, closing
the terminal (SIGHUP) and SIGTERM all keep the live conversations *and* their
token/cost totals, so `:resume-all` can bring them back with `claude --resume`.
Only **`[d]` quit, no save** records just the open repo **locations**:
`:resume-all` then reopens those repos as **fresh** sessions (no history,
in/out/cost reset to 0). A crash that mc catches saves too; a `kill -9` of mc
cannot save anything. Per-slot crash recovery during a running session still
resumes the conversation.

A slot is reported as **resumed** only when claude really reattached to the old
conversation. When the saved transcript is gone, the slot opens a fresh session
and the toast says `slot N: no saved transcript — opened fresh`. One session id
can be live in only one slot at a time.

| Command | What it does |
| --- | --- |
| `:resume-all` | Restart the slots that were **open when mc last closed**. After a saving exit each is rehydrated via `claude --resume` (conversation + totals restored); after `[d]` each reopens **fresh** in its repo. The toast reports `resuming N · M fresh`. Killed/closed slots are excluded. On boot, a toast surfaces this if records exist. |
| `:resume <slot> [slot ...]` | Restore **specific** slots — e.g. `:resume 1 3 5` or `:resume 1,3,5`. Every slot must be a whole number from 1 to the fleet size; if any is not (`:resume 99`, `:resume 1 99`), mc shows the valid range and restores nothing. Bare `:resume` resumes (SIGCONT) the focused **live** session — the pair to `:pause` — or, when the focused slot is empty, restores that slot's saved record. |
| `:history [n]` | **View-only** browse of the last N sessions for historical reference. Never bulk-restores (by design). |
| `:sessions` (alias `:ls`) | List the sessions that were open at last close — the set `:resume-all` restores. |
| `:forget <slot>` | Drop one slot from the `:resume-all` set. |

Configurable in Settings → GENERAL:

- **Auto-resume sessions on startup** (`autoResumeOnStart`, default off) —
  when on, mc runs `:resume-all` implicitly at boot.
- **Session history limit** (`sessionHistoryLimit`, default 20) — how many
  sessions the LITE history (`:history`) remembers.

### Side panel layout

Settings → LAYOUT → **Layout** switches between `grid` (the default) and
`side`. In `side`, a column of compact cards sits on the left and the
selected session's own claude screen fills the middle. From 180 columns, a
**power column** sits on the right (see *Power column* below).

```
╭ SESSIONS 4      ↑↓ move · ↵ type ╮ ╭ session   details   changes    Tab switch ╮
│┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓│ │ [1] api-server  OPUS 5.5  ⎇ main  ctx 96k …  │
│┃ [1] api-server         ○ IDLE ┃│ │ claude's own screen, live                    │
│┃ ▸ your turn →                  ┃│ │                                              │
│┃ ●78↑ ctx ██▌····· 31% ⧗6h12m   ┃│ │                                              │
```

- **Each card** has three rows: the slot, name and status; the next step;
  and the vitals. The vitals row starts with the session health dot `●78↑`
  in the card's bottom-left corner, then the context bar, worked time `⧗`
  and the first listening port `⇄:5173`. A narrow card drops the port
  first, then the health dot. The MCP servers are in the details tab.
- **List mode** (the start): `↑` `↓` (or `j` `k`) move the selection, and
  the right pane follows it as a live view. It takes no keys, and it never
  starts a stopped claude. `[` / `]` page the cards.
- **Session mode**: `↵` steps into the selected session. Every key goes to
  claude, as in zoom; `Ctrl+Q` steps back to the list.
- **`Tab`** moves the right pane through **session**, **details** and
  **changes**.
- **Details** starts with a one-line summary of the session's code edits and
  the folder's git state. Then it lists, for the selected session: the processes running under its
  claude (program names only, never arguments) with their listening ports;
  orphan ports; MCP servers (connected, failed, needs sign-in) and plugins and
  skills, read from claude's own transcript; and background shells and agents.
  Its COST section shows the session's cost since it started, and its share
  of this plan week: by model, advisor calls, replies and tokens. The grid
  cards show no cost.
- **Orphan ports.** A port is an orphan when a process that started under a
  session's claude still listens after that claude ended. The header shows
  `⚠ N orphan ports · x`. `x` asks to stop the first one; `y` confirms. mc
  first re-checks that the same program still holds that pid and port, then
  sends SIGTERM to that one process. mc remembers where a port came from only
  while it runs: ports orphaned before mc started are not shown.
- **Changes** lists the files that are uncommitted in the selected
  session's folder, newest change first, from git. `↑` `↓` still move
  between cards, and the tab follows the selection.
  - Each file shows its lines added and removed (`+9 −3`), `new` for an
    untracked file, `binary`, or `deleted`. `●` marks a file this session
    edited.
  - When the pane is at least 80 columns inside, the selected file's diff
    sits to the right of the list. A narrower pane shows the list only.
  - `↵` steps in. `↑` `↓` / `PgUp` `PgDn` pick a file. `↵` or `→` opens its
    whole diff: `↑` `↓` / `PgUp` `PgDn` scroll and `←` `→` change file.
    `Esc` goes back to the files, and `Esc` again back to the cards.
    `Ctrl+Q` goes straight back to the cards. While reading, every other
    key is ignored.
  - When git finds nothing uncommitted, or the folder is not a repository,
    the tab shows the session's own recent edits instead, newest first, as
    a diff. `↵` steps in to read them one file at a time, with the same
    keys.
  - The session's edits come from claude's transcript: each Edit or Write result
    carries its patch. mc keeps the last 30 edits a session, 200 lines each.
    Edits made with shell commands leave no patch, so they are not listed.
  - The **git** row shows what is uncommitted in the session's folder
    (`git diff --numstat HEAD` and the untracked files). It covers edits by
    anyone, not only this session. git runs only while the details or
    changes tab shows a session: every 10 s and after each new edit, with a
    1.5 s time limit. A failed read says what failed; it never shows 0.
  - One file's diff is `git diff HEAD -- <file>`, read 150 ms after the
    selection settles and every 10 s while it shows. An untracked file is
    read from disk instead: regular files only, up to 256 KB. A file with
    a zero byte shows as binary. mc keeps up to 4,000 lines of one diff and
    500 files in the list.
  - Code is drawn as text only: escape sequences and control characters are
    removed first, and long lines end in `…` instead of wrapping.
- Ports and processes are read with `ps` and `lsof` every 10 s, and only while
  the side panel is on.
- "New reply" clears after the reply has been on screen for 2 s.
- Below 115 columns or 24 rows, mc draws the grid and zoom instead.
- mc leaves the terminal's last column blank in this layout. A character
  drawn there was erased when mc redrew the row, which took the pane's right
  border away.

#### Power column

Settings → LAYOUT → **Side layout: power column** (`powerColumn`, default
`on`). It shows when the setting is on and the terminal is at least 180
columns wide. Turning it on or off resizes every session once; nothing else
changes claude's size.

The column has three sections: **SYSTEM**, the whole Mac, on top;
**APPS & SERVICES**, the 10 that use the most energy; and **SESSION
IMPACT**, your sessions' share, below.

```
╭ POWER ──────────────────────────── mc · 1s ╮
│ SYSTEM ─────────────────────────────────── │   the whole Mac
│ total 10.3 W ███▇▇▆▆▇                      │   battery gauge, every 5 s
│ cpu 26%              █▅▄▅▅▅▆▄▄▅▅▄ 14 cores │   every 1 s
│ mem 19.1 of 24.0 GB · pressure normal      │   every 1 s
│ compressed 6.7 GB, 3.1× · swap 3.6/4.0 GB  │   every 1 s
│ battery 28%  1h16m left  27°C  −10.28 W    │
│ health 80% · 232 cycles · −0.03 Wh         │
│                                            │
│ APPS & SERVICES ────────────────────────── │   top 10 by energy impact
│ by energy impact        cpu impact   ≈ W   │
│ WindowServer       ██   40%   39.8  6.16   │
│ Terminal           ▇█   19%   18.7  2.89   │
│  └ mc sessions          12%   12.1  1.87   │   mc runs inside Terminal
│ Google Chrome      █▄  1.3%    1.3  0.20   │
│ …                                          │
│                                            │
│ SESSION IMPACT ─────────────────────────── │   your sessions
│ ≈ 1.87 W of 10.3 W ███░░░░░░░░░░░░░░░ 18%  │   their share of the Mac
│ 3 sessions · cpu 26% · mem 840 MB          │
│ mc itself: cpu 0.6% · 22 MB · reader 2.5%  │   mc's own cost
│ session        2 min      cpu   mem   ≈ W  │   ranked by CPU
│ [2] api-server ▁▂▅▇█▆▄▂   14%  498M  0.92  │   the selected one lists its programs
│  ├ node :5173            9.8%  195M  0.63  │
│  └ claude                3.4%  293M  0.23  │
│ [3] web-app    ▂▃▅▆▅▃▂▂   12%  244M  0.78  │
│ 1 more under 1% · 1 paused                 │
│                                            │
│ [2] api-server  last 5 min                 │
│ cpu ▁▁▂▂▅▇█▆▄▂▁▁▁▂▃▃▂▁▁▁▂▂▃▅▆▅▃▂▁▁  14%    │
│ mem ▅▅▅▅▅▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆▆  498M   │
│ ≈ W: share of the Mac's energy impact      │
╰────────────────────────────────────────────╯
```

- **How often it refreshes.** While the column shows, mc checks the Mac's
  CPU, memory and compression every second. The apps and the sessions
  refresh at `top`'s interval: every 1 s on mains power, every 5 s on
  battery. The title row shows that interval (`mc · 1s`). Settings →
  LAYOUT → **Power column: app refresh** (`powerRefresh`: `auto`, `1s`,
  `2s`, `5s`) pins it. The battery gauge is read every 5 s, because it
  does not refresh faster.
- **What the checks cost.** Measured on an M4 Pro with about 540
  processes: `top` uses about 12% of one CPU core at 1 s and 2.5% at
  5 s. It costs the same whatever it is asked to show, because it samples
  every process. mc's own reading (CPU, memory, the gauge) uses under 1%.
  The `mc itself` row shows mc and its `top` reader live. When the column is
  hidden (a pop-up, another view), mc's own checks stop at once and `top`
  stops 15 s later. A pop-up open for a few seconds does not restart `top`,
  which costs about 1.5 s of CPU each time. `MC_NO_TOP=1` turns `top` off:
  the column then has no apps section, and the sessions come from the 10 s
  process scan.
- **Ranking.** The list is ranked on each app's average over the last 5 s,
  and `impact` and `≈ W` show that average, so one spike does not reorder
  the list. `cpu` is the latest sample.
- **SYSTEM: mc reads the Mac itself.**
  - Watts and battery come from `ioreg -r -c AppleSmartBattery`. That
    takes no root and about 10 ms. The total is the battery gauge's
    whole-system draw. A Mac with no battery shows `total —`.
  - `cpu` is the whole Mac, 0–100%, from the kernel's CPU counters.
  - `mem` and `compressed` come from `vm_stat` and `sysctl`, counted the way
    Activity Monitor counts them. Used is app memory + wired + compressed.
    `compressed` is the RAM the compressor holds, and `3.1×` is how much data
    it holds per byte. `pressure` is the kernel's level: normal (green),
    warning (yellow) or critical (red). The swap turns yellow at 90% full.
- **APPS & SERVICES: the 10 with the highest energy impact.**
  - The numbers come from `top`'s POWER column. That is Apple's energy
    impact, the same unitless score as Activity Monitor's Energy tab. It
    is a score, not watts.
  - mc reads it from one `top` child that keeps running. `/usr/bin/top`
    sees every process without root.
  - A helper process counts under its app: Chrome's helpers count under
    Google Chrome. Your terminal's shells, mc and mc's sessions count under
    the terminal, with `└ mc sessions` below it. A background service
    started by launchd is its own row.
  - `≈ W` is the app's share of the Mac's total energy impact, applied to
    the Mac's watts.
  - Names are the kernel's process names, so they are cut at 16 characters.
  - `kernel_task` has no energy impact in `top`, so it does not show.
- **Wattchdog adds more while it runs.** Wattchdog is a separate macOS menu
  bar app. While its snapshot file
  (`~/Library/Application Support/Wattchdog/snapshot.json`) is under 30 s
  old, mc uses it instead for the watts, `chip` (the processor chip's share
  of the total) and the app list, which then shows real watts per app. The
  title row says `Wattchdog`. mc does not read Wattchdog's accessory list.
- **SESSION IMPACT: the first row is your sessions' share of the Mac.** It
  shows their watts, the Mac's total, a bar and the percent. With no
  battery gauge it shows their share of the Mac's energy impact instead.
  When mc cannot estimate either, the row shows `≈ — W` and no share.
- **Energy, CPU and memory per session** cover claude plus everything under
  it, from `top`'s sample. Ports come from the 10 s process scan, the same
  one the details tab uses. Memory is `top`'s figure for each process, which
  is close to Activity Monitor's Memory column.
- **Watts per session are an estimate**, marked `≈`. A session's watts are
  its share of the Mac's energy impact, applied to the Mac's watts. That
  share includes the screen and the rest of the Mac's baseline, so it reads
  high. Before `top`'s first sample, mc uses the session's share of the
  Mac's CPU instead. With Wattchdog, mc shares out the terminal app's watts
  by CPU. It finds your terminal app from `TERM_PROGRAM`. When that app is
  not in Wattchdog's top 10, or mc cannot tell which app it is, the watts
  show `—`.
- On a short terminal, rows go in this order: the selected session's
  graphs, the chip and health lines, `mc itself`, the apps after the 5th,
  the other sessions (quietest first), the battery, the totals line, the
  gaps, the column labels, the apps after the 3rd, the apps section, then
  the compression, memory and CPU lines. The section labels, the Mac's
  total, the share row and the selected session always stay.

The card's `⧗` is the time claude spent working (the sum of its turns, plus
the turn running now), not the age of the conversation. Past 24 hours it
reads `1d05h`. The pane's header line also shows the conversation's age.

### Zoom (focused session)

<p align="center">
  <img alt="Zoom view — scrollback, stats and tools panels, live diff" src="https://raw.githubusercontent.com/xxyjoel/ba-mission-control/main/assets/zoom.gif" width="800">
</p>

`↵` on a live card opens the Zoom view. Claude's own "update available" banner
is lifted out of the body and shown as a discrete `⬆ update` chip on the right
of the zoom header so it doesn't encroach on the conversation — toggle with
**Hide claude update banner in zoom** (`hideClaudeUpdateBanner`, default on) in
Settings → LAYOUT. Rows inside claude's composer are never hidden, so your own
typing can't be mistaken for the banner. Claude's own footer (the
permission-mode line) is never hidden either. Keys available there:

| Keys | Action |
| --- | --- |
| `/`, `@`, `↑` / `↓`, `⌥↵` | **Claude's own** slash commands, file mentions, prompt history and newline. mc passes them straight through. |
| `Ctrl+J` / `Shift+↵` | Newline without submitting (plain `↵` submits) |
| `Ctrl+F` | Enter **scroll mode** — view scrollback without forwarding keys to claude (the embedded session owns the screen, so mc brackets a dedicated mode rather than fighting it for arrow keys) |
| `w` / `s` _(scroll mode)_ | Scroll one line back / forward through history |
| `f` / `b` _(scroll mode)_ | Scroll half a page up / down |
| `g` / `G` _(scroll mode)_ | Jump to the oldest / newest (live) line |
| `Esc` _(scroll mode)_ | Exit scroll mode (any other key also exits, returning input to claude) |
| `Ctrl+U` | Expand / collapse the stats panel (defaults to a compact one-liner) |
| `Ctrl+K` | Show / hide tool-call events in the log |
| `Ctrl+Q` | **Close the zoom view** |
| `Esc`, `Ctrl+T`, `Ctrl+S`, `Shift+Tab` | **Forwarded to claude** — its own cancel/back-out, todos, stash, and permission-mode cycle. mc no longer shadows these (mc's own keys are `Ctrl+Q/F/K/U`; claude uses those only for line editing). |

**Session geometry is fixed, on purpose.** Every session's `claude` runs at the
zoom body size — computed once from your terminal (`tui/lib/zoomGeometry.js`)
and applied at spawn — and only a real terminal resize changes it, once the
resize has been quiet for 250 ms. claude 2.1.220 reprinted its whole frame on
every resize and left the old copy in mc's scrollback (1 copy → 2 → 3). claude
2.1.296, 2.1.322 and 2.1.326 redraw cleanly (measured 2026-11-17 with
`scripts/probe-claude-resize.mjs`), but fewer resizes are still cheaper.
Zooming in, zooming out, a toast landing, and opening the stats or tasks panel
therefore resize nothing; the zoom pane renders the bottom slice of the
emulator instead, and `Ctrl+F` scroll reaches whatever the window skipped.

**After a resize, mc repaints its whole screen** once the resize has been quiet
for 250 ms. Without it, rows of the old frame stayed on screen (a second status
bar, a stray border, mc's key hints inside claude's text) until something else
redrew them.

**Narrow windows drop whole pieces, never cut figures.** The zoom stats line
drops health, then cache, out, in, the usage windows and cost; `ctx` goes last.
The zoom header always keeps claude's status word; it drops the update notice,
then the git counts, then the permission mode, then the job count (a
`bypassPermissions` mode stays longest). The status bar hides its navigation
hints when they would run into the key hints.

#### Slash commands (in zoom)

The zoom body is a real `claude` PTY, so slash commands typed there are
**claude's own** (`/compact`, `/model`, `/clear`, …) and are handled by claude
itself. mc no longer intercepts a client-side slash catalog in zoom — the
mc-side verbs live in the `:cmd` command bar (below), available from the grid.

### Shell overlay (`!`)

Press `!` from the grid or a focused card to open a persistent `$SHELL` pane — useful for `aws sso login`, `git`, `kubectl`, and any other shell chore that would otherwise force you out to a separate terminal.

- **Open:** `!` (from FleetView or a focused card)
- **Close:** `Ctrl+Q` — returns you to the grid. Every other key (including `Ctrl+K`, `Ctrl+U`, `Ctrl+J`) forwards straight to the shell.
- **Keep-warm:** the shell process is long-lived. It survives close/reopen — your history, cwd, and any in-flight `aws sso` device-flow are preserved across toggles. The shell is killed only on app shutdown.
- **Focused-card `cd`:** when you open the overlay from a focused card, the shell automatically `cd`s into that card's working directory so `git` and `aws` operate on the right repo. Opening from FleetView (no focused card) leaves the shell wherever it last was.

The overlay chrome matches the Zoom modal: `shell · <$SHELL> · <cwd>` in the header, `⌃Q close · all other keys → shell` in the footer.

### Command bar

| Command | Effect |
| --- | --- |
| `:theme <name>` | Cycle palette (any substring match) |
| `:cols 3\|4\|5` | Change grid columns |
| `:perm <mode>` | Set default permission mode (`default`, `acceptEdits`, `bypassPermissions`, `plan`) |
| `:model` | Show the focused session's requested vs. resolved model |
| `:model <id>` | Switch the focused session's model live. Restarts claude only when the new model differs from the one claude is running (picking `auto` again, or the model it already runs, changes nothing). |
| `:model default <id>` | Set the fleet default model for new launches |
| `:model refresh` | Programmatically probe the live model catalog — see [Model catalog](#model-catalog) |
| `:kill [slot]` | Kill focused (or specified) session |
| `:bg` (alias `:background`) | List the sessions claude is running that are **not** in your fleet — id, age, state, project. These are created by claude when a conversation moves to the background, not by Mission Control, and they keep running until removed. `X` twice on a row deletes that conversation. The fleet row shows the count as `bg N`, flagging the oldest idle more than a day. |
| `:pause` / `:resume` | SIGSTOP / SIGCONT the focused **live** session |
| `:approve` (or `:a`) | Same as the `A` hotkey — only accepted while the session is **waiting** for input |
| `:resume <slot ...>` | Rehydrate saved session(s) from disk via `claude --resume` (bare `:resume` with an empty focused slot restores that slot) |
| `:sessions` | Show saved sessions (toast) |
| `:forget <slot>` | Drop the saved session for a slot |
| `:repos` | Open the folder picker, a pop-up centered on the window, to choose where repos are scanned. The chosen folder **replaces** the built-in defaults. `:repos clear` resets to defaults. |
| `:update` | Report **claude version drift**: the on-disk `claude --version` vs the version each live session actually launched on (running processes keep their old binary until restarted). Drifted slots get a fleet-log line; converge by quit+relaunch. |
| `:whoami` (or `:auth`) | Re-probe `claude auth status` and surface email + subscription |
| `:usage` | Re-read plan-side rate-limit telemetry (`5h` and `7d` quota %) |
| `:transcript` (or `:tx`, `:log`) | Print the full path of the focused session's claude transcript file, or say none is on disk yet |
| `:where` | Print the config dir and the focused session's transcript path |
| `:remember "<note>"` (or `:rem`) | Append a dated note to `<cwd>/.mc/MEMORY.md`. **Off by default** — needs *.mc/MEMORY.md auto-inject* (`plugin_projectMemory`) turned on in Settings → PLUGINS. With it on, a new session in that folder also gets the file prepended to its first message. Settings saved before this default changed may already hold `true`. |
| `:memory` (or `:mem`) | Show the focused repo's `.mc/MEMORY.md` in the session tail |
| `:note <text>` (or `:n`) | Inject a local annotation into the focused session's chat log (not sent to claude) |
| `:slack <url>` | Set the Slack incoming-webhook URL. `:slack clear` removes it. |
| `:feedback <msg>` | Send feedback to Slack (includes auth + fleet + plan-usage context) |
| `:request <msg>` | Send customer request to Slack |
| `:quit` | Exit |

## Model catalog

The static table in `tui/lib/models.js` is only the **verified pricing
book** — models are never hand-added to it. Each entry maps a friendly id
(`opus-4.8`, `sonnet-4.6`, …) to the CLI model name passed to
`claude --model`, plus display metadata (context window, per-MTok pricing,
colour). Every selector (Settings → GENERAL, the NewSession `←/→` cycler,
`:model` validation) reads the **live** catalog via `modelIds()`, so models
discovered at runtime are immediately selectable. The default for new
sessions is **`auto`** — the newest Opus in the live catalog, today `opus-4.8`
(1M-token context), so a newly released model becomes the default the moment it
is discovered. Pin an explicit id in Settings → GENERAL or with
`:model default <id>`.

### Automatic discovery

mc syncs from two live sources on boot, in the background, so you rarely add
a model by hand:

1. **Models API inventory** (`GET /v1/models` — the endpoint the Anthropic
   SDK's `client.models.list()` wraps). Free, complete, and diffed against
   mc's catalog on every boot when an API credential is in the environment
   (`ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`): unknown models are
   added, known models' real context/output limits are updated, and models
   the API no longer serves are marked retired (kept for cost history).
   Skipped silently on claude-CLI-only logins, where no env credential
   exists.
2. **claude CLI alias probe** — resolves what `opus` / `sonnet` / `haiku`
   point at *today* (which the API can't say) and covers credential-less
   installs. Each probe is a billed turn, so it fires only when
   `claude --version` differs from the version stamped in
   `models-cache.json`. That's how Opus 5 appeared with zero code changes
   when v2.1.220 shipped. mc checks the version at boot, then again only
   when an install changes the folder holding `claude` (a file-system watch,
   no timer) — so upgrading while mc runs refreshes the list within a few
   seconds. Failed probes don't stamp, so discovery retries next boot. A brand-new model *family* (its own alias) reaching
   credential-less installs needs a one-string addition to `KNOWN_ALIASES`
   in `tui/lib/modelProbe.js` — the API path needs nothing.

**The known gap.** A new model *family* is invisible to both sources when you
sign in through the claude CLI subscription rather than an API key. Source 1
finds nothing without an env credential, and source 2 has no alias for the new
family. Claude Fable 5.1 hit exactly this, so `fable-5.1` is hand-added to
`tui/lib/models.js` with limits from a live `/v1/models` call. Its pricing is
inherited from Fable 5 and flagged `estimatedPricing` — treat the cost column
for that model as an estimate. Remove the entry once discovery finds it.
`fable-5.2`, `sonnet-5.5` and `haiku-5.5` are hand-added the same way, with
the published rates. Haiku 5.5 has two price tiers; mc uses the rate for
prompts up to 100,000 tokens, so a longer Haiku 5.5 prompt (5× the rate) is
undercounted.

**Minimum claude version.** A model can require a newer CLI than you have.
claude 2.1.220 rejects Fable 5.1 with `400 … version 2.1.251 or newer is
required`, and mc surfaces that as a failed session, not as a refusal before
launch. Upgrade the CLI the way you installed it — Homebrew users run
`brew upgrade --cask claude-code`, not `claude update`.

The **default model is `auto`**: new sessions launch on the newest Opus in
the live catalog, so a freshly discovered release becomes the default the
moment it lands — no pinned id anywhere. Pin an explicit model in Settings
(or `:model default <id>`) if you'd rather stay put.

**Sandboxed runs** (`MC_CONFIG_DIR` set — dev sandboxes, tests) skip boot
discovery so throwaway configs never trigger billed probes. To make a
sandbox behave like a real first-run install — e.g. when trying the
published package as a user would — set `MC_SYNC_MODELS=1`:

```sh
MC_SYNC_MODELS=1 MC_CONFIG_DIR=$(mktemp -d) mc
```

### Manual refresh (`:model refresh`)

The `claude` CLI has no "list models" command, so mc learns what an alias
resolves to — and its real context window — by running a one-shot query
and reading the `modelUsage` block of the JSON result:

```sh
claude -p --model opus --output-format json 'hi'
# → "modelUsage": { "claude-opus-4-8": { "contextWindow": 1000000, … } }
```

`:model refresh` runs that probe for `opus` / `sonnet` / `haiku`
concurrently, then:

- **updates** the context window of any catalog model whose CLI name matches
  (so per-card ctx% is computed against the true window), and
- **discovers** any newly-shipped model an alias now points at, adding it to
  the catalog (pricing inherited from the same family and flagged as
  estimated until confirmed).

Each probe is a **real, billed turn** (~$0.10–0.15, ~2s), so probes run
only on manual `:model refresh` or a detected claude version change (above)
— never on a steady-state boot. The result is cached to
`~/.config/claude-mc/models-cache.json` (stamped with the CLI version) and
overlaid onto the static catalog **offline** on every boot. A discovered
model's pricing is inherited from its newest same-family sibling and
flagged `estimatedPricing` until a verified row lands in the pricing book.

## Slack feedback / customer requests

If you set an [incoming-webhook URL](https://api.slack.com/messaging/webhooks)
via `:slack <url>`, then `:feedback <message>` and `:request <message>`
will POST a structured payload to that channel — auto-tagged with your
account email, current fleet state (live sessions, models, branches),
and plan-side usage (5h / 7d %). The webhook URL is stored in
`~/.config/claude-mc/settings.json` and never displayed in the UI;
Settings → FEEDBACK shows only whether one is configured.

## Plan-side usage

The header's plan cell shows the same numbers Claude Code's `/usage` slash
command reports — read from `~/.claude/abtop-rate-limits.json`. Claude Code
does not write that file itself: the separate [abtop](https://github.com/graykode/abtop)
tool's status-line script does, from the data claude passes its status line.
Without abtop wired into your status line, the header shows no plan numbers.

Every claude on the machine runs that script and writes its **last known**
numbers, stamped with the current time. A claude that has been idle since
yesterday writes yesterday's lower percentage. Within one window (the same
reset time) the used percentage only goes up, so mc keeps the highest
reading for each window and ignores lower ones. It saves that reading in
`~/.config/claude-mc/usage-held.json`, so a restart keeps it too. After the
window resets, mc starts over. If your plan's quota grows mid-week, mc shows
the higher old percentage until the reset.

```
plan  5h 1% ↻4h 50m  ·  7d 29% ↻2d 19h
```

These are **plan-side** percentages (the actual Anthropic quota), not
just what Mission Control has observed. The file changes only when a status
line runs in some claude on the machine; we re-read it every 8 seconds, and
the strip adds `· 34m old` in yellow once the numbers are over 10 minutes old.

### Plan week cost

The header's `cost·week` is what Claude cost in the plan's week (from the
last 7d reset), at API prices. A plan bills a flat fee, so this is the value
of the use, not a bill.

- **This Mac's spending.** mc recounts every Claude Code reply on this Mac,
  in mc or not, from claude's saved conversations (`~/.claude/projects`). It
  counts each reply once, with sub-agents and advisor calls. The first count
  reads only this week's files (0.4 s for a 180 MB week); after that mc
  re-checks the active files every 15 seconds.
- **The whole account.** The 7d % counts every device, cloud scheduled task
  and claude.ai. Each time it rises, mc saves the reading
  (`~/.config/claude-mc/plan-rate.json`). For two readings at least 4 points
  apart, mc divides this Mac's dollars between them by (points gained + 1).
  Use elsewhere only adds points, so each such rate is at or below the real
  dollars per point. mc takes the highest rate from this week and the last
  3, and shows `≈$` = 7d % × that rate, never below this Mac's own figure.
- **Until there is a rate** (a new install, the first restart after an
  upgrade, early in a week) the header shows this Mac's dollars, labelled:
  `cost·week $241.00 Mac/$500`. A rate needs mc to see the 7d % rise by 4
  points while it runs.
- **The budget** is the *Weekly budget* setting (SAFETY tab; 0, the
  default, hides it). The figure turns yellow at 80% and red at 100%. It
  only shows; it refuses nothing. The daily budget below is the one that
  refuses.

Limits:
- The estimate is meant to err low, but that is not verified. It holds
  only if the plan counts use in proportion to API-price dollars across
  models and token kinds. If the plan weighs them differently, a stretch
  with an unusual mix can give a high rate, and the estimate then runs high.
- This Mac's recount ran 0–5% below claude's own session totals on 10 of
  12 sessions checked (2026-12-16), and 18.5% below on one long session
  from October. The cause of the gap is not known.
- The plan % in the strip can lag while no claude on this Mac runs (see
  above), and the estimate lags with it.

Inside modals, `Esc` closes and `Tab` cycles fields.

Errors and confirmations (launch failures, broadcasts, command results)
appear as transient toasts above the status bar.

## Project layout

```
bin/
  mc.mjs              CLI entry — registers tsx JSX loader, boots tui/main.jsx
tui/
  main.jsx            Boot: constructs Fleet, renders <App/>, wires shutdown
  App.jsx             Top-level: hotkeys, focus, modal routing, fleet sub
  Header.jsx          The one-row header; FleetInfo, the dashboard's fleet row
  Aggregate.jsx       Token/cost meters on the dashboard (one row per subscription)
  Card.jsx            One agent tile
  FleetLog.jsx        Bottom pane — aggregated activity stream
  StatusBar.jsx       Vim-style status bar
  modals/
    Help.jsx          Keymap reference
    Broadcast.jsx     Send one prompt to N sessions
    NewSession.jsx    Single-input launcher: fuzzy-match recents or type a path
    Settings.jsx      btop-style settings (tabs: GENERAL / LAYOUT / COLORS / ALERTS / SAFETY / NOTES)
    Zoom.jsx          Single-session view: header, stats/tools panels, PtyPane body
    Dashboard.jsx     Sortable one-row-per-slot table (D)
    QuitConfirm.jsx   Save / no-save quit choice
    RepoPicker.jsx    Filesystem browser to choose the repo scan folder (:repos)
  zoom/
    PtyPane.jsx       Draws the slot's own terminal emulator; forwards keys to claude
    zoomKeys.js       The few keys zoom keeps for itself (Ctrl+Q/F/K/U/J)
  side/
    SideList.jsx      The side layout's card column
    SidePane.jsx      The side layout's session / details / changes pane
    changesLines.js   The changes tab's rows for the session's own edits, pure
    gitFilesLines.js  The changes tab's git view: file list, diff preview, open file, pure
    PowerColumn.jsx   The side layout's power column; its rows come from powerModel.js
  lib/
    themes.js         7 palettes (BlueArch / Tokyo Night / Gruvbox / Catppuccin / Solarized / Amber / Matrix)
    format.js         bar / sparkline / fmtK / fmtMoney / trunc / fmtClock
    models.js         Claude model metadata (label, maxCtx, kind, costs)
    settings.js       Schema + defaults + on-disk persistence
    sessionStore.js   Saved sessions for :resume / :resume-all
    gridLayout.js     Card grid geometry and paging
    sideLayout.js     Side layout geometry: column widths, claude's size, the blank last column
    headerModel.js    What the one-row header shows at a given width
    healthView.js     How a session's health reading is drawn: the ●78↑ chip, its color, `?` for unknown
    TextField.jsx     Minimal single-line input (Ink has none built-in)
server/
  fleet.mjs           Slot manager (10 by default, up to 64) + pub-sub (EventEmitter)
  ptyCore.mjs         One slot's PTY: spawn, emulator, send queue, pause/kill, restart
  ptyAgent.mjs        claude on top of PtyCore: argv, hooks, tailers (the default)
  deriveStatus.mjs    The one function that turns a slot's signals into its status
  sessionFileTailer.mjs  Follows claude's session JSONL; jsonlConnector.mjs parses it
  statusHookTailer.mjs   Follows the hook status file (working / waiting / idle)
  subagentUsageTailer.mjs  Adds sub-agent token use to the parent session
  hooks/emit-status.mjs  The hook claude runs; appends one NDJSON line per event
  claudeSessions.mjs  Reads `claude agents --json` (which sessions claude has open)
  providers/          Slot backends: Claude, and Cursor under providers/cursor/
  agent.mjs           Legacy stream-json wrapper (FLEET_USE_PTY=0 only)
  mockAgent.mjs       Fixture-driven Agent stand-in for UX iteration (MC_MOCK)
  fixtures/           JSONL fixtures replayed by MockAgent
  git.mjs             branch / dirty / ahead-behind via `git`
  gitChanges.mjs      The changes tab's git data: uncommitted files, lines, one file's diff (async, time-limited)
  transcriptFacts.mjs Facts read from claude's transcript: worked time, MCP, skills, code edits, health
  sessionHealth.mjs   Session health score from one transcript (port of session-benchmarking's session scoring)
  procTree.mjs        Processes and listening ports under each claude (ps + lsof, side layout only)
  macPower.mjs        mc's own power reading for the power column (ioreg battery gauge, CPU)
  powerFeed.mjs       The power column's 1 s clock: CPU, memory, the gauge, top's apps and the sessions
  sysMemory.mjs       The Mac's memory, compression, swap and pressure (vm_stat, sysctl)
  topStream.mjs       One long-lived top: every process's CPU, memory and energy impact
  wattchdog.mjs       Reads Wattchdog's snapshot for the power column (used while fresh)
  repos.mjs           Recursive repo scanner for the New Session picker
```

## Mock mode

For iterating on Zoom UX without burning real `claude` sessions, set
`MC_MOCK=<fixture>` before launching. Every session opened in the TUI
will then replay the named fixture from `server/fixtures/` instead of
spawning a real subprocess. Available fixtures:

| Fixture            | Exercises |
| ------------------ | --------- |
| `quick-reply`      | text-only assistant turn |
| `tool-loop`        | assistant → tool_use → tool_result → assistant |
| `long-thinking`    | extended-thinking block + streamed answer |
| `approval-request` | tool approval banner; pauses at `waiting`, resumes when you reply (`a`/`r` in zoom) |

Example:

```sh
MC_MOCK=approval-request npm start
```

Drop a new fixture by adding `server/fixtures/<name>.jsonl`. The
directive schema is documented at the top of `server/mockAgent.mjs`.

`server/` is the data layer — it has no Express anymore. The TUI reads
`fleet.snapshot()` directly and subscribes to `fleet.on('change', …)`.

## Permission mode

Sessions default to `acceptEdits` — claude can read and edit files in the
session cwd without prompting, but still blocks unsafe bash. Valid values are
`default`, `acceptEdits`, `bypassPermissions`, `plan`. Configurable in the
Settings menu (`Esc`) under **GENERAL → Default permission mode**, or via the
command bar with `:perm <mode>`. The mode is swappable mid-session (which is
why it isn't part of the launcher anymore). `bypassPermissions` removes all
guardrails — only use it in trusted, scratch directories.

## Resume previous sessions

Each running session is mirrored to `~/.config/claude-mc/sessions.json`
along with the claude session UUID. To pick up where you left off:

- **From the command bar** — `:resume <slot>` rehydrates in place.
- **List what's saved** — `:sessions`. Drop a record with `:forget <slot>`.

Under the hood we call `claude --resume <session-id>` against the same
working directory. claude restores the prior transcript from its own
on-disk session store.

## Quality-of-life features

Built on top of the reliability layer below.

### Fleet dashboard (`D` or `:dash`)

<p align="center">
  <img alt="Fleet dashboard — sortable table of all live agents" src="https://raw.githubusercontent.com/xxyjoel/ba-mission-control/main/assets/dashboard.gif" width="800">
</p>

A single-screen table — one row per live agent — for triage when you
have more than a handful of slots running. Columns: slot, name, model,
status pill, ctx %, tok/min, $ session, age, activity. Sortable:

- `S` cycles the sort column (`slot → status → ctx → tpm → cost → age`)
- `R` reverses direction
- `↑` `↓` moves the highlight (the focused slot tracks)
- `↵` zooms the highlighted slot
- `D` or `esc` closes

The dashboard's top line shows today's spending on this Mac against the
daily budget, and the plan week's total — so "how much have I spent
today?" is one keystroke from any view.

### Cost guardrails — `:cap` and `:budget`

Two tiers of cost protection, both off by default (set the values to
opt in):

- **Per-slot cap** — `:cap <slot> <usd>` refuses further messages to that
  slot once its `costSession` reaches the cap. This covers sends from the
  grid, broadcast, approve and typing in zoom (Enter and pastes are refused;
  a respawn after `:model` or `:perm` keeps the cap). `<slot>` can be any
  live slot up to the fleet size, not just 1–10. `:cap default <usd>`
  persists a fleet-wide default for every new launch; it does not change a
  slot you capped by hand. Raise the cap with the same command to continue
  (`:cap 3 10` bumps slot 3 to $10). A hand-set cap stays until that slot is
  relaunched (`:cap <slot> 0` turns it off but still counts as hand-set).
- **Daily budget** — `:budget <usd>` refuses to start sessions once today's
  Claude Code spending on this Mac (every claude, in mc or not, since local
  midnight) reaches the budget: New Session, `:template`, `:resume`,
  `:resume-all`, auto-resume at boot, `:clear` / `:restart` (refused before
  the kill) and `:cr`. Sessions already running keep running, and a running
  session that restarts itself is not blocked: crash auto-restart, and the
  restart that `:model` or `:perm` does. Use `:budget 0` to disable. `:budget` alone
  shows today's spend. In the first second after mc starts, before the first
  count of today's spending, a launch is refused with `counting today's
  spending`, and auto-resume at boot waits for the count.

Both limits act on the next message or launch. A turn that is already
running finishes, and a message queued before the cap was reached is still
sent, so the final total can end a little past the figure.

Both also have form-editable rows under the SAFETY section of the
settings menu (`,` or `esc`), next to the header's weekly budget.

### Session templates — `:template <name>`

Pre-configured bundles of N session launches with model / permission /
prompt baked in. Bundled defaults at first launch (auto-written to
`~/.config/claude-mc/templates.json`):

- **`review`** — 3 sessions (Opus architecture + 2 Sonnets) reviewing
  the same repo in plan mode.
- **`explore`** — 2-session parallel exploration: Opus deep + Sonnet
  fast.
- **`spec-then-implement`** — 2 sessions: Opus writes a spec in plan
  mode; Sonnet implements in acceptEdits.

Usage:

```sh
:template                       # list available templates
:template review                # launch into next N empty slots, using
                                # focused agent's cwd (or process.cwd)
:template review ~/my-other-repo
```

Edit `~/.config/claude-mc/templates.json` to add your own.

### `@file` mentions in zoom

Zoom is claude's own interface, so claude's `@` file mentions work there as
they do in a plain terminal: type `@` and part of a filename to get claude's
picker. mc does not add its own.

## Reliability features

These guard against the failure modes that hit hardest at fleet scale.

- **Quiet at idle (battery-friendly).** An idle fleet coalesces all of its
  background polling into a single shared wakeup (stretching to 3s when
  nothing is working), gates the invisible command-bar caret, and detects
  transcript rotation with one directory stat instead of a per-file sweep.
  At idle the screen is redrawn only when something on it changes (the
  clocks show HH:MM until an agent is working), `sessions.json` is written
  only when a record changes, and `claude agents` is asked every 120 s plus
  once after a launch, kill or exit. Measured with `node
  scripts/measure-idle.mjs` (mc plus every process it starts, 240 s, stub
  agents, one machine): 0 agents 0.96% → 0.23% of one core and 929 → 12
  bytes/s of terminal output; 64 idle agents 1.15% → 0.55%. Renders,
  statuses and keystroke latency are unchanged while agents work.
- **Status truth, regression-proofed.** A card blocked on a question
  (`AskUserQuestion` / plan approval) reads **INPUT** for the entire wait —
  the hook channel goes silent while an ask is pending, and the pending
  prompt now outranks the last "tool running" signal however stale it gets.
  Every real status incident is checked in as a recording under
  `tests/fixtures/status-corpus/` and replayed through the live pipeline
  (`tests/status.replay.test.mjs`) with virtualized time, so a fixed lie
  stays fixed.
- **Press-K-twice to kill.** A first press arms the kill action for 3
  seconds and shows a warning toast; the second `K` confirms and SIGTERMs
  claude and every process it started, then SIGKILLs anything still alive
  after 1.5 s. Eliminates the most painful misfire (accidental loss of
  work). The `:kill` command bar entry follows the same arm-then-confirm
  flow; `:kill!` (bang) bypasses for explicit batch use.
- **Auto-restart on transient errors.** When a `claude` subprocess exits
  unprompted with a non-zero code, the slot retries up to **3 times** with
  widening backoff (2s → 5s → 15s), restarting via `--resume <session-id>`
  so the in-progress conversation is preserved. The retry counter resets on
  the next successful `init` event, so a recovered slot is eligible again
  on its next independent failure. After 3 failed restarts the slot enters
  the errored state with `K clears slot` hint.
- **Pause stops the whole tree.** `P` / `:pause` sends SIGSTOP to claude and
  to every process it started (including Bash-tool shells that run in their
  own session), and resume sends SIGCONT to all of them. If mc dies hard
  while a slot is paused, the next mc start ends the frozen claude it left
  behind (only when the pid, start time and parent all still match).
- **One mc per config dir.** A second mc started on the same config dir
  opens read-only, so two copies cannot overwrite each other's saved
  sessions or spend.
- **Quit can't stall.** `q → save` SIGTERMs every child, gives them a 1.5s
  grace, SIGKILLs any straggler, and exits — a claude wedged on a permission
  prompt can no longer hold mc's shutdown hostage (previously the quit hung
  until a force-close, which orphaned that child into claude's daemon).
- **Background-agent claim detection.** If a session can't resume because
  claude's daemon holds it as a background agent (the usual leftover of a
  force-closed terminal), the card says exactly that — with the fix
  (`claude agents` → stop the orphan, then `:resume` the slot) — instead of
  silently burning restart attempts on a failure that can't succeed.
- **Stuck-detection** (only when mc cannot read claude's status file). When a slot is `working` but has had no transcript
  line and no hook event in the last 5 minutes (screen redraws do not count),
  the card shows a red `STUCK Nm` chip and a one-shot toast fires (`slot N ·
  stuck 5m · no events while working`). Re-arms automatically when the
  slot starts emitting again.
- **Context-pressure toasts.** Crossing 80% / 90% of the model's max
  context fires a yellow / red toast (`slot N · context 80% · consider
  /compact`). Each crossing is fired exactly once; the trigger re-arms
  when the slot drops back under the threshold (post-compaction).
- **Title-row context chip.** When a slot's context passes `warnPct` of the
  `ctxThreshold` setting (defaults: 85% of 150k tokens), the status pill on the
  card title gets a `· 89%` chip in the matching urgency color — yellow near the
  threshold, red past it. Both values are in Settings → GENERAL. Pairs with the
  toast but stays visible at-a-glance.
- **Per-session status stream on disk.** Every lifecycle event the status hook
  emits for a session is appended as NDJSON to:

  ```
  $XDG_STATE_HOME/claude-mc/status/<sessionId>.ndjson
  ```

  (defaults to `~/.local/state/claude-mc/status/`). It survives process
  restarts, slot reassignments and reboots, and it is what to grep when a card
  showed something you did not expect. The conversation itself is not copied
  here — claude keeps that in its own session JSONL under `~/.claude/projects/`,
  and `:transcript` prints the path to it for the focused slot.

  The legacy `FLEET_USE_PTY=0` path additionally writes a combined
  inbound/outbound transcript to `.../claude-mc/sessions/<sessionId>.jsonl`,
  disabled with `MC_NO_TRANSCRIPT=1`. The default PTY path does not write it.
  On both paths `:transcript` prints claude's own session file.

## Known caveats

- **Single user.** No multi-user sessions, no per-user repos.
- **Force-killing mc orphans its children.** claude's daemon adopts an
  orphaned pane as a *background agent*, and that session then refuses
  `--resume` ("currently running as a background agent") until the orphan is
  stopped via `claude agents`. mc's card surfaces this state with the
  remediation; prefer `q → save` (which now cannot stall) over killing the
  terminal.
- **Pause via SIGSTOP** freezes the processes but does not cancel in-flight API
  requests. claude receives their results when it is resumed. A tool that
  detaches itself to pid 1 is outside claude's tree and is not paused.
- **Permission prompts in `default` mode.** The `A` hotkey sends a generic
  "yes, continue" message that unblocks most prompts, but for tight
  control prefer `acceptEdits` or `bypassPermissions`, or answer the prompt
  in zoom.

### State persisted across runs

- **Settings** (theme, layout, default model + permission mode, thresholds) →
  `~/.config/claude-mc/settings.json`.
- **Weekly cost** — every cost delta the fleet reports is folded into an
  ISO-week bucket in `~/.config/claude-mc/costs-week.json`. The week
  rotates automatically every Monday 00:00 UTC.
- **Saved sessions** — per-slot snapshot of cwd / branch / model / session-id
  in `~/.config/claude-mc/sessions.json` so the next launch can `--resume`.

## Smoke test

```sh
npm install
npm start
```

On first launch the grid is empty — you'll see the header and a
"no sessions running" hint. Press `n` (or `Ctrl+N`) to open
the New Session picker. As you launch sessions, cards appear and
autosize to fill the row; the grid wraps to multiple rows once you pass
`settings.gridCols` columns. The bottom fleet log streams events from
every live session.

### New Session modal

One `path` input. As you type, the dropdown below it blends two sources:

- **recents** — the auto-discovered repo list, filtered by case-insensitive
  substring match on repo name or tildified path. Configure the scan
  roots with `:repos`.
- **filesystem completions** — when your query starts with `/` or `~`
  (or contains a `/`), child directories of the deepest existing parent
  are appended. Hidden dirs, `node_modules`, `dist`, and `build` are
  skipped.

Hotkeys:

| Key | Action |
| --- | ------ |
| `↑` / `↓` | move the highlight through suggestions |
| `↵` | launch the highlighted suggestion — or, if nothing is highlighted, the typed path as-is (must already exist) |
| `←` / `→` | cycle the model |
| `Ctrl+B` | open the filesystem browser (familiar `cd`/`ls`-style nav); `↵` inside the picker launches the highlighted folder |
| `esc` | cancel |

Inside the **filesystem browser** (Ctrl+B): `↑`/`↓` or `k`/`j` move the
highlight, `→`/`l` descends into the highlighted folder, `←`/`h` goes
up a level, `.` picks the folder you're currently in, `↵` launches the
highlighted folder immediately. `esc` returns to the path input.

Intentionally absent: mode toggle, create-new (mkdir + git init), resume
banner, branch input, permission picker, initial prompt. The launcher
does one thing: pick a repo and launch. Branch follows the repo's
default; permission mode and prompt are post-launch concerns and
changeable from inside the running session.

Without `claude` on `$PATH` the New Session launch will still succeed at the
fleet level, but the spawned process will exit immediately — you'll see the
error in the per-session tail.

## Tests

```sh
npm test           # run the suite once
npm run test:watch # rerun on file change
```

`npm test` runs `scripts/run-tests.mjs`, which executes every
`tests/**/*.test.*` in its own process. In headless CI (`CI=true`) it skips
the **real-terminal** suites — the node-pty recipes under `tests/recipes/` and
the `*.realparser.test.*` ink-keypress-parser tests — because the GitHub runner
has no usable TTY/PTY (node-pty emits no output; ink mis-parses control bytes).
Those run normally for you locally and on every push (the pre-push hook runs
`npm test` with `CI` unset). Set `MC_RUN_PTY=1` to force them on anywhere.

**The suite never touches your real home.** The runner gives each test file
its own temporary `HOME`, `MC_CONFIG_DIR`, `XDG_STATE_HOME` and
`XDG_CONFIG_HOME`, deletes them afterwards, and sets `CLAUDE_BIN=/usr/bin/false`
so no test can start the real claude (`tests/runner.hermetic.test.mjs` checks
this). Run single files through the runner too:
`node scripts/run-tests.mjs <test files…>`. A bare
`node --test` does not get this protection.

**Tests against the real claude are opt-in.** They are skipped unless you set
`MC_RUN_REAL=1`:

```sh
MC_RUN_REAL=1 node scripts/run-tests.mjs tests/real/claude.real.test.mjs
```

They take about a minute and **cost money**: a few haiku turns and one sonnet
turn on your own claude login. claude itself still writes to your real home
while they run (a folder-trust entry in `~/.claude.json`, lines in
`~/.claude/history.jsonl`, and whatever your own hooks and MCP servers write).

The suite uses Node's built-in `node:test` runner plus
`ink-testing-library` for component rendering. Coverage includes:

- `tests/detectPrompt.test.mjs` — structured-prompt classification
  (numbered, checkbox, lettered Option A/B/C, binary fallback, priority
  rules, the screenshot regression).
- `tests/RepoPicker.test.jsx` — filesystem browser lists real subdirs
  (filtering dotfiles / node_modules / files), ↵ picks a child, `.`
  picks the current folder, esc cancels.
- `tests/NewSession.test.jsx` — single-input launcher: substring
  filtering, ↵ launches the highlighted suggestion, ↵ on a typed real
  path launches it, ←/→ cycles the model, esc closes, nonexistent
  paths show an error and don't launch.
- `tests/TextField.test.jsx` — plain `↵` submits; `⌥↵` (ESC+CR) and
  `Ctrl+J` insert a newline; the meta/shift Return paths are checked
  before the plain-return submit branch so macOS users don't
  accidentally submit half-typed messages.
- `tests/zoom/zoomKeys.realparser.test.jsx` — each zoom key (`Ctrl+Q/F/K/U/J`)
  is driven as raw bytes through Ink's real key parser.
- `tests/zoom/ptyPane.scrollHold.test.jsx` — scroll mode holds its place
  while the session keeps printing.
- `tests/agent.costCap.test.mjs` — the legacy agent refuses a send once the
  session's cost has reached its cap, and `cap 0` means no cap.
- `tests/zoom/ptyPane.guardedInput.test.jsx` — on the default PTY path,
  Enter and pastes typed in zoom are refused once the cap is reached, and the
  cap still holds after a `:model` / `:perm` respawn.
- `tests/App.dailyBudget.test.jsx` — over the daily budget, `:template`,
  `:resume`, `:resume-all` (including its delayed launches), boot
  auto-resume, `:clear` / `:restart` and `:cr` launch nothing.
- `tests/sessionSave.sighup.test.mjs` — closing the terminal keeps the full
  resumable record.
- `tests/costLedger.test.mjs` — each reply counts once: streamed copies,
  the same reply in a resumed or forked file, sub-agent files and advisor
  calls; a half-written last line waits for its end.
- `tests/planRate.test.mjs` — the plan-week estimate: readings only on a
  rise, the highest rate, this Mac's dollars until a rate exists, and the
  new week starting at the reset even before a new reading.
- `tests/status.replay.test.mjs` — every status misreport ever filed is
  checked in as a recording and replayed through the live pipeline, so a
  status bug that is fixed stays fixed.
- `tests/recipes/zoom-text-input.recipes.test.jsx`,
  `tests/recipes/newsession.recipes.test.jsx`,
  `tests/recipes/repopicker.recipes.test.jsx`,
  `tests/recipes/pty.recipes.test.jsx` — declarative recipe coverage for
  each surface (see the section below).

### Recipe-based QA runner

For new feature coverage, prefer the declarative recipe runner in
`tests/lib/recipe.js` over hand-writing render / stdin / assert
boilerplate. A recipe is a JSON-shaped list of steps that drive a
rendered Ink component and assert on the frame at each step. Each step
can `type` characters, `press` a key, `tick` for timers, assert on
`expectFrame` / `expectNotFrame` substrings, or check
`expectCallback` arg arrays. On failure the runner throws with the
failing step's label, the assertion, and the last frame — so you can
diff actual UI against intent.

Example, from `tests/recipes/dashboard.recipes.test.jsx`:

```jsx
import { runRecipe } from '../lib/recipe.js';
import Dashboard from '../../tui/modals/Dashboard.jsx';

test('recipe: dashboard renders one row per LIVE agent (empties filtered)', async () => {
  await runRecipe({
    component: Dashboard,
    props: dashProps(),   // three live agents + one empty slot
    steps: [
      { expectFrame: [/FLEET DASHBOARD/, /3 live/, /alpha/, /beta/, /gamma/] },
      // The empty slot 4 must NOT appear in the body.
      { expectNotFrame: [/EMP|\[4\]/] },
    ],
  });
});
```

Common fixtures (`makeAgent`, `chatTail`, the active `theme`) live in
`tests/lib/fixtures.js` so recipes don't have to redefine boilerplate.
The intent: adding "press X, expect Y" coverage should feel like
writing a JSON document, not a React component.

- `tests/lib/recipe.js` — in-process runner (Ink + `ink-testing-library`).
- `tests/lib/fixtures.js` — agent / tail / theme helpers.
- `tests/recipes/*.recipes.test.jsx` — one file per UI surface.

### Full-PTY recipe backend

The in-process runner is fast but renders Ink in a fake stdout — it can't
catch terminal-specific bugs (e.g. the macOS `Option+Return` split-read
where `ESC` and `CR` arrive in two reads instead of one). The
`runRecipePty` backend in `tests/lib/recipe-pty.js` spawns a real
subprocess inside a pseudo-terminal (`node-pty`) and pipes its output
through a headless xterm.js Terminal so escape sequences are processed
exactly the way iTerm/Terminal.app would process them. Same step DSL
(`type` / `press` / `tick` / `expectFrame` / `expectNotFrame`),
different backend.

```jsx
import { runRecipePty } from '../lib/recipe-pty.js';

test('counter app: + increments', () => runRecipePty({
  command: process.execPath,
  args: ['tests/lib/pty-fixtures/counter-app.mjs'],
  bootDelayMs: 600,
  steps: [
    { expectFrame: [/counter:/, /\b0\b/] },
    { type: '++' },
    { tick: 80 },
    { expectFrame: [/counter:[^\n]*\b2\b/] },
    { press: 'q', expectExit: 1500 },
  ],
}));
```

Use the in-process runner for fast component tests and the PTY runner
for "does this work when wrapped by a real terminal." See
`tests/recipes/pty.recipes.test.jsx` for working examples.

`node-pty` ships a prebuilt `spawn-helper` whose executable bit is
sometimes dropped by `npm install`. A `postinstall` script
(`scripts/fix-node-pty.mjs`) restores it automatically — if you see
`posix_spawnp failed` after a fresh install, run `npm install` again or
re-run the script manually.
- `tests/humanize.test.mjs` — ANSI strip, path collapse, UUID shorten,
  JSON collapse, idempotency.
- `tests/MockAgent.replay.test.mjs` — every shipped fixture replays
  cleanly; approval fixture pauses at `waiting` and resumes on `send()`.

When iterating on UI without API spend, prefer:

```sh
MC_MOCK=approval-request npm start
```

…to exercise the structured-prompt + APPROVE? marker flow against the
canned fixture instead of a real `claude` session.

---

## About BlueArch

Mission Control is designed and built by **[BlueArch](https://www.bluearch.io)**, a
cloud governance and efficiency company.

Our work is about the same problem in two places. In the cloud it is idle capacity,
oversized instances and spend nobody attributed. In AI development it is agents left
running in a closed terminal, fan-out whose cost lands on no session, and a bill that
arrives a month after the decision that caused it.

Mission Control answers that for Claude Code: measure the spend per session while it
happens, attribute the sub-agents back to the run that spawned them, surface the
sessions you forgot were open, and let you set a figure the fleet is not allowed to
pass. Governance you can act on at the moment it matters, not a report afterwards.

- Website — **[bluearch.io](https://www.bluearch.io)**
- Issues and source — [github.com/xxyjoel/ba-mission-control](https://github.com/xxyjoel/ba-mission-control)
- Licensed AGPL-3.0-only. Open source, self-hosted, yours to audit.
