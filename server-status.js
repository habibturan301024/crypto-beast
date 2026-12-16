(() => {
  "use strict";
  const endpoints = [
    "https://raw.githubusercontent.com/habibturan301024/crypto-beast/bot-state/bot-state.json",
    "https://cdn.jsdelivr.net/gh/habibturan301024/crypto-beast@bot-state/bot-state.json"
  ];
  const $ = id => document.getElementById(id);
  const money = n => (Number(n) < 0 ? "-$" : "$") + Math.abs(Number(n) || 0).toFixed(2);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  const price = n => Number.isFinite(Number(n)) ? "$" + Number(n).toLocaleString("en-US",{maximumFractionDigits:8}) : "—";
  const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("tr-TR") : "—";
  function stats(items){
    const rows=(Array.isArray(items)?items:[]).filter(t=>Number.isFinite(Number(t.net)));
    const wins=rows.filter(t=>t.net>0),losses=rows.filter(t=>t.net<0),net=rows.reduce((s,t)=>s+t.net,0);
    const winSum=wins.reduce((s,t)=>s+t.net,0),lossSum=Math.abs(losses.reduce((s,t)=>s+t.net,0));
    let curve=0,peak=0,dd=0;for(const t of [...rows].reverse()){curve+=t.net;peak=Math.max(peak,curve);if(peak>0)dd=Math.max(dd,(peak-curve)/peak);}
    return {count:rows.length,wins:wins.length,losses:losses.length,rate:rows.length?wins.length/rows.length:0,net,fees:rows.reduce((s,t)=>s+(Number(t.fees)||0),0),avgWin:wins.length?winSum/wins.length:0,avgLoss:losses.length?lossSum/losses.length:0,pf:lossSum?winSum/lossSum:(winSum?Infinity:0),dd,best:rows.length?Math.max(...rows.map(t=>t.net)):0,worst:rows.length?Math.min(...rows.map(t=>t.net)):0};
  }
  function statMarkup(s){const pf=Number.isFinite(s.pf)?s.pf.toFixed(2):s.pf===Infinity?"∞":"—";return [["Kapanan işlem",s.count],["Kazanan / kaybeden",s.wins+" / "+s.losses],["Kazanma oranı",(s.rate*100).toFixed(1)+"%"],["Toplam net K/Z",money(s.net)],["İşlem ücretleri",money(s.fees)],["Kâr faktörü",pf],["Ortalama kazanç",money(s.avgWin)],["Ortalama kayıp",money(-s.avgLoss)],["En iyi / en kötü",money(s.best)+" / "+money(s.worst)],["İşlem bazlı azami düşüş",(s.dd*100).toFixed(2)+"%"]].map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("");}
  function renderRemoteDetails(data){
    const positions=Array.isArray(data.positions)?data.positions:[];
    const history=Array.isArray(data.history)?data.history:[];
    const positionNode=$("remotePositions");
    if(positionNode)positionNode.innerHTML=positions.length?positions.map(p=>{
      const dir=p.side==="LONG"?1:-1;
      const current=Number.isFinite(Number(p.markPrice))?Number(p.markPrice):(Number(p.entry)+(Number(p.unrealized||0)/Math.max(Number(p.qty)||1,1e-12))*dir);
      const floating=(current-Number(p.entry))*Number(p.qty||0)*dir-(Number(p.fundingPaid)||0);
      const pct=Number(p.notional)>0?floating/Number(p.notional)*100:0;
      return '<div class="trade-card"><div class="trade-head"><div><b>'+esc(p.symbol)+' · '+esc(p.side)+' · '+esc(String(p.kind||"").toUpperCase())+'</b><div class="note">'+esc(p.leverage||1)+'x · Açılış '+date(p.opened)+'</div></div><b class="'+(floating>=0?"green":"red")+'">'+money(floating)+'<small>'+pct.toFixed(2)+'%</small></b></div><div class="detail-grid">'+[
        ["Giriş fiyatı",price(p.entry)],["Son fiyat",price(current)],["Miktar",Number(p.qty||0).toPrecision(7)],["Nominal tutar",money(p.notional)],["Kullanılan teminat",money(p.margin)],["İşlem ücreti",money(p.fee)],["Stop-loss",price(p.stop)],["Take-profit",price(p.take)],["Fonlama",money(p.fundingPaid||0)],["Tahmini tasfiye",p.liquidationPrice?price(p.liquidationPrice):"—"]
      ].map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("")+'</div><p class="note">Strateji: '+esc(p.strategyId||"Belirtilmemiş")+'</p></div>';
    }).join(""):'<div class="empty-state">Arka plan hesabında açık pozisyon yok.</div>';
    const historyNode=$("remoteHistory");
    if(historyNode)historyNode.innerHTML=history.length?history.map(t=>'<div class="trade-card"><div class="trade-head"><div><b>'+esc(t.symbol)+' · '+esc(t.side)+' · '+esc(String(t.kind||"").toUpperCase())+'</b><div class="note">'+date(t.opened)+' → '+date(t.closed)+' · '+esc(t.reason||"Kapanış nedeni yok")+'</div></div><b class="'+(t.net>=0?"green":"red")+'">'+money(t.net)+'<small>'+((Number(t.returnPct)||0)*100).toFixed(2)+'%</small></b></div><div class="detail-grid">'+[
      ["Giriş fiyatı",price(t.entry)],["Çıkış fiyatı",price(t.exit)],["Miktar",Number(t.qty||0).toPrecision(7)],["Nominal tutar",money(t.notional)],["Brüt K/Z",money(t.gross)],["Toplam ücret",money(t.fees)],["Fonlama",money(t.fundingPaid||0)],["Strateji",esc(t.strategyId||"Belirtilmemiş")]
    ].map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("")+'</div><p class="note">'+esc(t.diagnosis||"İşlem sonrası analiz bulunmuyor.")+'</p></div>').join(""):'<div class="empty-state">Henüz kapanmış sunucu işlemi yok.</div>';
    const performance=$("remotePerformance");if(performance)performance.innerHTML=statMarkup(stats(history));
    const updated=$("remotePositionUpdated");if(updated)updated.textContent="Sunucu pozisyon ve işlem verisi · Son güncelleme: "+date(data.lastRunAt)+" · Yaklaşık 5 dakikalık arka plan döngüsü.";
    const localCount=Number($("openCount")?.dataset.localCount||0);
    const count=$("openCount");if(count){count.dataset.remoteCount=String(positions.length);count.textContent="Cihaz: "+localCount+" · Sunucu: "+positions.length;}
  }
  function showError(message) {
    const status = $("remoteBotStatus");
    if (status) status.textContent = message;
  }
  async function refresh() {
    try {
      let data=null,lastError=null;
      for(const endpoint of endpoints){
        try{
          const response=await fetch(endpoint+"?t="+Date.now(),{cache:"no-store",mode:"cors"});
          if(!response.ok)throw new Error("HTTP "+response.status);
          const candidate=await response.json();
          if(!candidate||!Array.isArray(candidate.positions)||!Array.isArray(candidate.history))throw new Error("Sunucu kayıt biçimi geçersiz");
          data=candidate;break;
        }catch(error){lastError=error;}
      }
      if(!data)throw new Error("Sunucu verisi alınamadı: "+(lastError?.message||"bilinmeyen hata"));
      const metrics = data.metrics || {};
      renderRemoteDetails(data);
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
      $("remoteBotTrades").textContent = String(data.history.length);
      $("remoteBotOpen").textContent = String(data.positions.length);
      $("remoteBotErrors").textContent = Array.isArray(data.errors) && data.errors.length
        ? data.errors.join(" · ") : "Veri akışı hatası bildirilmedi.";
      $("remoteBotErrors").className = "note " + (data.errors && data.errors.length ? "red" : "muted");
    } catch (error) {
      showError("Sunucu durumu alınamadı: " + error.message);
      if ($("remoteBotErrors")) $("remoteBotErrors").textContent = "Sunucu işlem/pozisyon verisi yüklenemedi; boş veri gibi gösterilmiyor. Sonraki otomatik denemede yeniden kontrol edilecek.";
      for(const id of ["remotePositions","remoteHistory","remotePerformance"]){const node=$(id);if(node)node.innerHTML="<div class=\\"empty-state\\">Sunucu verisi şu anda alınamıyor. Bağlantı yeniden denenecek.</div>";}
    }
  }
  refresh();
  setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
})();
