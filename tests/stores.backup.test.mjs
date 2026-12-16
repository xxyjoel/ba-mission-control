// tests/stores.backup.test.mjs — verify the .bak rollback pattern
// applied to settings (0520: costStore removed). Same shape as sessionStore.backup
// .test.mjs; pinned separately so a regression in one store doesn't
// drag down a multi-test file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Inject MC_CONFIG_DIR before importing the stores so they pick up the
// override at module-time.
const sandbox = mkdtempSync(join(tmpdir(), 'mc-stores-'));
process.env.MC_CONFIG_DIR = sandbox;
mkdirSync(sandbox, { recursive: true });

const { loadSettings, saveSettings } = await import('../tui/lib/settings.js');

const SETTINGS_PATH = join(sandbox, 'settings.json');
const SETTINGS_BAK  = SETTINGS_PATH + '.bak';

test('settings: corrupted main file falls back to .bak', async (t) => {
  t.after(() => {
    try { rmSync(SETTINGS_PATH, { force: true }); } catch {}
    try { rmSync(SETTINGS_BAK, { force: true }); } catch {}
  });
  saveSettings({ theme: 'BlueArch', gridCols: 4 });
  saveSettings({ theme: 'Tokyo Night', gridCols: 5 });
  assert.ok(existsSync(SETTINGS_BAK), '.bak exists after second save');
  writeFileSync(SETTINGS_PATH, 'corrupt {{{');
  const recovered = loadSettings();
  // .bak holds the FIRST save (theme=BlueArch) — that's the prior
  // good state before the second write copied main → bak.
  assert.equal(recovered.theme, 'BlueArch');
  assert.equal(recovered.gridCols, 4);
});

test('settings: corrupted main + no .bak returns defaults', async (t) => {
  t.after(() => {
    try { rmSync(SETTINGS_PATH, { force: true }); } catch {}
    try { rmSync(SETTINGS_BAK, { force: true }); } catch {}
  });
  writeFileSync(SETTINGS_PATH, 'garbage');
  const recovered = loadSettings();
  // The default theme is BlueArch — but the more important assertion
  // is that we get a non-empty object with the expected shape.
  assert.ok(typeof recovered.theme === 'string');
  assert.ok(typeof recovered.gridCols === 'number');
});

test('settings: atomic write — no stale .tmp on success', async (t) => {
  t.after(() => {
    try { rmSync(SETTINGS_PATH, { force: true }); } catch {}
    try { rmSync(SETTINGS_BAK, { force: true }); } catch {}
    try { rmSync(SETTINGS_PATH + '.tmp', { force: true }); } catch {}
  });
  saveSettings({ theme: 'BlueArch' });
  assert.ok(existsSync(SETTINGS_PATH));
  assert.ok(!existsSync(SETTINGS_PATH + '.tmp'));
});

test('cleanup: sandbox dir removed', async () => {
  try { rmSync(sandbox, { recursive: true, force: true }); } catch {}
});
