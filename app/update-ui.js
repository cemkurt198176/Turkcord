import { getLanguage, msg, t } from './i18n.js';
import { showWhatsNew } from './whats-new.js';
// The same controls are used on the locked login page and the workspace.
// Only the main process can choose a release, download it or start installation.
const updates = window.desktop?.updates;
if (updates) {
  mountUpdates(updates);
  void showWhatsNew(window.desktop);
}

function mountUpdates(api) {
  const titleBar = document.querySelector('.windowbar');
  const bar = document.createElement('section');
  bar.id = 'update-bar';
  bar.hidden = true;
  bar.innerHTML = `
    <span role="status" aria-atomic="true"></span>
    <progress max="100" hidden></progress>
    <span class="update-percent" aria-hidden="true" hidden></span>
    <button type="button" data-update="install"></button>`;
  titleBar.after(bar);

  const dialog = document.createElement('dialog');
  dialog.id = 'update-prompt';
  dialog.setAttribute('aria-labelledby', 'update-title');
  dialog.setAttribute('aria-describedby', 'update-question update-restart');
  dialog.innerHTML = `
    <div class="update-heading">
      <img src="assets/brand/mark.svg" width="32" height="32" alt="">
      <h2 id="update-title"></h2>
    </div>
    <p id="update-question"></p>
    <p id="update-restart"></p>
    <div class="update-actions">
      <button type="button" data-update="later" autofocus></button>
      <button type="button" data-update="install"></button>
    </div>`;
  document.body.append(dialog);

  const status = bar.querySelector('[role=status]');
  const progress = bar.querySelector('progress');
  const percent = bar.querySelector('.update-percent');
  const install = bar.querySelector('button');
  const later = dialog.querySelector('[data-update=later]');
  const question = dialog.querySelector('#update-question');
  let state = { phase: 'idle' };
  let revision = 0;
  let pending = false;

  function labels() {
    bar.setAttribute('aria-label', t('Turkcord güncellemesi'));
    progress.setAttribute('aria-label', t('Güncelleme indiriliyor'));
    install.textContent = dialog.querySelector('[data-update=install]').textContent = t('Şimdi güncelle');
    later.textContent = t('Daha sonra');
    dialog.querySelector('#update-title').textContent = t('Güncelleme mevcut');
    dialog.querySelector('#update-restart').textContent = t('Kurulum sırasında Turkcord kapanıp yeniden açılacak.');
  }
  labels();
  window.addEventListener('turkcord-language-change', () => { labels(); render(state); });

  function render(next) {
    state = next;
    const { phase, prompt, error } = state;
    const release = 'Turkcord ' + (state.label || state.version);
    const downloading = phase === 'downloading';
    const busy = downloading || phase === 'installing' || phase === 'waiting';
    const ask = phase === 'available' && prompt && !pending;
    if (ask) {
      question.textContent = t('{release} sürümüne geçmek ister misin?', { release });
      if (!dialog.open) {
        dialog.setAttribute('aria-modal', 'true');
        dialog.showModal();
        // An Enter key meant for the login form must never start an install.
        later.focus();
      }
    } else if (dialog.open) {
      dialog.close();
      dialog.removeAttribute('aria-modal');
    }

    bar.hidden = phase === 'idle' || ask;
    if (bar.hidden) return;
    let message = t('{release} kullanıma hazır.', { release });
    if (downloading) message = t('{release} indiriliyor…', { release });
    else if (phase === 'waiting') message = t('Arama bittiğinde {release} otomatik olarak kurulacak.', { release });
    else if (phase === 'installing') message = t('{release} kuruluyor. Turkcord yeniden başlatılacak…', { release });
    else if (phase === 'error') message = error ? t(error) : t('Güncelleme tamamlanamadı. Lütfen tekrar dene.');
    if (status.textContent !== message) {
      status.textContent = message;
      status.title = message;
    }
    const value = Number.isFinite(state.progress)
      ? Math.min(100, Math.max(0, Math.round(state.progress)))
      : null;
    progress.hidden = !downloading;
    percent.hidden = !downloading || value === null;
    if (value === null) progress.removeAttribute('value');
    else {
      progress.value = value;
      percent.textContent = new Intl.NumberFormat(getLanguage(), { style: 'percent' }).format(value / 100);
    }
    install.hidden = busy;
    install.disabled = pending;
  }

  // Push events win over older IPC replies, including a slow initial read
  // when the app switches from the login document to an unlocked profile.
  async function request(action) {
    if (pending) return;
    const before = revision;
    if (action !== 'get') {
      pending = true;
      render(state);
    }
    try {
      const result = await api[action]();
      if (before === revision && result) state = result;
    } catch {
      if (before === revision && action !== 'get') {
        state = {
          ...state,
          phase: 'error',
          prompt: false,
          error: msg('İşlem tamamlanamadı. Lütfen tekrar dene.'),
        };
      }
    } finally {
      if (action !== 'get') pending = false;
      render(state);
    }
  }

  function defer(event) {
    event.preventDefault();
    void request('later');
  }

  // Keep the app's document-wide keyboard shortcuts and any underlying
  // onboarding dialog from also handling the user's decision.
  window.addEventListener(
    'keydown',
    (event) => {
      if (!dialog.open) return;
      event.stopPropagation();
      if (event.key === 'Escape') defer(event);
    },
    true
  );
  dialog.addEventListener('cancel', defer);
  later.addEventListener('click', defer);
  for (const button of [install, dialog.querySelector('[data-update=install]')]) {
    button.addEventListener('click', () => void request('install'));
  }

  const unsubscribe = api.subscribe((next) => {
    revision++;
    render(next);
  });
  window.addEventListener('pagehide', () => unsubscribe?.(), { once: true });
  void request('get');
}
