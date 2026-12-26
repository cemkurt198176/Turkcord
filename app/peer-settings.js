import { t } from './i18n.js';
import { modal, el, textButton } from './ui.js';
import { peerState, runPeer } from './embedded-peers.js';
import { incomingInvitations } from './invite-roster.mjs';
export async function showPeerSettings() {
  const m = modal(t('Eş ağı ve kimlik')),
    box = m.body;
  const output = el('p');
  output.setAttribute('role', 'status');
  const field = (title, value = '', type = 'text') => {
    const label = el('label', 'peer-field', title),
      input = el('input');
    input.type = type;
    if (type === 'checkbox') input.checked = !!value;
    else input.value = value;
    label.append(input);
    box.append(label);
    return input;
  };
  const action = (title, fn) =>
    textButton(title, async () => {
      try {
        await fn();
      } catch (e) {
        output.textContent = e.message;
      }
    });
  try {
    const [s, p, mail] = await Promise.all([
      runPeer('status'),
      runPeer('preferences'),
      runPeer('mailConfig'),
    ]);
    box.append(
      el(
        'strong',
        '',
        s.retired
          ? t('Bu kimlik iptal edildi')
          : s.transport === 'ready'
            ? t('Eş ağı hazır')
            : t('Eş ağı bağlantı bekliyor')
      ),
      el('p', '', t('Kimliğini doğrulamak için arkadaşınla bu parmak izinin tamamını karşılaştır.')),
      el('code', 'peer-fingerprint', s.id.match(/.{8}/g).join(' '))
    );
    if (!s.retired)
      box.append(
        action(t('Arkadaş bağlantımı kopyala'), async () => {
          await copyFriendCode();
          output.textContent = t('Kısa bağlantı kopyalandı.');
        }),
        action(t('Ağ adresli bağlantımı kopyala'), async () => {
          await copyFriendCode(true);
          output.textContent =
            t('Ağ adresli bağlantı kopyalandı. Otomatik keşif çalışmadığında arkadaşın bu bağlantıyı kullanabilir.');
        })
      );
    if (!s.retired && s.coordination?.configured) {
      box.append(
        el(
          'p',
          '',
          s.coordination.directoryReady
            ? t('Kısa kod ve kullanıcı adı arama hazır.')
            : t('Kısa kod hizmeti bağlantı bekliyor.')
        ),
        el(
          'p',
          '',
          s.coordination.relay === 'ready'
            ? t('Şifreli HTTPS yedek bağlantısı hazır.')
            : t('Şifreli HTTPS yedek bağlantısı yeniden deneniyor.')
        ),
        action(t('Tam arkadaş bağlantımı kopyala'), async () => {
          await navigator.clipboard.writeText((await runPeer('status')).fullCode);
          output.textContent = t('Tam arkadaş bağlantısı kopyalandı.');
        })
      );
    }
    if (!s.retired) {
      const friends = s.contacts.filter((c) => c.state === 'friend');
      if (friends.length >= 2) {
        box.append(
          el('h3', '', t('Arkadaşlarını tanıştır')),
          el(
            'p',
            '',
            t('15 dakikalık bağlantıyı isteği gönderecek arkadaşına ver. Diğer arkadaşın isteği onaylayabilir.')
          )
        );
        const selectFriend = (label, selected) => {
          const row = el('label', 'peer-field', label),
            select = el('select');
          for (const c of friends) {
            const o = el('option', '', c.name || c.id.slice(0, 12));
            o.value = c.id;
            select.append(o);
          }
          select.selectedIndex = selected;
          row.append(select);
          box.append(row);
          return select;
        };
        const requester = selectFriend(t('İsteği gönderecek arkadaş'), 0),
          recipient = selectFriend(t('İsteği alacak arkadaş'), 1);
        box.append(
          action(t('Tanıştırma bağlantısını kopyala'), async () => {
            const code = await runPeer('createIntroduction', {
              requester: requester.value,
              recipient: recipient.value,
            });
            await navigator.clipboard.writeText(code);
            output.textContent = t('Bağlantı kopyalandı. Yalnızca seçtiğin iki arkadaş için geçerli.');
          })
        );
      }
    }
    const mdns = field(t('Yerel ağda otomatik keşif'), p.mdns, 'checkbox'),
      discovery = field(t('Genel eş keşfi (n0)'), p.discovery, 'checkbox');
    const publicDirectory = field(
      t('Kullanıcı adımı arama ve kısa kod hizmetinde göster'),
      p.publicDirectory !== false,
      'checkbox'
    );
    const coordinationRelay = field(
      t('Şifreli HTTPS bağlantı yedeği'),
      p.coordinationRelay !== false,
      'checkbox'
    );
    if (s.coordination?.configured)
      box.append(
        el(
          'p',
          '',
          t('Arama hizmeti doğrulanmış kullanıcı adını, görünen adını, kimliğini ve aktarım adresini yayımlar. İstersen bu görünürlüğü kapatabilirsin.')
        )
      );
    const dnsZone = field(t('İsteğe bağlı DNS keşif alanı'), p.dnsZone || '');
    const relay = field(
      t('Iroh aktarıcısı (varsayılan, kapalı veya HTTPS adresleri)'),
      Array.isArray(p.relayMode)
        ? p.relayMode.join(', ')
        : p.relayMode === 'default'
          ? t('varsayılan')
          : t('kapalı')
    );
    const ice = field(t('İsteğe bağlı WebRTC STUN/TURN adresi'), p.iceServers[0]?.urls || ''),
      user = field(t('TURN kullanıcı adı'), p.iceServers[0]?.username || ''),
      secret = field(t('TURN parolası'), p.iceServers[0]?.credential || '', 'password');
    box.append(
      el(
        'p',
        '',
        t('Doğrudan bağlantı tercih edilir. Varsayılan n0 aktarıcıları geliştirme ve test içindir. Medya için kısıtlı ağlarda bir TURN hizmeti gerekebilir.')
      )
    );
    const serve = field(t('Arkadaşlarım için şifreli posta sakla'), mail.serve, 'checkbox');
    const relays = [];
    for (const c of s.contacts.filter((c) => c.state === 'friend'))
      relays.push([
        c.id,
        field(
          t('{name} posta kutusu olarak kullanılsın', { name: c.name || c.id.slice(0, 12) }),
          mail.relays.includes(c.id),
          'checkbox'
        ),
      ]);
    box.append(
      action(t('Ağ ayarlarını kaydet'), async () => {
        const v = relay.value.trim(),
          urls = ice.value.trim();
        const iceServers = urls
          ? [{ urls, username: user.value, credential: secret.value }, ...p.iceServers.slice(1)]
          : [];
        await runPeer('configure', {
          mdns: mdns.checked,
          discovery: discovery.checked,
          dnsZone: dnsZone.value.trim(),
          relayMode:
            v === t('varsayılan') ? 'default' : v === t('kapalı') ? 'disabled' : v.split(',').map((x) => x.trim()),
          iceServers,
          publicDirectory: publicDirectory.checked,
          coordinationRelay: coordinationRelay.checked,
        });
        await runPeer('configureMail', {
          serve: serve.checked,
          relays: relays.filter(([, input]) => input.checked).map(([id]) => id),
        });
        output.textContent = t('Ağ ayarları kaydedildi.');
      })
    );
    box.append(el('h3', '', t('Kimlik yedeği')));
    box.append(
      action(t('Şifreli kimliği dosyaya kaydet'), async () => {
        const code = await window.desktop.peer.saveIdentity();
        if (!code) return;
        const key = field(t('Kurtarma kodu (dosyadan ayrı bir yerde sakla)'), code);
        key.readOnly = true;
        key.select();
        output.textContent = t('Kurtarma için hem şifreli dosya hem bu kod gerekir.');
      })
    );
    const recovery = field(t('Geri yükleme kodu'), '', 'password');
    box.append(
      action(t('Dosyadan kimliği geri yükle'), async () => {
        if (await window.desktop.peer.openIdentity(recovery.value)) {
          recovery.value = '';
          location.reload();
        }
      })
    );
    if (!s.retired) {
      box.append(
        el('h3', '', t('Kimliği kalıcı olarak iptal et')),
        el(
          'p',
          '',
          t('Bilinen eşlere imzalı iptal gönderilir. Bu kimlikle yeni iletişim kurulamaz. Yerel geçmişini okuyabilirsin.')
        )
      );
      const password = field(t('İptal için yerel profil parolası'), '', 'password');
      box.append(
        action(t('Bu kimliği kalıcı olarak iptal et'), async () => {
          if (!password.value) throw Error(t('Yerel parolanı gir.'));
          await window.desktop.peer.retire(password.value);
          password.value = '';
          location.reload();
        })
      );
    }
    box.append(output);
  } catch (e) {
    output.textContent = e.message;
    box.append(output);
  }
}
export async function copyFriendCode(withAddress = false) {
  const state = await runPeer('status'),
    code = withAddress ? state.addressCode : state.code;
  if (!code) throw Error(t('Bu kimlik iptal edildi.'));
  await navigator.clipboard.writeText(code);
}
export function invitations(previous = false) {
  return incomingInvitations(peerState(), previous);
}
