import { migrateBrowserStorage } from './profile-storage-migration.js';
import { bindWorkspaceStorage } from './profile-storage.js';
import { t } from './i18n.js';

async function openWorkspace() {
  if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
  try {
    await migrateBrowserStorage();
    bindWorkspaceStorage();
  } catch {
    const notice = document.querySelector('#notice');
    notice.hidden = false;
    notice.textContent = t('Yerel profil dizini açılamadı.');
    return;
  }
  await import('./workspace-start.js');
}
void openWorkspace();
