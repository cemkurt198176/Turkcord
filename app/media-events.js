// IDs double as local event names for call, stream, stage and activity adapters.
export const mediaEvents = [
  ['deafen', 'Sağırlaştır', [330, 220]],
  ['undeafen', 'Sağırlığı Kaldır', [220, 330]],
  ['mute', 'Sustur', [392, 311]],
  ['unmute', 'Susturmayı Kaldır', [311, 392]],
  ['cameraOn', 'Kamera Açık', [440, 554]],
  ['cameraOff', 'Kamera Kapalı', [554, 440]],
  ['disconnect', 'Ses Bağlantısı Kesildi', [440, 370, 294]],
  ['pttOn', 'Bas-Konuş Etkin', [622]],
  ['pttOff', 'Bas-Konuş Etkin Değil', [494]],
  ['join', 'Kullanıcı girişi', [392, 523]],
  ['leave', 'Kullanıcı Ayrılınca', [523, 392]],
  ['move', 'Kullanıcı Taşındı', [392, 466, 392]],
  ['ring', 'Giden Çaldırma', [440, 523, 440]],
  ['streamOn', 'Yayın Başladı', [392, 494, 587]],
  ['streamOff', 'Yayın Durduruldu', [587, 494, 392]],
  ['viewerJoin', 'İzleyici Katılınca', [523, 659]],
  ['viewerLeave', 'İzleyici Ayrılınca', [659, 523]],
  ['speakInvite', 'Konuşmaya Davet Edildin', [440, 587, 740]],
  ['activityStart', 'Etkinlik Başlangıcı', [330, 392, 494]],
  ['activityEnd', 'Etkinlik Bitişi', [494, 392, 330]],
  ['activityJoin', 'Etkinlik Kullanıcısı Katıldığında', [466, 587]],
  ['activityLeave', 'Etkinlik Kullanıcısı Ayrıldığında', [587, 466]],
];
export function soundKey(id) {
  return 'sound' + id[0].toUpperCase() + id.slice(1);
}
