import { msg } from './locale-format.mjs';
// IDs double as local event names for call, stream, stage and activity adapters.
export const mediaEvents = [
  ['deafen', msg('Sağırlaştır'), [330, 220]],
  ['undeafen', msg('Sağırlığı Kaldır'), [220, 330]],
  ['mute', msg('Sustur'), [392, 311]],
  ['unmute', msg('Susturmayı Kaldır'), [311, 392]],
  ['cameraOn', msg('Kamera Açık'), [440, 554]],
  ['cameraOff', msg('Kamera Kapalı'), [554, 440]],
  ['disconnect', msg('Ses Bağlantısı Kesildi'), [440, 370, 294]],
  ['pttOn', msg('Bas-Konuş Etkin'), [622]],
  ['pttOff', msg('Bas-Konuş Etkin Değil'), [494]],
  ['join', msg('Kullanıcı girişi'), [392, 523]],
  ['leave', msg('Kullanıcı Ayrılınca'), [523, 392]],
  ['move', msg('Kullanıcı Taşındı'), [392, 466, 392]],
  ['ring', msg('Giden Çaldırma'), [440, 523, 440]],
  ['streamOn', msg('Yayın Başladı'), [392, 494, 587]],
  ['streamOff', msg('Yayın Durduruldu'), [587, 494, 392]],
  ['viewerJoin', msg('İzleyici Katılınca'), [523, 659]],
  ['viewerLeave', msg('İzleyici Ayrılınca'), [659, 523]],
  ['speakInvite', msg('Konuşmaya Davet Edildin'), [440, 587, 740]],
  ['activityStart', msg('Etkinlik Başlangıcı'), [330, 392, 494]],
  ['activityEnd', msg('Etkinlik Bitişi'), [494, 392, 330]],
  ['activityJoin', msg('Etkinlik Kullanıcısı Katıldığında'), [466, 587]],
  ['activityLeave', msg('Etkinlik Kullanıcısı Ayrıldığında'), [587, 466]],
];
export function soundKey(id) {
  return 'sound' + id[0].toUpperCase() + id.slice(1);
}
