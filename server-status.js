(() => {
  "use strict";
  const endpoint = "https://raw.githubusercontent.com/habibturan301024/crypto-beast/bot-state/bot-state.json";
  const $ = id => document.getElementById(id);
  const money = n => (n < 0 ? "-$" : "$") + Math.abs(Number(n) || 0).toFixed(2);
  function showError(message) {
    const status = $("remoteBotStatus");
    if (status) status.textContent = message;
  }
  async function refresh() {
    try {
      const response = await fetch(endpoint + "?t=" + Date.now(), { cache: "no-store" });
      if (!response.ok) throw new Error("Sunucu durumu henüz yayımlanmadı.");
      const data = await response.json();
      const metrics = data.metrics || {};
      const lastRunMs = Date.parse(data.lastRunAt || "");
      const hasRun = Number.isFinite(lastRunMs);
      const fresh = hasRun && Date.now() - lastRunMs <= 15 * 60 * 1000;
      const status = !hasRun ? "İlk çalışma bekleniyor" :
        !fresh ? "Son sunucu güncellemesi gecikti" :
        data.status === "active" ? "Arka planda çalışıyor" :
        data.status === "degraded" ? "Kısmi veri bağlantısı" : "Sunucu beklemede";
      $("remoteBotStatus").textContent = status;
      $("remoteBotStatus").className = "note " + (!fresh && hasRun || data.status === "degraded" ? "red" : "green");
      $("remoteBotUpdated").textContent = data.lastRunAt
        ? new Date(data.lastRunAt).toLocaleString("tr-TR") : "Henüz çalışmadı";
      $("remoteBotEquity").textContent = money(metrics.equity ?? 100);
      $("remoteBotPnl").textContent = money(metrics.pnl ?? 0);
      $("remoteBotTrades").textContent = String(metrics.closedTrades ?? 0);
      $("remoteBotOpen").textContent = String(metrics.openPositions ?? 0);
      $("remoteBotErrors").textContent = Array.isArray(data.errors) && data.errors.length
        ? data.errors.join(" · ") : "Veri akışı hatası bildirilmedi.";
      $("remoteBotErrors").className = "note " + (data.errors && data.errors.length ? "red" : "muted");
    } catch (error) {
      showError("Sunucu durumu alınamadı: " + error.message);
      if ($("remoteBotErrors")) $("remoteBotErrors").textContent = "Sonraki otomatik denemede yeniden kontrol edilecek.";
    }
  }
  refresh();
  setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
})();
