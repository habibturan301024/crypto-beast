(() => {
"use strict";
const $ = id => document.getElementById(id);
const SYMBOLS = ["btcusdt","ethusdt","bnbusdt","solusdt","xrpusdt","adausdt","dogeusdt","avaxusdt","dotusdt","linkusdt","ltcusdt","trxusdt","bchusdt","suiusdt","nearusdt"];
const START = 100, FEE = 0.001, SLIP = 0.0003, RISK = 0.0035, DAILY_STOP = 0.015, MAX_OPEN_RISK = 0.0105;
const KEY = "cryptoBeastPaperV1";
let state = load(), running = !state.paused, sockets = [], prices = {}, candles = {}, reconnects = {}, reconnectTimers = {}; 
for(const p of state.positions){if(Number.isFinite(p.nextFundingTime)&&p.nextFundingTime<=Date.now()&&p.lastFundingTime!==p.nextFundingTime)p.skipFundingSettlement=true;}
let lastSignal = {}, lastEval = {}, decisionCache = {}, agentStatus = {}, logs = [], fundingRates = {}, nextFundingTimes = {}, markPrices = {}, feedUpdated = {}, markUpdated = {}, staleNotice = {};
function localDay(){const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function fresh(){return {schemaVersion:2,spot:50,futures:50,initial:100,positions:[],history:[],dailyStart:100,day:localDay(),paused:false};}
function finitePositive(value){return Number.isFinite(value)&&value>0}
function validPosition(p){
 if(!p||typeof p!=="object")return false;
 return typeof p.id==="number"&&Number.isFinite(p.id)&&
  (p.kind==="spot"||p.kind==="futures")&&(p.side==="LONG"||p.side==="SHORT")&&
  typeof p.symbol==="string"&&/^[A-Z0-9]{3,15}$/.test(p.symbol)&&
  ["entry","qty","notional","margin","leverage","fee","initialMargin","stop","take","unrealized"].every(k=>Number.isFinite(p[k]))&&
  finitePositive(p.entry)&&finitePositive(p.qty)&&finitePositive(p.notional)&&
  Number.isFinite(p.margin)&&p.margin>=0&&finitePositive(p.leverage)&&
  Number.isFinite(p.fee)&&p.fee>=0&&Number.isFinite(p.initialMargin)&&p.initialMargin>=0&&
  finitePositive(p.stop)&&finitePositive(p.take)&&Number.isFinite(p.unrealized)&&
  typeof p.opened==="string"&&Number.isFinite(Date.parse(p.opened));
}
function restorePosition(p){
 if(!p||typeof p!=="object")return null;
 if(!Number.isFinite(p.initialMargin)&&Number.isFinite(p.margin))p.initialMargin=p.margin;
 if(!Number.isFinite(p.fundingPaid))p.fundingPaid=0;
 return validPosition(p)?p:null;
}
function load(){
 try{
  const x=JSON.parse(localStorage.getItem(KEY));
  if(!x||typeof x!=="object"||!Number.isFinite(x.spot)||x.spot<0||!Number.isFinite(x.futures)||x.futures<0)return fresh();
  const base=fresh();
  const positions=Array.isArray(x.positions)?x.positions.map(restorePosition).filter(Boolean):[];
  const history=Array.isArray(x.history)?x.history.filter(t=>t&&typeof t==="object"&&typeof t.symbol==="string"&&(t.kind==="spot"||t.kind==="futures")&&(t.side==="LONG"||t.side==="SHORT")&&Number.isFinite(t.net)&&typeof t.closed==="string"&&Number.isFinite(Date.parse(t.closed))).slice(0,100):[];
  return {...base,...x,schemaVersion:2,positions,history,
   initial:finitePositive(x.initial)?x.initial:100,
   dailyStart:finitePositive(x.dailyStart)?x.dailyStart:Math.max(0,x.spot+x.futures),
   day:typeof x.day==="string"&&/^\\d{4}-\\d{2}-\\d{2}$/.test(x.day)?x.day:localDay(),
   paused:x.paused===true};
 }catch{return fresh()}
}
function save(){try{state.schemaVersion=2;state.updatedAt=new Date().toISOString();localStorage.setItem(KEY,JSON.stringify(state))}catch(e){log("Yerel kayıt yapılamadı: "+e.message)}}
function resetPaperAccount(){
 state=fresh();running=true;
 for(const bucket of [lastSignal,lastEval,decisionCache,agentStatus,prices,candles,fundingRates,nextFundingTimes,markPrices,feedUpdated,markUpdated,staleNotice,reconnects])for(const key of Object.keys(bucket))delete bucket[key];
 logs=[];
 $("toggle").textContent="Botu durdur";
 save();render();log("Bu cihazdaki 100 USD sanal hesap sıfırlandı. Sunucu hesabı ayrıdır.");
}
function money(n){return (n<0?"-$":"$")+Math.abs(n).toFixed(2)}
function log(s){const t=new Date().toLocaleTimeString("tr-TR");logs.unshift(t+" · "+s);logs=logs.slice(0,70);$("logs").innerHTML=logs.map(x=>`<div>${esc(x)}</div>`).join("")}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function totalEquity(){return state.spot+state.futures+state.positions.reduce((a,p)=>a+p.margin+p.unrealized,0)}
function pnl(){return totalEquity()-START}
function ema(a,n){if(a.length<n)return null;let k=2/(n+1),v=a.slice(0,n).reduce((x,y)=>x+y,0)/n;for(let i=n;i<a.length;i++)v=a[i]*k+v*(1-k);return v}
function rsi(a,n=14){if(a.length<n+1)return null;let g=0,l=0;for(let i=a.length-n;i<a.length;i++){let d=a[i]-a[i-1];if(d>0)g+=d;else l-=d}if(l===0)return 100;return 100-100/(1+g/l)}
function dayCheck(){
 let d=localDay();
 if(d!==state.day){state.day=d;state.dailyStart=totalEquity();running=!state.paused;$("toggle").textContent=running?"Botu durdur":"Botu başlat";save();log("Yeni gün: günlük risk sayaçları sıfırlandı.");}
 const equity=totalEquity(),loss=state.dailyStart>0?(state.dailyStart-equity)/state.dailyStart:0;
 const todayCount=dailyTradeCount();
 const reason=loss>=DAILY_STOP?"Günlük %1,5 zarar limiti":null;
 if(reason&&running){running=false;$("toggle").textContent="Botu başlat";log(reason+": yeni işlemler durduruldu.");}
 updateRiskPanel(loss,todayCount);
}
function localDayOf(value){const d=new Date(value);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")}
function dailyTradeCount(){return state.history.filter(x=>x.closed&&localDayOf(x.closed)===state.day).length+state.positions.filter(x=>x.opened&&localDayOf(x.opened)===state.day).length}
function lossStreak(){let n=0;for(const t of state.history){if(!t.closed||localDayOf(t.closed)!==state.day)break;if(t.net<0)n++;else break;}return n}
function updateRiskPanel(loss,trades){
 const openRisk=state.positions.reduce((sum,p)=>sum+p.qty*Math.abs(p.entry-p.stop),0),equity=Math.max(totalEquity(),0.01);
 const el=$("riskStatus");if(el)el.textContent=!running?"Bot duraklatıldı":loss>=DAILY_STOP?"Günlük zarar sınırı":openRisk/equity>=MAX_OPEN_RISK?"Toplam açık risk bütçesi dolu":"Fırsat ve risk kontrolleri aktif";
 const detail=$("riskMetrics");if(detail)detail.textContent="Bugünkü zarar: "+(loss*100).toFixed(2)+"% · Bugünkü işlem: "+trades+" · Açık risk: "+(openRisk/equity*100).toFixed(2)+"% / 1,05%";
}
function feedIsFresh(kind,sym,now=Date.now()){const seen=feedUpdated[kind+":"+sym]||0;if(!seen||now-seen>90000)return false;if(kind==="futures"){const mark=markUpdated[sym]||0;if(!mark||now-mark>5000)return false;}return true}
function connect(kind){
 const base=kind==="spot"?"wss://stream.binance.com:9443/stream?streams=":"wss://fstream.binance.com/stream?streams=";
 const streams=SYMBOLS.map(s=>s+"@kline_15m").concat(kind==="spot"?SYMBOLS.map(s=>s+"@trade"):SYMBOLS.map(s=>s+"@markPrice@1s")).join("/");
 let ws;try{ws=new WebSocket(base+streams)}catch(e){log(kind+" bağlantısı açılamadı");return}
 sockets.push(ws);
 ws.onopen=()=>{reconnects[kind]=0;updateConn();log(kind.toUpperCase()+" piyasa bağlantısı kuruldu.")};
 ws.onmessage=e=>{try{let msg=JSON.parse(e.data),d=msg.data||msg;
 if(d.e==="markPriceUpdate"&&kind==="futures"){
  const sym=d.s.toLowerCase(),mark=+d.p,rate=+d.r,next=+d.T;
  if(Number.isFinite(mark)&&mark>0&&Number.isFinite(rate)&&Number.isFinite(next)){markUpdated[sym]=Date.now();markPrices[sym]=mark;fundingRates[sym]=rate;nextFundingTimes[sym]=next;processFundingUpdate(sym,mark,rate,next);onTick("futures",sym,mark)}
  return;
 }
 if(d.e==="trade"&&kind==="spot"){
  const sym=d.s.toLowerCase(),price=+d.p;if(Number.isFinite(price)&&price>0){feedUpdated["spot:"+sym]=Date.now();prices["spot:"+sym]=price;onTick("spot",sym,price)}
  return;
 }
 let k=d.k;if(!k)return;let sym=k.s.toLowerCase(),price=+k.c;if(!Number.isFinite(price)||price<=0)return;feedUpdated[kind+":"+sym]=Date.now();prices[kind+":"+sym]=price;const candleKey=kind+":"+sym;if(!candles[candleKey])candles[candleKey]=[];if(k.x){let arr=candles[candleKey];arr.push(+k.c);if(arr.length>300)arr.shift();onCandle(kind,sym,arr,price);render()}else renderMarkets()}catch(err){}};
 ws.onerror=()=>updateConn();
 ws.onclose=()=>{sockets=sockets.filter(s=>s!==ws);updateConn();if(reconnectTimers[kind])clearTimeout(reconnectTimers[kind]);if(!document.hidden){let delay=Math.min(30000,2000*Math.pow(2,reconnects[kind]||0));reconnects[kind]=(reconnects[kind]||0)+1;reconnectTimers[kind]=setTimeout(()=>{reconnectTimers[kind]=null;if(!document.hidden)connect(kind)},delay)}};
}
document.addEventListener("visibilitychange",()=>{if(document.hidden){save()}else{
 for(const p of state.positions){if(Number.isFinite(p.nextFundingTime)&&p.nextFundingTime<=Date.now()&&p.lastFundingTime!==p.nextFundingTime)p.skipFundingSettlement=true}
 for(const kind of ["spot","futures"]){const live=sockets.some(s=>s.url&&s.url.includes(kind==="spot"?"stream.binance.com":"fstream.binance.com")&&s.readyState<2);if(!live){if(reconnectTimers[kind]){clearTimeout(reconnectTimers[kind]);reconnectTimers[kind]=null}connect(kind)}}
 updateConn();render()
}});
function updateConn(){let open=sockets.filter(s=>s.readyState===1).length;$("connDot").className="statusdot "+(open===2?"on":"");$("connText").textContent=open===2?"Canlı veri":open===1?"Kısmi bağlantı":"Bağlantı bekleniyor"}
function onCandle(kind,sym,a,price){
 if(a.length<30)return;
 managePositions(kind,sym,price);
 evaluateEntry(kind,sym,a,price);
}
function onTick(kind,sym,price){
 if(!Number.isFinite(price)||price<=0)return;
 // Live ticks manage open Spot positions; new entries wait for a completed 15m candle.
 if(kind==="spot")managePositions(kind,sym,price);
}
function evaluateEntry(kind,sym,a,price){
 if(!running||state.paused)return;
 const key=kind+sym, now=Date.now();if(lastEval[key]&&now-lastEval[key]<1000)return;lastEval[key]=now;
 const profile=window.CryptoBeastStrategy?window.CryptoBeastStrategy.riskProfile(a):null;
 if(profile&&profile.tooVolatile){
  if(!lastSignal[key]||now-lastSignal[key]>300000){log(sym.toUpperCase()+" aşırı volatil: yeni işlem beklemeye alındı.");lastSignal[key]=now}
  return;
 }
 let cached=decisionCache[key];let decision=cached&&now-cached.at<5000?cached.value:(window.CryptoBeastStrategy?window.CryptoBeastStrategy.analyze(a,kind,state.history,[],{},sym):null);
 if(!cached||now-cached.at>=5000)decisionCache[key]={at:now,value:decision};
 const review=window.CryptoBeastAgents?window.CryptoBeastAgents.review({decision,closes:a,kind,history:state.history,profile,context:{feedFresh:feedIsFresh(kind,sym),dailyStopped:!riskAllowsEntry(),openRiskPct:openRiskPct(),maxOpenRiskPct:MAX_OPEN_RISK}}):{allowed:!!(decision&&decision.side),agents:[],reason:"Ajan sistemi yüklenemedi"};
 review.at=now;agentStatus[key]=review;
 if(decision&&decision.side&&review.allowed){
  const rv=rsi(a), e9=ema(a,9), e21=ema(a,21);
  openPosition(kind,sym,decision.side,price,rv,e9,e21,decision.id);
  lastSignal[key]=now;
  log("Ajan onayı: "+review.approved+"/"+review.total+" · "+decision.id+" · "+decision.trades+" test işlemi");
 }
}
function positionRiskCash(p){
 if(Number.isFinite(p.riskBudgetCash)&&p.riskBudgetCash>=0)return p.riskBudgetCash;
 const fallback=p.qty*Math.abs(p.entry-p.stop);
 return Number.isFinite(fallback)&&fallback>=0?fallback:Infinity;
}
function openRiskPct(){const equity=Math.max(totalEquity(),0.01);return state.positions.reduce((sum,p)=>sum+positionRiskCash(p),0)/equity;}
function riskAllowsEntry(){
 dayCheck();
 const loss=state.dailyStart>0?(state.dailyStart-totalEquity())/state.dailyStart:0;
 return running&&!state.paused&&loss<DAILY_STOP&&openRiskPct()<MAX_OPEN_RISK;
}
function openPosition(kind,sym,side,price,rv,e9,e21,strategyId=null){
 if(!feedIsFresh(kind,sym)){const key=kind+":"+sym;if(!staleNotice[key]||Date.now()-staleNotice[key]>60000){log(sym.toUpperCase()+" için güncel fiyat akışı yok; yeni işlem engellendi.");staleNotice[key]=Date.now()}return}
 let wallet=kind==="spot"?"spot":"futures",bal=state[wallet],equity=totalEquity();
 if(!riskAllowsEntry())return;
 if(kind==="spot"&&side!=="LONG")return;
 let profile=window.CryptoBeastStrategy?window.CryptoBeastStrategy.riskProfile(candles[kind+":"+sym]||[]):null;
 let stopPct=profile&&profile.ready?profile.stopPct:0.01;
 const openRiskCash=state.positions.reduce((sum,p)=>sum+positionRiskCash(p),0);
 const sizing=window.CryptoBeastStrategy&&window.CryptoBeastStrategy.calculatePositionSize({
  equity,balance:bal,price,stopPct,openRiskCash,riskFraction:RISK,maxOpenRiskFraction:MAX_OPEN_RISK,
  walletCapFraction:kind==="futures"?1:0.25,roundTripCostRate:2*(FEE+SLIP),minNotional:5
 });
 if(!sizing)return;
 let qty=sizing.qty,notional=sizing.notional;
 let leverage=1,margin=notional/leverage;
 let entry=price*(side==="LONG"?1+SLIP:1-SLIP);
 let fee=notional*FEE;
 if(bal<margin+fee)return;
 state[wallet]-=margin+fee;
 let p={id:Date.now()+Math.random(),kind,symbol:sym.toUpperCase(),side,strategyId,entry,referenceEntryPrice:price,entrySlippageCost:notional*SLIP,qty:notional/price,notional,margin,leverage,fee,initialMargin:margin,riskBudgetCash:sizing.riskBudgetCash,fundingRate:kind==="futures"?(fundingRates[sym]??null):null,nextFundingTime:kind==="futures"?(nextFundingTimes[sym]??null):null,fundingPaid:0,unrealized:0,markPrice:price,stopPct,takePct:stopPct*1.8,stop:entry*(side==="LONG"?1-stopPct:1+stopPct),take:entry*(side==="LONG"?1+stopPct*1.8:1-stopPct*1.8),opened:new Date().toISOString()};
 state.positions.push(p);save();log(`${kind.toUpperCase()} ${side} ${p.symbol} açıldı · ${money(notional)} nominal · RSI ${rv.toFixed(1)}`);
}
function processFundingUpdate(sym,mark,rate,nextTime){
 const now=Date.now();let changed=false;
 for(const p of [...state.positions]){
  if(p.kind!=="futures"||p.symbol.toLowerCase()!==sym)continue;
  if(!Number.isFinite(p.fundingRate)||!Number.isFinite(p.nextFundingTime)){
   p.fundingRate=rate;p.nextFundingTime=nextTime;
  }else if(p.nextFundingTime<=now&&p.lastFundingTime!==p.nextFundingTime){
   const lateBy=now-p.nextFundingTime;
   if(!p.skipFundingSettlement&&lateBy<=60000){
    const payment=window.CryptoBeastStrategy?window.CryptoBeastStrategy.fundingPayment(p,mark,p.fundingRate):p.qty*mark*p.fundingRate*(p.side==="LONG"?1:-1);
    p.margin=Math.max(0,p.margin-payment);p.fundingPaid=(p.fundingPaid||0)+payment;
    log("Futures fonlama: "+p.symbol+" · "+(payment>=0?"ödeme ":"alacak ")+money(Math.abs(payment))+" · "+(p.side==="LONG"?"Long":"Short"));
   }else{
    log("Futures fonlama geçmişi: "+p.symbol+" · uygulama kapalıyken kaçırılan ödeme tahmin edilmedi.");
   }
   p.lastFundingTime=p.nextFundingTime;p.skipFundingSettlement=false;
   changed=true;
  }
  p.fundingRate=rate;p.nextFundingTime=nextTime;
  const direction=p.side==="LONG"?1:-1;
  p.markPrice=mark;p.unrealized=(mark-p.entry)*p.qty*direction-(p.qty*mark*FEE)-(p.fundingPaid||0);
  // Liquidation is checked on every public mark-price update, not only at funding time.
  if(window.CryptoBeastStrategy&&window.CryptoBeastStrategy.liquidationTriggered(p,mark)){
   closePosition(p,mark,"LIQUIDATION");changed=true;continue;
  }
  const hit=p.side==="LONG"?(mark<=p.stop||mark>=p.take):(mark>=p.stop||mark<=p.take);
  if(hit){
   const reason=(mark<=p.stop&&p.side==="LONG")||(mark>=p.stop&&p.side==="SHORT")?"STOP":"TAKE";
   closePosition(p,mark,reason);changed=true;continue;
  }
 }
 if(changed)save();
 // Refresh floating P/L and account equity from each live mark-price update.
 render();
}
function managePositions(kind,sym,price){
 for(let p of [...state.positions]){
  if(p.kind!==kind||p.symbol.toLowerCase()!==sym)continue;
  let raw=(price-p.entry)*p.qty*(p.side==="LONG"?1:-1);
  p.markPrice=price;p.unrealized=raw-(p.qty*price*FEE)-(p.fundingPaid||0);
  if(p.kind==="futures"&&window.CryptoBeastStrategy&&window.CryptoBeastStrategy.liquidationTriggered(p,price)){closePosition(p,price,"LIQUIDATION");continue}
  let hit=p.side==="LONG"?(price<=p.stop||price>=p.take):(price>=p.stop||price<=p.take);
  if(hit)closePosition(p,price,price<=p.stop&&p.side==="LONG"||price>=p.stop&&p.side==="SHORT"?"STOP":"TAKE");
 }
}
function closePosition(p,price,reason){
 let i=state.positions.findIndex(x=>x.id===p.id);if(i<0)return;
 let exit=price*(p.side==="LONG"?1-SLIP:1+SLIP);
 let direction=p.side==="LONG"?1:-1,realizedGross=(exit-p.entry)*p.qty*direction;
 let gross=(price-(p.referenceEntryPrice??p.entry))*p.qty*direction,exitFee=p.qty*exit*FEE;
 let liquidationFee=reason==="LIQUIDATION"?Math.min(Math.max(0,p.margin),p.notional*0.005):0;
 let exitSlippageCost=Math.max(0,(price-exit)*p.qty*direction),entrySlippageCost=Number(p.entrySlippageCost)||0;
 let executionCosts=entrySlippageCost+exitSlippageCost,fees=p.fee+exitFee+liquidationFee,fundingPaid=p.fundingPaid||0;
 let net=Math.max(-(p.initialMargin??p.margin)-p.fee,gross-fees-executionCosts-fundingPaid);
 let wallet=p.kind==="spot"?"spot":"futures";
 state[wallet]+=Math.max(0,p.margin+realizedGross-exitFee-liquidationFee);
 const closedTrade={symbol:p.symbol,kind:p.kind,side:p.side,strategyId:p.strategyId||null,notional:p.notional,qty:p.qty,margin:p.initialMargin??p.margin,leverage:p.leverage,returnPct:p.notional>0?net/p.notional:0,gross,realizedGross,fees,executionCosts,executionCostBreakdown:{entrySlippage:entrySlippageCost,exitSlippage:exitSlippageCost,entrySpread:0,exitSpread:0,entryImpact:0,exitImpact:0},fundingPaid,net,reason,opened:p.opened,closed:new Date().toISOString(),entry:p.referenceEntryPrice??p.entry,entryFill:p.entry,exitReference:price,exit};
 closedTrade.diagnosis=window.CryptoBeastAgents?window.CryptoBeastAgents.reviewOutcome(closedTrade):"Sonuç kaydedildi";
 state.history.unshift(closedTrade);
 state.history=state.history.slice(0,100);state.positions.splice(i,1);save();log(`${p.symbol} ${reason} ile kapandı · ${money(net)} net`);
}
function renderMarkets(){
 $("markets").innerHTML=SYMBOLS.map(s=>{let p=prices["spot:"+s],a=candles["spot:"+s]||[],rv=rsi(a),trend=a.length>25?(ema(a,9)>ema(a,21)?"Yükseliş":"Düşüş"):"Veri toplanıyor";return `<div class="item"><div><b>${s.toUpperCase()}</b><small>${trend} · RSI ${rv===null?"—":rv.toFixed(1)}</small></div><div class="price"><b>${p?money(p):"—"}</b><small>${p?"Canlı fiyat":"Bağlanıyor"}</small></div></div>`}).join("");
}

function priceText(n){if(!Number.isFinite(Number(n)))return "—";const v=Number(n);return "$"+(v>=1000?v.toLocaleString("en-US",{maximumFractionDigits:2}):v.toPrecision(7).replace(/0+$/,"").replace(/\\.$/,""))}
function performanceStats(items){
 const rows=[...items].filter(x=>Number.isFinite(x.net)).sort((a,b)=>Date.parse(a.closed||0)-Date.parse(b.closed||0));
 const wins=rows.filter(x=>x.net>0),losses=rows.filter(x=>x.net<0),net=rows.reduce((s,x)=>s+x.net,0);
 const winSum=wins.reduce((s,x)=>s+x.net,0),lossSum=Math.abs(losses.reduce((s,x)=>s+x.net,0));
 let curve=0,peak=0,maxDd=0;for(const t of rows){curve+=t.net;peak=Math.max(peak,curve);if(peak>0)maxDd=Math.max(maxDd,(peak-curve)/peak)}
 return {count:rows.length,wins:wins.length,losses:losses.length,winRate:rows.length?wins.length/rows.length:0,net,fees:rows.reduce((s,x)=>s+(Number(x.fees)||0),0),avgWin:wins.length?winSum/wins.length:0,avgLoss:losses.length?lossSum/losses.length:0,profitFactor:lossSum?winSum/lossSum:(winSum?Infinity:0),maxDd,best:rows.length?Math.max(...rows.map(x=>x.net)):0,worst:rows.length?Math.min(...rows.map(x=>x.net)):0};
}
function performanceMarkup(s){const pf=Number.isFinite(s.profitFactor)?s.profitFactor.toFixed(2):s.profitFactor===Infinity?"∞":"—";return [
 ["Kapanan işlem",s.count],["Kazanan / kaybeden",s.wins+" / "+s.losses],["Kazanma oranı",(s.winRate*100).toFixed(1)+"%"],["Toplam net K/Z",money(s.net)],["Toplam işlem ücreti",money(s.fees)],["Kâr faktörü",pf],["Ortalama kazanç",money(s.avgWin)],["Ortalama kayıp",money(-s.avgLoss)],["En iyi / en kötü",money(s.best)+" / "+money(s.worst)],["İşlem bazlı azami düşüş",(s.maxDd*100).toFixed(2)+"%"]
 ].map(x=>'<div class="detail"><small>'+x[0]+'</small><b>'+x[1]+'</b></div>').join("")}

function render(){
 renderMarkets();let eq=totalEquity(),pl=pnl(),closed=state.history.length,wins=state.history.filter(x=>x.net>0).length;
 const spotSample=candles["spot:btcusdt"], futSample=candles["futures:btcusdt"];
 const spotResult=spotSample&&window.CryptoBeastStrategy?window.CryptoBeastStrategy.analyze(spotSample,"spot",state.history,[],{},"BTCUSDT"):null;
 const futResult=futSample&&window.CryptoBeastStrategy?window.CryptoBeastStrategy.analyze(futSample,"futures",state.history,[],{},"BTCUSDT"):null;
 const describe=x=>x&&x.ready?(x.id+" · "+x.trades+" doğrulama işlemi · "+(x.winRate*100).toFixed(0)+"% kazanma · "+(x.netReturn*100).toFixed(2)+"% simüle getiri · "+(x.maxDrawdown*100).toFixed(2)+"% düşüş · "+x.validationSize+" doğrulama mumu · "+(x.learningTrades||0)+" gerçek sanal sonuç · "+(x.reason||"strateji değerlendiriliyor")):"Yeterli geçmiş veri henüz yok";
 const agentRows=Object.entries(agentStatus).filter(([k,v])=>v&&v.agents&&v.agents.length).slice(-10);
 const latestAgents=agentRows.length?agentRows.map(x=>x[1]).sort((x,y)=>(y.at||0)-(x.at||0))[0]:null;
 if($("agentSummary"))$("agentSummary").textContent=agentRows.length?agentRows.length+" piyasa/hesap değerlendirmesi · son karar "+(latestAgents.allowed?"ONAY":"BEKLE")+" · "+latestAgents.approved+"/"+latestAgents.total+" ajan onayı":"Ajanlar veri bekliyor";
 if($("agentDetails"))$("agentDetails").innerHTML=latestAgents?latestAgents.agents.map(x=>'<div class="item"><div><b>'+esc(x.name)+'</b><small>'+esc(x.reason)+'</small></div><b class="'+(x.ok?"green":"red")+'">'+(x.ok?"ONAY":"BEKLE")+'</b></div>').join(""):'<div class="muted">Piyasa verisi geldiğinde ajan kararları burada görünecek.</div>';
 if($("spotStrategyStatus"))$("spotStrategyStatus").textContent=spotResult&&spotResult.ready?spotResult.id:"Veri bekleniyor";
 if($("spotStrategyMetrics"))$("spotStrategyMetrics").textContent=describe(spotResult);
 if($("futuresStrategyStatus"))$("futuresStrategyStatus").textContent=futResult&&futResult.ready?futResult.id:"Veri bekleniyor";
 if($("futuresStrategyMetrics"))$("futuresStrategyMetrics").textContent=describe(futResult);
 const todayTrades=state.history.filter(x=>x.closed&&localDayOf(x.closed)===state.day);
 const weekStart=Date.now()-7*24*60*60*1000;
 const weekTrades=state.history.filter(x=>x.closed&&new Date(x.closed).getTime()>=weekStart);
 const sumNet=items=>items.reduce((n,x)=>n+(Number(x.net)||0),0);
 const spotToday=sumNet(todayTrades.filter(x=>x.kind==="spot")), futToday=sumNet(todayTrades.filter(x=>x.kind==="futures"));
 const dayNet=sumNet(todayTrades), weekNet=sumNet(weekTrades);
 if($("dailyReport"))$("dailyReport").textContent="Bugün "+money(dayNet)+" · "+todayTrades.length+" kapanan işlem · Spot "+money(spotToday)+" · Futures "+money(futToday);
 if($("weeklyReport"))$("weeklyReport").textContent="Son 7 gün "+money(weekNet)+" · "+weekTrades.length+" kapanan işlem · Kazanan "+weekTrades.filter(x=>x.net>0).length+" · Kaybeden "+weekTrades.filter(x=>x.net<0).length;
 const perf=performanceStats(state.history);
 if($("localPerformance"))$("localPerformance").innerHTML=performanceMarkup(perf);
 $("equity").textContent=money(eq);$("pnl").textContent=money(pl);$("pnl").className=pl>=0?"green":"red";
 $("spotBal").textContent=money(state.spot);$("futBal").textContent=money(state.futures);$("trades").textContent=closed;
 $("winrate").textContent=closed?(wins/closed*100).toFixed(1)+"%":"—";const openBadge=$("openCount");if(openBadge){openBadge.dataset.localCount=String(state.positions.length);openBadge.textContent="Cihaz: "+state.positions.length+" · Sunucu: "+(openBadge.dataset.remoteCount??"—");}
 $("positions").innerHTML=state.positions.length?state.positions.map(p=>{
  const sym=p.symbol.toLowerCase(),live=p.kind==="futures"?(markPrices[sym]||p.markPrice||prices["futures:"+sym]):(prices["spot:"+sym]||p.markPrice);
  const current=Number.isFinite(live)?live:p.entry,dir=p.side==="LONG"?1:-1;
  const floating=(current-p.entry)*p.qty*dir-(p.qty*current*FEE)-(p.fundingPaid||0);
  const pnlPct=p.notional>0?floating/p.notional*100:0;
  const liq=p.kind==="futures"&&window.CryptoBeastStrategy?window.CryptoBeastStrategy.estimatedLiquidationPrice(p):null;
  return `<div class="trade-card"><div class="trade-head"><div><b>${esc(p.symbol)} · ${p.side} · ${p.kind.toUpperCase()}</b><div class="note">${p.leverage}x kaldıraç · Açılış ${new Date(p.opened).toLocaleString("tr-TR")}</div></div><b class="${floating>=0?"green":"red"}">${money(floating)}<small>${pnlPct.toFixed(2)}%</small></b></div><div class="detail-grid">
   <div class="detail"><small>Giriş fiyatı</small><b>${priceText(p.entry)}</b></div><div class="detail"><small>Son / canlı fiyat</small><b>${priceText(current)}</b></div>
   <div class="detail"><small>Miktar</small><b>${Number(p.qty).toPrecision(7)}</b></div><div class="detail"><small>Nominal tutar</small><b>${money(p.notional)}</b></div>
   <div class="detail"><small>Kullanılan teminat</small><b>${money(p.margin)}</b></div><div class="detail"><small>İşlem ücreti</small><b>${money(p.fee)}</b></div>
   <div class="detail"><small>Stop-loss</small><b>${priceText(p.stop)}</b></div><div class="detail"><small>Take-profit</small><b>${priceText(p.take)}</b></div>
   <div class="detail"><small>Fonlama toplamı</small><b>${money(p.fundingPaid||0)}</b></div><div class="detail"><small>Tahmini tasfiye</small><b>${liq?"$"+Number(liq).toPrecision(7):"Spot / uygulanmaz"}</b></div>
  </div><p class="note">Strateji: ${esc(p.strategyId||"Belirtilmemiş")} · Fiyat akışı: ${feedIsFresh(p.kind,sym)?"Canlı":"Son bilinen fiyat"}</p></div>`;
 }).join(""):'<div class="empty-state">Bu cihaz hesabında açık pozisyon yok.</div>';
 $("history").innerHTML=state.history.length?state.history.map(p=>`<div class="trade-card"><div class="trade-head"><div><b>${esc(p.symbol)} · ${p.side} · ${p.kind.toUpperCase()}</b><div class="note">${p.opened?new Date(p.opened).toLocaleString("tr-TR"):"Açılış zamanı eski kayıtta yok"} → ${new Date(p.closed).toLocaleString("tr-TR")} · ${esc(p.reason||"Kapanış nedeni yok")}</div></div><b class="${p.net>=0?"green":"red"}">${money(p.net)}<small>${(Number(p.returnPct)||0)*100>=0?"+":""}${((Number(p.returnPct)||0)*100).toFixed(2)}%</small></b></div><div class="detail-grid">
  <div class="detail"><small>Referans giriş</small><b>${priceText(p.entry)}</b></div><div class="detail"><small>Gerçekleşen çıkış</small><b>${priceText(p.exit)}</b></div>
  <div class="detail"><small>Miktar</small><b>${Number(p.qty||0).toPrecision(7)}</b></div><div class="detail"><small>Nominal tutar</small><b>${money(p.notional||0)}</b></div>
  <div class="detail"><small>Brüt kâr/zarar</small><b>${money(p.gross||0)}</b></div><div class="detail"><small>Komisyon</small><b>${money(p.fees||0)}</b></div>
  <div class="detail"><small>Kayma maliyeti</small><b>${money(p.executionCosts||0)}</b></div>
  <div class="detail"><small>Fonlama</small><b>${money(p.fundingPaid||0)}</b></div><div class="detail"><small>Strateji</small><b>${esc(p.strategyId||"Eski kayıt")}</b></div>
 </div><p class="note">${esc(p.diagnosis||"İşlem sonrası analiz kaydı bulunmuyor.")}</p></div>`).join(""):'<div class="empty-state">Henüz kapanmış işlem yok.</div>';
}
$("toggle").onclick=()=>{running=!running;state.paused=!running;$("toggle").textContent=running?"Botu durdur":"Botu başlat";save();log(running?"Bot taramaya devam ediyor.":"Bot kullanıcı tarafından durduruldu.")};
$("reset").addEventListener("click",resetPaperAccount);
document.addEventListener("visibilitychange",()=>{if(document.hidden){save()}else{updateConn();render()}});
window.addEventListener("pagehide",save);
if("serviceWorker" in navigator && location.protocol.startsWith("http"))navigator.serviceWorker.register("./sw.js").catch(()=>{});
render();log("Paper engine hazır. Gerçek emir API'si uygulamada bulunmaz.");
connect("spot");connect("futures");setInterval(()=>{dayCheck();render()},3000);
})();