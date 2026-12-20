# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- The header's `cost·week` is now the plan week's cost for the whole Claude
  account: `≈$X`, estimated from the 7d plan % and this Mac's dollars per
  plan point. It is meant to err low; that assumes the plan counts use in
  proportion to API price, which is not verified. Until mc has learned a
  rate it shows this Mac's dollars, labelled `Mac`.
- Setting **Weekly budget (header)** (`weeklyBudgetUSD`; 0, the default,
  hides it). The week figure turns yellow at 80% and red at 100%. Display
  only. It replaces the fixed $250 the header showed before.
- The details tab's COST section: the session's cost since it started, and
  its share of this plan week by model, with advisor calls and tokens.
- The power column lists the 10 apps and services with the highest energy
  impact (Apple's score, the same as Activity Monitor's Energy tab), read
  from one long-lived `top`. Helper processes count under their app, and
  `└ mc sessions` shows your sessions' share under your terminal app.
- The power column's SYSTEM section shows the Mac's CPU, memory used of
  total, memory pressure, compressed memory (with its ratio) and swap.
- A `mc itself` row shows mc's own CPU and memory, and the CPU of the `top`
  it runs.
- Setting **Power column: app refresh** (`powerRefresh`): `auto` (1 s on
  mains power, 5 s on battery), `1s`, `2s` or `5s`. `MC_NO_TOP=1` turns
  `top` off.

### Changed
- mc counts spending by recounting claude's saved conversations, not by
  adding up session totals. The old running tally could count the same
  spend again and showed days of over $12,000. The daily budget now counts
  every Claude Code reply on this Mac since local midnight: claude runs
  outside mc count too, and the day starts at local midnight (it was UTC).
- The grid cards no longer show the session's cost. It is in the details
  tab (side layout) and in zoom (the grid layout has no details tab). The
  dashboard keeps its COST column for sorting.
- A session's cost counts advisor calls, and each sub-agent reply once
  (claude writes a streamed reply several times). 1-hour cache writes are
  priced at 2× input, not the 5-minute rate.
- The power column refreshes every second: CPU, memory and compression
  always, the apps and sessions at `top`'s interval. It used to refresh
  every 10 s. `top` costs about 12% of one CPU core at 1 s and 2.5% at
  5 s (measured on an M4 Pro), which is why `auto` slows it on battery.
  When the column is hidden, mc's checks stop at once and `top` stops 15 s
  later, so a short pop-up does not restart it.
- Each session's energy, CPU and memory now come from `top`'s sample, so
  they are per-second figures. Memory is `top`'s figure for each process,
  close to Activity Monitor's, so it reads differently from the old `ps`
  resident size. Each session row has a memory column.
- A session's `≈ W` is now its share of the Mac's energy impact, applied
  to the Mac's watts. It used to be its share of the Mac's CPU.
- The battery gauge is read every 5 s instead of every 10 s.
- The side card's session health dot moved to the start of its bottom row,
  before the context bar, so it sits in the card's bottom-left corner.

## [1.4.0] — 2026-12-13

### Added
- mc scores each session's health itself, from that session's own
  transcript: stuck loops, failed tools, token efficiency and how the
  prompts are going, as one 0–100 score with a verdict. It shows as
  `●78↑` on the grid card, the side card and the zoom stats line. Two
  sessions in one folder now have their own scores, and nothing else needs
  to be installed.

### Changed
- The side card's vitals row shows the session health dot where the MCP
  chip (`mcp 3✓ 1✗`) was. The details tab still lists the MCP servers.
- mc no longer reads the session-health plugin's
  `.project-health/history.jsonl`. The plugin can keep running; mc ignores
  its file.
- The MCP setting no longer promises a chip on the cards.

### Fixed
- Zoom no longer throws when a health reading has no score.

## [1.3.0] — 2026-12-11

### Added
- Side panel layout (Settings → LAYOUT → Layout: `side`). Cards sit in a
  column on the left; the selected session's own claude screen fills the
  right. `↵` types into it and `Ctrl+Q` steps back. It needs 115×24;
  smaller terminals get the grid.
- The right pane has three tabs, switched with `Tab`:
  - **session**: the live claude screen.
  - **details**: a one-line summary of code changes, processes and
    listening ports under the session's claude, orphan ports (`x` then `y`
    stops one), MCP servers, plugins and skills read from claude's
    transcript, and background shells and agents.
  - **changes**: the files uncommitted in the session's folder, from git.
    A wide pane shows the selected file's diff beside the list. `↵` steps
    in: `↑` `↓` pick a file, `↵` opens its whole diff, `Esc` steps back.
    With nothing uncommitted, it shows the session's own recent edits.
- A power column from 180 columns: the Mac's power on top, the sessions'
  share of it below. mc reads the Mac's watts and battery itself from the
  battery gauge. Wattchdog, when it runs, adds the chip's watts and the top
  apps.
- The card timer shows the time claude worked. Clocks show local time.
- Plan usage numbers say when they are old.

### Changed
- The header is one row in the grid and side layouts. The rest moved to the
  dashboard.
- `new reply · read it →` is light orange, set apart from the green
  `your turn →`.
- Settings (`Esc` or `,`), New Session (`n`, with its `Ctrl+B` folder
  browser), `:repos` and the shell (`!`) open as pop-ups, centered on the
  window, in front of the cards. Settings keeps one height for every tab.
  The shell takes about 80% of the window each way.

### Fixed
- The plan's 7d (and 5h) percentage no longer drops back to an old value.
  Every claude writes its last known numbers to abtop's file with the current
  time, so an idle claude wrote yesterday's 80% over today's 94%. mc keeps the
  highest reading for each window until it resets.
- A slot whose transcript, hook status or sub-agent file cannot be opened,
  or whose restart fails to spawn, no longer exits mc.
- A slot whose conversation claude holds in a background session no longer
  restarts into claude's refusal and errors. mc opens that session in the
  slot with `claude attach`. claude 2.1.341 changed the refusal's wording to
  "That session is running in the background (<id>)", and mc now recognizes
  it.

## [1.2.9] — 2026-11-28

### Changed
- Card status now comes from the state claude writes about itself
  (`~/.claude/sessions/<pid>.json`) plus exact transcript and hook records.
  No screen check and no text rule decides it while that file is readable.
  Older claude versions fall back to the previous rules.
- A long tool call shows its facts, such as `Bash · 8m of 10m`, instead of
  `STUCK`. It is flagged only when it runs 30 s past its own time limit.
- The selected card's border is now white in every theme. On BlueArch it was
  teal, like a WORKING card. All other colors are unchanged.

### Added
- `new reply · read it →`: a finished turn stays marked until you open the
  slot in zoom, ahead of `check back`.
- Tool permission prompts show at once, from claude's `PermissionRequest`
  hook. Slots pick up the new hooks when their claude starts or restarts.

### Fixed
- A card no longer reads IDLE while claude still runs its end-of-turn hooks
  (seen for about 50 s per turn with a slow Stop hook).
- A card whose turn is over but whose background agents still run no longer
  reads WORKING.

## [1.2.8] — 2026-11-17

### Fixed
- A terminal resize no longer leaves rows of the old screen behind (a second
  status bar, a stray border, mc's key hints inside claude's text). Once the
  resize has been quiet for 250 ms, mc repaints its whole screen.
- A narrow window no longer cuts figures short. The zoom stats line read
  `$428 (w$506)  7d3` for $4281.56, wk $5068.99 and 7d 35% at 81 columns; it
  now drops whole items and keeps the rest exact. The status bar no longer runs
  its two hint strings together.
- The zoom header keeps claude's status word at every width. At 81 columns it
  used to lose the permission mode and the status word off its right edge.

## [1.2.7] — 2026-11-17

### Added
- Every card now says whether the session is ready for you. An idle card with
  nothing running and no plan left open reads `your turn →` in green; it used
  to show nothing. A working card with no progress for 5+ minutes reads
  `take a look →`. Anything still running, in the turn or in the background,
  never reads green.

### Fixed
- A Bash command claude runs in the background no longer disappears from view
  when claude's turn ends. The card's current-item row shows the job with its
  age (or how many run, and the oldest age), the triage row says
  `check back`, the zoom header counts the jobs, and Zoom's `Ctrl+U` panel
  lists them. mc reads all five ways claude reports a background start, jobs a
  sub-agent starts, and the shells claude has running. A card read IDLE with
  nothing else for 2 days 18 hours while two leftover wait loops ran.
- A background agent no longer drops out of the card's count when it goes quiet
  for more than a minute. It counts from its launch notice until its finish
  notice. Over 30 days of local logs, half of all sub-agents went quiet that
  long while running.

## [1.2.6] — 2026-11-16

1.2.5 never reached npm: its release run failed on a timing bug in a test
on macOS. 1.2.6 fixes that test and includes every change listed under 1.2.5
and 1.2.4. mc itself is unchanged from 1.2.5.

## [1.2.5] — 2026-11-16

1.2.4 never reached npm: its release run failed on a test that needs a real
terminal. 1.2.5 includes every change listed under 1.2.4.

### Added
- Claude Fable 5.2, Sonnet 5.5 and Haiku 5.5 can be picked in New Session and
  with `:model`, at their published rates. Haiku 5.5 is priced at its rate for
  prompts up to 100,000 tokens; longer prompts cost 5× and are undercounted.

## [1.2.4] — 2026-11-06

### Fixed
- In zoom, moving the cursor in claude's input box without typing (arrow keys)
  no longer lifts mc's cursor a row higher each time.
- The quit menu names one save key, `[q]`, so q then q is the command. `s` and Enter still save but are no longer listed.
- A session claude compacts on its own while idle no longer shows WORKING.
  mc read claude's compaction summary as a new message from you.
- Dictation and other input tools show their live preview in claude's input
  box in zoom. mc used to leave the terminal's real cursor at the bottom of
  the screen, so dictated words appeared over the status bar.
- Links claude draws in zoom keep their URL. When claude writes only a link's
  title (it does this in terminals that can follow links), zoom now passes the
  link through, so an artifact link can be opened from mc.
- Zoom no longer hides a line of your own typing when it reads like claude's
  "update available" notice. Rows inside claude's composer are never treated
  as the notice.
- The model catalogue keeps each model's real output cap. The CLI probe's
  per-run limit used to overwrite it, halving Opus's figure on every probe.
  The run limit is now kept separately.
- `:sessions` lists the same set `:resume-all` restores. Sessions you closed
  are pruned from the saved map at boot (history keeps them).
- `:resume` and `:forget` accept slots up to the configured fleet size, not
  just 1–10.
- `q` then `q` in the quit box saves and quits. Only `[d]` quits without saving.
- Kill and restart no longer leave a claude running: mc sends SIGTERM, then
  SIGKILL after 1.5 s, and a respawn waits for the old claude to exit.
- Pause, resume and kill reach every process claude started, including the
  shells its Bash tool runs. Resuming restores the status from before the pause.
- A claude left frozen (paused) by an mc crash is ended at the next mc start.
- Two copies of mc started at the same moment can no longer both take the
  config dir; the lock is released only after every claude has stopped.
- The daily budget is also checked by `:resume`, `:resume-all`, auto-resume
  at boot, `:clear` / `:restart` and `:cr`. A crash auto-restart or a
  `:model` / `:perm` restart of a running session is still not blocked.
- `:cap <slot>` accepts any live slot, and `:cap default` no longer
  overwrites a cap you set on one slot by hand.
- Typing in zoom obeys the cost cap, and zoom stays open when `:model` or
  `:perm` restarts the session.
- Mock mode (`MC_MOCK`) zoom never starts a real claude.
- claude's permission-mode line stays visible in zoom after claude installs an
  update.
- mc's record of the permission mode follows changes you make inside claude.
- A paused slot shows PAUSED even when its hooks last said working.
- STUCK ignores screen redraws and never shows beside waiting or paused.
- Hook status times come from when the event happened, so replayed old
  events no longer light the background-agent chip.
- When git fails the card shows `?` instead of a clean dot, and a folder that
  is not a repo shows no git chips. The unused `gitPollSec` setting is gone.
- `:model` compares against the model claude is actually running, so picking
  the same model (or `auto` again) does not restart the session. The
  Dashboard shows that model and its context use.
- A slot is reported as resumed only when it really resumed; otherwise the
  toast says it opened fresh. One session id can be live in only one slot.
- `:resume` with a bad slot number (`:resume 99`, `:resume 1 99`) warns and
  restores nothing.
- Up and Down move by the columns the grid actually draws.
- Queued messages are sent one at a time, each with its own Enter.
- Cards are at least 34 columns wide and no card row wraps. A 120-column
  terminal now draws 3 columns even when the setting asks for 4 or 5.
- The Dashboard strips terminal escapes from activity and names and keeps the
  NAME column aligned for wide characters.
- `:transcript` and `:where` print the real path of claude's transcript.
- A new claude parked on its folder-trust dialog shows as waiting and no
  longer swallows your first message.
- mc started from inside a claude session no longer turns off transcripts
  for its own claude slots.
- README: it now says closing the terminal and Ctrl-C save sessions;
  zoom scroll is `Ctrl+F`; `N` is not a hotkey.

### Changed
- New-model discovery no longer polls `claude --version` every 60 s. mc checks
  at boot, then only when an install changes the folder holding `claude`.
- `.mc/MEMORY.md` injection and `:remember` are off by default. Turn on
  *.mc/MEMORY.md auto-inject* in Settings → PLUGINS. Settings saved earlier may
  already hold `true` and keep it.
- Quieter at idle: the screen is redrawn and `sessions.json` written only when
  something changes, and `claude agents` is asked every 120 s (plus once after
  a launch, kill or exit) instead of every 20 s. Measured with 0 agents:
  0.96% → 0.23% of one core, 929 → 12 bytes/s of terminal output.
- Sub-agent files that have settled are no longer re-checked on every scan.
- `scripts/measure-idle.mjs` counts mc's child processes too.
- `npm test` gives each test file a temporary home, so tests never touch your
  real `~/.claude` or `~/.config/claude-mc`. Tests against the real claude
  are opt-in with `MC_RUN_REAL=1` (billed).

## [1.2.3] — 2026-09-24

### Fixed
- Settings SUBSCRIPTIONS tests: poll until probes leave `◌ checking…`
  instead of a fixed 60ms (macOS CI race across the whole tab).

## [1.2.2] — 2026-09-24

### Fixed
- Release CI flakes: wait for Settings disconnect auth re-probe; freeze
  Dashboard elapsed clock in null-meter comparison.

## [1.2.1] — 2026-09-24

### Fixed
- Release CI: wait for Settings disconnect re-probe; skip hung characterize
  pins under CI (macOS · node 20 wall-clock).

## [1.2.0] — 2026-09-24

### Added
- **Subscriptions — run Cursor next to Claude.** Settings → SUBSCRIPTIONS
  connects Cursor (`cursor-agent`); New Session picks a provider when two are
  enabled; a Cursor slot zooms into the real interactive Cursor TUI. Same
  fleet grid and card shape; cost/tokens stay honestly unmeasured (`$-.--` /
  `-`) until optional usage sync.
- **Per-subscription Aggregate / Header** when more than one provider is on —
  each row keeps its own plan meters; nothing is blended across vendors.

### Fixed
- **Zoom/Card `ctx ?%` and missing model chip after resume.** Launch/`resume`
  often stores a CLI id (`claude-opus-5`) as `model`; resolve that back to the
  catalog so maxCtx and `[OPUS …]` render.
- **`:resume-all` looked like a crash when Claude held a “background session”.**
  Claude 2.1.273 says `background session` (not only `background agent`); the
  refusal classifier now matches and tips `claude stop <id>` instead of
  auto-restarting into the same refusal.

## [1.1.17] — 2026-09-21

1.1.16 never published either — its macOS job wedged and GitHub killed it at the
six-hour cap, so the run is recorded as cancelled and named no file.

### Fixed
- **The zoom view and the card showed different status for one session.** The
  card renders the DERIVED status from the fleet snapshot; zoom rendered the
  live agent instance, where `.status` is only the connector's opinion and the
  hook feed, approval scrape and freshness gates have not been applied. They
  disagreed exactly when the derivation overrode the connector, which is the
  reason the derivation exists. Reported four times as "says WORKING in zoom,
  says IDLE in the fleet view".
- **Scrolling back in the zoom view went dead after the pane changed height.**
  1.1.15 stopped a resize throwing a scrolled-back reader to the bottom, but
  left the scroll-back counter measured in the old geometry. Shrinking the pane
  opened phantom room that key presses were spent on, while the renderer
  ignores that region once you are scrolled back — so N presses moved the
  counter and no rows, where N is the number of rows the pane lost. The trigger
  needs no keystroke: a toast landing or claude editing its todo list resizes
  the pane under you.
- **A wedged test file could burn a whole release.** The runner used a
  sequential `spawnSync` with no timeout, so one file that never exits stopped
  the suite indefinitely. Each file now gets a five minute wall clock and a
  timeout is reported by name.

### Changed
- **The card's title row shows one status word.** It used to carry a second one
  for background work, in a different colour, which left a reader unable to tell
  which described the session. Background work is now listed in the body row
  with the sub-agents: `⋔3 agents running`, or `⋔ background agents running`
  when the server can see work it cannot count.

### Known
- Scrolling back through history is still limited by what the terminal emulator
  retains, and claude repaints its frame in place rather than letting lines
  scroll off, so little accumulates during normal operation. Measured: 120 lines
  of output left the buffer at its starting size. Sourcing history from the
  session transcript instead is a design change, not a patch.

## [1.1.16] — 2026-09-20

1.1.15 never published. Its release failed on two tests that pass on a
developer machine and cannot pass on a headless runner.

### Fixed
- **Colour-dependent assertions no longer depend on the environment.** The
  ShellOverlay tests locate the cursor by the background colour it is painted
  in. chalk picks its colour level once, at import, from the environment:
  truecolor on a terminal, and none at all on a CI runner with no TTY — so a
  correct frame carried no escape to match and the assertion failed. The fix
  pins the level inside the test rather than widening what it matches. A first
  attempt widened the matcher to the 16-colour palette and appeared to work,
  because the author's shell exports FORCE_COLOR=3 and the simulated CI run
  therefore still had colour. Verified with FORCE_COLOR unset: 156 files, 1096
  tests, 0 failures.

## [1.1.15] — 2026-09-20

Correctness pass on the things the fleet view was quietly getting wrong, and an
audit of the npm page against the code.

Entries for 1.1.2 through 1.1.14 were never written; the git log is the record
for those.

### Fixed
- **The fleet log was empty after every resume or restart.** Attaching to a
  session replayed the last 256 KiB of its transcript into a scratch object and
  threw the parsed tail away, then moved the read offset past it. Four earlier
  commits enlarged the ring buffer from 16 entries to 320; the ring they
  enlarged was empty.
- **Background agents started by a workflow were never counted.** The usage scan
  listed one directory. Claude Code writes workflow sub-agents to
  `subagents/workflows/<runId>/`, one level deeper. Measured on a live session:
  20 files seen, 60 skipped. Their token spend was never folded into the parent
  either, so fan-out sessions under-reported their cost.
- **A restart destroyed the terminal scrollback,** so the zoom view had nothing
  to scroll. `start()` disposed the emulator and built a new one every time it
  ran, including on auto-restart, model change and permission change.
- **PageUp and PageDown stopped reaching a pager** in the `!` shell overlay. The
  keys were intercepted and never forwarded, and on the alternate screen there
  is no scrollback to move, so inside `less`, `man` or `vim` they did nothing at
  all. Neither view checked which buffer the child was on.
- **A resize threw a scrolled-back reader to the bottom** of the zoom view. The
  row count changes whenever a panel opens, so reading history was interrupted
  by an unrelated toast.
- **The card's session clock measured the wrong thing.** It read how long
  Mission Control had held the agent object, so sessions launched together all
  showed the same value and a conversation days old rendered as minutes. It now
  reads the first timestamp in the session transcript.
- **Hiding the fleet log did not return its rows to the grid.** The
  `showFleetLog` setting never reached the layout, which charged its full line
  count either way. The `[` and `]` pane keys read the same wrong page size.
- **The cursor painted on the wrong row** when the shell overlay was scrolled
  back, comparing a window index against a buffer-relative row.

### Changed
- The background chip on the card no longer repeats the agent count that the row
  below it already shows. The label stays, because it is the only thing on the
  card that distinguishes background work when the count is unknown.
- README and package metadata corrected against the code. Costs are computed
  from token counts against a rate table, not read from a field the default path
  does not emit; the fleet ceiling is 64, not 10; the architecture section
  described a rollback path as if it were the default. Seven palettes, not six.

### Removed
- forge is no longer wired into this repository.

## [1.1.1] — 2026-07-27

Stability + release-integrity patch.

### Fixed
- **`!` shell overlay no longer crashes the app.** On hosts where node-pty's
  prebuilt `spawn-helper` lost its executable bit (npm/npx skip the `postinstall`
  that chmods it), `pty.spawn` threw `posix_spawnp failed` out of a React effect
  and took down the whole TUI. Now: (a) the helper is chmod'd **at runtime on
  boot** (not just postinstall), fixing the root cause for `npx`/global installs;
  (b) `getShellSession` catches the spawn and shows an error banner instead of
  throwing; (c) `resolveShell()` falls back through `[$SHELL, /bin/bash, /bin/sh]`.
- **Global crash net:** an uncaught exception now restores the terminal and exits
  cleanly with a report pointer, instead of dumping a raw stack over the alt-screen.

### Added
- `npm run start:diag` — instrumented launch (`MC_HEAP_LOG` + heap-snapshot at the
  ceiling) to capture the long-uptime OOM under investigation.
- **Release pipeline:** tag-driven, CI-published, provenance-signed
  (`.github/workflows/release.yml`) so the published npm build is verifiably the
  tested, tagged commit. See `RELEASING.md`.

## [1.1.0] — 2026-07-26

### Added
- **In-app shell overlay** (`!`) — a persistent `$SHELL` pane for `aws sso login`,
  `git`, `kubectl`, etc. without leaving mc. `Ctrl+Q` closes; every other key
  forwards to the shell. Hardened against the freeze / can't-exit class.
- **Opt-in heap instrumentation** for diagnosing long-uptime memory growth:
  `MC_HEAP_LOG=1` logs rss/heap + per-structure counts every 60 s to
  `~/.local/state/claude-mc/heap/`; `kill -USR2 <pid>` writes a heap snapshot
  on demand. Inert in normal use.

### Changed
- **Zoom revive-on-zoom**: zooming/resuming a session whose PTY is mid-restart
  now revives it instead of throwing `attachZoomView: agent.pty not running`
  (the reported `:resume-all` failure). A deliberately-killed slot still refuses.
- **Reliability**: swallow `SIGTSTP` so `Ctrl+Z` can't strand the fleet; the
  terminal bell is gated to the zoomed agent (no more background-agent screen
  flash); fleet re-renders are coalesced for lower idle CPU/battery.
- **Metrics accuracy**: tok/min excludes cache reads (was inflated ~100×);
  weekly cost is no longer duplicated per card; token/cost totals reset on
  `/clear`.
- **Memory hygiene**: bounded the `_usageByMsg` and `pendingSubagents` maps so
  they stay flat across long no-`/clear` sessions.
- Removed the 200k cap on the context-window warning threshold.

## [1.0.0] — 2026-07-26

First public open-source release.

### Added
- **Matrix** green-phosphor theme, selectable in Settings → Colors or via
  `:theme matrix`. BlueArch remains the default palette.
- `LICENSE` (AGPL-3.0), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and a PR
  template for open-source contribution.
- npm packaging as the scoped public package `@bluearch/mission-control`
  (`npx @bluearch/mission-control`), with a `files` allowlist so only runtime
  code ships.
- CI dependency-audit job (`npm audit`).

### Changed
- Hardened hook-settings command construction to quote executable/emitter paths
  (safe under install directories containing spaces).

### Notes
- Everything runs locally: no telemetry, no network service, no account beyond
  your own Claude authentication.
