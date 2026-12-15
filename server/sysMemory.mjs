// server/sysMemory.mjs — 0518: the Mac's memory, the way Activity Monitor
// counts it, from two cheap commands (argv form, no root):
//
//   vm_stat                                      page counts (< 1 ms)
//   sysctl vm.swapusage kern.memorystatus_vm_pressure_level
//
//   used        = app + wired + compressed        (Activity Monitor's "Memory Used")
//   app         = anonymous pages − purgeable pages
//   wired       = "Pages wired down"
//   compressed  = "Pages occupied by compressor"  (RAM the compressor holds)
//   stored      = "Pages stored in compressor"    (the data before compression)
//   cached      = file-backed pages + purgeable pages
//   pressure    = the kernel's level: 1 normal, 2 warning, 4 critical
//
// Total RAM is os.totalmem() (hw.memsize), read in process.

import { execFile } from 'node:child_process';
import { totalmem } from 'node:os';

const TIMEOUT_MS = 2_000;

// parseVmStat — `vm_stat` text → page counts and the page size, or null.
export function parseVmStat(text) {
  const t = String(text ?? '');
  const size = t.match(/page size of (\d+) bytes/);
  if (!size) return null;
  const n = (label) => {
    const m = t.match(new RegExp(`^"?${label}"?:\\s+(\\d+)\\.?\\s*$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  return {
    pageSize: Number(size[1]),
    free: n('Pages free'),
    active: n('Pages active'),
    inactive: n('Pages inactive'),
    speculative: n('Pages speculative'),
    wired: n('Pages wired down'),
    purgeable: n('Pages purgeable'),
    fileBacked: n('File-backed pages'),
    anonymous: n('Anonymous pages'),
    stored: n('Pages stored in compressor'),
    compressor: n('Pages occupied by compressor'),
    compressions: n('Compressions'),
    decompressions: n('Decompressions'),
    swapins: n('Swapins'),
    swapouts: n('Swapouts'),
  };
}

const MB = 1024 * 1024;
const sizeBytes = (num, unit) => {
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  return Math.round(v * ({ K: 1024, M: MB, G: 1024 * MB }[unit] || 1));
};

// parseSysctl — `sysctl vm.swapusage kern.memorystatus_vm_pressure_level` →
// { swapTotalBytes, swapUsedBytes, pressure }. Missing keys are null.
export function parseSysctl(text) {
  const t = String(text ?? '');
  const total = t.match(/vm\.swapusage:.*?total = ([\d.]+)([KMG])/);
  const used = t.match(/vm\.swapusage:.*?used = ([\d.]+)([KMG])/);
  const lvl = t.match(/kern\.memorystatus_vm_pressure_level:\s*(\d+)/);
  const level = lvl ? Number(lvl[1]) : null;
  return {
    swapTotalBytes: total ? sizeBytes(total[1], total[2]) : null,
    swapUsedBytes: used ? sizeBytes(used[1], used[2]) : null,
    pressure: level === 1 ? 'normal' : level === 2 ? 'warning' : level === 4 ? 'critical' : null,
  };
}

// memoryFrom — the parsed readings → the numbers the power column shows.
// null when vm_stat could not be read.
export function memoryFrom(vm, sc, totalBytes) {
  if (!vm || !vm.pageSize) return null;
  const pg = (v) => (Number.isFinite(v) ? v * vm.pageSize : null);
  const app = pg(Math.max(0, (vm.anonymous ?? 0) - (vm.purgeable ?? 0)));
  const wired = pg(vm.wired);
  const compressed = pg(vm.compressor);
  const parts = [app, wired, compressed];
  return {
    totalBytes: Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null,
    usedBytes: parts.every(Number.isFinite) ? parts.reduce((a, b) => a + b, 0) : null,
    appBytes: app,
    wiredBytes: wired,
    compressedBytes: compressed,
    storedBytes: pg(vm.stored),
    cachedBytes: pg((vm.fileBacked ?? 0) + (vm.purgeable ?? 0)),
    swapTotalBytes: sc?.swapTotalBytes ?? null,
    swapUsedBytes: sc?.swapUsedBytes ?? null,
    pressure: sc?.pressure ?? null,
  };
}

function run(execFileFn, cmd, args) {
  return new Promise((resolve) => {
    try {
      execFileFn(cmd, args, { timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 },
        // sysctl exits 1 when one key is unknown; the other key's line is still data.
        (err, stdout) => resolve(String(stdout || '')));
    } catch { resolve(''); }
  });
}

// readMemory — one reading. Never throws; null on a Mac-less system.
export async function readMemory({ execFileFn = execFile, totalmemFn = totalmem, platform = process.platform } = {}) {
  if (platform !== 'darwin') return null;
  const [vmText, scText] = await Promise.all([
    run(execFileFn, 'vm_stat', []),
    run(execFileFn, 'sysctl', ['vm.swapusage', 'kern.memorystatus_vm_pressure_level']),
  ]);
  let total = null;
  try { total = totalmemFn(); } catch {}
  return memoryFrom(parseVmStat(vmText), parseSysctl(scText), total);
}
