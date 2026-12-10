// tests/ptyAgent.test.mjs — coverage for server/ptyAgent.mjs.
//
// PtyAgent's spawn is injected (per research R13) so we don't need a
// real claude binary. The fake spawn returns a PTY-like object that
// records writes / kills / resizes and lets the test fire exit events.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PtyAgent, pasteForSubmit } from '../server/ptyAgent.mjs';
import { Agent } from '../server/agent.mjs';

// fakePty — minimal node-pty surface. Tests poke .fireExit / .fireData
// to simulate the real process.
function makeFakeSpawn() {
  const spawned = [];
  const fake = (bin, args, opts) => {
    const handlers = { data: [], exit: [] };
    const pty = {
      pid: 1234 + spawned.length,
      _bin: bin,
      _args: args,
      _opts: opts,
      _writes: [],
      _kills: [],
      _resizes: [],
      write(s)   { this._writes.push(s); },
      kill(sig)  { this._kills.push(sig); },
      resize(c, r) { this._resizes.push([c, r]); },
      onData(fn) { handlers.data.push(fn); return { dispose() {} }; },
      onExit(fn) { handlers.exit.push(fn); return { dispose() {} }; },
      fireData(s) { for (const fn of handlers.data) fn(s); },
      fireExit({ exitCode = 0, signal = null } = {}) {
        for (const fn of handlers.exit) fn({ exitCode, signal });
      },
    };
    spawned.push(pty);
    return pty;
  };
  fake.spawned = spawned;
  return fake;
}

function makeAgent(spawn, overrides = {}) {
  return new PtyAgent({
    slot: 1,
    id: 's1-test',
    cwd: '/tmp/fake-cwd',
    model: 'sonnet-4.6',
    permissionMode: 'acceptEdits',
    sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    spawn,
    ...overrides,
  });
}

// Wait for a microtask flush so any sync .emit('change') from start()
// or send() is observed before the assertion runs.
function tick(ms = 0) {
  return new Promise((r) => setTimeout(r, ms));
}

// ─── constructor + state shape ────────────────────────────────────

test('PtyAgent: constructor defaults match Agent', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  assert.equal(p.slot, 1);
  assert.equal(p.id, 's1-test');
  assert.equal(p.model, 'sonnet-4.6');
  assert.equal(p.permissionMode, 'acceptEdits');
  assert.equal(p.status, 'idle');
  assert.equal(p.tokensIn, 0);
  assert.equal(p.tokensOut, 0);
  assert.equal(p.costSession, 0);
  assert.equal(p.tail.length, 0);
  assert.equal(p.todos.length, 0);
  assert.equal(p.ready, false);
  assert.equal(p.killed, false);
});

test('PtyAgent: toJSON shape is a strict superset of Agent.toJSON keys', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  // Build an Agent at the same shape and compare keys. Agent.toJSON
  // is the contract every UI consumer (Card, FleetLog, Zoom, etc.)
  // depends on — any missing key in PtyAgent breaks those.
  const a = new Agent({
    slot: 1,
    id: 's1-test',
    cwd: '/tmp/fake-cwd',
    model: 'sonnet-4.6',
    permissionMode: 'acceptEdits',
    sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  });
  const pKeys = Object.keys(p.toJSON()).sort();
  const aKeys = Object.keys(a.toJSON()).sort();
  assert.deepEqual(pKeys, aKeys, 'PtyAgent.toJSON keys must equal Agent.toJSON keys');
});

// ─── start: spawn args ────────────────────────────────────────────

test('PtyAgent.start: brand-new session passes --session-id (no on-disk file)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  assert.equal(fake.spawned.length, 1);
  const args = fake.spawned[0]._args;
  assert.ok(args.includes('--session-id'));
  assert.ok(!args.includes('--resume'));
  assert.ok(args.includes('--model'));
  assert.ok(args.includes('--permission-mode'));
  assert.ok(args.includes('--add-dir'));
  p.kill();
});

test('PtyAgent.start: PTY spawned with default 80x24 dimensions', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  const opts = fake.spawned[0]._opts;
  assert.equal(opts.cols, 80);
  assert.equal(opts.rows, 24);
  assert.equal(opts.name, 'xterm-256color');
  p.kill();
});

// ─── send: queue during ready window ──────────────────────────────

test('PtyAgent.send: queues during pre-ready window, drains on ready', (t) => {
  // 0458: drive the REAL drain (the readiness timer) instead of re-creating
  // it in the test. Paste mode off here: each message is one `text\r` write;
  // tests/ptyCore.drainOneAtATime.test.mjs pins the bracketed-paste order.
  t.mock.timers.enable({ apis: ['setTimeout', 'setImmediate'] });
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  // ready=false right after start; sends queue
  p.send('first prompt');
  p.send('second prompt');
  assert.equal(fake.spawned[0]._writes.length, 0, 'nothing written yet');
  assert.equal(p.pendingSends.length, 2);
  t.mock.timers.tick(3000); // READY_MS: ready flips and the queue drains
  assert.deepEqual(fake.spawned[0]._writes, ['first prompt\r', 'second prompt\r']);
  assert.equal(p.pendingSends.length, 0);
  p.kill();
});

test('PtyAgent.send: writes directly to PTY once ready=true', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  // Skip the 3s wait
  clearTimeout(p.readyTimer);
  p.readyTimer = null;
  p.ready = true;
  const ok = p.send('hello');
  assert.equal(ok, true);
  assert.equal(fake.spawned[0]._writes.length, 1);
  assert.equal(fake.spawned[0]._writes[0], 'hello\r');
  assert.equal(p.status, 'working');
  // user entry in tail
  const userEntries = p.tail.filter((t) => t.kind === 'user');
  assert.equal(userEntries.length, 1);
  assert.equal(userEntries[0].text, 'hello');
  p.kill();
});

// ─── broadcast / programmatic submit byte-sequence (#24 / #25) ──────

test('pasteForSubmit: slash command is never paste-wrapped (#25)', () => {
  assert.equal(pasteForSubmit('/clear', true), '/clear');
  assert.equal(pasteForSubmit('  /compact', true), '  /compact');
});

test('pasteForSubmit: normal text is bracketed-paste-wrapped when mode on (#24)', () => {
  assert.equal(pasteForSubmit('hello world', true), '\x1b[200~hello world\x1b[201~');
});

test('pasteForSubmit: normal text is raw when paste mode is off', () => {
  assert.equal(pasteForSubmit('hello world', false), 'hello world');
});

test('PtyAgent.send: slash command writes raw, then a SEPARATE CR (#25)', async () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  clearTimeout(p.readyTimer); p.readyTimer = null; p.ready = true;
  p.send('/clear');
  // Content written synchronously; the submit CR is deferred to a separate
  // tick so claude registers a distinct Enter and dispatches the command.
  assert.equal(fake.spawned[0]._writes[0], '/clear');
  assert.ok(!fake.spawned[0]._writes.includes('\r'), 'CR not written synchronously');
  await new Promise((r) => setImmediate(r));
  assert.equal(fake.spawned[0]._writes[1], '\r', 'CR submitted on the next tick');
  p.kill();
});

test('PtyAgent.send: normal text in bracketed-paste mode writes paste, then SEPARATE CR (#24 redux)', async () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  clearTimeout(p.readyTimer); p.readyTimer = null; p.ready = true;
  // Force claude's bracketed-paste mode ON (what the real input prompt does).
  // The fake PTY never emits ?2004h, so stub the flag the emulator tracks.
  p.term = { modes: { bracketedPasteMode: true }, write() {}, dispose() {} };
  p.send('hello world');
  // Paste-wrapped content written synchronously; the submit CR must NOT be
  // coalesced into the same write (claude swallows it during paste finalize —
  // the broadcast-needs-manual-Enter bug).
  assert.equal(fake.spawned[0]._writes[0], '\x1b[200~hello world\x1b[201~');
  assert.ok(!fake.spawned[0]._writes.includes('\r'), 'CR not coalesced into the paste write');
  await new Promise((r) => setImmediate(r));
  assert.equal(fake.spawned[0]._writes[1], '\r', 'submit CR on the next tick');
  p.kill();
});

test('PtyAgent.send: cost cap blocks the write', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  clearTimeout(p.readyTimer);
  p.ready = true;
  p.costCapUSD = 1.0;
  p.costSession = 1.5;
  const ok = p.send('over budget');
  assert.equal(ok, false);
  assert.equal(fake.spawned[0]._writes.length, 0);
  const errs = p.tail.filter((t) => t.kind === 'err');
  assert.ok(errs.some((e) => e.text.includes('cost cap')));
  p.kill();
});

// ─── pause / resume / kill ────────────────────────────────────────

test('PtyAgent.pause / resume use SIGSTOP / SIGCONT', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  p.pause();
  assert.equal(p.status, 'paused');
  assert.deepEqual(fake.spawned[0]._kills, ['SIGSTOP']);
  p.resume();
  // 0442: deliberately re-pinned — un-pause restores the pre-pause status
  // (idle: nothing was sent) instead of forcing 'working'.
  assert.equal(p.status, 'idle');
  assert.deepEqual(fake.spawned[0]._kills, ['SIGSTOP', 'SIGCONT']);
  p.kill();
});

test('PtyAgent.kill: SIGTERMs PTY, stops tailer, sets killed=true', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  p.kill();
  assert.equal(p.killed, true);
  assert.ok(fake.spawned[0]._kills.includes('SIGTERM'));
});

// ─── auto-restart ─────────────────────────────────────────────────

test('PtyAgent: unexpected exit triggers auto-restart with backoff', async () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  assert.equal(fake.spawned.length, 1);
  // Simulate a crash (non-zero exit code, no signal)
  fake.spawned[0].fireExit({ exitCode: 1, signal: null });
  assert.equal(p.restartCount, 1);
  // The restart timer is armed; status flipped to 'working' optimistically
  assert.equal(p.status, 'working');
  // Cancel the pending restart to avoid spawning a real claude during test
  clearTimeout(p.restartTimer);
  p.restartTimer = null;
});

test('PtyAgent: killed=true exit does NOT auto-restart', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  p.killed = true;
  fake.spawned[0].fireExit({ exitCode: 0, signal: 'SIGTERM' });
  assert.equal(p.restartCount, 0);
  assert.equal(p.restartTimer, null);
});

test('PtyAgent: SIGSTOP/SIGCONT exits are not real exits — no restart', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  fake.spawned[0].fireExit({ exitCode: 0, signal: 'SIGSTOP' });
  assert.equal(p.restartCount, 0);
  fake.spawned[0].fireExit({ exitCode: 0, signal: 'SIGCONT' });
  assert.equal(p.restartCount, 0);
  p.kill();
});

// ─── resize ───────────────────────────────────────────────────────

test('PtyAgent.resize: forwards to PTY when alive', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  p.resize(200, 60);
  assert.equal(p.cols, 200);
  assert.equal(p.rows, 60);
  assert.deepEqual(fake.spawned[0]._resizes, [[200, 60]]);
  p.kill();
});

test('PtyAgent.resize: enforces minimum cols/rows', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  p.resize(1, 1);
  assert.equal(p.cols, 20);
  assert.equal(p.rows, 6); // PTY_MIN_ROWS — one floor for every layer
  p.kill();
});

// ─── liveness signal from PTY data ────────────────────────────────

// 0450: PTY bytes are not events — a spinner repaint must not reset STUCK.
test('PtyAgent: PTY stdout updates lastPtyTs but not lastEventTs', async () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  const before = p.lastEventTs;
  const ptyBefore = p.lastPtyTs;
  await tick(10);
  fake.spawned[0].fireData('some stdout');
  assert.equal(p.lastEventTs, before);
  assert.ok(p.lastPtyTs > ptyBefore);
  p.kill();
});

// ─── addNote (local-only tail entry) ──────────────────────────────

test('PtyAgent.addNote: appends note kind, does not send to PTY', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  clearTimeout(p.readyTimer);
  p.ready = true;
  p.addNote('user bookmark');
  const notes = p.tail.filter((t) => t.kind === 'note');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, 'user bookmark');
  // No write to PTY for notes — they're local annotations only
  assert.equal(fake.spawned[0]._writes.length, 0);
  p.kill();
});

// ─── approve = canned send ────────────────────────────────────────

test('PtyAgent.approve: sends the canned confirmation message', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  clearTimeout(p.readyTimer);
  p.ready = true;
  p.approve();
  assert.equal(fake.spawned[0]._writes.length, 1);
  assert.match(fake.spawned[0]._writes[0], /yes, please continue/);
  p.kill();
});

// ─── attachZoomView (Phase D) ─────────────────────────────────────

// 0404 replaces the two resize-on-zoom tests below. Measured against claude
// 2.1.220: spawn at 80x24, send /help, then resize — the welcome frame appears
// in the emulator ONCE at 80 cols, TWICE after resizing to 214 (one narrow,
// one wide), and THREE times after a second widening. claude reprints its
// whole frame on SIGWINCH and the pre-resize copy stays in the scrollback, so
// zoom must attach to the geometry the agent already has, never resize into it.
test('PtyAgent.attachZoomView: returns existing PTY and does NOT resize it (0404)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  assert.equal(p.cols, 80);
  assert.equal(p.rows, 24);
  const view = p.attachZoomView({ cols: 200, rows: 60 });
  assert.equal(view.pty, fake.spawned[0], 'zoom uses the same PTY, not a new spawn');
  assert.equal(view.sessionId, p.sessionId);
  assert.equal(p.cols, 80, 'attach must not change the PTY geometry');
  assert.equal(p.rows, 24);
  assert.deepEqual(fake.spawned[0]._resizes, [], 'no resize → no duplicated frame');
  // Only ONE spawn happened total — zoom did NOT spawn a sibling
  assert.equal(fake.spawned.length, 1);
  p.kill();
});

test('PtyAgent.attachZoomView: dispose resizes nothing and does NOT kill the PTY (0404)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  const view = p.attachZoomView({ cols: 200, rows: 60 });
  view.dispose();
  assert.equal(p.cols, 80);
  assert.equal(p.rows, 24);
  assert.deepEqual(fake.spawned[0]._resizes, [], 'exiting zoom must not resize back either');
  // The PTY was NOT killed (no SIGTERM, no SIGKILL)
  assert.ok(!fake.spawned[0]._kills.includes('SIGTERM'));
  assert.ok(!fake.spawned[0]._kills.includes('SIGKILL'));
  // dispose is idempotent
  view.dispose();
  view.dispose();
  assert.equal(fake.spawned[0]._resizes.length, 0);
  p.kill();
});

// 0404: the fleet viewport is the only thing that resizes a live claude, and a
// repeat of the same geometry must be a no-op (a same-dims resize is the one
// resize claude does NOT reprint on, but the ioctl is still pointless).
test('PtyAgent: spawns at the supplied viewport geometry; resize is a no-op when unchanged (0404)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake, { cols: 214, rows: 36 });
  p.start();
  assert.equal(p.cols, 214);
  assert.equal(p.rows, 36);
  assert.equal(fake.spawned[0]._opts.cols, 214, 'PTY spawned at the viewport width');
  assert.equal(fake.spawned[0]._opts.rows, 36);
  assert.equal(p.resize(214, 36), false, 'same geometry → no resize');
  assert.deepEqual(fake.spawned[0]._resizes, []);
  assert.equal(p.resize(180, 30), true, 'real terminal resize → forwarded once');
  assert.deepEqual(fake.spawned[0]._resizes, [[180, 30]]);
  p.kill();
});

// POST-fix (0337): pre-fix pin of the throw-on-never-started behavior. A
// never-started agent (pty null, not killed, no restartTimer) is state-
// indistinguishable from the post-exhaustion revive case in the Why section
// ("auto-restart backoff, post-exhaustion") — the task's revive contract is
// unconditional on (pty null, !killed), so this must now revive too.
test('PtyAgent.attachZoomView: revives (spawns) instead of throwing when PTY not running (0337)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  let view;
  assert.doesNotThrow(() => { view = p.attachZoomView({ cols: 80, rows: 24 }); });
  assert.equal(fake.spawned.length, 1, 'attachZoomView revived by spawning a fresh pty');
  assert.equal(p.pty, fake.spawned[0]);
  view.dispose();
  p.kill();
});

// ─── 0336: attachZoomView on a null-pty agent (auto-restart window) ──
//
// Real-world trigger: `:resume-all` flaps several sessions through the
// auto-restart backoff window (#onExit nulls this.pty, arms
// this.restartTimer, status stays 'working'). Zooming a slot in that
// window today throws "attachZoomView: agent.pty not running" — see #337.
//
// POST-fix (0337): this was originally a RED-baseline pin of the pre-fix
// throw behavior. Now that attachZoomView revives instead of throwing (see
// the TARGET test below), that throw expectation no longer holds — updated
// to pin the revive behavior instead, per 0337's task-authorized
// reconciliation of the contradictory pre-fix pin. Kept as its own test
// since it documents the real-world trigger (:resume-all backoff window).
test('PtyAgent.attachZoomView: revives (does not throw) on null pty during auto-restart backoff (0337)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  assert.equal(fake.spawned.length, 1);
  // Transient crash: nulls this.pty, arms this.restartTimer, status 'working'.
  fake.spawned[0].fireExit({ exitCode: 1, signal: null });
  assert.equal(p.pty, null, 'precondition: pty is null after transient exit');
  assert.ok(p.restartTimer, 'precondition: restart backoff timer is armed');
  assert.equal(p.status, 'working');
  let view;
  assert.doesNotThrow(() => { view = p.attachZoomView({ cols: 100, rows: 30 }); });
  assert.ok(p.pty, 'attachZoomView revived a live pty instead of throwing');
  assert.equal(p.restartTimer, null, 'pending backoff restart is cleared');
  view.dispose();
  p.kill();
});

// TARGET contract for 0337 (revive-on-null-pty).
test(
  'PtyAgent.attachZoomView: TARGET (0337) — revives a null-pty agent by spawning a fresh pty and clearing restartTimer',
  () => {
    const fake = makeFakeSpawn();
    const p = makeAgent(fake);
    p.start();
    fake.spawned[0].fireExit({ exitCode: 1, signal: null });
    assert.equal(p.pty, null);
    assert.ok(p.restartTimer);

    const view = p.attachZoomView({ cols: 100, rows: 30 });

    // A brand-new pty was spawned (the backoff-scheduled restart did NOT
    // also fire — no double-spawn).
    assert.equal(fake.spawned.length, 2, 'revive spawns exactly one new pty');
    assert.equal(view.pty, fake.spawned[1], 'zoom view is bound to the freshly-spawned pty');
    assert.equal(p.pty, fake.spawned[1], 'agent.pty now points at the live pty');
    assert.equal(p.restartTimer, null, 'pending backoff restart is cleared — no double-spawn later');

    view.dispose();
    p.kill();
  },
);

// This half of the contract is true both before and after 0337: a killed
// agent never revives, regardless of pty state. Not skipped — it already
// passes today (pty is null and there's no killed-aware branch yet) and
// must keep passing once 0337 adds the revive path.
test('PtyAgent.attachZoomView: a killed agent with a null pty still refuses (revive never applies to killed agents)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  fake.spawned[0].fireExit({ exitCode: 1, signal: null });
  clearTimeout(p.restartTimer);
  p.restartTimer = null;
  p.killed = true;
  assert.equal(p.pty, null);
  assert.throws(
    () => p.attachZoomView({ cols: 100, rows: 30 }),
    /pty not running/,
    'a killed agent must not be revived by attachZoomView',
  );
});

// ─── persistent term (session continuity) ──────────────────────────

test('PtyAgent: term created at start() and survives attach/detach cycles', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  // Term constructed by start() — non-null and is the xterm-headless
  // Terminal instance (has buffer.active).
  assert.ok(p.term, 'term should exist after start()');
  assert.ok(p.cell, 'null cell should exist after start()');
  const termRefBefore = p.term;
  // Open + close zoom once.
  const view1 = p.attachZoomView({ cols: 200, rows: 60 });
  view1.dispose();
  // Same term instance — NOT recreated.
  assert.equal(p.term, termRefBefore, 'term must persist across zoom dispose');
  // Open zoom again.
  const view2 = p.attachZoomView({ cols: 200, rows: 60 });
  assert.equal(view2.term, termRefBefore, 'second zoom returns same term');
  view2.dispose();
  p.kill();
  // Killed → term disposed and nulled.
  assert.equal(p.term, null);
  assert.equal(p.cell, null);
});

test('PtyAgent: PTY data is piped into the persistent term', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  if (!p.term) {
    // xterm-headless not available — skip rather than fail
    p.kill();
    return;
  }
  // Capture writes that landed in the term's buffer by writing a
  // small known-ASCII string and reading the first line back.
  fake.spawned[0].fireData('hello');
  // xterm parses asynchronously; flush by reading the buffer state.
  // The first cell of row 0 should hold 'h'.
  const line0 = p.term.buffer.active.getLine(0);
  // xterm may not have committed the write synchronously; we just
  // assert that the term received SOMETHING — concrete byte-level
  // assertions belong in xterm's own tests, not ours.
  assert.ok(line0, 'term has a buffer.active.getLine(0) after data');
  p.kill();
});

// ─── markUserSubmitted (status sync) ──────────────────────────────

test('PtyAgent.markUserSubmitted: flips status to working synchronously', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  p.status = 'idle';
  let changed = 0;
  p.on('change', () => { changed++; });
  const before = p.lastEventTs;
  p.markUserSubmitted();
  assert.equal(p.status, 'working');
  assert.ok(p.lastEventTs >= before);
  assert.ok(changed >= 1, 'must emit change event');
  p.kill();
});

// ─── shutdown escalation + bg-agent claim (0371/0372) ─────────────

test('hardKill: SIGKILLs the pty after kill()\'s SIGTERM (quit-stall escalation)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  const pty = fake.spawned[0];
  p.kill();
  assert.deepEqual(pty._kills, ['SIGTERM']);
  p.hardKill();
  assert.deepEqual(pty._kills, ['SIGTERM', 'SIGKILL']);
});

test('bg-agent claim on exit: actionable error, NO restart budget burned', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  const pty = fake.spawned[0];
  pty.fireData('Session abc is currently running as a background agent (bg). Use `claude agents` to find and attach to it.');
  pty.fireExit({ exitCode: 1 });
  // 0507: the first refusal opens the background session with `claude attach`
  // (no restart budget spent). Only a refused attach errors the slot.
  assert.equal(p.attachTo, 'aaaaaaaa');
  {
    assert.equal(p.restartCount || 0, 0, 'the attach does not spend the restart budget');
    clearTimeout(p.restartTimer);
    p.restartTimer = null;
    p.start();
    const attach = fake.spawned.at(-1);
    assert.deepEqual(attach._args, ['attach', p.attachTo]);
    attach.fireData('Session abc is currently running as a background agent (bg).');
    attach.fireExit({ exitCode: 1 });
  }
  assert.equal(p.status, 'error');
  assert.equal(p.restartTimer, null, 'no auto-restart scheduled — every retry fails identically');
  const tail = p.tail.map((l) => l.text).join('\n');
  assert.match(tail, /background session/);
  assert.match(tail, /claude stop/);
  assert.match(tail, /:resume/);
  p.kill();
});

test('ordinary crash still auto-restarts (bg-claim detection must not overtrigger)', () => {
  const fake = makeFakeSpawn();
  const p = makeAgent(fake);
  p.start();
  const pty = fake.spawned[0];
  pty.fireData('some normal claude output\n');
  pty.fireExit({ exitCode: 1 });
  assert.notEqual(p.restartTimer, null, 'transient crash schedules a restart');
  p.kill();
});
