import { installRendezvousAdapter } from './rendezvous.js';
import { installActionFeedback } from './action-feedback.js';
import { initializeIdentity } from './account-switch.js';
import { installSocialProviders, LocalSocialService, localAttachments } from './social-service.mjs';

await initializeIdentity();
installActionFeedback();
installSocialProviders({
  social: new LocalSocialService(window.localStorage),
  attachments: localAttachments,
});
await installRendezvousAdapter();
const { installEmbeddedPeers } = await import('./embedded-peers.js');
try {
  await installEmbeddedPeers((await import('./social-service.mjs')).getSocialService());
} catch (error) {
  console.warn('Yerel eş ağı başlatılamadı:', error.message);
}
await import('./shell.js');
