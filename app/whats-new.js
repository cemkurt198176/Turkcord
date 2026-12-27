import { t } from './i18n.js';

export async function showWhatsNew(desktop) {
  const card = await desktop.updates.releaseNotes?.();
  if (!card) return;

  const dialog = document.createElement('dialog');
  dialog.id = 'whats-new-card';
  dialog.setAttribute('aria-labelledby', 'whats-new-title');
  dialog.innerHTML = `<div class="update-heading">
    <img src="assets/brand/mark.svg" alt="" width="40" height="40">
    <div><div class="release-label">Turkcord <span></span></div><h2 id="whats-new-title"></h2></div>
  </div><div class="release-highlights"></div>
  <form method="dialog" class="update-actions"><button autofocus></button></form>`;
  dialog.querySelector('.release-label span').textContent = card.notes[0].label;
  function translate() {
    dialog.querySelector('h2').textContent = t('Bu sürümde neler yeni?');
    dialog.querySelector('button').textContent = t('Tamam');
    const body = dialog.querySelector('.release-highlights');
    body.replaceChildren();
    for (const [index, release] of card.notes.entries()) {
      if (index > 0) {
        const heading = document.createElement('h3');
        heading.textContent = release.label;
        body.append(heading);
      }
      const list = document.createElement('ul');
      for (const key of release.items) {
        const item = document.createElement('li');
        item.textContent = t(key);
        list.append(item);
      }
      body.append(list);
    }
  }
  translate();
  document.body.append(dialog);
  window.addEventListener('turkcord-language-change', translate);
  dialog.addEventListener('close', () => {
    window.removeEventListener('turkcord-language-change', translate);
    dialog.remove();
  }, { once: true });
  let shown = false;
  const show = ({ visible }) => {
    if (!visible || shown || !dialog.isConnected) return;
    dialog.showModal();
    shown = true;
    unsubscribe();
    void desktop.updates.markNotesShown(card.version);
  };
  const unsubscribe = desktop.onWindowVisibility(show);
  window.addEventListener('pagehide', unsubscribe, { once: true });
  show(await desktop.windowVisibility());
}
