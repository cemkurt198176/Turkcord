// The login resource allowlist and both audio players use the same local files.
const variants = { tap: 3, navigate: 2, open: 2, close: 2, on: 2, off: 2, confirm: 2, tool: 3 };
export const buttonSoundClips = Object.fromEntries(
  Object.entries(variants).map(([group, count]) => [
    group,
    Array.from({ length: count }, (_, index) => `assets/wood/${group}-${index + 1}.wav`),
  ])
);

// Classify by action and control state so changing a label or language does
// not change the sound. These selectors also work in the floating documents.
const navigation = [
  'a[href]',
  '[role="link"]',
  '[role="tab"]',
  'select',
  '[data-mode]',
  '.rail-icon',
  '.st-navitem',
  '.st-child',
  '.st-action-row',
  '.share-tabs > button',
  '[data-layout-preset]',
  '[data-social="friends"]',
  '[data-social="tab"]',
  '[data-social="dm"]',
  '[data-social="channel"]',
  '[data-social="link"]',
  '[data-social="open-server"]',
  '[data-social="go-to-message"]',
  '[data-float-action="return"]',
].join(',');

const opening = [
  '.user-controls > .sg-action:last-child',
  '.user-id',
  '.paired',
  '.stream-watch',
  '[data-social="invite"]',
  '[data-social="invite-person"]',
  '[data-social="quick"]',
  '[data-social="profile"]',
  '[data-social="group"]',
  '[data-social="channel-settings"]',
  '[data-social="server-settings"]',
  '[data-social$="-menu"]',
  '[data-float-action="detach"]',
  '[data-float-action="expand"]',
  '[data-float-action="watch-stream"]',
  '[data-float-action="restore-feed"]',
  '[data-float-action="transparency"]',
].join(',');

const closing = [
  '.st-close',
  '.wb-close',
  '.sg-dialog-head > button',
  '[data-window="close"]',
  '[data-window="minimize"]',
  '[data-thread-action="close"]',
  '[data-social="dismiss"]',
  '[data-social="close-aside"]',
  '[data-social="cancel-reply"]',
  '[data-update="later"]',
  '[data-float-action="close"]',
  '[data-float-action="close-layout"]',
  '[data-float-action="reattach"]',
  '[data-float-action="collapse"]',
  '[data-float-action="hide-feed"]',
  '[data-float-action="stop-watching"]',
].join(',');

const confirmations = [
  '[type="submit"]',
  '.primary',
  '.st-primary',
  '.sh-primary',
  '[data-float-action="apply-layout"]',
  '[data-thread-action="send"]',
  '[data-social="send"]',
  '[data-social="accept"]',
  '[data-social="copy"]',
  '[data-social^="copy-"]',
  '[data-update="install"]',
].join(',');

export function buttonSoundGroup(control) {
  // A selected brush can also expose a collapsed context menu. Its main
  // action and settings navigation take priority over disclosure state.
  if (control.matches('[data-wb-tool],[data-wb-brush],[data-wb-color],.float-pattern-cell')) return 'tool';
  if (control.matches(navigation)) return 'navigate';
  if (control.matches('input[type="checkbox"],input[type="radio"]')) return control.checked ? 'on' : 'off';
  if (control.matches('[aria-checked="true"],[aria-checked="false"]')) {
    const checked = control.matches('[aria-checked="true"]');
    // Settings redraws switches, and the call menu closes before the sound
    // plays. Those retired controls still describe the previous setting.
    const retired = control.isConnected === false && control.matches('.st-switch,[role="menuitemcheckbox"]');
    const pending = control.disabled && control.matches('.st-switch');
    const enabled = retired || pending ? !checked : checked;
    return enabled ? 'on' : 'off';
  }
  if (control.matches('[aria-expanded="true"]')) return 'open';
  if (control.matches('[aria-expanded="false"]')) return 'close';
  if (control.matches('[aria-pressed="true"]')) return 'on';
  if (control.matches('[aria-pressed="false"]')) return 'off';
  if (control.matches('summary')) return control.parentElement?.open ? 'open' : 'close';
  if (control.matches('[data-float-action="layout"]'))
    return control.closest('[data-editing="true"]') ? 'open' : 'close';
  if (control.matches(opening)) return 'open';
  if (control.matches(closing)) return 'close';
  if (control.matches(confirmations)) return 'confirm';
  return 'tap';
}
