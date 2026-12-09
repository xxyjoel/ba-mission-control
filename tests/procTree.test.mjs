// tests/procTree.test.mjs — 0500: process tree, listening ports, orphan ports.
//
// Pins: program names only (basename, never arguments); the tree under each
// claude; a port is an orphan only after its claude ENDS; a pid reused by
// another program is never reported or stopped; a stop re-checks first and
// signals exactly one pid with SIGTERM. No real ps / lsof / kill runs here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePsTree, parseLsofListen, descendants, ProcWatch, programName } from '../server/procTree.mjs';

const PS = [
  '    1     0   0.0  16096 /sbin/launchd',
  '  500     1   1.5 200000 /Users/x/.local/bin/claude',
  '  510   500  12.0  90000 /usr/local/bin/node',
  '  511   510   0.0   4000 /bin/sh',
  '  512   500   0.3  30000 /Applications/Some App.app/Contents/MacOS/Some App',
  '  600     1   0.0   8000 /usr/local/bin/python3',
  'garbage row',
].join('\n');

const LSOF = ['p510', 'f21', 'n*:5173', 'f22', 'n127.0.0.1:5173', 'f23', 'n[::1]:9229', 'p600', 'f4', 'n*:8000'].join('\n');

test('parsePsTree keeps the first word of the program name only, and skips bad rows', () => {
  const m = parsePsTree(PS);
  assert.equal(m.size, 6);
  assert.deepEqual(m.get(510), { pid: 510, ppid: 500, cpu: 12, memKb: 90000, name: 'node' });
  // Anything after a space may be an argument, so it is dropped.
  assert.equal(m.get(512).name, 'Some');
  for (const p of m.values()) assert.ok(!p.name.includes('/'), 'never a path');
});

test('a process title carrying arguments never gets past programName', () => {
  assert.equal(programName('srv --token=SECRET123'), 'srv');
  assert.equal(programName('postgres: alice appdb 10.0.0.5(5432) idle'), 'postgres');
  assert.equal(programName('/usr/bin/python3 -m http.server --pw x'), 'python3');
  assert.equal(programName('x'.repeat(80)).length, 32);
  const m = parsePsTree('  42     1   0.0  100 srv --token=SECRET123');
  assert.equal(m.get(42).name, 'srv');
  assert.ok(!JSON.stringify([...m.values()]).includes('SECRET'));
});

test('parseLsofListen groups unique ports by pid and ignores fd rows', () => {
  const m = parseLsofListen(LSOF);
  assert.deepEqual(m.get(510), [5173, 9229]);
  assert.deepEqual(m.get(600), [8000]);
});

test('descendants walks the whole tree under a claude, with depth', () => {
  const procs = parsePsTree(PS);
  const d = descendants(procs, 500);
  assert.deepEqual(d.map(p => [p.pid, p.depth]).sort((a, b) => a[0] - b[0]), [[510, 1], [511, 2], [512, 1]]);
  assert.deepEqual(descendants(procs, 999), []);
});

test('ports and processes are reported per slot', () => {
  const w = new ProcWatch();
  const r = w.apply(parsePsTree(PS), parseLsofListen(LSOF), [{ slot: 1, id: 'a', name: 'web', pid: 500 }]);
  assert.deepEqual(r.ports[1], [{ pid: 510, port: 5173 }, { pid: 510, port: 9229 }]);
  assert.equal(r.bySlot[1].length, 3);
  assert.deepEqual(r.orphans, []);
});

function withoutClaude(text) {
  // claude 500 ended; launchd adopts its children.
  return text.split('\n').filter(l => !/^\s*500\s/.test(l)).map(l => l.replace(/^(\s*\d+\s+)500(\s)/, '$11$2')).join('\n');
}

test('a port is an orphan once its claude has ended and the same program still listens', () => {
  let t = 1000;
  const w = new ProcWatch({ now: () => t });
  const sessions = [{ slot: 1, id: 'a', name: 'web', pid: 500 }];
  w.apply(parsePsTree(PS), parseLsofListen(LSOF), sessions);
  t = 5000;
  const r = w.apply(parsePsTree(withoutClaude(PS)), parseLsofListen(LSOF), []);
  assert.deepEqual(r.orphans.map(o => [o.pid, o.port, o.name, o.slot, o.sessionName, o.endedAt]),
    [[510, 5173, 'node', 1, 'web', 5000], [510, 9229, 'node', 1, 'web', 5000]]);
  // Port 8000 (pid 600) never ran under a claude mc watched: not reported.
  assert.ok(!r.orphans.some(o => o.port === 8000));
});

test('a server that left the tree while its claude still runs is not an orphan', () => {
  const w = new ProcWatch();
  const sessions = [{ slot: 1, id: 'a', name: 'web', pid: 500 }];
  w.apply(parsePsTree(PS), parseLsofListen(LSOF), sessions);
  const detached = PS.replace(/^(\s*510\s+)500/m, '$11');
  const r = w.apply(parsePsTree(detached), parseLsofListen(LSOF), sessions);
  assert.deepEqual(r.orphans, []);
});

test('a reused pid running another program is dropped, never reported', () => {
  const w = new ProcWatch();
  w.apply(parsePsTree(PS), parseLsofListen(LSOF), [{ slot: 1, id: 'a', name: 'web', pid: 500 }]);
  const reused = withoutClaude(PS).replace('/usr/local/bin/node', '/usr/bin/ruby');
  const r = w.apply(parsePsTree(reused), parseLsofListen(LSOF), []);
  assert.deepEqual(r.orphans, []);
  assert.equal(w.seen.size, 0);
});

test('a closed port is forgotten', () => {
  const w = new ProcWatch();
  w.apply(parsePsTree(PS), parseLsofListen(LSOF), [{ slot: 1, id: 'a', name: 'web', pid: 500 }]);
  const r = w.apply(parsePsTree(withoutClaude(PS)), parseLsofListen('p600\nn*:8000'), []);
  assert.deepEqual(r.orphans, []);
  assert.equal(w.seen.size, 0);
});

function fakeRunner(ps, lsof) {
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args]); return cmd === 'ps' ? ps() : lsof(); };
  run.calls = calls;
  return run;
}

test('stop re-checks the pid, program and port, then sends SIGTERM to that one pid', async () => {
  const run = fakeRunner(() => '  510     1  0.0 9000 /usr/local/bin/node', () => 'p510\nf3\nn*:5173');
  const w = new ProcWatch({ runCmd: run });
  const kills = [];
  const r = await w.stop({ pid: 510, port: 5173, name: 'node' }, { kill: (pid, sig) => kills.push([pid, sig]) });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(kills, [[510, 'SIGTERM']]);
  // Argv form, the pid as its own argument; ps never asks for arguments.
  assert.deepEqual(run.calls[0], ['ps', '-o', 'pid=,ppid=,pcpu=,rss=,ucomm=', '-p', '510']);
  assert.ok(run.calls.every(c => !c.join(' ').includes('args') && !c.join(' ').includes('command')));
});

test('stop refuses when the pid now runs another program or left the port', async () => {
  for (const [ps, lsof] of [
    ['  510     1  0.0 9000 /usr/bin/ruby', 'p510\nn*:5173'],
    ['  510     1  0.0 9000 /usr/local/bin/node', 'p510\nn*:3000'],
    ['', ''],
  ]) {
    const w = new ProcWatch({ runCmd: fakeRunner(() => ps, () => lsof) });
    const kills = [];
    const r = await w.stop({ pid: 510, port: 5173, name: 'node' }, { kill: (pid, sig) => kills.push([pid, sig]) });
    assert.equal(r.ok, false);
    assert.match(r.reason, /nothing stopped/);
    assert.deepEqual(kills, []);
  }
});

test('stop never signals pid 0, 1 or a non-number', async () => {
  const w = new ProcWatch({ runCmd: fakeRunner(() => '', () => '') });
  for (const pid of [0, 1, -5, '510', null]) {
    const r = await w.stop({ pid, port: 1, name: 'x' }, { kill: () => { throw new Error('must not kill'); } });
    assert.equal(r.ok, false);
  }
});
