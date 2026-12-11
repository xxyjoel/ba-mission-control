// tests/macPower.test.mjs — 0508: mc's own reading of the Mac's power.
// The ioreg text below is shaped like `ioreg -r -c AppleSmartBattery` on an
// M4 Pro (2026-12-09), with the unsigned-wrapped negatives ioreg prints.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIoregBattery, signed, cpuTicks, cpuPercentBetween, MacPower } from '../server/macPower.mjs';

const ioreg = ({ load = '18446744073709521186', bp = '30430', ext = 'No', chg = 'No', remain = 32 } = {}) => [
  '+-o AppleSmartBattery  <class AppleSmartBattery, id 0x100000abc, registered, matched, active, busy 0 (0 ms), retain 7>',
  '    {',
  '      "CurrentCapacity" = 37',
  `      "TimeRemaining" = ${remain}`,
  '      "Amperage" = 18446744073709548130',
  '      "AvgTimeToFull" = 65535',
  `      "ExternalConnected" = ${ext}`,
  '      "InstantAmperage" = 18446744073709548130',
  '      "Temperature" = 3051',
  `      "IsCharging" = ${chg}`,
  '      "DesignCapacity" = 6249',
  '      "Voltage" = 10988',
  '      "CycleCount" = 227',
  '      "AppleRawMaxCapacity" = 5113',
  '      "VirtualTemperature" = 3429',
  '      "BatteryData" = {"InstantAmperage"=1,"Voltage"=2}',
  `      "PowerTelemetryData" = {"BatteryPower"=${bp},"SystemLoad"=${load},"AccumulatedSystemLoad"=3367157905}`,
  '    }',
].join('\n');

test('signed undoes ioreg\'s unsigned 64-bit negatives without losing digits', () => {
  assert.equal(signed('18446744073709548046'), -3570);
  assert.equal(signed('9223'), 9223);
  assert.equal(signed('nope'), null);
  assert.equal(signed(null), null);
});

test('parseIoregBattery: magnitudes from telemetry, battery sign from the gauge state', () => {
  // The flipped-sign reading measured while unplugged: SystemLoad −30430, BatteryPower +30430.
  const g = parseIoregBattery(ioreg());
  assert.equal(g.systemWatts, 30.43);
  assert.equal(g.signedBatteryWatts, -30.43, 'unplugged: out of the battery');
  assert.equal(g.percent, 37);
  assert.equal(g.minutesLeft, 32);
  assert.equal(g.temperatureC, 34.29, 'VirtualTemperature first');
  assert.equal(g.cycleCount, 227);
  assert.ok(Math.abs(g.healthPercent - 81.82) < 0.01);
  // The other sign arrangement gives the same answer.
  const h = parseIoregBattery(ioreg({ load: '30430', bp: '18446744073709521186' }));
  assert.equal(h.systemWatts, 30.43);
  assert.equal(h.signedBatteryWatts, -30.43);
});

test('parseIoregBattery: charging is into the battery; 65535 minutes is unknown', () => {
  const g = parseIoregBattery(ioreg({ ext: 'Yes', chg: 'Yes', bp: '18446744073709546616', load: '16557', remain: 65535 }));
  assert.equal(g.externalConnected, true);
  assert.equal(g.signedBatteryWatts, 5);
  assert.equal(g.systemWatts, 16.557);
  assert.equal(g.minutesLeft, null);
});

test('parseIoregBattery: no battery (a desktop Mac) or junk gives null, never a throw', () => {
  for (const t of ['', 'junk', null, undefined, '+-o AppleSmartBattery']) assert.equal(parseIoregBattery(t), null);
});

test('cpuPercentBetween: per-core percent of the whole Mac', () => {
  const core = (busy, idle) => ({ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } });
  const a = cpuTicks([core(0, 0), core(0, 0)]);
  const b = cpuTicks([core(50, 50), core(100, 0)]);
  assert.equal(cpuPercentBetween(a, b), 150, '1.5 of 2 cores busy');
  assert.equal(cpuPercentBetween(null, b), null);
  assert.equal(cpuPercentBetween(b, b), null);
});

test('MacPower.sample: history, CPU after the second reading, watt-hours, never throws', async () => {
  let now = 1_000_000;
  let busy = 0;
  const p = new MacPower({
    execFileFn: (bin, args, opts, cb) => { assert.equal(bin, 'ioreg'); assert.deepEqual(args, ['-r', '-c', 'AppleSmartBattery']); cb(null, ioreg()); },
    cpusFn: () => [{ times: { user: busy, nice: 0, sys: 0, irq: 0, idle: busy } }],
    now: () => now,
  });
  const a = await p.sample();
  assert.equal(a.source, 'mc');
  assert.equal(a.systemWatts, 30.43);
  assert.equal(a.cpuPercent, null, 'no baseline yet');
  assert.deepEqual(a.systemHistory, [30.43]);
  now += 3_600_000; busy = 500;
  const b = await p.sample();
  assert.ok(Math.abs(b.battery.sessionWattHours + 30.43) < 1e-9, 'an hour at −30.43 W');
  assert.equal(b.systemHistory.length, 2);
  assert.equal(b.cpuPercent, 50, 'half of one core');
  const broken = new MacPower({ execFileFn: () => { throw new Error('ENOENT'); }, cpusFn: () => { throw new Error('x'); } });
  const c = await broken.sample();
  assert.equal(c.systemWatts, null);
  assert.equal(c.battery, null);
});
