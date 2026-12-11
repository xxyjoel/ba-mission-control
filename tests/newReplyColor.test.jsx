// tests/newReplyColor.test.jsx — 0510: "new reply · read it →" is drawn in
// the theme's light orange, on the grid card and in the side list, in every
// theme. "your turn →" stays green.

// Colour must be on before ink loads, or the frame has no colour to read.
import './lib/force-color.js';
import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import Card from '../tui/Card.jsx';
import SideList from '../tui/side/SideList.jsx';
import { THEMES } from '../tui/lib/themes.js';

function makeAgent(over = {}) {
  return {
    slot: 1, id: 'test-1', name: 'test', model: 'sonnet-4.6',
    branch: 'main', cwd: '/tmp', dirty: 0, ahead: 0, behind: 0,
    status: 'idle', context: 1000, tokensIn: 100, tokensOut: 50,
    costSession: 0.01, costWeek: 0, spark: [1, 1, 1, 1, 1, 1, 1, 1],
    activity: '', sessionId: 'aaa-bbb-ccc',
    permissionMode: 'default', stuckMin: 0, tail: [], ...over,
  };
}

// The 24-bit foreground code chalk writes for a #rrggbb color.
const fg = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
};
// The color code right before a phrase in the frame.
function colorBefore(frame, phrase) {
  const at = frame.indexOf(phrase);
  assert.ok(at >= 0, `"${phrase}" is drawn`);
  const codes = frame.slice(0, at).match(/\x1b\[38;2;[0-9;]+m/g) || [];
  return codes.at(-1);
}

test('every theme has a light orange', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    assert.match(t.orange || '', /^#[0-9a-f]{6}$/i, name);
    const n = parseInt(t.orange.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    assert.ok(r > g && g > b && r >= 0xf0 && g >= 0x90, `${name} ${t.orange} reads as a light orange`);
  }
});

for (const [name, theme] of Object.entries(THEMES)) {
  test(`${name}: new reply is light orange on the card and in the side list; your turn stays green`, () => {
    const card = render(<Card agent={makeAgent({ unread: true })} focused={false} threshold={150000} warnPct={85} borderStyle="rounded" theme={theme} />);
    assert.equal(colorBefore(card.lastFrame(), 'new reply'), fg(theme.orange), 'card');
    card.unmount();

    const side = render(<SideList agents={[makeAgent({ unread: true })]} selectedSlot={2} theme={theme} bodyH={20} threshold={150000} warnPct={85} dim={false} filterMatches={() => true} portsBySlot={{}} />);
    assert.equal(colorBefore(side.lastFrame(), 'new reply'), fg(theme.orange), 'side list');
    side.unmount();

    const read = render(<Card agent={makeAgent({ unread: false })} focused={false} threshold={150000} warnPct={85} borderStyle="rounded" theme={theme} />);
    assert.equal(colorBefore(read.lastFrame(), 'your turn'), fg(theme.green), 'your turn stays green');
    read.unmount();
  });
}
