// server/macPower.mjs — 0508: mc's own reading of the Mac's power, for the
// power column. Wattchdog's snapshot (server/wattchdog.mjs) is used instead
// only while it is fresh; mc never needs Wattchdog to show the Mac's watts.
//
// Source: `ioreg -r -c AppleSmartBattery` (argv form, no root, ~10 ms). The
// battery gauge's PowerTelemetryData.SystemLoad (mW) is the whole-system
// draw. It is the same number Wattchdog's BatteryCollector uses when it has
// no SMC reading. The gauge refreshes every few seconds to a minute, so the
// history steps. A Mac without a battery has no gauge: total shows "—".
//
// Two quirks, measured on an M4 Pro on 2026-12-09:
//   • ioreg prints negative values as unsigned 64-bit numbers
//     (InstantAmperage 18446744073709548046 = −3570 mA). `signed` undoes it,
//     through BigInt, because Number loses the low digits.
//   • SystemLoad and BatteryPower always had the same magnitude, but their
//     signs flipped between readings (SystemLoad −30430 with BatteryPower
//     +30430 while discharging, minutes after 8906 / −8906). So mc uses the
//     magnitudes, and takes the battery's sign from the gauge's own state:
//     unplugged → out of the battery, charging → into it.
//   • amps × volts disagreed with SystemLoad by up to 8× in the same reading,
//     so it is the last resort only.
//
// The Mac's total CPU comes from os.cpus() tick deltas, as per-core percent
// (100 = one core), the same unit as ps's pcpu in mc's process scan. Each
// session's ≈ watts are its CPU share of the Mac's watts (powerModel.js).
//
// Not available without native code: the chip (SoC) watts, per-app watts and
// the SMC's live system power. 0518: per-app energy impact (a score, not
// watts) comes from top instead (server/topStream.mjs), and the power feed
// (server/powerFeed.mjs) reads this gauge every 5 s.
// TODO(native-power): a small helper calling proc_pid_rusage (ri_energy_nj)
// would give each session's real watts: mc's sessions are the user's own
// processes, so no root is needed. Wattchdog's RusageCollector.swift has it.

import { execFile } from 'node:child_process';
import { cpus } from 'node:os';

const IOREG_TIMEOUT_MS = 3_000;
const MAX_HISTORY = 60;
const U63 = 2n ** 63n;
const U64 = 2n ** 64n;

// signed — an ioreg integer (possibly a wrapped negative) → Number, or null.
export function signed(digits) {
  if (digits == null || !/^\d+$/.test(String(digits))) return null;
  const b = BigInt(digits);
  return Number(b >= U63 ? b - U64 : b);
}

// parseIoregBattery — `ioreg -r -c AppleSmartBattery` text → the gauge's
// readings, or null when there is no battery in it. Never throws.
export function parseIoregBattery(text) {
  const t = String(text ?? '');
  const top = (k) => {
    const m = t.match(new RegExp(`^[\\s|]*"${k}" = (\\d+)\\s*$`, 'm'));
    return m ? signed(m[1]) : null;
  };
  const yes = (k) => new RegExp(`^[\\s|]*"${k}" = Yes\\s*$`, 'm').test(t);
  const percent = top('CurrentCapacity');
  if (percent == null) return null;
  const tele = (t.match(/"PowerTelemetryData" = \{([^}]*)\}/) || [])[1] || '';
  const tv = (k) => {
    const m = tele.match(new RegExp(`"${k}"=(\\d+)`));
    return m ? signed(m[1]) : null;
  };
  const minutes = (k) => { const v = top(k); return v == null || v === 65535 || v < 0 ? null : v; };

  const externalConnected = yes('ExternalConnected');
  const isCharging = yes('IsCharging');
  const amps = top('InstantAmperage') ?? top('Amperage');
  const volts = top('Voltage');
  const batteryPowerMW = tv('BatteryPower');
  const batteryMagW = batteryPowerMW != null
    ? Math.abs(batteryPowerMW) / 1000
    : (amps != null && volts != null ? Math.abs(amps * volts) / 1e6 : null);
  // Into the battery (+) only while charging; out of it (−) while unplugged;
  // on power and not charging, the gauge's own sign (about 0 W).
  const signedBatteryWatts = batteryMagW == null ? null
    : !externalConnected ? -batteryMagW
    : isCharging ? batteryMagW
    : (batteryPowerMW ?? 0) / 1000;
  const loadMW = tv('SystemLoad');
  const systemWatts = loadMW != null && loadMW !== 0
    ? Math.abs(loadMW) / 1000
    : (!externalConnected && batteryMagW ? batteryMagW : null);

  const temp = top('VirtualTemperature') ?? top('Temperature');
  const design = top('DesignCapacity');
  const rawMax = top('AppleRawMaxCapacity');
  return {
    systemWatts,
    percent,
    externalConnected,
    isCharging,
    signedBatteryWatts,
    temperatureC: temp != null && temp > 0 ? temp / 100 : null,
    minutesLeft: !externalConnected ? minutes('TimeRemaining') : null,
    cycleCount: top('CycleCount'),
    healthPercent: design && rawMax ? (rawMax / design) * 100 : null,
  };
}

// cpuTicks — the Mac's busy and total CPU ticks, summed over every core.
export function cpuTicks(list = cpus()) {
  let busy = 0;
  let total = 0;
  for (const c of list || []) {
    const t = c?.times || {};
    const b = (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0);
    busy += b;
    total += b + (t.idle || 0);
  }
  return { busy, total, cores: (list || []).length };
}

// cpuPercentBetween — per-core percent (100 = one core) between two readings.
export function cpuPercentBetween(a, b) {
  if (!a || !b) return null;
  const dt = b.total - a.total;
  if (!(dt > 0) || !(b.cores > 0)) return null;
  return Math.max(0, ((b.busy - a.busy) / dt) * b.cores * 100);
}

function runIoreg(execFileFn) {
  return new Promise((resolve) => {
    try {
      execFileFn('ioreg', ['-r', '-c', 'AppleSmartBattery'],
        { timeout: IOREG_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
        (err, stdout) => resolve(err ? null : String(stdout)));
    } catch { resolve(null); }
  });
}

// MacPower — one sampler per mc. sample() returns data in the shape
// parseWattchdog() returns, plus `source: 'mc'` and `cpuPercent`. Never throws.
export class MacPower {
  constructor({ execFileFn = execFile, cpusFn = cpus, now = () => Date.now() } = {}) {
    this.execFileFn = execFileFn;
    this.cpusFn = cpusFn;
    this.now = now;
    this.history = [];
    this.lastCpu = null;
    this.lastBattery = null;     // { ts, watts } for the watt-hour sum
    this.wattHours = 0;
  }

  async sample() {
    const text = await runIoreg(this.execFileFn);
    const ts = this.now();
    let cpu = null;
    try { cpu = cpuTicks(this.cpusFn()); } catch {}
    const cpuPercent = cpuPercentBetween(this.lastCpu, cpu);
    if (cpu) this.lastCpu = cpu;

    const g = text ? parseIoregBattery(text) : null;
    if (g && Number.isFinite(g.systemWatts)) {
      this.history = [...this.history, g.systemWatts].slice(-MAX_HISTORY);
    }
    if (g && Number.isFinite(g.signedBatteryWatts)) {
      // Energy into (+) or out of (−) the battery since mc started reading:
      // battery power integrated over time (trapezoid), as Wattchdog does.
      const prev = this.lastBattery;
      if (prev && ts > prev.ts) this.wattHours += ((prev.watts + g.signedBatteryWatts) / 2) * ((ts - prev.ts) / 3_600_000);
      this.lastBattery = { ts, watts: g.signedBatteryWatts };
    }
    return {
      source: 'mc',
      takenAtMs: ts,
      systemWatts: g ? g.systemWatts : null,
      socWatts: null,
      systemHistory: this.history,
      onBattery: g ? !g.externalConnected : false,
      batteryPercent: g ? g.percent : null,
      battery: g ? {
        percent: g.percent,
        isCharging: g.isCharging,
        externalConnected: g.externalConnected,
        minutesLeft: g.minutesLeft,
        watts: g.signedBatteryWatts,
        temperatureC: g.temperatureC,
        cycleCount: g.cycleCount,
        healthPercent: g.healthPercent,
        sessionWattHours: this.wattHours,
      } : null,
      topApps: [],
      cpuPercent,
    };
  }
}
