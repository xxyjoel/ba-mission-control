// tests/sidePanel.powerRender.test.jsx — 0502/0503: the whole app in the side
// layout, with and without the power column.
//
// Pins: one header row; the frame fits the terminal; no row reaches the last
// column (Ink's erase-to-end-of-line wiped a character there, which took the
// pane's right border away); the power column shows from 180 columns when the
// setting is on, never when it is off; in it, SYSTEM sits above SESSION
// IMPACT, at the shortest side-layout height too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import stringWidth from 'string-width';

const CFG = join(process.env.MC_TEST_SCRATCH || tmpdir(), 'mc-0503-power');
mkdirSync(CFG, { recursive: true });
process.env.MC_CONFIG_DIR = CFG;
const writeSettings = (s) => writeFileSync(join(CFG, 'settings.json'), JSON.stringify(s));
writeSettings({ layout: 'side', powerColumn: 'on' });

const React = await import('react');
const { render } = await import('ink');
const { default: App } = await import('../tui/App.jsx');
const { FakeFleet, strip, tick } = await import('./lib/fakeFleet0408.js');

class Stdout extends EventEmitter {
  constructor(columns, rows) { super(); this.columns = columns; this.rows = rows; this.last = ''; }
  write = (f) => { this.last = f; };
}
class Stderr extends EventEmitter { write = () => {}; }
class Stdin extends EventEmitter {
  isTTY = true; data = null;
  write = (d) => { this.data = d; this.emit('readable'); this.emit('data', d); };
  setEncoding() {} setRawMode() {} resume() {} pause() {} ref() {} unref() {}
  read = () => { const d = this.data; this.data = null; return d; };
}
const AUTH = { ok: true, plan: 'mock', account: 'test', source: 'env' };

async function frameAt(cols, rows, settings) {
  writeSettings(settings);
  const stdout = new Stdout(cols, rows), stdin = new Stdin(), stderr = new Stderr();
  const inst = render(React.createElement(App, { fleet: new FakeFleet([2, 3, 11]), auth: AUTH }),
    { stdout, stdin, stderr, debug: true, exitOnCtrlC: false, patchConsole: false });
  await tick(); await tick(); await tick(60);
  const frame = strip(stdout.last).replace(/\n$/, '');
  inst.unmount();
  await tick(10);
  return frame;
}

for (const [cols, rows] of [[130, 40], [179, 40], [180, 24], [200, 24], [180, 40], [200, 50], [240, 60], [320, 70]]) {
  for (const power of ['on', 'off']) {
    test(`side ${cols}×${rows} power ${power}: one header row, fits, last column blank`, async () => {
      const frame = await frameAt(cols, rows, { layout: 'side', powerColumn: power });
      const lines = frame.split('\n');
      assert.ok(lines.length <= rows, `${lines.length} rows on a ${rows}-row terminal`);
      for (const [i, l] of lines.entries()) {
        const w = stringWidth(l.replace(/\s+$/, ''));
        assert.ok(w <= cols - 1, `row ${i} is ${w} wide on ${cols} columns: ${JSON.stringify(l)}`);
      }
      assert.match(lines[0], /bluearch-mc/, 'the header is the first row');
      assert.doesNotMatch(lines[1], /bluearch-mc|plan|cost·week/, 'and only one row');
      const shown = /POWER/.test(frame);
      assert.equal(shown, power === 'on' && cols >= 180, `power column shown=${shown}`);
      if (shown) {
        // 0508: no Wattchdog snapshot under the test HOME; mc reads the Mac
        // itself (first frame: reading, or the gauge's total on a laptop).
        assert.match(frame, /reading the Mac's power…|total /);
        assert.doesNotMatch(frame, /Wattchdog isn't running|no Wattchdog/);
        // Both sections show, the Mac on top, the sessions below it.
        const iSys = lines.findIndex(l => /│ SYSTEM ─/.test(l));
        const iImp = lines.findIndex(l => /│ SESSION IMPACT ─/.test(l));
        assert.ok(iSys > 0 && iImp > iSys, `SYSTEM at row ${iSys}, SESSION IMPACT at row ${iImp}`);
      }
    });
  }
}
