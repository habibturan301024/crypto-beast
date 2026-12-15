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
- EMA/RSI parametre varyantlarını geçmiş mumlarda karşılaştıran strateji araştırma motoru.\n- En az 3 geçmiş test işlemi oluşmadan performans sıralamasına göre strateji seçmez; yetersiz örnekte varsayılan stratejiye döner.\n- Backtest komisyon ve kayma varsayımlarını içerir; sonuçlar geleceğe yönelik getiri garantisi değildir.
- Sanal Spot long ve Futures long/short işlemleri.
- Varsayımsal komisyon/kayma, stop-loss, take-profit ve günlük zarar durdurma.
- Yerel cihaz depolaması ve PWA ana ekrana ekleme desteği.

## Kurulum
Projeyi HTTPS üzerinden yayımlayın (ör. GitHub Pages). Android Chrome'da siteyi açıp tarayıcı menüsünden **Uygulamayı yükle** veya **Ana ekrana ekle** seçeneğini kullanın.

## Sınırlamalar
Bu sürüm tarayıcı açıkken çalışır. Uygulama/tarayıcı kapatılırsa piyasa taraması durabilir; ücretsiz ve sürekli çalışan 7/24 sunucu garantisi yoktur. WebSocket erişimi ağ veya servis koşullarına bağlıdır.

## Geliştirme dalı
İlk düzeltmeler `fix/pwa-paper-engine` dalında hazırlanır. Ana dala alınmadan önce değişiklikleri gözden geçirin.
\n\n## Strateji araştırma motoru\nMotor son 300 kapanmış mumu kullanarak üç EMA/RSI varyantını karşılaştırır. Sinyaller, testte sonraki mum fiyatından değerlendirilir; komisyon, kayma, stop-loss ve take-profit varsayımları dahildir. En az üç tamamlanmış test işlemi yoksa sistem varsayılan EMA 9/21 varyantına döner. Bu basit araştırma/backtest modülüdür; makine öğrenmesi veya kâr garantisi değildir.\n

### Ayrı doğrulama penceresi
Strateji varyantları, son 300 mumun ilk %60'ı dışında kalan son %40'lık bölümde (indikatör ısınma geçmişi korunarak) puanlanır. Spot ve Futures için ayrı mum serileri ve ayrı strateji panelleri kullanılır. Bu ayrım geçmişe aşırı uyumu azaltmaya yardımcı olur; küçük örneklem, piyasa rejimi değişimi ve basitleştirilmiş fill varsayımları nedeniyle sonuçlar yine de güvenilir gelecek tahmini değildir.
