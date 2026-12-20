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
- EMA/RSI parametre varyantlarını geçmiş mumlarda karşılaştıran strateji araştırma motoru.
- En az 3 geçmiş test işlemi oluşmadan performans sıralamasına göre strateji seçmez; yetersiz örnekte varsayılan stratejiye döner.
- Backtest komisyon ve kayma varsayımlarını içerir; sonuçlar geleceğe yönelik getiri garantisi değildir.
- Sanal Spot long ve Futures long/short işlemleri.
- Varsayımsal komisyon/kayma, stop-loss, take-profit ve günlük zarar durdurma.
- Yerel cihaz depolaması ve PWA ana ekrana ekleme desteği.

## Kurulum
Projeyi HTTPS üzerinden yayımlayın (ör. GitHub Pages). Android Chrome'da siteyi açıp tarayıcı menüsünden **Uygulamayı yükle** veya **Ana ekrana ekle** seçeneğini kullanın.

## Arka plan sanal botu
- `.github/workflows/background-paper-bot.yml`, GitHub Actions zamanlayıcısıyla yaklaşık her 5 dakikada bir sunucu tarafı sanal işlem turu çalıştırır.
- Sunucu botu OKX'in herkese açık REST mum, mark fiyatı ve fonlama verilerini kullanır; API anahtarı, özel anahtar veya gerçek emir uç noktası yoktur.
- Sunucu hesabının sanal bakiyesi ve işlem geçmişi ayrı `bot-state` dalında tutulur; cihazdaki yerel sanal hesaptan bağımsızdır.
- Android uygulaması kapalı olsa da zamanlanmış turlar devam edebilir. GitHub zamanlayıcısı gecikebilir/atlayabilir; ücretsiz altyapı kesintisiz veya gerçek zamanlı 7/24 çalışma garantisi vermez.
- Sunucu tarafı simülasyon 5 dakikalık kapanmış mumları periyodik olarak işler; mum içi fiyat hareketlerini ve çevrimdışı geçen her anı eksiksiz yeniden oluşturamaz.
- Bot yalnızca sanal Spot/Futures işlemleri yapar. Gerçek emir göndermez ve kullanıcıdan borsa API anahtarı istemez.

## Sınırlamalar
Cihazdaki canlı WebSocket taraması uygulama açıkken çalışır. Arka plan botu ayrı bir sanal hesaptır ve yaklaşık 5 dakikada bir zamanlanır. WebSocket/REST erişimi, GitHub Actions zamanlayıcısı, ağ veya servis koşullarına bağlı olarak gecikme ve kesinti olabilir; ücretsiz ve sürekli çalışan 7/24 sunucu garantisi yoktur.

## Geliştirme dalı
İlk düzeltmeler `fix/pwa-paper-engine` dalında hazırlanır. Ana dala alınmadan önce değişiklikleri gözden geçirin.


## Strateji araştırma motoru
Motor en fazla 1.800 kapanmış mumu kullanarak 15 deterministik araştırma adayını karşılaştırır: dokuz EMA/RSI trend devam varyantı, üç Bollinger-z-skoru/RSI ortalamaya dönüş varyantı ve üç önceki yatay sıkışma aralığından volatilite kırılımı varyantı. Ortalamaya dönüş ve kırılım adayları yalnızca girişten önceki kapanmış mumlarla yatay rejim doğrulandığında sinyal üretebilir; Spot uzun yönle, Futures uzun/kısa yönlerle test edilir. Sinyaller sonraki mum açılışında değerlendirilir; komisyon, kayma, spread, kotasyon hacmine bağlı tahmini piyasa etkisi, stop-loss, take-profit ve mevcutsa fonlama maliyeti testlere dahil edilir. Bu parametre araması deterministik araştırmadır; makine öğrenmesi veya kâr garantisi değildir.


### Ayrı doğrulama penceresi
Strateji seçimi, en az 1.200 mumluk örneklemde ilk %60 eğitim ve sonraki %40 doğrulama pencerelerini ayırır; ayrıca 600 mum eğitim / 200 mum ileri test / 200 mum adım varsayılanlarıyla en az üç ayrık walk-forward katı aranır. Her katmanda parametreler yalnızca geçmiş eğitim penceresinde seçilir; daha sonraki test penceresi bağımsız değerlendirilir. Spot ve Futures ayrı araştırılır. Üretim adayı onayı ayrıca maliyet stresini, en az iki yeterli örnekli piyasa rejimini ve çok ajanlı risk/kanıt denetimini geçmek zorundadır. Bu ayrım geçmişe aşırı uyumu azaltmaya yardımcı olur; küçük örneklem, piyasa rejimi değişimi ve basitleştirilmiş dolum varsayımları nedeniyle sonuçlar yine de güvenilir gelecek tahmini değildir.


## Risk and performance controls

Aşağıdaki limitler cihazdaki yerel sanal hesaba aittir; sunucu tarafındaki zamanlanmış bot ayrı bir risk profili kullanır.
- Daily loss stop: 3% of start-of-day paper equity.
- Daily trade cap: 8 entries, counting both open positions and closed trades.
- Consecutive-loss stop: pause entries after 3 losses; the streak counter resets on the next local calendar day.
- Per-trade sizing targets 1% of current simulated equity, subject to wallet/notional caps.
- Daily and rolling 7-day reports summarize closed paper trades, with Spot and Futures daily results separated.
- Open-position equity includes margin and marked unrealized P/L; entry fees are not added back to equity.

All limits are simulation safeguards, not a promise that losses cannot exceed the configured thresholds. Gaps, stale feeds, browser suspension, and simplified fill assumptions can affect paper results.


### Server background bot risk profile
- The server paper runner evaluates completed 5-minute candles and scans up to 15 liquid markets per market type from its configured symbol universe.
- Per-trade risk target is 0.35% of simulated equity; combined open risk is capped at 1.05%.
- New entries stop at a 1.5% daily loss or after 2 consecutive losing closes in the current day.
- These server-side limits are intentionally separate from the device paper-account limits above. They are simulation safeguards, not guarantees against losses or execution gaps.


## Volatility-aware paper risk
- The last 20 one-minute close-to-close log returns estimate short-term volatility.
- New entries are skipped when estimated standard deviation exceeds 1.2% per minute.
- Stop distance adapts between 0.8% and 2.0%; take-profit is set to 1.8 times the stop distance.
- Position size is calculated from the selected stop distance and a 1% equity risk target, then capped by the simulated wallet/notional limits.
- This is a simplified close-price volatility proxy, not ATR or a guarantee against gaps and slippage.



## Futures isolated-margin simulation
- Futures positions are treated as isolated-margin paper positions, with maintenance margin estimated at 0.5% of notional.
- The app checks marked position equity against maintenance margin and records a simulated liquidation if the threshold is crossed.
- A simulated liquidation fee of 0.5% of notional is applied, capped by remaining position margin; the wallet cannot be credited with a negative margin release.
- Entry fees are deducted when a position opens. Open-position equity subtracts estimated exit fees only, avoiding a duplicate deduction of the entry fee.
- This is an educational approximation, not an exchange's exact liquidation-price calculation. Funding, tiered maintenance brackets, mark/index-price differences, insurance funds, and intrabar order-book execution are not modeled.



## Futures funding-rate simulation
- The Futures WebSocket subscribes to Binance's public mark-price stream and reads its published funding rate and next funding timestamp; no API key is used.
- At a reported settlement time, paper funding is calculated from current mark-price notional. Positive rates debit Long positions and credit Short positions; negative rates reverse the direction.
- Funding cashflows are applied to the simulated isolated margin and included in the closed-trade net result.
- If the browser is closed or suspended across multiple settlement times, missed funding events cannot be reconstructed reliably from the latest stream update. The app may therefore undercount funding while offline.
- Funding timestamps/rates are public market data, but this remains a simplified paper model and not an exact exchange ledger or liquidation simulator.


## Uygulama duraklatma ve kayıt
- Kullanıcı tarafından duraklatma tercihi cihazda saklanır ve uygulama yeniden açıldığında korunur.
- Günlük risk limiti nedeniyle verilen otomatik duraklama, yeni yerel gün başladığında yeniden değerlendirilir; kullanıcı duraklatması korunur.
- Sanal bakiye, açık pozisyonlar ve son 100 kapanmış işlem cihazın yerel depolamasında tutulur. Tarayıcı/site verileri silinirse bu kayıtlar kaybolabilir.
- PWA önbelleği yeni sürümlerde yenilenir; ilk açılış ve güncellemeler için internet bağlantısı gerekir.

## Piyasa akışı ve fonlama sınırlamaları
- Uygulama yeniden görünür olduğunda kopmuş WebSocket bağlantıları kontrollü biçimde yeniden kurulur; aynı piyasa akışı için yinelenen yeniden bağlanma zamanlayıcıları temizlenir.
- Uygulama kapalıyken veya askıya alınmışken gerçekleşen ve gözlemlenemeyen Futures fonlama tahsilatları sonradan uydurulmaz; bu dönemlerin fonlama kaydı eksik kalabilir.
- Piyasa verisi sağlayıcısı, ağ, cihaz veya tarayıcı kısıtları nedeniyle fiyat akışında kesinti olabilir. Uygulama arka planda veya kapalıyken 7/24 çalışma garantisi yoktur.


## İleri dönem kârlılık kanıtı ve denetim izi
- Backtest ve sanal işlem sonuçları gerçek para kârı olarak sunulmaz. Sunucu botu yalnızca OKX herkese açık piyasa verileriyle sanal dolum simülasyonu yapar.
- İleri dönem doğrulama dönemi, denetim izinin ilk oluşturulduğu tarihte başlar; bu tarihten önceki geçmiş işlemler kanıt örneklemine dahil edilmez.
- Her yeni kapanmış sanal işlem, önceki kaydın SHA-256 özetiyle zincirlenen bir denetim kaydına yazılır. Zincir doğrulaması bozulursa kârlılık kanıtı geçersiz sayılır.
- İleri dönem kârlılık durumu ancak en az 90 gün ve hem Spot hem Futures için en az 100 kapanmış işlem biriktikten sonra değerlendirilebilir. Her piyasa türü için net sonuç pozitif, kâr faktörü en az 1,20 ve işlem serisi azami düşüşü en fazla %10 olmalıdır.
- Bu eşikler geçilse bile sonuç yalnızca canlı piyasa verisiyle yürütülen ileri dönem paper trading kanıtıdır; gerçek borsa dolumlarını, likidite etkisini veya gerçek para kârlılığını kanıtlamaz. Gerçek para performansı ancak doğrulanabilir borsa emir/dolum ekstresi ve hesap hareketleriyle ayrıca denetlenebilir.


### Forward evidence integrity
- The 90-day profitability gate fails closed if any in-window closed trade for a market is missing a finite net result or a finite per-trade return in the valid range (> -100%). Such records are counted as invalid and prevent that market from passing; they are not silently skipped when calculating the evidence threshold.
- Drawdown is calculated from the complete ordered per-trade return sequence. A missing return must never be interpreted as zero drawdown.

## Order-book-aware paper execution and independent price checks
- The server paper runner reads the top 20 OKX order-book levels for each scanned market. Spot quantities are converted from base units to quote notional; linear Futures contract sizes are converted using public instrument contract-value metadata. Unsupported contract-value currencies fail closed for new entries.
- Marketable paper orders walk the executable side of the book across price levels. Entry fills require at least 80% of requested quote notional; any unfilled remainder is cancelled and only the filled quantity/notional is opened. Exit and simulated liquidation fills consume available depth; partially closed positions retain their unfilled remainder, proportional margin, fees, funding, risk budget, and entry-cost attribution. Partial execution slices stay in the hash-chained audit trail but do not count as separate trades: only a fully closed position is aggregated into one performance/evidence sample.
- Book snapshots must be no older than 15 seconds and must correspond to the signal candle close (no more than 60 seconds after it). Current order-book prices are never applied to historical candles; unavailable or stale depth prevents new entries.
- Binance's public aggregate-trades endpoint supplies the latest independent Spot/Futures trade price and its actual trade timestamp. The timestamp must be no older than 90 seconds and its price must be within 0.5% of the OKX order-book midpoint. Missing, stale, or divergent reference data vetoes new entries through the cross-exchange verifier.
- An eleventh deterministic agent audits order-book freshness (<=15 seconds), public-data request RTT (<=5 seconds), spread, executable depth, and the simulated fill ratio; it independently blocks entries that do not meet the 80% minimum fill rule.
- A twelfth sample-aware performance analyst evaluates each strategy's own Spot/Futures paper history after ten closed trades, requiring positive net PnL, profit factor >=1.10, and drawdown <=5%. It fails closed on malformed records and waits without vetoing while the sample is immature.
- Each research pass persists the top eight strategy candidates plus the selected fallback when it falls outside that ranking, with training score, trade count, net return, profit factor, drawdown, historical-learning adjustment, and selected-candidate flag. The dashboard surfaces the leading candidates and the selected fallback for the most recently evaluated market so a single chosen strategy is not a black box.
- The dashboard reports all twelve agent verdicts and veto reasons, the independent-price check, simulated fill ratio, filled notional, cancelled remainder, order-book snapshot age, and measured public-data request round-trip time. This is market-data retrieval latency, not a measurement of private order-routing or matching-engine execution latency.
- These controls improve paper-execution realism; they do not reproduce queue priority, hidden liquidity, private order-routing latency, or guaranteed live fills.

## SELF-IMPROVE research command

Run `node server/self-improve.cjs` from the repository root to generate a read-only research report from the server paper bot's local `server/bot-state.json`. An alternate paper-state file can be supplied as the first argument. The command verifies the hash-chained audit trail, groups only audit-backed closed trades by strategy/market/side, and reports sample count, win rate, net PnL, profit factor and cash drawdown. Legacy `history` rows without audit-chain evidence are counted and explicitly excluded; they cannot be used to claim verified profitability. Groups need at least 30 verified closed trades to become research candidates; even then they are **never auto-activated** and must pass independent walk-forward and cost-stress validation. The command does not fetch data, mutate strategy settings, change bot state, use paid services, or place live orders.

The 125-item source-evidence inventory is maintained at `docs/development-inventory-125.json`. Its `verified` status means source-level evidence was found, not that the feature is profitable or production-ready.


## Zamanlanmış SELF-IMPROVE araştırması
- `.github/workflows/self-improve-research.yml` her 6 saatte bir ve manuel tetiklemeyle `bot-state` dalındaki sanal işlem geçmişini salt okunur biçimde alır.
- İşlem geçmişinin hash-zincirli denetim izi doğrulanmadan rapor oluşturulmaz. Sonuç GitHub Actions çalışma özeti olarak yayımlanır.
- Bu iş akışının `contents: read` dışında yazma izni yoktur; `bot-state` dalını değiştirmez, stratejiyi etkinleştirmez, kod değiştirmez ve emir göndermez.
- Zamanlanmış araştırma raporu yalnızca adayları ve örneklem durumunu gösterir. Bağımsız walk-forward ve maliyet-stres doğrulaması olmadan otomatik terfi yoktur. GitHub zamanlayıcısı gecikebilir veya ücretsiz kota sınırlarına takılabilir.
