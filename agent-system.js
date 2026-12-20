/* Crypto Beast multi-agent coordinator. Deterministic, free, paper-only agents. */
(function(root){
 "use strict";
 function average(a,n,start=0,end=a.length){if(!Array.isArray(a)||!Number.isInteger(n)||n<1||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>a.length||end-start<n)return null;let sum=0;for(let i=start;i<start+n;i++)sum+=a[i];let k=2/(n+1),v=sum/n;for(let i=start+n;i<end;i++)v=a[i]*k+v*(1-k);return v}
 function regimeAgent(closes,side){
  if(!Array.isArray(closes)||closes.length<55||(side!=="LONG"&&side!=="SHORT"))
   return {name:"Piyasa rejimi",ok:false,reason:"Rejim için yeterli fiyat verisi veya geçerli yön yok"};
  for(let i=0;i<closes.length;i++)if(!Number.isFinite(closes[i])||closes[i]<=0)
   return {name:"Piyasa rejimi",ok:false,reason:"Rejim fiyat geçmişinde geçersiz veya pozitif olmayan fiyat bulundu"};
  const fast=average(closes,20,Math.max(0,closes.length-80)),slow=average(closes,50,Math.max(0,closes.length-100));
  if(!Number.isFinite(fast)||!Number.isFinite(slow)||slow<=0)
   return {name:"Piyasa rejimi",ok:false,reason:"Rejim trend ortalamaları geçersiz"};
  const spread=(fast-slow)/slow;
  if(!Number.isFinite(spread))return {name:"Piyasa rejimi",ok:false,reason:"Rejim trend farkı sayısal olarak hesaplanamadı"};
  if(Math.abs(spread)<0.00025)return {name:"Piyasa rejimi",ok:false,reason:"Piyasa yönsüz; trend net değil"};
  const aligned=side==="LONG"?spread>0:spread<0;
  return {name:"Piyasa rejimi",ok:aligned,reason:aligned?"Trend işlem yönüyle uyumlu":"Trend sinyalin ters yönünde"};
 }
 function signalAgent(decision,closes){
  if(!decision||!decision.side)return {name:"Sinyal analisti",ok:false,reason:"Geçerli giriş sinyali yok"};
  if(!Array.isArray(closes)||closes.length<80)return {name:"Sinyal analisti",ok:false,reason:"Sinyal geçmişi yetersiz"};
  const fast=average(closes,9,Math.max(0,closes.length-80)),slow=average(closes,21,Math.max(0,closes.length-100));
  const spread=Math.abs(fast-slow)/slow;
  const ok=Number.isFinite(spread)&&spread>=0.00015&&decision.qualityPass===true;
  return {name:"Sinyal analisti",ok,reason:ok?"Sinyal ve doğrulama kalitesi yeterli":"Sinyal gücü veya doğrulama puanı yetersiz"};
 }
 function scanCandidate(closes,side,marketQuality){
  const a=Array.isArray(closes)?closes:[];
  if(a.length<60||(side!=="LONG"&&side!=="SHORT"))
   return {name:"Coin tarayıcı",ok:false,score:0,reason:"Tarama için yeterli mum veya yönlü sinyal yok"};
  for(let i=0;i<a.length;i++)if(!Number.isFinite(a[i])||a[i]<=0)
   return {name:"Coin tarayıcı",ok:false,score:0,reason:"Tarama fiyat geçmişinde geçersiz veya pozitif olmayan fiyat bulundu"};
  const fast=average(a,20,Math.max(0,a.length-80)),slow=average(a,50,Math.max(0,a.length-100));
  if(!Number.isFinite(fast)||!Number.isFinite(slow)||slow<=0)
   return {name:"Coin tarayıcı",ok:false,score:0,reason:"Trend verisi geçersiz"};
  const spread=(fast-slow)/slow;
  const aligned=side==="LONG"?spread>0.00025:spread< -0.00025;
  let alignedMoves=0,totalMoves=0;
  for(let i=Math.max(1,a.length-12);i<a.length;i++){
   const move=a[i]-a[i-1];
   if(move!==0){totalMoves++;if((side==="LONG"&&move>0)||(side==="SHORT"&&move<0))alignedMoves++;}
  }
  const consistency=totalMoves?alignedMoves/totalMoves:0;
  let count=0,mean=0,m2=0;
  for(let i=Math.max(1,a.length-20);i<a.length;i++){
   const value=Math.log(a[i]/a[i-1]);
   if(!Number.isFinite(value))return {name:"Coin tarayıcı",ok:false,score:0,reason:"Volatilite getirisi sayısal olarak hesaplanamadı"};
   count++;
   const delta=value-mean;
   mean+=delta/count;
   m2+=delta*(value-mean);
  }
  const volatility=Math.sqrt(m2/(count||1));
  const trendScore=aligned?35:0;
  const momentumScore=35*consistency;
  const stabilityScore=Number.isFinite(volatility)?30*Math.max(0,1-volatility/0.008):0;
  const score=Math.round(Math.max(0,Math.min(100,trendScore+momentumScore+stabilityScore)));
  const liquidity=marketQuality&&Number.isFinite(marketQuality.turnover24h)?marketQuality.turnover24h:0;
  const spreadPct=marketQuality&&Number.isFinite(marketQuality.spreadPct)?marketQuality.spreadPct:null;
  const snapshotAgeMs=marketQuality&&Number.isFinite(marketQuality.snapshotAt)?Date.now()-marketQuality.snapshotAt:Infinity;
  const snapshotFresh=snapshotAgeMs>=0&&snapshotAgeMs<=90000;
  const liquidityOk=!!(marketQuality&&marketQuality.eligible===true&&snapshotFresh&&liquidity>=2000000&&Number.isFinite(spreadPct)&&spreadPct>=0&&spreadPct<=0.002);
  const ok=aligned&&score>=55&&liquidityOk;
  const reason=!marketQuality?"Likidite verisi yok; yeni giriş engellendi":!snapshotFresh?"Likidite verisi 90 saniyeden eski veya zaman damgası geçersiz":!liquidityOk?"24 saatlik hacim veya alış-satış makası uygun değil":ok?"Trend, momentum ve likidite tarama eşiklerini geçti":"Coin tarama puanı düşük; trend/momentum uyumu veya volatilite uygun değil";
  return {name:"Coin tarayıcı",ok,score,trendStrength:spread,momentumConsistency:consistency,
   volatility,turnover24h:liquidity,spreadPct,reason};
 }
 function counterThesisAgent(closes,side){
  const name="Karşı-tez araştırmacısı";
  if(!Array.isArray(closes)||closes.length<20||!["LONG","SHORT"].includes(side))
   return {name,ok:false,reason:"Karşı-tez için yeterli ve geçerli fiyat verisi yok"};
  let adverse=0,observed=0,adverseMagnitude=0,totalMagnitude=0;
  for(let i=Math.max(1,closes.length-12);i<closes.length;i++){
   const before=closes[i-1],after=closes[i];
   if(!Number.isFinite(before)||!Number.isFinite(after)||before<=0||after<=0)
    return {name,ok:false,reason:"Karşı-tez verisinde geçersiz fiyat bulundu"};
   const move=Math.log(after/before);
   // Reject finite-price ratios that overflow before they can poison veto metrics.
   if(!Number.isFinite(move))return {name,ok:false,reason:"Karşı-tez fiyat değişimi sayısal olarak hesaplanamadı"};
   if(Math.abs(move)<0.00001)continue;
   observed++;totalMagnitude+=Math.abs(move);
   const against=side==="LONG"?move<0:move>0;
   if(against){adverse++;adverseMagnitude+=Math.abs(move);}
  }
  if(observed<8)return {name,ok:false,reason:"Son 12 mumda karşı-tez için en az 8 anlamlı fiyat hareketi yok",observed};
  const adverseRatio=adverse/observed;
  const adverseMagnitudeRatio=totalMagnitude?adverseMagnitude/totalMagnitude:0;
  const blocked=adverseRatio>=0.75&&adverseMagnitudeRatio>=0.65;
  return {name,ok:!blocked,adverseMoves:adverse,observedMoves:observed,
   adverseRatio,adverseMagnitudeRatio,
   reason:blocked?"Son fiyat hareketlerinin sıklığı ve büyüklüğü işlem yönüne güçlü biçimde karşı; sinyal veto edildi":
    "Son fiyat hareketleri sinyale karşı yeterince güçlü bir kanıt oluşturmuyor"};
 }
 function crossExchangeAgent(marketQuality){
  const name="Bağımsız borsa doğrulayıcı";
  if(!marketQuality||marketQuality.crossExchangeValid!==true)
   return {name,ok:false,reason:"Bağımsız borsa fiyatı güncel değil veya OKX ile tutarsız; yeni giriş reddedildi"};
  const divergence=marketQuality.crossExchangeDivergencePct;
  if(!Number.isFinite(divergence)||divergence<0||divergence>0.005)
   return {name,ok:false,reason:"Bağımsız borsa fiyat farkı %0,5 sınırını aşıyor"};
  return {name,ok:true,divergencePct:divergence,reason:"Bağımsız borsa fiyatı güncel ve OKX ile uyumlu"};
 }
 function executionAgent(marketQuality,executionFill){
  const name="Emir yürütme denetçisi";
  const book=marketQuality&&marketQuality.orderBook;
  if(!book||!Number.isFinite(book.timestamp)||!Number.isFinite(book.spreadPct)||
     !Number.isFinite(book.depthQuote)||book.depthQuote<=0)
   return {name,ok:false,reason:"Güncel ve ölçülebilir emir defteri derinliği yok"};
  const ageMs=Date.now()-book.timestamp;
  if(ageMs<0||ageMs>15000||book.spreadPct<0||book.spreadPct>0.002||
     !Number.isFinite(book.requestLatencyMs)||book.requestLatencyMs<0||book.requestLatencyMs>5000)
   return {name,ok:false,reason:"Emir defteri eski, veri RTT 5 saniyeyi aşıyor veya spread %0,2 sınırını geçiyor",
    snapshotAgeMs:ageMs,spreadPct:book.spreadPct,requestLatencyMs:book.requestLatencyMs};
  if(!executionFill||executionFill.accepted!==true||!Number.isFinite(executionFill.fillRatio)||executionFill.fillRatio<0.8||executionFill.fillRatio>1)
   return {name,ok:false,reason:"Simüle edilen yürütme en az %80 dolum eşiğini geçemedi",
    fillRatio:executionFill&&executionFill.fillRatio};
  return {name,ok:true,reason:"Emir defteri derinliği ve kısmi dolum eşiği uygun",
   fillRatio:executionFill.fillRatio,depthQuote:book.depthQuote,spreadPct:book.spreadPct,snapshotAgeMs:ageMs};
 }
 function performanceAnalyst(decision,history,kind){
  const name="Performans analisti";
  if(!decision||!decision.id)return {name,ok:false,reason:"Performans için strateji kimliği yok"};
  const rows=[],source=Array.isArray(history)?history:[];let candidateCount=0,invalidRecords=0;
  for(const trade of source){
    if(!trade||trade.kind!==kind||trade.strategyId!==decision.id||trade.positionClosed===false)continue;
    candidateCount++;
    const closedAt=Date.parse(trade.closed||"");
    if(!Number.isFinite(trade.net)||!Number.isFinite(trade.returnPct)||trade.returnPct<=-1||!Number.isFinite(closedAt)){
      invalidRecords++;continue;
    }
    let low=0,high=rows.length;
    while(low<high){const mid=(low+high)>>1;if(rows[mid].closedAt<=closedAt)low=mid+1;else high=mid;}
    rows.splice(low,0,{trade,closedAt});
    if(rows.length>30)rows.shift();
  }
  if(invalidRecords>0)return {name,ok:false,ready:false,samples:candidateCount,invalidRecords,
    reason:"Strateji paper geçmişinde eksik veya geçersiz işlem kaydı var; performans onayı reddedildi"};
  if(rows.length<10)return {name,ok:true,ready:false,samples:rows.length,
    reason:"Gerçek paper işlem geçmişinde en az 10 örnek bekleniyor; bu kapı henüz veto üretmiyor"};
  let wins=0,losses=0,net=0,equity=1,peak=1,maxDrawdown=0;
  for(const row of rows){
    const trade=row.trade;
    net+=trade.net;
    if(trade.net>0)wins+=trade.net;else if(trade.net<0)losses+=Math.abs(trade.net);
    equity*=1+trade.returnPct;
    if(![net,wins,losses,equity].every(Number.isFinite))return {name,ok:false,ready:false,samples:rows.length,
      reason:"Performans toplamlarında sayısal taşma oluştu; araştırma onayı reddedildi"};
    peak=Math.max(peak,equity);
    maxDrawdown=Math.max(maxDrawdown,peak>0?(peak-equity)/peak:1);
  }
  const profitFactor=losses>0?wins/losses:wins>0?Infinity:0;
  if(losses>0&&!Number.isFinite(profitFactor))return {name,ok:false,ready:false,samples:rows.length,
    reason:"Performans kâr faktörü hesaplamasında sayısal taşma oluştu; araştırma onayı reddedildi"};
  const passed=net>0&&profitFactor>=1.1&&maxDrawdown<=0.05;
  return {name,ok:passed,ready:true,samples:rows.length,net,profitFactor,maxDrawdown,
    reason:passed?"Son paper işlemlerinde net sonuç, kâr faktörü ve düşüş eşiği uygun":
      "Son paper işlemlerinde net sonuç, kâr faktörü veya düşüş eşiği başarısız"};
 }
 function skepticAgent(decision){
  const name="Şüpheci denetçi";
  try{
   if(!decision||typeof decision!=="object")return {name,ok:false,reason:"Strateji araştırması tamamlanmadı"};
   const fields=["ready","fallback","qualityPass","trades","profitFactor","maxDrawdown","netReturn","sampleSize","validationSize"];
   const evidence={};
   for(const field of fields){
    const descriptor=Object.getOwnPropertyDescriptor(decision,field);
    if(!descriptor||!Object.prototype.hasOwnProperty.call(descriptor,"value"))
     return {name,ok:false,reason:"Bağımsız denetim kanıtı kendi veri alanlarından oluşmuyor"};
    evidence[field]=descriptor.value;
   }
   const {ready,fallback,qualityPass,trades,profitFactor:pf,maxDrawdown:dd,netReturn:net,sampleSize:sample,validationSize:validation}=evidence;
   if(ready!==true)return {name,ok:false,reason:"Strateji araştırması tamamlanmadı"};
   if(fallback===true)return {name,ok:false,reason:"Yeterli eğitim kanıtı yok; varsayılan stratejiyle işlem açılmaz"};
   if(qualityPass!==true)return {name,ok:false,reason:"Bağımsız doğrulama kalite eşiğini geçmedi"};
   if(!Number.isSafeInteger(trades)||trades<15)return {name,ok:false,reason:"Doğrulama döneminde en az 15 tam sayı işlem kanıtı yok"};
   if(!Number.isFinite(pf)||pf<1.25)return {name,ok:false,reason:"Kâr faktörü 1.25 altında; getiri kalitesi zayıf"};
   if(!Number.isFinite(dd)||dd<0||dd>0.035)return {name,ok:false,reason:"Doğrulama düşüşü geçersiz veya %3.5 sınırını aşıyor"};
   if(!Number.isFinite(net)||net<=0.001)return {name,ok:false,reason:"Masraf sonrası doğrulama getirisi anlamlı pozitif değil"};
   if(!Number.isSafeInteger(sample)||sample<1200||!Number.isSafeInteger(validation)||validation<100)
    return {name,ok:false,reason:"Eğitim/doğrulama örneklemi yetersiz"};
   return {name,ok:true,reason:"Bağımsız doğrulama, örneklem, kâr faktörü ve düşüş kontrolleri geçti",
    validationTrades:trades,profitFactor:pf,maxDrawdown:dd,netReturn:net,sampleSize:sample,validationSize:validation};
  }catch{
   return {name,ok:false,reason:"Bağımsız denetim girdisine güvenli erişim sağlanamadı"};
  }
 }
 function riskAgent(profile,context){
  const name="Risk koruyucusu";
  try{
   if(!context||typeof context!=="object")
    return {name,ok:false,reason:"Risk girdisine güvenli erişim sağlanamadı"};
   if(!context.feedFresh)return {name,ok:false,reason:"Canlı fiyat akışı güncel değil"};
   if(context.dailyStopped)return {name,ok:false,reason:"Günlük risk sınırı devrede"};
   if(context.sameMarketPosition)return {name,ok:false,reason:"Aynı coin ve piyasa türünde zaten açık sanal pozisyon var"};
   if(!profile||profile.tooVolatile)return {name,ok:false,reason:"Volatilite riski yüksek"};
   if(context.openRiskPct!==undefined||context.maxOpenRiskPct!==undefined){
    if(!Number.isFinite(context.openRiskPct)||!Number.isFinite(context.maxOpenRiskPct)||context.openRiskPct<0||context.maxOpenRiskPct<=0||context.openRiskPct>=context.maxOpenRiskPct)
     return {name,ok:false,reason:"Toplam açık risk bütçesi geçersiz veya dolu"};
   }
   return {name,ok:true,reason:"Akış, volatilite ve pozisyon riski uygun"};
  }catch(_){
   return {name,ok:false,reason:"Risk girdisine güvenli erişim sağlanamadı"};
  }
 }
 function captureContext(closes,side,profile){
  const a=Array.isArray(closes)?closes:[];
  let volatilityPct=0,profileValid=true;
  if(profile!==undefined&&profile!==null){
   try{
    const descriptor=Object.getOwnPropertyDescriptor(profile,"volatility");
    if(!descriptor||!Object.prototype.hasOwnProperty.call(descriptor,"value")||
       !Number.isFinite(descriptor.value)||descriptor.value<0)profileValid=false;
    else volatilityPct=descriptor.value;
   }catch(_){profileValid=false;}
  }
  let valid=profileValid&&a.length>=2&&(side==="LONG"||side==="SHORT");
  for(let i=0;valid&&i<a.length;i++)if(!Number.isFinite(a[i])||a[i]<=0)valid=false;
  if(!valid)return {side,trendStrength:0,volatilityPct,rsi:50,trendBucket:"flat",
   volatilityBucket:volatilityPct<0.001?"low":volatilityPct<0.003?"normal":"high",rsiBucket:"mid",valid:false};
  const fast=average(a,20,Math.max(0,a.length-80)),slow=average(a,50,Math.max(0,a.length-100));
  if((fast!==null&&!Number.isFinite(fast))||(slow!==null&&!Number.isFinite(slow))||
     (Number.isFinite(slow)&&slow<=0))
   return {side,trendStrength:0,volatilityPct,rsi:50,trendBucket:"flat",
    volatilityBucket:volatilityPct<0.001?"low":volatilityPct<0.003?"normal":"high",rsiBucket:"mid",valid:false};
  const trendStrength=Number.isFinite(fast)&&Number.isFinite(slow)?(fast-slow)/slow:0;
  if(!Number.isFinite(trendStrength))
   return {side,trendStrength:0,volatilityPct,rsi:50,trendBucket:"flat",
    volatilityBucket:volatilityPct<0.001?"low":volatilityPct<0.003?"normal":"high",rsiBucket:"mid",valid:false};
  let gains=0,losses=0;
  for(let i=Math.max(1,a.length-14);i<a.length;i++){const d=a[i]-a[i-1];if(d>0)gains+=d;else losses-=d;}
  if(!Number.isFinite(gains)||!Number.isFinite(losses))
   return {side,trendStrength,volatilityPct,rsi:50,trendBucket:"flat",
    volatilityBucket:volatilityPct<0.001?"low":volatilityPct<0.003?"normal":"high",rsiBucket:"mid",valid:false};
  const rsi=gains===0&&losses===0?50:losses===0?100:100-100/(1+gains/losses);
  if(!Number.isFinite(rsi))
   return {side,trendStrength,volatilityPct,rsi:50,trendBucket:"flat",
    volatilityBucket:volatilityPct<0.001?"low":volatilityPct<0.003?"normal":"high",rsiBucket:"mid",valid:false};
  return {side,trendStrength,volatilityPct,rsi,
   trendBucket:Math.abs(trendStrength)<0.0005?"flat":Math.abs(trendStrength)<0.002?"weak":"strong",
   volatilityBucket:volatilityPct<0.001?"low":volatilityPct<0.003?"normal":"high",
   rsiBucket:rsi<40?"low":rsi>60?"high":"mid",valid:true};
 }
 function similarLoss(a,b){
  const readContext=x=>{
   if(!x||typeof x!=="object")return null;
   const values={};
   for(const key of ["valid","side","trendBucket","volatilityBucket","rsiBucket"]){
    const descriptor=Object.getOwnPropertyDescriptor(x,key);
    if(!descriptor||!Object.prototype.hasOwnProperty.call(descriptor,"value"))return null;
    values[key]=descriptor.value;
   }
   if(values.valid!==true||
      (values.side!=="LONG"&&values.side!=="SHORT")||
      (values.trendBucket!=="flat"&&values.trendBucket!=="weak"&&values.trendBucket!=="strong")||
      (values.volatilityBucket!=="low"&&values.volatilityBucket!=="normal"&&values.volatilityBucket!=="high")||
      (values.rsiBucket!=="low"&&values.rsiBucket!=="mid"&&values.rsiBucket!=="high"))return null;
   return values;
  };
  try{
   const left=readContext(a),right=readContext(b);
   if(!left||!right)return false;
   return left.side===right.side&&left.trendBucket===right.trendBucket&&
    left.volatilityBucket===right.volatilityBucket&&left.rsiBucket===right.rsiBucket;
  }catch(_){return false;}
 }
 function criticAgent(decision,history,kind,context){
  const name="Hata öğrenme ajanı";
  try{
   const invalid=Symbol("unsafe audit field");
   const ownValue=(object,key)=>{
    if(!object||typeof object!=="object")return undefined;
    const descriptor=Object.getOwnPropertyDescriptor(object,key);
    if(!descriptor)return undefined;
    return Object.prototype.hasOwnProperty.call(descriptor,"value")?descriptor.value:invalid;
   };
   const strategyId=ownValue(decision,"id");
   if(!strategyId||strategyId===invalid)return {name,ok:false,reason:"Değerlendirilecek strateji yok"};
   if(typeof kind!=="string"||kind.trim().length===0)return {name,ok:false,ready:false,samples:0,
    reason:"Öğrenme geçmişi için geçerli piyasa türü belirtilmedi; araştırma onayı reddedildi"};
   const marketKind=kind.trim();
   const currentContext=ownValue(context,"entryContext");
   if(currentContext===invalid)return {name,ok:false,ready:false,samples:0,
    reason:"Güncel öğrenme bağlamına güvenli erişim sağlanamadı; araştırma onayı reddedildi"};
   // Scan all rows for safe own-data validation, retaining only the first 30 valid matches.
   const outcomes=[],source=Array.isArray(history)?history:[];let averageReturn=0,similarSamples=0,similarLosses=0;
   for(const trade of source){
    if(!trade||typeof trade!=="object")continue;
    const row={};
    for(const key of ["kind","strategyId","positionClosed","net","returnPct","entryContext"]){
     const value=ownValue(trade,key);
     if(value===invalid){row.invalid=true;break;}
     if(value!==undefined)row[key]=value;
    }
    if(row.invalid||typeof row.kind!=="string"||row.kind.trim()!==marketKind||row.strategyId!==strategyId||row.positionClosed===false||
       !Number.isFinite(row.net)||!Number.isFinite(row.returnPct)||row.returnPct<=-1)continue;
    if(outcomes.length>=30)continue;
    const outcome={net:row.net,returnPct:row.returnPct,entryContext:row.entryContext};
    outcomes.push(outcome);
    // Online mean avoids overflowing a finite sum of individually valid returns.
    averageReturn+=(outcome.returnPct-averageReturn)/outcomes.length;
    if(similarLoss(outcome.entryContext,currentContext)){
     similarSamples++;
     if(outcome.net<0||outcome.returnPct<0)similarLosses++;
    }
   }
   const avg=outcomes.length?averageReturn:0;
   if(!Number.isFinite(avg))return {name,ok:false,ready:false,samples:outcomes.length,
    reason:"Öğrenme geçmişi ortalamasında sayısal taşma oluştu; araştırma onayı reddedildi"};
   const currentContextValid=similarLoss(currentContext,currentContext);
   if(outcomes.length>=5&&!currentContextValid)return {name,ok:false,ready:false,
    samples:outcomes.length,similarSamples:0,
    reason:"Güncel öğrenme bağlamı eksik veya geçersiz; araştırma onayı reddedildi"};
   const lossRate=similarSamples?similarLosses/similarSamples:0;
   if(similarSamples>=4&&lossRate>=0.6){
    return {name,ok:false,reason:"Benzer piyasa koşullarında tekrarlayan zarar örüntüsü bulundu; bu giriş engellendi",
     samples:outcomes.length,similarSamples:similarSamples,similarLosses:similarLosses,similarLossRate:lossRate,averageReturn:avg};
   }
   if(outcomes.length<5)return {name,ok:true,reason:"Öğrenme için en az 5 kapanmış işlem bekleniyor",samples:outcomes.length,similarSamples:similarSamples};
   const ok=avg>0.0005;
   return {name,ok,reason:ok?"Stratejinin sanal işlem geçmişi pozitif":"Stratejinin sanal işlem geçmişi negatif",
    samples:outcomes.length,similarSamples:similarSamples,averageReturn:avg};
  }catch(_){
   return {name,ok:false,ready:false,samples:0,reason:"Öğrenme geçmişine güvenli erişim sağlanamadı; araştırma onayı reddedildi"};
  }
 }

 function anomalyAgent(bars){
  const name="Anomali ve manipülasyon denetçisi";
  if(!Array.isArray(bars)||bars.length<25)return {name,ok:false,reason:"Hacim anomalisi için en az 25 mum gerekli"};
  const start=bars.length-25,last=bars[bars.length-1];
  for(let i=start;i<bars.length;i++){
   const b=bars[i];
   if(!b||![b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite)||b.volume<=0||b.low<=0||b.high<b.low||b.open<b.low||b.open>b.high||b.close<b.low||b.close>b.high)
    return {name,ok:false,reason:"Mum/hacim verisi eksik veya geçersiz; yeni giriş reddedildi"};
  }
  const scratch=new Array(24);
  for(let i=0;i<24;i++)scratch[i]=bars[start+i].volume;
  scratch.sort((x,y)=>x-y);
  const median=scratch[12],volumeRatio=last.volume/median;
  for(let i=0;i<24;i++){
   const b=bars[start+i];
   scratch[i]=(b.high-b.low)/b.close;
  }
  scratch.sort((x,y)=>x-y);
  const medianRange=scratch[12];
  const rangePct=(last.high-last.low)/last.close;
  const rangeRatio=medianRange>0?rangePct/medianRange:0;
  if(!Number.isFinite(volumeRatio)||!Number.isFinite(rangeRatio)||!Number.isFinite(rangePct))
   return {name,ok:false,reason:"Anomali hacim veya mum aralığı oranı sayısal olarak hesaplanamadı; araştırma onayı reddedildi"};
  const blocked=volumeRatio>=8&&rangeRatio>=2.5;
  return {name,ok:!blocked,volumeRatio,rangeRatio,rangePct,
   reason:blocked?"Hacim ve mum aralığı birlikte olağandışı; olası haber/manipülasyon hareketi nedeniyle giriş veto edildi":"Hacim ve mum aralığında kritik eşzamanlı anomali yok"};
 }
 function portfolioRiskAgent(context){
  const name="Portföy korelasyon denetçisi";
  const exposure=context&&context.correlatedOpenRiskPct;
  const limit=context&&context.maxCorrelatedRiskPct;
  if(!Number.isFinite(exposure)||exposure<0||!Number.isFinite(limit)||limit<=0)
   return {name,ok:false,reason:"Korelasyon bazlı portföy riski hesaplanamadı; yeni giriş reddedildi"};
  const ok=exposure<limit;
  return {name,ok,correlatedOpenRiskPct:exposure,maxCorrelatedRiskPct:limit,
   reason:ok?"Yüksek korelasyonlu aynı yönlü açık risk sınır içinde":"Yüksek korelasyonlu aynı yönlü pozisyon riski sınırı dolu"};
 }
 function failedReview(reason){
  const failed={name:"Girdi doğrulayıcı",ok:false,reason};
  return {allowed:false,agents:[failed],approved:0,total:1,reason:failed.name+": "+reason};
 }
 function review(input){
  let decision,closes,kind,history,profile,context={};
  try{
   ({decision,closes,kind,history,profile,context={}}=input||{});
  }catch(_){
   return failedReview("Girdi doğrulanamadı; alanlara güvenli erişim sağlanamadı.");
  }
  try{
   const agents=[
    scanCandidate(closes,decision&&decision.side,context.marketQuality),
    crossExchangeAgent(context.marketQuality),
    executionAgent(context.marketQuality,context.executionFill),
    regimeAgent(closes,decision&&decision.side),
    signalAgent(decision,closes),
    riskAgent(profile,context),
    criticAgent(decision,history,kind,context),
    performanceAnalyst(decision,history,kind),
    counterThesisAgent(closes,decision&&decision.side),
    portfolioRiskAgent(context),
    anomalyAgent(context.marketBars),
    skepticAgent(decision)
   ];
   const allowed=agents.every(a=>a.ok);
   return {allowed,agents,approved:agents.filter(a=>a.ok).length,total:agents.length,
    reason:allowed?"Ajanlar uzlaştı; sanal girişe izin verildi":agents.filter(a=>!a.ok).map(a=>a.name+": "+a.reason).join(" · ")};
  }catch(_){
   return failedReview("Denetim girdisi doğrulanamadı; güvenli erişim sağlanamadı.");
  }
 }
 function reviewOutcome(trade){
  if(!trade||typeof trade!=="object")return "İşlem kaydı eksik; neden analizi yapılamadı.";
  let net,reason="",netDescriptor,reasonDescriptor;
  try{
   netDescriptor=Object.getOwnPropertyDescriptor(trade,"net");
   reasonDescriptor=Object.getOwnPropertyDescriptor(trade,"reason");
  }catch(_){
   return "İşlem kaydı doğrulanamadı; alanlara güvenli erişim sağlanamadı.";
  }
  if(!netDescriptor||!("value" in netDescriptor)||
     (reasonDescriptor&&!("value" in reasonDescriptor)))
   return "İşlem kaydı doğrulanamadı; alanlara güvenli erişim sağlanamadı.";
  net=netDescriptor.value;
  reason=reasonDescriptor&&typeof reasonDescriptor.value==="string"?reasonDescriptor.value:"";
  if(!Number.isFinite(net))return "İşlem kaydı doğrulanamadı; net sonuç sayısal değil.";
  if(/LIQUIDATION|likidasyon/i.test(reason))return "Likidasyon: pozisyon büyüklüğü ve kaldıraç fiyat hareketine göre fazla riskliydi.";
  if(/STOP/i.test(reason))return "Stop-loss: giriş sinyalinden sonra fiyat ters yönde ilerledi; rejim ve sinyal gücü tekrar incelenecek.";
  if(/TAKE|take-profit/i.test(reason))return "Take-profit: hedefe ulaşıldı; başarılı örnek olarak strateji geçmişine eklendi.";
  if(net<0)return "Zarar: komisyon, kayma ve piyasa yönü birlikte değerlendirilmeli.";
  return "Kârlı kapanış: kullanılan strateji ve piyasa koşulları öğrenme geçmişine eklendi.";
 }
 root.CryptoBeastAgents={review,reviewOutcome,captureContext,riskAgent,criticAgent,scanCandidate,counterThesisAgent,skepticAgent,anomalyAgent,portfolioRiskAgent,crossExchangeAgent,executionAgent,performanceAnalyst};
 if(typeof module!=="undefined"&&module.exports)module.exports=root.CryptoBeastAgents;
})(typeof globalThis!=="undefined"?globalThis:this);
