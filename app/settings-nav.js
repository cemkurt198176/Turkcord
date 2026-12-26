import { inspectedNavigation, controlTerms } from './settings-observed.js';
export const settingsGroups = [
  [
    '',
    [
      [
        'account',
        'Hesap',
        'person',
        [
          ['info', 'Hesap Bilgileri', 'Yerel Kullanıcı Adı Görünen Ad'],
          ['security', 'Şifre ve Güvenlik', 'Yerel parola değiştir Beni hatırla oturumu açık tut'],
        ],
      ],
      [
        'privacy',
        'Veri ve Gizlilik',
        'shield',
        [
          ['visibility', 'Profil Gizliliği'],
          ['data', 'Verilerin Kullanımı'],
        ],
      ],
      [
        'permissions',
        'Mesajlaşma İzinleri',
        'messages',
        [
          ['dm', 'Direkt Mesajlar'],
          ['friends', 'Arkadaşlık İstekleri'],
        ],
      ],
      ['notifications', 'Bildirimler', 'bell', [['desktop', 'Masaüstü Bildirimleri']]],
    ],
  ],
  [
    'Uygulama',
    [
      [
        'media',
        'Ses ve Görüntü',
        'mic',
        [
          [
            'voice',
            'Ses',
            'Mikrofon Hoparlör Mikrofon Testi Ses İzolasyonu Bas-Konuş Gürültü Bastırma Giriş Profili',
          ],
          ['floating-shortcut', 'Kayan pencere kısayolu', 'Tuş atama F8 arka plan görüşme aç kapat'],
          ['camera', 'Kamera', 'Kamera Önizlemesi'],
          ['streaming', 'Yayın', 'Ekran Paylaşma Çözünürlük'],
          ['sounds', 'Sesler'],
          ['soundboard', 'Ses Paneli'],
          ['advanced', 'Gelişmiş', 'Yankı Giderme Otomatik Kazanç'],
        ],
      ],
      [
        'appearance',
        'Görünüm',
        'palette',
        [
          ['theme', 'Tema'],
          ['size', 'Yazı Boyutu ve Yakınlaştırma'],
        ],
      ],
      [
        'accessibility',
        'Erişilebilirlik',
        'access',
        [
          ['motion', 'Hareket'],
          ['color', 'Doygunluk'],
        ],
      ],
      ['language', 'Dil ve Zaman', 'language', [['time', 'Saat Biçimi']]],
    ],
  ],
];

settingsGroups[1][1].splice(3, 0, [
  'system',
  'Sistem',
  'monitor',
  [
    ['general', 'Genel'],
    ['binds', 'Özel Tuş Atamaları'],
    ['default-binds', 'Varsayılan Tuş Atamaları'],
    ['helper', 'Sistem Yardımcısı'],
    ['system-advanced', 'Gelişmiş'],
  ],
]);
settingsGroups[1][1].push(
  [
    'games',
    'Kayıtlı Oyunlar',
    'game',
    [
      ['registered', 'Güncel Oyun'],
      ['game-list', 'Eklenmiş Oyunlar'],
    ],
  ],
  [
    'activity',
    'Etkinlik Gizliliği',
    'shield',
    [
      ['share-activity', 'Paylaştığım Etkinlikler'],
      ['share-where', 'Etkinliği Paylaştığım Yerler'],
      ['join-activity', 'Etkinliğe Katılma'],
    ],
  ],
  [
    'overlay',
    'Oyun Arayüzü',
    'layers',
    [
      ['overlay-main', 'Genel Görünüm'],
      ['widgets', "Widget'lar"],
      ['voice-widget', "Ses Widget'ı"],
      ['overlay-notices', 'Bildirimler'],
    ],
  ],
  ['developer', 'Geliştirici', 'code', [['dev-mode', 'Geliştirici modu']]]
);
for (const [, items] of settingsGroups)
  for (const entry of items) {
    if (inspectedNavigation[entry[0]]) entry[3] = inspectedNavigation[entry[0]];
  }

export const profileCategory = [
  'profile',
  'Profilleri Düzenle',
  'person',
  [
    ['profile-main', 'Profil'],
    ['profile-style', 'Profil Özelleştirmesi'],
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
  return value.toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim();
}

export function searchSettings(query) {
  const text = folded(query);
  if (!text) return [];
  return categories.flatMap(([page, label, , sections]) =>
    sections
      .filter(([id, title, terms = '']) => {
        const index = folded([label, title, terms, controlTerms[id] || ''].join(' '));
        return text.split(/\s+/).every((token) => index.includes(token));
      })
      .map(([id, title]) => ({ page, id, label, title }))
  );
}

// Keep native keyboard and picker behavior when the system locale differs.
export function settingsFilePicker(input) {
  const field = document.createElement('span'),
    name = document.createElement('span');
  field.className = 'st-file-picker';
  name.setAttribute('aria-hidden', 'true');
  name.textContent = 'Dosya seçilmedi';
  input.addEventListener('change', () => {
    name.textContent = input.files[0]?.name || 'Dosya seçilmedi';
  });
  field.append(input, name);
  return field;
}
