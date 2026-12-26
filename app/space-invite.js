import { peerState, runPeer, publishSpace } from './embedded-peers.js';
import { spaceLink } from './peer-links.mjs';
import { modal as applicationDialog, el, textButton } from './ui.js';
import { getPreferences } from './settings-store.js';
import { confirmAction } from './action-feedback.js';
export async function sharePersonalInvite(source, member, recipient) {
  // Publishing a channel legitimately remounts the workspace. Keep this explicit
  // operation in an application dialog until the owner copies or dismisses it.
  const dialog = applicationDialog('Kişisel Davet Bağlantısı'),
    status = el('p', '', 'Davet hazırlanıyor…'),
    controls = el('footer');
  status.setAttribute('role', 'status');
  dialog.body.append(status, controls);
  let room;
  function showShortLink() {
    const link = spaceLink(room.id);
    status.textContent = 'Davet sohbetinize eklendi. Arkadaşın bağlantı kurduğunda bu davetten katılabilir.';
    const prefs = getPreferences();
    const code = el(
      'code',
      'peer-fingerprint',
      prefs.streamer && prefs.streamerHideInvites ? '••••••••' : link
    );
    const copy = textButton(
      'Kısa Bağlantıyı Kopyala',
      async () => {
        try {
          await navigator.clipboard.writeText(link);
          copy.textContent = 'Bağlantı kopyalandı';
          confirmAction(copy);
        } catch {
          status.textContent = 'Bağlantı panoya kopyalanamadı.';
        }
      },
      'primary'
    );
    copy.dataset.social = 'copy-room-invite';
    const offline = textButton('Çevrimdışı Davet Bağlantısı', () => display(0));
    offline.dataset.social = 'show-offline-room-invite';
    controls.replaceChildren(code, copy, offline);
    copy.focus();
  }
  async function display(page) {
    for (const button of controls.children) button.disabled = true;
    try {
      const invite = await runPeer('roomInvite', { id: room.id, recipient, page });
      if (!dialog.layer.isConnected) return;
      const expiry = new Date(invite.expires).toLocaleString('tr-TR');
      status.textContent = `Arkadaşın bu bağlantıyla sen çevrim dışıyken katılabilir. Son kullanım: ${expiry}.`;
      if (invite.pages > 1)
        status.textContent += ` Bölüm ${page + 1} / ${invite.pages} · ${invite.channels} kanal. Arkadaşın her bölümü ayrı ayrı açmalı.`;
      const link = invite.shortLink || invite.link;
      const copy = textButton(
        invite.shortLink ? 'Kısa Davet Kodunu Kopyala' : 'Çevrimdışı Bağlantıyı Kopyala',
        async () => {
          try {
            await navigator.clipboard.writeText(link);
            copy.textContent = 'Bağlantı kopyalandı';
            confirmAction(copy);
          } catch {
            status.textContent = 'Bağlantı panoya kopyalanamadı.';
          }
        },
        'primary'
      );
      copy.dataset.social = 'copy-offline-room-invite';
      controls.replaceChildren(copy);
      if (invite.shortLink) {
        const prefs = getPreferences();
        const code = el(
          'code',
          'peer-fingerprint',
          prefs.streamer && prefs.streamerHideInvites ? '••••••••' : link
        );
        controls.prepend(code);
        const full = textButton('Tam Şifreli Bağlantıyı Kopyala', async () => {
          try {
            await navigator.clipboard.writeText(invite.link);
            full.textContent = 'Bağlantı kopyalandı';
            confirmAction(full);
          } catch {
            status.textContent = 'Bağlantı panoya kopyalanamadı.';
          }
        });
        controls.append(full);
      }
      if (page > 0) controls.prepend(textButton('Önceki bölüm', () => display(page - 1)));
      if (page + 1 < invite.pages) controls.append(textButton('Sonraki bölüm', () => display(page + 1)));
      controls.append(textButton('Kısa bağlantıya dön', showShortLink));
      copy.focus();
    } catch (error) {
      status.textContent = error.message;
      for (const button of controls.children) button.disabled = false;
    }
  }
  try {
    await publishSpace(source, [member]);
    room = peerState().rooms.find(
      (r) => r.source === source && r.owner === peerState().id && r.members.some(([id]) => id === recipient)
    );
    if (!room) throw Error('Bu alandan paylaşılabilecek bir kanal bulunamadı.');
    const sent = await runPeer('sendRoomInvite', { id: room.id, recipient });
    window.dispatchEvent(new CustomEvent('history-change', { detail: { scope: sent.scope } }));
    if (dialog.layer.isConnected) {
      showShortLink();
      confirmAction(status);
    }
  } catch (error) {
    status.textContent = error.message;
  }
}

export function openSpaceInvitePicker(source) {
  const dialog = applicationDialog('Sunucuya Davet Et');
  const friends = peerState()?.contacts.filter((c) => c.state === 'friend') || [];
  if (!friends.length) {
    dialog.body.append(el('p', '', 'Davet göndermek için önce bir arkadaş ekle.'));
    return;
  }
  const label = el('label', 'peer-field', 'Arkadaş seç'),
    select = el('select');
  for (const friend of friends) {
    const option = el('option', '', friend.name || friend.id.slice(0, 12));
    option.value = friend.id;
    select.append(option);
  }
  label.append(select);
  dialog.body.append(label, el('p', '', 'Bu kişiye imzalı alan erişimi gönderilecek.'));
  dialog.body.append(
    textButton(
      'Davet Gönder',
      () => {
        const friend = friends.find((c) => c.id === select.value);
        if (friend) {
          dialog.close();
          void sharePersonalInvite(source, friend.actor, friend.id);
        }
      },
      'primary'
    )
  );
}
