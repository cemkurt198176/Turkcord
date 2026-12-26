import { getProfile, updateProfile, read, write } from './state.js';

export async function initializeIdentity() {
  const identity = await window.desktop.accountStart();
  if (!read('profile', null)) write('firstSpacePrompt', true);
  const current = getProfile();
  if (['name', 'username', 'peerId', 'deviceId'].some((key) => current[key] !== identity[key]))
    updateProfile({
      name: identity.name,
      username: identity.username,
      peerId: identity.peerId,
      deviceId: identity.deviceId,
    });
}
export function switchIdentity() {
  return window.desktop.lockAccount();
}
