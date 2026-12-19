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
  function validClosedTrade(t) {
    return !!t && typeof t==="object" && (t.kind==="spot"||t.kind==="futures") &&
      (t.side==="LONG"||t.side==="SHORT") && typeof t.symbol==="string" && t.symbol.trim().length>0 && typeof t.closed==="string" &&
      t.closed.trim().length>0 && Number.isFinite(Date.parse(t.closed)) &&
      typeof t.net==="number" && Number.isFinite(t.net) &&
      (t.gross===undefined || (typeof t.gross==="number" && Number.isFinite(t.gross))) &&
      (t.fees===undefined || (typeof t.fees==="number" && Number.isFinite(t.fees) && t.fees>=0)) &&
      (t.executionCosts===undefined || (typeof t.executionCosts==="number" && Number.isFinite(t.executionCosts) && t.executionCosts>=0)) &&
      (t.fundingPaid===undefined || (typeof t.fundingPaid==="number" && Number.isFinite(t.fundingPaid))) &&
      (t.returnPct===undefined || (typeof t.returnPct==="number" && Number.isFinite(t.returnPct)));
  }
  function stats(items, initialCapital = 100) {
    const rows=(Array.isArray(items)?items:[]).filter(validClosedTrade);
    const wins=rows.filter(t=>t.net>0),losses=rows.filter(t=>t.net<0);
    const sum=items=>{const total=items.reduce((value,t)=>value+t.net,0);return Number.isFinite(total)?total:null;};
    const net=sum(rows),winSum=sum(wins),lossNet=sum(losses),lossSum=lossNet===null?null:Math.abs(lossNet);
    const feesTotal=rows.reduce((value,t)=>value+(Number(t.fees)||0),0),fees=Number.isFinite(feesTotal)?feesTotal:null;
    // Drawdown is measured against account equity, not against accumulated profit.
    let curve=Number.isFinite(initialCapital)&&initialCapital>0?initialCapital:100,peak=curve,dd=0;
    for(const t of [...rows].reverse()){curve+=Number(t.net);if(!Number.isFinite(curve)){dd=null;break;}peak=Math.max(peak,curve);dd=Math.max(dd,(peak-curve)/peak);}
    return {count:rows.length,wins:wins.length,losses:losses.length,rate:rows.length?wins.length/rows.length:0,net,fees,avgWin:wins.length&&winSum!==null?winSum/wins.length:wins.length?null:0,avgLoss:losses.length&&lossSum!==null?lossSum/losses.length:losses.length?null:0,pf:lossSum===null||winSum===null?null:lossSum?winSum/lossSum:(winSum?Infinity:0),dd,best:rows.length?Math.max(...rows.map(t=>Number(t.net))):0,worst:rows.length?Math.min(...rows.map(t=>Number(t.net))):0};
  }
  function render(data) {
    const positions=data.positions.filter(position=>position&&typeof position==="object"&&!Array.isArray(position)&&(position.side==="LONG"||position.side==="SHORT")&&typeof position.symbol==="string"&&position.symbol.trim()&&Number.isFinite(Number(position.entry))&&Number(position.entry)>0&&Number.isFinite(Number(position.qty))&&Number(position.qty)>0), history=data.history, metrics=data.metrics||{};
    $("remoteBotUpdated").textContent=date(data.lastRunAt);
    $("remoteBotEquity").textContent=money(metrics.equity??(Number(data.spot)+Number(data.futures)));
    $("remoteBotPnl").textContent=money(metrics.pnl??0);
    $("remoteBotTrades").textContent=String(history.filter(validClosedTrade).length);
    $("remoteBotOpen").textContent=String(positions.length);
    $("spotBalance").textContent=money(data.spot);
    $("futuresBalance").textContent=money(data.futures);
    const lockedMargin=positions.reduce((sum,p)=>{const margin=Number(p.margin);return sum+(Number.isFinite(margin)&&margin>0?margin:0);},0);
    const floatingNet=positions.reduce((sum,p)=>{
      const rawMark=Number(p.markPrice),mark=Number.isFinite(rawMark)&&rawMark>0?rawMark:Number(p.entry),qty=Number(p.qty);
      const direction=p.side==="LONG"?1:-1;
      const exitCost=Number.isFinite(p.estimatedExitCostRate)&&p.estimatedExitCostRate>=0&&p.estimatedExitCostRate<=1?p.estimatedExitCostRate:0;
      const executableExit=mark*(p.side==="LONG"?1-exitCost:1+exitCost);
      const gross=(executableExit-Number(p.entry))*qty*direction;
      const estimatedExitFee=qty*executableExit*0.001;
      const fee=Number(p.fee),funding=Number(p.fundingPaid);
      return sum+gross-(Number.isFinite(fee)&&fee>=0?fee:0)-estimatedExitFee-(Number.isFinite(funding)?funding:0);
    },0);
    $("lockedMargin").textContent=money(lockedMargin);
    $("floatingPnl").textContent=money(floatingNet);
    $("floatingPnl").className=""+(floatingNet>=0?"green":"red");
    const lastRun=Date.parse(data.lastRunAt||"");
    const age=Date.now()-lastRun;
    const fresh=Number.isFinite(lastRun)&&age>=0&&age<=15*60*1000;
    const status=!Number.isFinite(lastRun)?"İlk çalışma bekleniyor":!fresh?"Güncelleme gecikti":data.status==="active"?"Tek bot aktif":data.status==="degraded"?"Veri bağlantısı kısmi":"Bot beklemede";
    $("remoteBotStatus").textContent=status;
    $("statusDot").className="statusdot "+(fresh&&data.status==="active"?"green":"");
    const reportedErrors=Array.isArray(data.errors)?data.errors.filter(error=>typeof error==="string"&&error.trim()).slice(0,5).map(error=>error.trim().slice(0,160)):[];
    const omittedErrorCount=Array.isArray(data.errors)?Math.max(0,data.errors.length-reportedErrors.length):0;
    const errorSummary=reportedErrors.join(" · ")+(omittedErrorCount?" · +"+omittedErrorCount+" ek hata":"");
    $("remoteBotErrors").textContent=errorSummary||"Tek hesap verisi güncel. Ayrı cihaz hesabı bulunmuyor.";
    $("remoteBotErrors").className="note "+(errorSummary?"red":"muted");
    $("remotePositionUpdated").textContent="Tek hesabın son sunucu güncellemesi: "+date(data.lastRunAt)+" · Yeni sinyal değerlendirme aralığı: 5 dakika.";
    const learningRows=Object.values(data.strategyLearning||{});
    const safeLearningCount=value=>Number.isSafeInteger(value)&&value>=0?value:0;
    const trainedRows=learningRows.filter(x=>x&&typeof x==="object"&&x.historicalLearning&&typeof x.historicalLearning==="object"&&!Array.isArray(x.historicalLearning)&&Number.isSafeInteger(x.historicalLearning.trainingTrades)&&x.historicalLearning.trainingTrades>=0);
    const historicalTrades=trainedRows.reduce((n,x)=>n+safeLearningCount(x.historicalLearning.trainingTrades),0);
    const historicalLosses=trainedRows.reduce((n,x)=>n+safeLearningCount(x.historicalLearning.trainingLosses),0);
    const blockedPatterns=trainedRows.reduce((n,x)=>n+safeLearningCount(x.historicalLearning.blockedPatternCount),0);
    const regimeRows=learningRows.filter(x=>x&&typeof x==="object"&&x.regimePerformance&&typeof x.regimePerformance==="object"&&!Array.isArray(x.regimePerformance));
    const regimeReady=regimeRows.filter(x=>x.regimePerformance.ready===true);
    const regimePassed=regimeReady.filter(x=>x.regimePerformance.passed===true).length;
    const regimeSummary=regimeRows.length
      ? " · Rejim doğrulaması: "+regimeReady.length+"/"+regimeRows.length+" hazır, "+regimePassed+" geçti"
      : " · Rejim bazlı performans verisi bekleniyor";
    const activeResearchRow=learningRows.find(x=>x&&x.kind===data.agentDecisions?.kind&&x.symbol===data.agentDecisions?.symbol);
    const allResearchCandidates=Array.isArray(activeResearchRow?.researchCandidates)?activeResearchRow.researchCandidates:[];
    const topResearchCandidates=allResearchCandidates.slice(0,3);
    const selectedResearchCandidate=allResearchCandidates.find(x=>x&&x.selected);
    if(selectedResearchCandidate&&!topResearchCandidates.some(x=>x.id===selectedResearchCandidate.id))topResearchCandidates.push(selectedResearchCandidate);
    const researchSummary=topResearchCandidates.length
      ? " · Araştırma adayları: "+topResearchCandidates.map((x,i)=>(i+1)+". "+x.id+
          (Number.isFinite(x.score)?" ["+x.score.toFixed(2)+"]":"")+(x.selected?" · seçili":"")).join(" / ")
      : " · Strateji aday sıralaması bekleniyor";
    const learningSummary=(trainedRows.length
      ? " · Geçmiş eğitim: "+trainedRows.length+" pazar, "+historicalTrades+" sanal işlem, "+historicalLosses+" zarar, "+blockedPatterns+" tekrarlayan zarar örüntüsü"
      : " · Geçmiş eğitim için yeterli mum verisi bekleniyor")+regimeSummary+researchSummary;
    const telemetryNumber=value=>Number.isFinite(value)&&value>=0?String(value):"—";
    const telemetryMoney=value=>Number.isFinite(value)&&value>=0?money(value):"—";
    const telemetryPercent=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(1)+"%":"—";
    const executionSummary=data.agentDecisions
      ? (data.agentDecisions.crossExchange?(" · Bağımsız borsa: "+(data.agentDecisions.crossExchange.valid===true?"uyumlu":"doğrulanamadı")+
          (Number.isFinite(data.agentDecisions.crossExchange.divergencePct)&&data.agentDecisions.crossExchange.divergencePct>=0?" ("+(data.agentDecisions.crossExchange.divergencePct*100).toFixed(3)+"%)":"")+
          (Number.isFinite(data.agentDecisions.crossExchange.referenceAgeMs)&&data.agentDecisions.crossExchange.referenceAgeMs>=0?" · referans yaş "+data.agentDecisions.crossExchange.referenceAgeMs+" ms":"")):"")+
        (data.agentDecisions.orderBook?(" · Emir defteri: "+telemetryNumber(data.agentDecisions.orderBook.snapshotAgeMs)+" ms · derinlik "+telemetryMoney(data.agentDecisions.orderBook.depthQuote)):"")+
        (data.agentDecisions.executionFill?(" · Emir dolumu: "+telemetryPercent(data.agentDecisions.executionFill.fillRatio)+" · gerçekleşen "+telemetryMoney(data.agentDecisions.executionFill.filledNotional)+
          (Number.isFinite(data.agentDecisions.executionFill.cancelledNotional)&&data.agentDecisions.executionFill.cancelledNotional>0?" · iptal "+telemetryMoney(data.agentDecisions.executionFill.cancelledNotional):"")+
          (Number.isFinite(data.agentDecisions.executionFill.requestLatencyMs)&&data.agentDecisions.executionFill.requestLatencyMs>=0?" · veri RTT "+data.agentDecisions.executionFill.requestLatencyMs+" ms":"")):"")
      : "";
    $("agentSummary").textContent=(data.agentDecisions?("Son karar: "+(data.agentDecisions.allowed?"Onaylandı":"Yeni işlem açılmadı")+" · "+(data.agentDecisions.approved||0)+"/"+(data.agentDecisions.total||12)+" ajan · "+(data.agentDecisions.reason||"")):"Henüz ajan kararı kaydedilmedi.")+executionSummary+learningSummary;
    const agentRows=Array.isArray(data.agentDecisions?.agents)?data.agentDecisions.agents:[];
    $("agentDetails").innerHTML=agentRows.length?agentRows.map(agent=>
      '<div class="metric"><small>'+esc(agent.name)+'</small><strong class="'+(agent.ok?"green":"red")+'">'+(agent.ok?"GEÇTİ":"VETO")+'</strong><div class="note">'+esc(agent.reason)+'</div></div>'
    ).join(""):'<div class="empty-state">Ajan denetim sonuçları bekleniyor…</div>';
    $("remotePositions").innerHTML=positions.length?positions.map(p=>{
      const dir=p.side==="LONG"?1:-1, current=Number(p.markPrice)||Number(p.entry), qty=Number(p.qty)||0;
      const exitCost=Number.isFinite(p.estimatedExitCostRate)&&p.estimatedExitCostRate>=0?p.estimatedExitCostRate:0;
      const executableExit=current*(p.side==="LONG"?1-exitCost:1+exitCost);
      const grossFloating=(executableExit-Number(p.entry))*qty*dir;
      const floating=grossFloating-(Number(p.fee)||0)-qty*executableExit*0.001-(Number(p.fundingPaid)||0);
      const pct=Number(p.notional)>0?floating/Number(p.notional)*100:0;
      const fields=[["Giriş",price(p.entry)],["Son fiyat",price(current)],["Miktar",qty.toPrecision(7)],["Nominal",money(p.notional)],["Teminat",money(p.margin)],["Ücret",money(p.fee)],["Stop-loss",price(p.stop)],["Take-profit",price(p.take)],["Fonlama",money(p.fundingPaid||0)],["Tahmini çıkış maliyeti",((Number(p.estimatedExitCostRate)||0)*100).toFixed(3)+"%"],["Tahmini tasfiye",p.liquidationPrice?price(p.liquidationPrice):"—"]];
      return '<div class="trade-card"><div class="trade-head"><div><b>'+esc(p.symbol)+' · '+esc(p.side)+' · '+esc(String(p.kind||"").toUpperCase())+'</b><div class="note">'+esc(p.leverage||1)+'x · Açılış '+date(p.opened)+(p.pendingExit?' · Çıkış bekliyor: '+esc(p.pendingExit.reason||"Emir defteri likiditesi"):'')+'</div></div><b class="'+(floating>=0?"green":"red")+'">'+money(floating)+'<small>'+pct.toFixed(2)+'%</small></b></div><div class="detail-grid">'+fields.map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("")+'</div><p class="note">Strateji: '+esc(p.strategyId||"Belirtilmemiş")+'</p></div>';
    }).join(""):'<div class="empty-state">Şu anda açık sanal pozisyon yok.</div>';
    const validHistory=history.filter(validClosedTrade);
    $("remoteHistory").innerHTML=validHistory.length?validHistory.map(t=>'<div class="trade-card"><div class="trade-head"><div><b>'+esc(t.symbol)+' · '+esc(t.side)+' · '+esc(String(t.kind||"").toUpperCase())+'</b><div class="note">'+date(t.opened)+' → '+date(t.closed)+' · '+esc(t.reason||"Kapanış nedeni yok")+'</div></div><b class="'+(Number(t.net)>=0?"green":"red")+'">'+money(t.net)+'<small>'+((Number(t.returnPct)||0)*100).toFixed(2)+'%</small></b></div><div class="detail-grid">'+[["Referans giriş",price(t.entry)],["Gerçekleşen giriş",price(t.entryFill??t.entry)],["Referans çıkış",price(t.exitReference??t.exit)],["Gerçekleşen çıkış",price(t.exit)],["Miktar",Number(t.qty||0).toPrecision(7)],["Nominal",money(t.notional)],["Brüt piyasa K/Z",money(t.gross)],["Komisyon",money(t.fees)],["Spread / kayma / etki",money(t.executionCosts||0)],["Fonlama",money(t.fundingPaid||0)],["Strateji",esc(t.strategyId||"Belirtilmemiş")]].map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("")+'</div><p class="note">'+esc(t.diagnosis||"İşlem sonrası analiz bulunmuyor.")+'</p></div>').join(""):'<div class="empty-state">Henüz kapanmış işlem yok.</div>';
    const s=stats(history,Number(data.initial)||100),pf=Number.isFinite(s.pf)?s.pf.toFixed(2):s.pf===Infinity?"∞":"—";
    const metricMoney=value=>Number.isFinite(value)?money(value):"—";
    const rows=[["Gerçekleşen net K/Z",metricMoney(s.net)],["Kapanan işlem",s.count],["Kazanan / kaybeden",s.wins+" / "+s.losses],["Kazanma oranı",(s.rate*100).toFixed(1)+"%"],["Toplam net K/Z",metricMoney(s.net)],["Toplam ücret",metricMoney(s.fees)],["Kâr faktörü",pf],["Ortalama kazanç",metricMoney(s.avgWin)],["Ortalama kayıp",metricMoney(-s.avgLoss)],["En iyi / en kötü",metricMoney(s.best)+" / "+metricMoney(s.worst)],["İşlem bazlı azami düşüş",Number.isFinite(s.dd)?(s.dd*100).toFixed(2)+"%":"—"]];
    const strategyRows=window.CryptoBeastStrategy.summarizeStrategyOutcomes(history.filter(validClosedTrade));
    const proof=data.profitabilityEvidence||{status:"insufficient_data",reason:"İleri dönem kanıtı henüz oluşturulmadı",markets:{}};
    const evidenceCount=value=>Number.isSafeInteger(value)&&value>=0?String(value):"—";
    const evidenceNet=value=>Number.isFinite(value)?money(value):"—";
    const evidenceDrawdown=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(2)+"%":"—";
    const marketProof=["spot","futures"].map(kind=>{const m=proof.markets&&proof.markets[kind]||{};return kind.toUpperCase()+": "+evidenceCount(m.trades)+" işlem · net "+evidenceNet(m.net)+" · PF "+(Number.isFinite(m.profitFactor)&&m.profitFactor>=0?m.profitFactor.toFixed(2):m.profitFactor===Infinity?"∞":"—")+" · DD "+evidenceDrawdown(m.drawdown);}).join("<br>");
    const proofHtml='<div class="detail" style="grid-column:1/-1"><small>İleri dönem kârlılık kanıtı · '+esc(proof.status||"bilinmiyor")+' · denetim zinciri '+(proof.audit&&proof.audit.valid?"geçerli":"doğrulanmadı")+'</small><b>'+esc(proof.reason||"")+'<br>'+marketProof+'<br>Denetlenen kayıt: '+evidenceCount(proof.audit&&proof.audit.records)+'</b></div>';
    const strategyMoney=value=>Number.isFinite(value)?money(value):"—";
    const strategyPercent=value=>Number.isFinite(value)&&value>=0?(value*100).toFixed(2)+"%":"—";
    const strategyRate=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(1)+"%":"—";
    const strategyBps=value=>Number.isFinite(value)&&value>=0?value.toFixed(1)+" bp":"—";
    const strategyHtml=strategyRows.length?'<div class="detail" style="grid-column:1/-1"><small>Strateji karşılaştırması · piyasa türü bazında</small><b>'+strategyRows.map(x=>{
      const status=x.sampleReady?(x.passed?"Örneklem yeterli · eşikler geçti":"Örneklem yeterli · performans eşiği geçmedi"):"Örneklem yetersiz · en az 10 işlem gerekli";
      const pfValue=Number.isFinite(x.profitFactor)&&x.profitFactor>=0?x.profitFactor.toFixed(2):x.profitFactor===Infinity?"∞":"—";
      const regimes=(Array.isArray(x.regimes)?x.regimes:[]).map(r=>esc(r.regime)+":"+evidenceCount(r.trades)+" işlem").join(", ");
      return esc(x.strategyId)+" / "+esc(x.kind.toUpperCase())+" — "+evidenceCount(x.trades)+" işlem · net "+strategyMoney(x.net)+" · kazanma "+strategyRate(x.winRate)+" · PF "+pfValue+" · işlem DD "+strategyPercent(x.maxDrawdown)+" · maliyet "+strategyBps(x.costDragBps)+" · "+status+" · rejimler: "+(regimes||"veri yok");
    }).join("<br>")+'</b></div>':'';
    $("remotePerformance").innerHTML=rows.map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("")+proofHtml+strategyHtml;
  }
  function renderAccounting(data){
    const target=$("accountingReconciliation");
    const r=data.accountingReconciliation;
    if(!r){
      target.innerHTML='<div class="empty-state">Muhasebe uzlaştırma raporu henüz sunulmadı. Yeni rapor gelene kadar hesap doğrulanmış sayılmaz.</div>';
      return;
    }
    const valid=r.valid===true, audit=r.audit||{}, history=r.history||{}, positions=r.positions||{}, wallets=r.wallets||{};
    const issues=Array.isArray(r.issues)?r.issues:[];
    const legacy=Math.max(0,Number(history.legacyUnverifiedRecords)||0);
    const closed=Math.max(0,Number(history.closed)||0);
    const auditRecords=Math.max(0,Number(audit.records)||0);
    const auditHead=typeof audit.head==="string"?audit.head:"bilinmiyor";
    const allHistory=Array.isArray(data.history)?data.history:[];
    const allAudit=Array.isArray(data.auditTrail)?data.auditTrail:[];
    const marketAccounting=["spot","futures"].map(kind=>{
      const trades=allHistory.filter(trade=>validClosedTrade(trade)&&trade.kind===kind);
      const legacyTrades=trades.filter(trade=>!trade.positionId&&trade.positionClosed===undefined&&trade.executionCosts===undefined);
      const auditEntries=allAudit.filter(record=>record&&record.trade&&record.trade.kind===kind);
      const terminalAuditEntries=auditEntries.filter(record=>record.trade.positionClosed===true);
      const partialAuditEntries=auditEntries.length-terminalAuditEntries.length;
      const sum=key=>{const total=trades.reduce((value,trade)=>value+(Number.isFinite(Number(trade[key]))?Number(trade[key]):0),0);return Number.isFinite(total)?total:null;};
      const amount=value=>value===null?"—":money(value);
      const net=sum("net"),gross=sum("gross"),fees=sum("fees"),execution=sum("executionCosts"),funding=sum("fundingPaid");
      return '<div class="detail"><small>'+kind.toUpperCase()+' · MUHASEBE / AUDIT</small><b>'+trades.length+' kapanmış · '+legacyTrades.length+' eski denetlenemeyen</b><div class="note">Net '+amount(net)+' · brüt '+amount(gross)+' · ücret '+amount(fees)+' · işlem maliyeti '+amount(execution)+' · fonlama '+amount(funding)+'</div><div class="note">'+terminalAuditEntries.length+' terminal hash-zincirli kayıt · '+partialAuditEntries+' kısmi audit kaydı · '+(trades.length-legacyTrades.length)+' yeni biçimli geçmiş kaydı</div></div>';
    }).join("");
    const cells=[
      ["Muhasebe durumu",valid?"UZLAŞTI":"UYUŞMAZLIK",valid?"green":"red"],
      ["Spot / Futures cüzdan",money(wallets.spot)+" / "+money(wallets.futures)," "],
      ["Özsermaye",money(r.equity)," "],
      ["Açık pozisyon",Number(positions.open)||0," "],
      ["Kapanmış geçmiş",closed+" kayıt"," "],
      ["Eski / denetlenemeyen",legacy+" kayıt"," "+(legacy?"red":"green")],
      ["Audit zinciri",audit.valid===true?"GEÇERLİ":"GEÇERSİZ",audit.valid===true?"green":"red"],
      ["Yeni audit kaydı",auditRecords+" kayıt"," "]
    ];
    target.innerHTML='<div class="metric"><small>MUHASEBE UZLAŞTIRMASI</small><strong class="'+(valid?"green":"red")+'">'+(valid?"TUTARLI":"UYUŞMAZLIK / GİRİŞLER DURDURULMALI")+'</strong><div class="note">Rapor yalnızca sunucu paper hesabını kapsar; uzlaştırma hatası varsa yeni pozisyon açılmamalıdır.</div></div>'+
      '<div class="detail-grid">'+cells.map(x=>'<div class="detail"><small>'+esc(x[0])+'</small><b class="'+esc(x[2].trim())+'">'+esc(x[1])+'</b></div>').join("")+'</div>'+
      '<div class="detail-grid" style="margin-top:8px">'+marketAccounting+'</div>'+
      '<div class="detail" style="margin-top:8px"><small>Audit zinciri başlığı</small><b style="font-size:11px">'+esc(auditHead)+'</b><div class="note">Zincir '+(audit.valid===true?"doğrulandı":"doğrulanamadı")+" · "+auditRecords+" denetlenebilir kayıt.</div></div>"+
      '<div class="detail" style="margin-top:8px"><small>Son audit kayıtları</small>'+((Array.isArray(data.auditTrail)&&data.auditTrail.length)?data.auditTrail.slice(-5).reverse().map(record=>{const trade=record&&record.trade||{};return '<div class="note" style="padding:6px 0;border-top:1px solid var(--line)">#'+esc(record.sequence)+' · '+esc(String(trade.kind||"").toUpperCase())+' '+esc(trade.symbol||"")+' · '+date(trade.closed)+' · net '+money(trade.net)+'<br><span style="font-size:10px">SHA-256: '+esc(String(record.hash||"").slice(0,16))+'…</span></div>';}).join(""):'<div class="note">Henüz yeni audit kapanış kaydı yok. Eski kayıtlar hash zincirine sonradan eklenmez.</div>')+'</div>'+
      '<div class="detail" style="margin-top:8px"><small>Eski kayıt ayrımı</small><b>'+legacy+' / '+closed+' kayıt eski biçimde ve audit kanıtı olmadan tutuluyor.</b><div class="note">Bu kayıtlar geçmiş muhasebe görünümünde korunur; ileri dönem Spot/Futures kârlılık kanıtına ve audit performans örneklemine dahil edilmez.</div></div>'+
      (issues.length?'<div class="detail" style="margin-top:8px"><small>Uzlaştırma sorunları</small><b class="red">'+issues.map(esc).join("<br>")+'</b></div>':'<div class="note" style="margin-top:8px">Uzlaştırma sorunu bulunmadı.</div>');
  }
  function renderForwardEvidence(evidence){
    const target=$("profitabilityEvidence");
    if(!evidence){
      target.innerHTML='<div class="empty-state">Yeni hash-zincirli ileri dönem kanıtı henüz başlamadı. Güncel bot durumu eski kayıt biçiminde.</div>';
      return;
    }
    const status=evidence.passed?"BAŞARILI":evidence.status==="audit_invalid"?"DENETİM HATASI":evidence.status==="failed"?"BAŞARISIZ":"VERİ TOPLANIYOR";
    const statusClass=evidence.passed?"green":(evidence.status==="failed"||evidence.status==="audit_invalid")?"red":"muted";
    const pf=value=>Number.isFinite(value)&&value>=0?value.toFixed(2):value===Infinity?"∞":"—";
    const count=value=>Number.isSafeInteger(value)&&value>=0?String(value):"—";
    const net=value=>Number.isFinite(value)?money(value):"—";
    const drawdown=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(2)+"%":"—";
    const minimumTrades=Number.isSafeInteger(evidence.minimumTrades)&&evidence.minimumTrades>0?evidence.minimumTrades:100;
    const market=(label,item)=>{
      const m=item||{};
      return '<div class="metric"><small>'+label+'</small><strong>'+count(m.trades)+' / '+minimumTrades+' işlem</strong>'+
        '<div class="note">Aday kayıt: '+count(m.candidateTrades)+' · Geçersiz: '+count(m.invalidRecords)+
        ' · Net: '+net(m.net)+' · PF: '+pf(m.profitFactor)+' · DD: '+drawdown(m.drawdown)+
        ' · '+(m.passed?"eşikler geçti":m.sampleReady?"performans eşiği başarısız":"örneklem bekleniyor")+'</div></div>';
    };
    const audit=evidence.audit;
    const auditText=audit?(audit.valid?"Hash zinciri doğrulandı · "+audit.records+" kayıt":"Hash zinciri geçersiz · "+esc(audit.reason||"kayıt doğrulaması başarısız")):"Hash zinciri bilgisi yok";
    target.innerHTML='<div class="metric"><small>İLERİ DÖNEM DURUMU</small><strong class="'+statusClass+'">'+status+'</strong>'+
      '<div class="note">'+esc(evidence.reason||"")+'</div></div>'+
      '<div class="metric"><small>GÖZLEM SÜRESİ</small><strong>'+(Number.isFinite(evidence.elapsedDays)&&evidence.elapsedDays>=0?evidence.elapsedDays.toFixed(1):"—")+' / '+(Number.isFinite(evidence.minimumDays)&&evidence.minimumDays>0?evidence.minimumDays:90)+' gün</strong></div>'+
      market("SPOT",evidence.markets&&evidence.markets.spot)+market("FUTURES",evidence.markets&&evidence.markets.futures)+
      '<div class="detail"><small>Denetim bütünlüğü</small><b>'+auditText+'</b></div>';
  }
  function renderEntryGateDiagnostics(data){
    const target=$("entryGateDiagnostics");
    const d=data.entryGateDiagnostics;
    if(!d){target.innerHTML='<div class="empty-state">Giriş kalite kapısı raporu henüz sunulmadı. Yeni sanal işlem açılması için strateji ve risk doğrulaması zorunludur.</div>';return;}
    const by=d.byMarket||{};
    const market=(kind,label)=>{
      const m=by[kind]||{};
      return '<div class="metric"><small>'+label+' · STRATEJİ KALİTE KAPISI</small><strong>'+
        Number(m.qualityPassed||0)+' / '+Number(m.evaluated||0)+' onay</strong><div class="note">'+
        Number(m.qualityBlocked||0)+' aday kalite eşiğini geçemedi</div></div>';
    };
    const reasons=Array.isArray(d.topBlockReasons)?d.topBlockReasons:[];
    const markets=Array.isArray(d.markets)?d.markets:[];
    const reasonHtml=reasons.length?reasons.map(item=>'<div class="detail"><small>'+
      esc(String(item.kind||"").toUpperCase())+' · '+Number(item.count||0)+' pazar</small><b>'+
      esc(item.reason||"Karar nedeni kaydedilmedi")+'</b></div>').join("") :
      '<div class="note">Kayıtlı kalite engeli yok.</div>';
    const marketHtml=markets.slice(0,8).map(item=>'<div class="detail"><small>'+
      esc(String(item.kind||"").toUpperCase())+' · '+esc(item.symbol||"")+' · '+
      esc(item.strategyId||"Strateji seçilmedi")+'</small><b class="'+(item.qualityPass?"green":"red")+'">'+
      (item.qualityPass?"STRATEJİ KALİTE ONAYI":"KALİTE ONAYI YOK")+'</b><div class="note">'+
      esc(item.reason||"Karar nedeni kaydedilmedi")+'</div></div>').join("");
    target.innerHTML='<div class="detail-grid">'+
      '<div class="metric"><small>DEĞERLENDİRİLEN PAZAR</small><strong>'+Number(d.evaluatedMarkets||0)+'</strong></div>'+
      '<div class="metric"><small>KALİTE ONAYI</small><strong class="'+(Number(d.qualityPassedMarkets)>0?"green":"muted")+'">'+Number(d.qualityPassedMarkets||0)+'</strong></div>'+
      '<div class="metric"><small>KALİTE NEDENİYLE BLOKE</small><strong>'+Number(d.qualityBlockedMarkets||0)+'</strong></div>'+
      market("spot","SPOT")+market("futures","FUTURES")+'</div>'+
      '<div class="detail" style="margin-top:8px"><small>En sık kalite engelleri</small><div class="detail-grid">'+reasonHtml+'</div></div>'+
      '<div class="detail" style="margin-top:8px"><small>Son pazar değerlendirmeleri</small><div class="detail-grid">'+
      (marketHtml||'<div class="note">Henüz strateji değerlendirmesi yok.</div>')+'</div></div>'+
      '<div class="note" style="margin-top:8px">Son karar verisi: '+date(d.latestDecisionAt)+
      ' · Bu panel yalnızca paper-trading giriş kalite kapılarını raporlar; eşikler düşürülmez ve canlı emir gönderilmez.</div>';
  }
  let refreshInFlight=false;
  async function refresh() {
    if(refreshInFlight)return;
    refreshInFlight=true;
    try {
      let data=null,lastError=null;
      const endpointErrors=[];
    for(const endpoint of endpoints) {
      let controller=null,timeout=null,timedOut=false;
      try {
        controller=typeof AbortController==="function"?new AbortController():null;
        const requestOptions={cache:"no-store"};
        if(controller)requestOptions.signal=controller.signal;
        const request=(async()=>{
          const response=await fetch(endpoint+"?t="+Date.now(),requestOptions);
          if(!response.ok)throw new Error("HTTP "+response.status);
          const candidate=await response.json();
          if(!candidate||!Array.isArray(candidate.positions)||!Array.isArray(candidate.history)||!Number.isFinite(candidate.spot)||!Number.isFinite(candidate.futures))throw new Error("Hesap verisi geçersiz");
          return candidate;
        })();
        const deadline=new Promise((_,reject)=>{timeout=setTimeout(()=>{timedOut=true;if(controller)controller.abort();reject(new Error("İstek zaman aşımına uğradı (10 saniye)"));},10000);});
        data=await Promise.race([request,deadline]);break;
      } catch(error) {
        lastError=timedOut?new Error("İstek zaman aşımına uğradı (10 saniye)"):error;
        endpointErrors.push(lastError);
      }
      finally { if(timeout!==null)clearTimeout(timeout); }
    }
    if(!data) {
      $("remoteBotStatus").textContent="Hesap sunucusuna erişilemiyor";
      const diagnostics=endpointErrors.map((error,index)=>{
        const message=typeof error?.message==="string"&&error.message.trim()?error.message.trim().slice(0,160):"bağlantı hatası";
        return "Kaynak "+(index+1)+": "+message;
      }).join(" · ");
      $("remoteBotErrors").textContent="Hesap verisi alınamadı: "+(diagnostics||lastError?.message||"bağlantı hatası")+". Eski veya yerel bakiye gösterilmiyor; bağlantı yeniden denenecek.";
      $("remoteBotErrors").className="note red";
      return;
    }
    render(data);
    renderForwardEvidence(data.profitabilityEvidence||null);
    renderAccounting(data);
      renderEntryGateDiagnostics(data);
    } finally {
      refreshInFlight=false;
    }
  }
  refresh();setInterval(refresh,30000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
})();