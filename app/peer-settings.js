import { modal, el, textButton } from './ui.js';
import { peerState, runPeer } from './embedded-peers.js';
export async function showPeerSettings() {
  const m = modal('Eş ağı ve kimlik'),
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
          ? 'Bu kimlik iptal edildi'
          : s.transport === 'ready'
            ? 'Eş ağı hazır'
            : 'Eş ağı bağlantı bekliyor'
      ),
      el('p', '', 'Kimliğini doğrulamak için arkadaşınla bu parmak izinin tamamını karşılaştır.'),
      el('code', 'peer-fingerprint', s.id.match(/.{8}/g).join(' '))
    );
    if (!s.retired)
      box.append(
        action('Arkadaş bağlantımı kopyala', async () => {
          await copyFriendCode();
          output.textContent = 'Kısa bağlantı kopyalandı.';
        }),
        action('Ağ adresli bağlantımı kopyala', async () => {
          await copyFriendCode(true);
          output.textContent =
            'Ağ adresli bağlantı kopyalandı. Otomatik keşif çalışmadığında arkadaşın bu bağlantıyı kullanabilir.';
        })
      );
    if (!s.retired && s.coordination?.configured) {
      box.append(
        el(
          'p',
          '',
          s.coordination.directoryReady
            ? 'Kısa kod ve kullanıcı adı arama hazır.'
            : 'Kısa kod hizmeti bağlantı bekliyor.'
        ),
        el(
          'p',
          '',
          s.coordination.relay === 'ready'
            ? 'Şifreli HTTPS yedek bağlantısı hazır.'
            : 'Şifreli HTTPS yedek bağlantısı yeniden deneniyor.'
        ),
        action('Tam arkadaş bağlantımı kopyala', async () => {
          await navigator.clipboard.writeText((await runPeer('status')).fullCode);
          output.textContent = 'Tam arkadaş bağlantısı kopyalandı.';
        })
      );
    }
    if (!s.retired) {
      const friends = s.contacts.filter((c) => c.state === 'friend');
      if (friends.length >= 2) {
        box.append(
          el('h3', '', 'Arkadaşlarını tanıştır'),
          el(
            'p',
            '',
            '15 dakikalık bağlantıyı isteği gönderecek arkadaşına ver. Diğer arkadaşın isteği onaylayabilir.'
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
        const requester = selectFriend('İsteği gönderecek arkadaş', 0),
          recipient = selectFriend('İsteği alacak arkadaş', 1);
        box.append(
          action('Tanıştırma bağlantısını kopyala', async () => {
            const code = await runPeer('createIntroduction', {
              requester: requester.value,
              recipient: recipient.value,
            });
            await navigator.clipboard.writeText(code);
            output.textContent = 'Bağlantı kopyalandı. Yalnızca seçtiğin iki arkadaş için geçerli.';
          })
        );
      }
    }
    const mdns = field('Yerel ağda otomatik keşif', p.mdns, 'checkbox'),
      discovery = field('Genel eş keşfi (n0)', p.discovery, 'checkbox');
    const publicDirectory = field(
      'Kullanıcı adımı arama ve kısa kod hizmetinde göster',
      p.publicDirectory !== false,
      'checkbox'
    );
    const coordinationRelay = field(
      'Şifreli HTTPS bağlantı yedeği',
      p.coordinationRelay !== false,
      'checkbox'
    );
    if (s.coordination?.configured)
      box.append(
        el(
          'p',
          '',
          'Arama hizmeti doğrulanmış kullanıcı adını, görünen adını, kimliğini ve aktarım adresini yayımlar. İstersen bu görünürlüğü kapatabilirsin.'
        )
      );
    const dnsZone = field('İsteğe bağlı DNS keşif alanı', p.dnsZone || '');
    const relay = field(
      'Iroh aktarıcısı (varsayılan, kapalı veya HTTPS adresleri)',
      Array.isArray(p.relayMode)
        ? p.relayMode.join(', ')
        : p.relayMode === 'default'
          ? 'varsayılan'
          : 'kapalı'
    );
    const ice = field('İsteğe bağlı WebRTC STUN/TURN adresi', p.iceServers[0]?.urls || ''),
      user = field('TURN kullanıcı adı', p.iceServers[0]?.username || ''),
      secret = field('TURN parolası', p.iceServers[0]?.credential || '', 'password');
    box.append(
      el(
        'p',
        '',
        'Doğrudan bağlantı tercih edilir. Varsayılan n0 aktarıcıları geliştirme ve test içindir. Medya için kısıtlı ağlarda bir TURN hizmeti gerekebilir.'
      )
    );
    const serve = field('Arkadaşlarım için şifreli posta sakla', mail.serve, 'checkbox');
    const relays = [];
    for (const c of s.contacts.filter((c) => c.state === 'friend'))
      relays.push([
        c.id,
        field(
          (c.name || c.id.slice(0, 12)) + ' posta kutusu olarak kullanılsın',
          mail.relays.includes(c.id),
          'checkbox'
        ),
      ]);
    box.append(
      action('Ağ ayarlarını kaydet', async () => {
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
            v === 'varsayılan' ? 'default' : v === 'kapalı' ? 'disabled' : v.split(',').map((x) => x.trim()),
          iceServers,
          publicDirectory: publicDirectory.checked,
          coordinationRelay: coordinationRelay.checked,
        });
        await runPeer('configureMail', {
          serve: serve.checked,
          relays: relays.filter(([, input]) => input.checked).map(([id]) => id),
        });
        output.textContent = 'Ağ ayarları kaydedildi.';
      })
    );
    box.append(el('h3', '', 'Kimlik yedeği'));
    box.append(
      action('Şifreli kimliği dosyaya kaydet', async () => {
        const code = await window.desktop.peer.saveIdentity();
        if (!code) return;
        const key = field('Kurtarma kodu (dosyadan ayrı bir yerde sakla)', code);
        key.readOnly = true;
        key.select();
        output.textContent = 'Kurtarma için hem şifreli dosya hem bu kod gerekir.';
      })
    );
    const recovery = field('Geri yükleme kodu', '', 'password');
    box.append(
      action('Dosyadan kimliği geri yükle', async () => {
        if (await window.desktop.peer.openIdentity(recovery.value)) {
          recovery.value = '';
          location.reload();
        }
      })
    );
    if (!s.retired) {
      box.append(
        el('h3', '', 'Kimliği kalıcı olarak iptal et'),
        el(
          'p',
          '',
          'Bilinen eşlere imzalı iptal gönderilir. Bu kimlikle yeni iletişim kurulamaz. Yerel geçmişini okuyabilirsin.'
        )
      );
      const password = field('İptal için yerel profil parolası', '', 'password');
      box.append(
        action('Bu kimliği kalıcı olarak iptal et', async () => {
          if (!password.value) throw Error('Yerel parolanı gir.');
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
  if (!code) throw Error('Bu kimlik iptal edildi.');
  await navigator.clipboard.writeText(code);
}
export function invitations(previous = false) {
  const s = peerState();
  return [
    ...new Map(
      (s?.rooms || [])
        .filter(
          (r) =>
            r.owner !== s.id &&
            !r.accepted &&
            r.members.some(([id]) => id === s.id) &&
            previous === (r.choice === 'declined' || r.choice === 'left')
        )
        .map((r) => [r.id, r])
    ).values(),
  ];
}
