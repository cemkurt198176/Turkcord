import test from 'node:test';
import assert from 'node:assert/strict';
import { buttonSoundGroup } from '../app/button-sound-groups.js';

// A popup supplies elements from its own realm. The classifier only needs the
// clicked control's selector matches and local state, even after the UI changes.
function control(selectors, state = {}) {
  const tokens = new Set(selectors.split(' '));
  return {
    isConnected: true,
    matches: (list) => list.split(',').some((selector) => tokens.has(selector.trim())),
    ...state,
  };
}

test('navigation and layout choices take precedence over their selection state', () => {
  for (const selector of [
    'a[href]',
    '.rail-icon',
    '[role="tab"]',
    '.st-navitem [aria-expanded="false"]',
    '.st-child',
    '[data-mode]',
    '[data-social="dm"]',
    '[data-social="channel"]',
    '[data-social="link"]',
    '[data-layout-preset]',
    'select',
  ]) {
    assert.equal(buttonSoundGroup(control(selector)), 'navigate', selector);
  }
  assert.equal(buttonSoundGroup(control('button')), 'tap');
});

test('native toggles use the current value and pressed buttons use their updated state', () => {
  for (const checked of [false, true]) {
    const expected = checked ? 'on' : 'off';
    assert.equal(buttonSoundGroup(control('input[type="checkbox"]', { checked })), expected);
    assert.equal(buttonSoundGroup(control('[aria-pressed="' + checked + '"]')), expected);
    assert.equal(buttonSoundGroup(control('[aria-checked="' + checked + '"]')), expected);
  }
});

test('switches replaced on click and dismissed call menus retain their pre-click state', () => {
  const removed = { isConnected: false };
  assert.equal(buttonSoundGroup(control('.st-switch [aria-checked="false"]', removed)), 'on');
  assert.equal(buttonSoundGroup(control('[role="menuitemcheckbox"] [aria-checked="true"]', removed)), 'off');
  assert.equal(buttonSoundGroup(control('.st-switch [aria-checked="true"]', { disabled: true })), 'off');
});

test('disclosures follow the resulting panel state', () => {
  for (const open of [false, true]) {
    const expected = open ? 'open' : 'close';
    assert.equal(buttonSoundGroup(control('summary', { parentElement: { open } })), expected);
    const layout = control('[data-float-action="layout"]', {
      closest: (selector) => (selector === '[data-editing="true"]' && open ? {} : null),
    });
    assert.equal(buttonSoundGroup(layout), expected);
  }
});

test('opening, closing, drawing and confirming have distinct actions in floating windows and dialogs', () => {
  const cases = [
    ['[data-float-action="detach"]', 'open'],
    ['[data-float-action="reattach"]', 'close'],
    ['[data-float-action="collapse"]', 'close'],
    ['[data-float-action="expand"]', 'open'],
    ['[data-social="invite"]', 'open'],
    ['[data-social="dismiss"]', 'close'],
    ['[data-social="send"]', 'confirm'],
    ['.st-primary', 'confirm'],
    ['[type="submit"]', 'confirm'],
    ['[data-float-action="apply-layout"]', 'confirm'],
    ['.wb-close', 'close'],
    ['[aria-expanded="true"] [aria-pressed="true"]', 'open'],
    ['[aria-expanded="false"] [aria-pressed="false"]', 'close'],
    ['[data-wb-tool] [aria-expanded="false"] [aria-pressed="true"]', 'tool'],
    ['[data-wb-brush] [aria-pressed="true"]', 'tool'],
    ['[data-wb-color]', 'tool'],
  ];
  for (const [selector, expected] of cases)
    assert.equal(buttonSoundGroup(control(selector)), expected, selector);
});
