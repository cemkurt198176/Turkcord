import { msg } from './i18n.js';
export const inspectedNavigation = {
  privacy: [
    ['data', msg('Yerel Verilerim')],
    ['visibility', msg('Profil Gizliliği')],
  ],
  permissions: [
    ['filters', msg('İçerik Filtreleri')],
    ['spam', msg('Spam Filtreleri')],
    ['dm', msg('Direkt Mesajlar')],
    ['friends', msg('Arkadaşlık İstekleri')],
    ['linked-games', msg('Bağlı Oyunlar')],
    ['blocked', msg('Yoksay ve Engelle')],
  ],
  notifications: [
    ['desktop', msg('Genel Görünüm')],
    ['button-sounds', msg('Düğme sesleri')],
    ['notice-sounds', msg('Bildirim Sesleri')],
    ['badges', msg('Rozetler')],
    ['notice-advanced', msg('Gelişmiş')],
  ],
  appearance: [
    ['theme', msg('Tema')],
    ['app-icon', msg('Uygulama Simgesi')],
    ['messages', msg('Mesajlar')],
    ['chat-box', msg('Sohbet Kutusu')],
    ['typing', msg('Yazıyor Göstergesi')],
    ['search-scope', msg('Ara')],
    ['streamer', msg('Yayıncı Modu')],
  ],
  accessibility: [
    ['readability', msg('Metin Okunabilirliği')],
    ['density', msg('Görsel Yoğunluk')],
    ['color', msg('Renk ve Karşıtlık')],
    ['motion', msg('Azaltılmış Hareketlilik')],
    ['reader', msg('Ses ve Ekran Okuyucu')],
  ],
};

export const controlTerms = {
  voice: msg('Bağlantı ve veri kullanımı Veri Tasarrufu Dengeli Yüksek Kalite'),
  'profile-main': msg('Görünen Ad Zamirler Hakkımda'),
  'profile-style': msg('Avatar Profil Afişi Profil Rengi Avatar Dekorasyonu Profil Efekti'),
  data: msg('Profil ve ayarları dışa aktar JSON Yedekleme Geri yükle Yerel depolama Geçmiş Eşler Senkronizasyon'),
  visibility: msg('Sadece Arkadaşlar Tüm Sunucular Küçük Sunucular'),
  filters:
    msg('Hassas içerik Arkadaşlardan ve diğer kişilerden gelen direkt mesajlar Sunucu kanallarındaki medya Bulanıklaştır Engelle Göster'),
  spam: msg('Arkadaş olmayan kişilerden gelen mesajları filtrele Spam içeriklerini filtreleme'),
  dm: msg('Mesaj istekleri Kişiselleştirilmiş mesajlar'),
  friends: msg('Arkadaşların arkadaşları Sunucu üyeleri Herkes'),
  blocked: msg('Engellenenler Engeli kaldır Yoksayılanlar'),
  desktop:
    msg('Masaüstü Bildirimlerini Etkinleştir Görev Çubuğu Yanıp Sönmesi Mesaj önizlemesi Metinden Sese TTS'),
  'button-sounds':
    msg('Düğme buton tıklama tuş ahşap klik arayüz sesi ses düzeyi ses seviyesi ses ve görüntü kapat önizleme dinle'),
  'notice-sounds': msg('Tüm Bildirim Seslerini Kapat Kış Ses Paketi Yeni Mesaj Gelen Çaldırma Sesi Ön İzle'),
  badges: msg('Okunmamış Mesaj Rozetini Etkinleştir'),
  'notice-advanced':
    msg('Çevrim içi arkadaşlar Arkadaşlar profilini güncelledi Yeni mesaj Birisi mesajlarıma tepki verdiğinde'),
  theme: msg('Cihaz Temasıyla Aynı Açık Kül Koyu Oniks Ash'),
  'app-icon': msg('Turkcord Varsayılan Varyant Uygulama Simgesi'),
  messages:
    msg('Eklemeleri ve bağlantı ön izlemelerini göster Emoji tepkilerini göster Alt başlıkları bölünmüş görünümde aç Spoiler içeriği göster Sohbet Mesajlarının Görünümü Kompakt'),
  'chat-box':
    msg('Mesaj Gönder butonunu göster İfadeleri otomatik olarak emojiye dönüştür Otomatik tamamlama Çıkartma Markdown'),
  streamer:
    msg('Kişisel bilgilerimi gizle davet bağlantılarını gizle Tüm ses efektlerini kapat Bildirimleri devre dışı bırak'),
  readability:
    msg('Mesaj Grupları Arasındaki Boşluk Sohbet metninin boyutu Yakınlaştırma seviyesi Bağlantıların altını her zaman çiz'),
  color:
    msg('Açık/kapalı göstergelerini göster Karşıtlık ayarlarını senkronize et Doygunluk Yüksek Karşıtlık Modunu Etkinleştir'),
  motion: msg('GIF odaklanıldığında oynasın Bilgisayarla senkronize et Hareketli emoji oynat'),
  reader: msg('Metin Okuma Hızı Konuşma Önizleme'),
  general: msg('Bilgisayar açılışı Görev çubuğu küçült Sistem tepsisi bildirim alanı kapat düğmesi çık pencere'),
  binds: msg('Bir Tuş Ata Bas Konuş Klavye Kısayolları'),
  'default-binds': msg('Hızlı Geçiş Klavye Kısayolları Sunucu Kanal Gezinme'),
  'system-advanced': msg('Donanım İvmesini Etkinleştir Performans İzini Yakala'),
  time: msg('Otomatik 12 saatlik 24 saatlik'),
  'game-list': msg('Etkinlik başlat Oyun ekle'),
  'share-activity': msg('Çevrimiçi Özel durum Yayın'),
  'voice-widget': msg('Görüntülenen Maksimum Kullanıcı Adları Görüntüle'),
};
