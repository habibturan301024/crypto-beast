# Crypto Beast — Paper Trading

Ücretsiz, mobil uyumlu kripto piyasa izleme ve **yalnızca sanal işlem** simülatörü.

## Güvenlik sınırları
- Gerçek borsa emri göndermez.
- API anahtarı, hesap parolası veya cüzdan bağlantısı istemez.
- Başlangıç sanal sermayesi 100 USD'dir (Spot 50 USD + Futures 50 USD).
- Futures simülasyonunda kaldıraç en fazla 2x'tir.
- Sonuçlar eğitim amaçlıdır; kâr garantisi veya gerçek piyasa gerçekleşme kalitesi iddiası yoktur.

## Özellikler
- Binance'in herkese açık Spot ve USD-M Futures WebSocket piyasa verileri.
- BTC, ETH, BNB, SOL ve XRP için 1 dakikalık mum takibi.
- EMA 9/21 kesişimi ve RSI filtreli örnek strateji.
- Sanal Spot long ve Futures long/short işlemleri.
- Varsayımsal komisyon/kayma, stop-loss, take-profit ve günlük zarar durdurma.
- Yerel cihaz depolaması ve PWA ana ekrana ekleme desteği.

## Kurulum
Projeyi HTTPS üzerinden yayımlayın (ör. GitHub Pages). Android Chrome'da siteyi açıp tarayıcı menüsünden **Uygulamayı yükle** veya **Ana ekrana ekle** seçeneğini kullanın.

## Sınırlamalar
Bu sürüm tarayıcı açıkken çalışır. Uygulama/tarayıcı kapatılırsa piyasa taraması durabilir; ücretsiz ve sürekli çalışan 7/24 sunucu garantisi yoktur. WebSocket erişimi ağ veya servis koşullarına bağlıdır.

## Geliştirme dalı
İlk düzeltmeler `fix/pwa-paper-engine` dalında hazırlanır. Ana dala alınmadan önce değişiklikleri gözden geçirin.
