/* Crypto Beast multi-agent coordinator. Deterministic, free, paper-only agents. */
(function(root){
 "use strict";
 function average(a,n){if(a.length<n)return null;let k=2/(n+1),v=a.slice(0,n).reduce((x,y)=>x+y,0)/n;for(let i=n;i<a.length;i++)v=a[i]*k+v*(1-k);return v}
 function regimeAgent(closes,side){
  if(!Array.isArray(closes)||closes.length<55)return {name:"Piyasa rejimi",ok:false,reason:"Rejim için yeterli veri yok"};
  const fast=average(closes.slice(-80),20),slow=average(closes.slice(-100),50);
  const spread=(fast-slow)/slow;
  if(Math.abs(spread)<0.00025)return {name:"Piyasa rejimi",ok:false,reason:"Piyasa yönsüz; trend net değil"};
  const aligned=side==="LONG"?spread>0:spread<0;
  return {name:"Piyasa rejimi",ok:aligned,reason:aligned?"Trend işlem yönüyle uyumlu":"Trend sinyalin ters yönünde"};
 }
 function signalAgent(decision,closes){
  if(!decision||!decision.side)return {name:"Sinyal analisti",ok:false,reason:"Geçerli giriş sinyali yok"};
  if(!Array.isArray(closes)||closes.length<80)return {name:"Sinyal analisti",ok:false,reason:"Sinyal geçmişi yetersiz"};
  const fast=average(closes.slice(-80),9),slow=average(closes.slice(-100),21);
  const spread=Math.abs(fast-slow)/slow;
  const ok=Number.isFinite(spread)&&spread>=0.00015&&decision.qualityPass===true;
  return {name:"Sinyal analisti",ok,reason:ok?"Sinyal ve doğrulama kalitesi yeterli":"Sinyal gücü veya doğrulama puanı yetersiz"};
 }
 function riskAgent(profile,context){
  if(!context.feedFresh)return {name:"Risk koruyucusu",ok:false,reason:"Canlı fiyat akışı güncel değil"};
  if(context.dailyStopped)return {name:"Risk koruyucusu",ok:false,reason:"Günlük risk sınırı devrede"};
  if(!profile||profile.tooVolatile)return {name:"Risk koruyucusu",ok:false,reason:"Volatilite riski yüksek"};
  if(Number.isFinite(context.openRiskPct)&&Number.isFinite(context.maxOpenRiskPct)&&context.openRiskPct>=context.maxOpenRiskPct)return {name:"Risk koruyucusu",ok:false,reason:"Toplam açık risk bütçesi dolu"};
  return {name:"Risk koruyucusu",ok:true,reason:"Akış, volatilite ve pozisyon riski uygun"};
 }
 function criticAgent(decision,history,kind){
  if(!decision||!decision.id)return {name:"Hata öğrenme ajanı",ok:false,reason:"Değerlendirilecek strateji yok"};
  const outcomes=(Array.isArray(history)?history:[]).filter(t=>t&&t.kind===kind&&t.strategyId===decision.id&&Number.isFinite(t.returnPct)).slice(0,20);
  if(outcomes.length<5)return {name:"Hata öğrenme ajanı",ok:true,reason:"Öğrenme için en az 5 kapanmış işlem bekleniyor",samples:outcomes.length};
  const avg=outcomes.reduce((sum,t)=>sum+t.returnPct,0)/outcomes.length;
  const ok=avg>0.0005;
  return {name:"Hata öğrenme ajanı",ok,reason:ok?"Stratejinin sanal işlem geçmişi pozitif":"Stratejinin sanal işlem geçmişi negatif",samples:outcomes.length,averageReturn:avg};
 }
 function review(input){
  const {decision,closes,kind,history,profile,context={}}=input||{};
  const agents=[
   regimeAgent(closes,decision&&decision.side),
   signalAgent(decision,closes),
   riskAgent(profile,context),
   criticAgent(decision,history,kind)
  ];
  const allowed=agents.every(a=>a.ok);
  return {allowed,agents,approved:agents.filter(a=>a.ok).length,total:agents.length,
   reason:allowed?"Ajanlar uzlaştı; sanal girişe izin verildi":agents.filter(a=>!a.ok).map(a=>a.name+": "+a.reason).join(" · ")};
 }
 function reviewOutcome(trade){
  if(!trade)return "İşlem kaydı eksik; neden analizi yapılamadı.";
  if(/LIQUIDATION|likidasyon/i.test(trade.reason||""))return "Likidasyon: pozisyon büyüklüğü ve kaldıraç fiyat hareketine göre fazla riskliydi.";
  if(/STOP/i.test(trade.reason||""))return "Stop-loss: giriş sinyalinden sonra fiyat ters yönde ilerledi; rejim ve sinyal gücü tekrar incelenecek.";
  if(/TAKE|take-profit/i.test(trade.reason||""))return "Take-profit: hedefe ulaşıldı; başarılı örnek olarak strateji geçmişine eklendi.";
  if(Number(trade.net)<0)return "Zarar: komisyon, kayma ve piyasa yönü birlikte değerlendirilmeli.";
  return "Kârlı kapanış: kullanılan strateji ve piyasa koşulları öğrenme geçmişine eklendi.";
 }
 root.CryptoBeastAgents={review,reviewOutcome};
 if(typeof module!=="undefined"&&module.exports)module.exports=root.CryptoBeastAgents;
})(typeof globalThis!=="undefined"?globalThis:this);
