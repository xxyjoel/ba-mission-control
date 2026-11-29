// tests/themes.test.jsx — every theme must expose the full token set so a
// component reading `theme.<key>` never renders `undefined` (which Ink treats
// as "inherit", producing invisible/mis-colored text). Guards new palettes
// like 'Matrix' against a missing key.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, DEFAULT_THEME } from '../tui/lib/themes.js';
import { SETTINGS_SCHEMA } from '../tui/lib/settings.js';

const KEYS = [
  'bg', 'fg', 'dim', 'faint', 'red', 'green', 'yellow',
  'blue', 'magenta', 'cyan', 'white', 'accent', 'brBlue',
];

test('every theme defines all color tokens as hex strings', () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    for (const key of KEYS) {
      assert.match(
        theme[key] ?? '',
        /^#[0-9a-fA-F]{6}$/,
        `theme "${name}" is missing or has a malformed "${key}"`,
      );
    }
  }
});

test('Matrix theme is registered and selectable', () => {
  assert.ok(THEMES['Matrix'], 'Matrix theme must exist in THEMES');
  const colors = SETTINGS_SCHEMA.find((g) => g.id === 'colors');
  const themeItem = colors?.items.find((i) => i.key === 'theme');
  assert.ok(
    themeItem?.options.includes('Matrix'),
    'Matrix must be a selectable option in the COLORS settings group',
  );
});

test('default theme exists in THEMES', () => {
  assert.ok(THEMES[DEFAULT_THEME], `default theme "${DEFAULT_THEME}" must exist`);
});

test('every settings theme option has a matching palette', () => {
  const colors = SETTINGS_SCHEMA.find((g) => g.id === 'colors');
  const options = colors.items.find((i) => i.key === 'theme').options;
  for (const name of options) {
    assert.ok(THEMES[name], `settings offers "${name}" but no palette defines it`);
  }
});

// WCAG relative luminance and contrast ratio of two #rrggbb colors.
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// 0496: the selected card's border is the theme's white. It must not look like
// a status (WORKING cyan, waiting yellow, done green, error red) and must stand
// out on the background.
test('selected-card white differs from every status color and is readable on bg', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    for (const key of ['cyan', 'accent', 'yellow', 'green', 'red', 'faint']) {
      assert.notEqual(t.white.toLowerCase(), t[key].toLowerCase(), `theme "${name}": white equals ${key}`);
    }
    // 3:1 is the WCAG minimum for borders and other non-text marks.
    assert.ok(contrast(t.white, t.bg) >= 3, `theme "${name}": white contrast ${contrast(t.white, t.bg).toFixed(2)} < 3`);
  }
});
