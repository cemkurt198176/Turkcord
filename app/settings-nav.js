import { getLanguage, languages, msg, t } from './i18n.js';
import { inspectedNavigation, controlTerms } from './settings-observed.js';
export const settingsGroups = [
  [
    '',
    [
      [
        'account',
        msg('Hesap'),
        'person',
        [
          ['info', msg('Hesap Bilgileri'), msg('Yerel Kullanıcı Adı Görünen Ad')],
          ['security', msg('Şifre ve Güvenlik'), msg('Yerel parola değiştir Beni hatırla oturumu açık tut')],
        ],
      ],
      [
        'privacy',
        msg('Veri ve Gizlilik'),
        'shield',
        [
          ['visibility', msg('Profil Gizliliği')],
          ['data', msg('Verilerin Kullanımı')],
        ],
      ],
      [
        'permissions',
        msg('Mesajlaşma İzinleri'),
        'messages',
        [
          ['dm', msg('Direkt Mesajlar')],
          ['friends', msg('Arkadaşlık İstekleri')],
        ],
      ],
      ['notifications', msg('Bildirimler'), 'bell', [['desktop', msg('Masaüstü Bildirimleri')]]],
    ],
  ],
  [
    msg('Uygulama'),
    [
      [
        'media',
        msg('Ses ve Görüntü'),
        'mic',
        [
          [
            'voice',
            msg('Ses'),
            msg('Mikrofon Hoparlör Mikrofon Testi Ses İzolasyonu Bas-Konuş Gürültü Bastırma Giriş Profili'),
          ],
          ['floating-shortcut', msg('Kayan pencere kısayolu'), msg('Tuş atama F8 arka plan görüşme aç kapat')],
          ['camera', msg('Kamera'), msg('Kamera Önizlemesi')],
          ['streaming', msg('Yayın'), msg('Ekran Paylaşma Çözünürlük')],
          ['sounds', msg('Sesler')],
          ['soundboard', msg('Ses Paneli')],
          ['advanced', msg('Gelişmiş'), msg('Yankı Giderme Otomatik Kazanç')],
        ],
      ],
      [
        'appearance',
        msg('Görünüm'),
        'palette',
        [
          ['theme', msg('Tema')],
          ['size', msg('Yazı Boyutu ve Yakınlaştırma')],
        ],
      ],
      [
        'accessibility',
        msg('Erişilebilirlik'),
        'access',
        [
          ['motion', msg('Hareket')],
          ['color', msg('Doygunluk')],
        ],
      ],
      ['language', msg('Dil ve Zaman'), 'language', [['time', msg('Saat Biçimi')]]],
    ],
  ],
];

settingsGroups[1][1].splice(3, 0, [
  'system',
  msg('Sistem'),
  'monitor',
  [
    ['general', msg('Genel')],
    ['binds', msg('Özel Tuş Atamaları')],
    ['default-binds', msg('Varsayılan Tuş Atamaları')],
    ['helper', msg('Sistem Yardımcısı')],
    ['system-advanced', msg('Gelişmiş')],
  ],
]);
settingsGroups[1][1].push(
  [
    'games',
    msg('Kayıtlı Oyunlar'),
    'game',
    [
      ['registered', msg('Güncel Oyun')],
      ['game-list', msg('Eklenmiş Oyunlar')],
    ],
  ],
  [
    'activity',
    msg('Etkinlik Gizliliği'),
    'shield',
    [
      ['share-activity', msg('Paylaştığım Etkinlikler')],
      ['share-where', msg('Etkinliği Paylaştığım Yerler')],
      ['join-activity', msg('Etkinliğe Katılma')],
    ],
  ],
  [
    'overlay',
    msg('Oyun Arayüzü'),
    'layers',
    [
      ['overlay-main', msg('Genel Görünüm')],
      ['widgets', msg("Widget'lar")],
      ['voice-widget', msg("Ses Widget'ı")],
      ['overlay-notices', msg('Bildirimler')],
    ],
  ],
  ['developer', msg('Geliştirici'), 'code', [['dev-mode', msg('Geliştirici modu')]]]
);
for (const [, items] of settingsGroups)
  for (const entry of items) {
    if (inspectedNavigation[entry[0]]) entry[3] = inspectedNavigation[entry[0]];
  }

export const profileCategory = [
  'profile',
  msg('Profilleri Düzenle'),
  'person',
  [
    ['profile-main', msg('Profil')],
    ['profile-style', msg('Profil Özelleştirmesi')],
  ],
];
export const categories = [...settingsGroups.flatMap(([, items]) => items), profileCategory];
export const sectionAliases = {
  profiles: 'profile',
  'voice-video': 'media',
  'voice-and-video': 'media',
  'my-account': 'account',
};
export function resolveSection(request) {
  const name = sectionAliases[request] || request;
  for (const [page, , , sections] of categories) {
    if (page === name) return { page, section: sections[0][0] };
    if (sections.some(([id]) => id === name)) return { page, section: name };
  }
  return { page: 'account', section: 'info' };
}

function folded(value) {
  return value.toLocaleLowerCase(getLanguage()).normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim();
}

export function searchSettings(query) {
  const text = folded(query);
  if (!text) return [];
  return categories.flatMap(([page, label, , sections]) =>
    sections
      .filter(([id, title, terms = '']) => {
        const source = [label, title, terms, controlTerms[id] || ''];
        if (page === 'language') source.push(msg('Uygulama dili'));
        const index = folded([
          ...source.map((term) => t(term)), ...source,
          ...(page === 'language' ? languages.flatMap(({ code, name }) => [code, name]) : []),
        ].join(' '));
        return text.split(/\s+/).every((token) => index.includes(token));
      })
      .map(([id, title]) => ({ page, id, label: t(label), title: t(title) }))
  );
}

// Keep native keyboard and picker behavior when the system locale differs.
export function settingsFilePicker(input) {
  const field = document.createElement('span'),
    name = document.createElement('span');
  field.className = 'st-file-picker';
  field.dataset.pickerLabel = t('Dosya seç');
  name.setAttribute('aria-hidden', 'true');
  name.textContent = t('Dosya seçilmedi');
  input.addEventListener('change', () => {
    name.textContent = input.files[0]?.name || t('Dosya seçilmedi');
  });
  field.append(input, name);
  return field;
}
