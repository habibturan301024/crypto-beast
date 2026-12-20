"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const agents = require("../agent-system.js");

test("research context treats flat prices as neutral RSI instead of overbought",()=>{
 const context=agents.captureContext(Array(20).fill(100),"LONG",{volatility:0.001});
 assert.equal(context.valid,true);
 assert.equal(context.rsi,50);
 assert.equal(context.rsiBucket,"mid");
});

// Extreme finite prices must not create a valid but non-finite trend bucket.
test("research context rejects overflowed moving-average calculations",()=>{
 const context=agents.captureContext(Array(60).fill(Number.MAX_VALUE),"LONG",{volatility:0.001});
 assert.equal(context.valid,false);
 assert.equal(context.trendBucket,"flat");
 assert.equal(context.rsi,50);
});

test("research context rejects overflowed RSI gain and loss accumulation",()=>{
 const closes=Array.from({length:60},(_,i)=>i%2?1:Number.MAX_VALUE/2);
 const context=agents.captureContext(closes,"LONG",{volatility:0.001});
 assert.equal(context.valid,false);
 assert.equal(context.rsi,50);
 assert.equal(context.rsiBucket,"mid");
});

test("research context marks malformed price samples invalid and excludes them from loss matching",()=>{
 const invalid=agents.captureContext([100,101,0,102],"LONG",{volatility:0.001});
 const valid=agents.captureContext(Array(20).fill(100),"LONG",{volatility:0.001});
 assert.equal(invalid.valid,false);
 assert.equal(invalid.rsi,50);
 assert.equal(agents.criticAgent({id:"research-A"},[{
  kind:"spot",strategyId:"research-A",returnPct:-0.01,net:-1,
  entryContext:{...invalid}
 },{kind:"spot",strategyId:"research-A",returnPct:-0.01,net:-1,entryContext:{...invalid}},
 {kind:"spot",strategyId:"research-A",returnPct:-0.01,net:-1,entryContext:{...invalid}},
 {kind:"spot",strategyId:"research-A",returnPct:-0.01,net:-1,entryContext:{...invalid}}],
 "spot",{entryContext:valid}).similarSamples,0);
});

test("coin scanner rejects a negative spread even with otherwise eligible liquidity",()=>{
 const closes=Array.from({length:100},(_,i)=>100+i*0.1);
 const base={eligible:true,snapshotAt:Date.now(),turnover24h:5000000,spreadPct:0.001};
 const valid=agents.scanCandidate(closes,"LONG",base);
 assert.equal(valid.ok,true);
 const invalid=agents.scanCandidate(closes,"LONG",{...base,spreadPct:-0.001});
 assert.equal(invalid.ok,false);
 assert.match(invalid.reason,/makası/);
});

test("coin scanner rejects malformed prices before volatility scoring",()=>{
 const closes=Array.from({length:100},(_,i)=>100+i*0.1);
 const base={eligible:true,snapshotAt:Date.now(),turnover24h:5000000,spreadPct:0.001};
 for(const bad of [0,-1,NaN,Infinity]){
  const prices=closes.slice();prices[90]=bad;
  const result=agents.scanCandidate(prices,"LONG",base);
  assert.equal(result.ok,false);
  assert.match(result.reason,/geçersiz veya pozitif olmayan/);
 }
});

test("coin scanner rejects overflowed log returns before scoring",()=>{
 const closes=Array(100).fill(100);
 closes[85]=1e-300;
 closes[86]=1e300;
 const quality={eligible:true,snapshotAt:Date.now(),turnover24h:5000000,spreadPct:0.001};
 const result=agents.scanCandidate(closes,"LONG",quality);
 assert.equal(result.ok,false);
 assert.equal(result.score,0);
 assert.match(result.reason,/Volatilite getirisi sayısal olarak hesaplanamadı/);
});

test("counter-thesis vetoes a long entry after persistent adverse movement", () => {
  const closes = Array.from({length:20}, (_, i) => 120 - i);
  const result = agents.counterThesisAgent(closes, "LONG");
  assert.equal(result.ok, false);
  assert.ok(result.adverseRatio >= 0.75);
  assert.match(result.reason, /veto edildi/);
});

test("counter-thesis fails closed when finite prices produce an overflowed ratio",()=>{
 const closes=Array.from({length:20},(_,i)=>i%2?Number.MAX_VALUE:Number.MIN_VALUE);
 const result=agents.counterThesisAgent(closes,"LONG");
 assert.equal(result.ok,false);
 assert.match(result.reason,/sayısal olarak hesaplanamadı/);
 const shortResult=agents.counterThesisAgent(closes,"SHORT");
 assert.equal(shortResult.ok,false);
 assert.match(shortResult.reason,/sayısal olarak hesaplanamadı/);
 const ordinary=agents.counterThesisAgent(Array.from({length:20},(_,i)=>100+i),"LONG");
 assert.equal(ordinary.ok,true,"finite ordinary price moves remain eligible for research");
});

test("counter-thesis fails closed when the price sample is too short", () => {
  const result = agents.counterThesisAgent([100, 101, 99], "LONG");
  assert.equal(result.ok, false);
  assert.match(result.reason, /yeterli/);
});

test("OHLCV anomaly gate vetoes a joint extreme volume and range spike", () => {
  const bars = Array.from({length:25}, (_, i) => ({
    open:100, high:100.5, low:99.5, close:100, volume:100,
    time:i
  }));
  bars[24] = {open:100, high:103, low:97, close:100, volume:1000, time:24};
  const result = agents.anomalyAgent(bars);
  assert.equal(result.ok, false);
  assert.ok(result.volumeRatio >= 8);
  assert.ok(result.rangeRatio >= 2.5);
});

test("OHLCV anomaly gate rejects missing or invalid candle data", () => {
  const bars = Array.from({length:25}, (_, i) => ({
    open:100, high:101, low:99, close:100, volume:100, time:i
  }));
  bars[24].volume = 0;
  const result = agents.anomalyAgent(bars);
  assert.equal(result.ok, false);
  assert.match(result.reason, /geçersiz/);
});

test("portfolio correlation gate fails closed when risk inputs are absent", () => {
  const result = agents.portfolioRiskAgent({});
  assert.equal(result.ok, false);
  assert.match(result.reason, /hesaplanamadı/);
});

test("risk agent fails closed on missing or hostile direct context",()=>{
 const profile={tooVolatile:false};
 for(const context of [null,undefined,0,"invalid"])
  assert.doesNotThrow(()=>agents.riskAgent(profile,context));
 for(const context of [null,undefined,0,"invalid"])
  assert.equal(agents.riskAgent(profile,context).ok,false);
 const hostile=new Proxy({}, {get(){throw new Error("blocked context access");}});
 assert.doesNotThrow(()=>agents.riskAgent(profile,hostile));
 assert.equal(agents.riskAgent(profile,hostile).ok,false);
 const revoked=Proxy.revocable({},{});revoked.revoke();
 assert.doesNotThrow(()=>agents.riskAgent(profile,revoked.proxy));
 assert.equal(agents.riskAgent(profile,revoked.proxy).ok,false);
});

test("risk agent fails closed on invalid or missing configured open-risk metrics",()=>{
 const profile={tooVolatile:false};
 const base={feedFresh:true,dailyStopped:false,sameMarketPosition:false};
 for(const context of [
  {openRiskPct:Infinity,maxOpenRiskPct:0.0105},
  {openRiskPct:NaN,maxOpenRiskPct:0.0105},
  {openRiskPct:-0.01,maxOpenRiskPct:0.0105},
  {openRiskPct:0.001,maxOpenRiskPct:NaN},
  {openRiskPct:0.001,maxOpenRiskPct:0}
 ]) assert.equal(agents.riskAgent(profile,{...base,...context}).ok,false);
 assert.equal(agents.riskAgent(profile,{...base,openRiskPct:0.001,maxOpenRiskPct:0.0105}).ok,true);
 assert.equal(agents.riskAgent(profile,base).ok,true,"legacy callers without optional metrics retain behavior");
});

test("portfolio correlation gate rejects negative and coerced risk metrics",()=>{
 for(const context of [
  {correlatedOpenRiskPct:-0.001,maxCorrelatedRiskPct:0.006},
  {correlatedOpenRiskPct:null,maxCorrelatedRiskPct:0.006},
  {correlatedOpenRiskPct:"0.001",maxCorrelatedRiskPct:0.006},
  {correlatedOpenRiskPct:0.001,maxCorrelatedRiskPct:"0.006"},
  {correlatedOpenRiskPct:0.001,maxCorrelatedRiskPct:null}
 ]) assert.equal(agents.portfolioRiskAgent(context).ok,false);
 assert.equal(agents.portfolioRiskAgent({correlatedOpenRiskPct:0,maxCorrelatedRiskPct:0.006}).ok,true);
 assert.equal(agents.portfolioRiskAgent({correlatedOpenRiskPct:0.001,maxCorrelatedRiskPct:0.006}).ok,true);
});

test("portfolio correlation gate blocks exposure at or above its cap", () => {
  const result = agents.portfolioRiskAgent({
    correlatedOpenRiskPct:0.006,
    maxCorrelatedRiskPct:0.006
  });
  assert.equal(result.ok, false);
});

test("skeptical auditor rejects fallback strategies even if metrics look strong", () => {
  const result = agents.skepticAgent({
    ready:true, fallback:true, qualityPass:true, trades:30,
    profitFactor:2, maxDrawdown:0.01, netReturn:0.1,
    sampleSize:2000, validationSize:200
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /varsayılan strateji/);
});

test("skeptical auditor accepts only a sufficiently evidenced validation sample", () => {
  const result = agents.skepticAgent({
    ready:true, fallback:false, qualityPass:true, trades:16,
    profitFactor:1.3, maxDrawdown:0.02, netReturn:0.01,
    sampleSize:1200, validationSize:100
  });
  assert.equal(result.ok, true);
});

test("skeptical auditor rejects coerced numeric evidence",()=>{
 const valid={ready:true,fallback:false,qualityPass:true,trades:16,
  profitFactor:1.3,maxDrawdown:0.02,netReturn:0.01,sampleSize:1200,validationSize:100};
 for(const field of ["trades","profitFactor","maxDrawdown","netReturn","sampleSize","validationSize"]){
  assert.equal(agents.skepticAgent({...valid,[field]:String(valid[field])}).ok,false,field+" must be a number");
 }
 assert.equal(agents.skepticAgent({...valid,maxDrawdown:false}).ok,false);
 assert.equal(agents.skepticAgent({...valid,profitFactor:new Number(1.3)}).ok,false);
 for(const qualityPass of ["true",1,{},null]){
  assert.equal(agents.skepticAgent({...valid,qualityPass}).ok,false,"quality approval must be explicit boolean true");
 }
 assert.equal(agents.skepticAgent({...valid,qualityPass:true}).ok,true);
 for(const trades of [15.5,Number.MAX_SAFE_INTEGER+1]) assert.equal(agents.skepticAgent({...valid,trades}).ok,false);
 for(const maxDrawdown of [-0.001,0.036]) assert.equal(agents.skepticAgent({...valid,maxDrawdown}).ok,false);
 for(const sampleSize of [1200.5,Number.MAX_SAFE_INTEGER+1]) assert.equal(agents.skepticAgent({...valid,sampleSize}).ok,false);
 assert.equal(agents.skepticAgent({...valid,validationSize:100.5}).ok,false);
});

test("skeptical auditor fails closed on hostile and revoked audit inputs",()=>{
 const hostile=new Proxy({}, {get(_target,key){if(key==="ready")throw new Error("blocked audit getter");return undefined;}});
 assert.doesNotThrow(()=>agents.skepticAgent(hostile));
 assert.equal(agents.skepticAgent(hostile).ok,false);
 const revoked=Proxy.revocable({},{});revoked.revoke();
 assert.doesNotThrow(()=>agents.skepticAgent(revoked.proxy));
 assert.equal(agents.skepticAgent(revoked.proxy).ok,false);
});
 
test("skeptical auditor requires own data properties for every audit field",()=>{
 const valid={ready:true,fallback:false,qualityPass:true,trades:16,
  profitFactor:1.3,maxDrawdown:0.02,netReturn:0.01,sampleSize:1200,validationSize:100};
 let getterCalls=0;
 const accessor={...valid};
 Object.defineProperty(accessor,"profitFactor",{get(){getterCalls++;return 1.3;}});
 assert.equal(agents.skepticAgent(accessor).ok,false);
 assert.equal(getterCalls,0);
 const inherited=Object.create(valid);
 assert.equal(agents.skepticAgent(inherited).ok,false);
 assert.equal(agents.skepticAgent(valid).ok,true);
});

test("historical critic vetoes repeated losses in the same market regime", () => {
  const context = {valid:true,side:"LONG", trendBucket:"weak", volatilityBucket:"normal", rsiBucket:"mid"};
  const history = Array.from({length:4}, () => ({
    kind:"spot", strategyId:"EMA test", returnPct:-0.01, net:-1,
    entryContext:{...context}
  }));
  const result = agents.criticAgent(
    {id:"EMA test"}, history, "spot", {entryContext:context}
  );
  assert.equal(result.ok, false);
  assert.equal(result.similarSamples, 4);
  assert.equal(result.similarLosses, 4);
});

test("historical critic ignores incomplete or unknown research context categories",()=>{
 const context={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const malformed=[
  {side:"LONG",trendBucket:"weak",volatilityBucket:"normal"},
  {side:"LONG",trendBucket:"unknown",volatilityBucket:"normal",rsiBucket:"mid"},
  {side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid",valid:false},
  {side:"BUY",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 ];
 const history=malformed.map(entryContext=>({kind:"spot",strategyId:"EMA test",returnPct:-0.01,net:-1,entryContext}));
 const result=agents.criticAgent({id:"EMA test"},history,"spot",{entryContext:context});
 assert.equal(result.ok,true);
 assert.equal(result.similarSamples,0);
});

test("historical critic excludes malformed net and impossible return records",()=>{
 const context={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const invalid=[
  {returnPct:-0.02},
  {net:NaN,returnPct:-0.02},
  {net:-1,returnPct:-1.2},
  {net:"-1",returnPct:-0.02}
 ].map(row=>({kind:"spot",strategyId:"EMA test",entryContext:context,...row}));
 const valid=Array.from({length:4},()=>({kind:"spot",strategyId:"EMA test",net:-1,returnPct:-0.01,entryContext:context}));
 const result=agents.criticAgent({id:"EMA test"},[...invalid,...valid],"spot",{entryContext:context});
 assert.equal(result.samples,4);
 assert.equal(result.similarSamples,4);
 assert.equal(result.similarLosses,4);
});

// Open positions are excluded while legacy closed records remain supported.
test("historical critic computes finite mean for maximum finite returns",()=>{
 const entryContext={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const history=Array.from({length:5},()=>({
  kind:"spot",strategyId:"critic-overflow",net:1,returnPct:Number.MAX_VALUE,entryContext
 }));
 const result=agents.criticAgent({id:"critic-overflow"},history,"spot",{entryContext});
 assert.equal(result.ok,true);
 assert.equal(result.ready,undefined);
 assert.equal(result.samples,5);
 assert.equal(result.averageReturn,Number.MAX_VALUE);
});

test("historical critic excludes explicitly open positions from research samples",()=>{
 const context={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const closed=Array.from({length:5},()=>({kind:"spot",strategyId:"EMA open-check",net:1,returnPct:0.01,entryContext:context}));
 const open=Array.from({length:8},()=>({kind:"spot",strategyId:"EMA open-check",positionClosed:false,net:-10,returnPct:-0.5,entryContext:context}));
 const result=agents.criticAgent({id:"EMA open-check"},[...open,...closed],"spot",{entryContext:context});
 assert.equal(result.samples,5);
 assert.equal(result.similarSamples,5);
 assert.equal(result.similarLosses??0,0);
 assert.equal(result.averageReturn,0.01);
});

test("historical critic uses recent positive outcomes without false regime matches", () => {
  const history = Array.from({length:5}, (_, i) => ({
    kind:"spot", strategyId:"EMA test", returnPct:0.002, net:1,
    entryContext:{side:"SHORT", trendBucket:"strong", volatilityBucket:"high", rsiBucket:"high"}
  }));
  const context = {valid:true,side:"LONG", trendBucket:"weak", volatilityBucket:"normal", rsiBucket:"mid"};
  const result = agents.criticAgent(
    {id:"EMA test"}, history, "spot", {entryContext:context}
  );
  assert.equal(result.ok, true);
  assert.equal(result.samples, 5);
  assert.equal(result.similarSamples, 0);
});

test("independent exchange agent fails closed on missing or stale price evidence",()=>{
 const missing=agents.crossExchangeAgent(null);
 assert.equal(missing.ok,false);
 assert.match(missing.reason,/Bağımsız borsa/);
 const stale=agents.crossExchangeAgent({crossExchangeValid:false,crossExchangeDivergencePct:0.001});
 assert.equal(stale.ok,false);
});

test("independent exchange agent accepts only verified divergence within 0.5 percent",()=>{
 const valid=agents.crossExchangeAgent({crossExchangeValid:true,crossExchangeDivergencePct:0.0049});
 assert.equal(valid.ok,true);
 const excessive=agents.crossExchangeAgent({crossExchangeValid:true,crossExchangeDivergencePct:0.0051});
 assert.equal(excessive.ok,false);
});

test("independent exchange agent rejects null or non-numeric divergence despite a valid flag",()=>{
 const missing=agents.crossExchangeAgent({crossExchangeValid:true,crossExchangeDivergencePct:null});
 assert.equal(missing.ok,false);
 const textValue=agents.crossExchangeAgent({crossExchangeValid:true,crossExchangeDivergencePct:"0.001"});
 assert.equal(textValue.ok,false);
});

test("execution auditor fails closed without fresh book depth or accepted partial fill",()=>{
 const missing=agents.executionAgent(null,null);
 assert.equal(missing.ok,false);
 const stale=agents.executionAgent({orderBook:{timestamp:Date.now()-16000,spreadPct:0.001,depthQuote:1000,requestLatencyMs:100}}, {accepted:true,fillRatio:1});
 assert.equal(stale.ok,false);
 const wide=agents.executionAgent({orderBook:{timestamp:Date.now(),spreadPct:0.003,depthQuote:1000,requestLatencyMs:100}}, {accepted:true,fillRatio:1});
 assert.equal(wide.ok,false);
 const shallow=agents.executionAgent({orderBook:{timestamp:Date.now(),spreadPct:0.001,depthQuote:1000,requestLatencyMs:100}}, {accepted:false,fillRatio:0.65});
 assert.equal(shallow.ok,false);
});

test("execution auditor rejects impossible simulated fill ratios above 100 percent",()=>{
 const market={orderBook:{timestamp:Date.now(),spreadPct:0.001,depthQuote:5000,requestLatencyMs:100}};
 for(const fillRatio of [1.000001,1.2,2]){
  const result=agents.executionAgent(market,{accepted:true,fillRatio});
  assert.equal(result.ok,false);
  assert.match(result.reason,/dolum/);
 }
 const full=agents.executionAgent(market,{accepted:true,fillRatio:1});
 assert.equal(full.ok,true);
});

test("execution auditor accepts fresh, narrow, sufficiently deep partial fills",()=>{
 const result=agents.executionAgent({orderBook:{timestamp:Date.now(),spreadPct:0.001,depthQuote:5000,requestLatencyMs:100}},
  {accepted:true,fillRatio:0.82});
 assert.equal(result.ok,true);
 assert.equal(result.fillRatio,0.82);
 const slow=agents.executionAgent({orderBook:{timestamp:Date.now(),spreadPct:0.001,depthQuote:5000,requestLatencyMs:5001}},
  {accepted:true,fillRatio:1});
 assert.equal(slow.ok,false);
});

test("performance analyst waits for ten closed strategy-specific paper trades",()=>{
 const decision={id:"mean-revert-A"};
 const completed=Array.from({length:9},(_,i)=>({
  kind:"spot",strategyId:decision.id,positionClosed:true,net:1,returnPct:0.01,closed:new Date(i*1000).toISOString()
 }));
 const partials=Array.from({length:20},(_,i)=>({
  kind:"spot",strategyId:decision.id,positionClosed:false,net:1,returnPct:0.01,closed:new Date((i+10)*1000).toISOString()
 }));
 const result=agents.performanceAnalyst(decision,[...completed,...partials],"spot");
 assert.equal(result.ok,true);
 assert.equal(result.ready,false);
 assert.equal(result.samples,9);
});

test("performance analyst vetoes mature negative, high-drawdown, and malformed strategy records",()=>{
 const decision={id:"trend-A"};
 const trades=Array.from({length:10},(_,i)=>({
  kind:"spot",strategyId:decision.id,net:i<5?1:-2,returnPct:i<5?0.01:-0.02,
  closed:new Date(i*1000).toISOString()
 }));
 const poor=agents.performanceAnalyst(decision,trades,"spot");
 assert.equal(poor.ok,false);
 assert.equal(poor.ready,true);
 const malformed=trades.map((trade,i)=>i===0?({...trade,returnPct:null}):trade);
 const invalid=agents.performanceAnalyst(decision,malformed,"spot");
 assert.equal(invalid.ok,false);
 assert.equal(invalid.invalidRecords,1);
});

test("performance analyst rejects numeric overflow in compounded research returns",()=>{
 const decision={id:"overflow-A"};
 const trades=Array.from({length:10},(_,i)=>({
  kind:"spot",strategyId:decision.id,net:1,returnPct:i<2?Number.MAX_VALUE:0,
  closed:new Date(i*1000).toISOString()
 }));
 const result=agents.performanceAnalyst(decision,trades,"spot");
 assert.equal(result.ok,false);
 assert.equal(result.ready,false);
 assert.match(result.reason,/taşma/);
});

test("performance analyst rejects overflowed profit-factor division",()=>{
 const decision={id:"profit-factor-overflow"};
 const trades=Array.from({length:10},(_,i)=>({
  kind:"spot",strategyId:decision.id,
  net:i===0?Number.MAX_VALUE:i===1?-Number.MIN_VALUE:0,
  returnPct:i===1?-0.001:0.01,
  closed:new Date(i*1000).toISOString()
 }));
 const result=agents.performanceAnalyst(decision,trades,"spot");
 assert.equal(result.ok,false);
 assert.equal(result.ready,false);
 assert.equal(result.samples,10);
 assert.match(result.reason,/kâr faktörü.*taşma/i);
});

test("performance analyst accepts mature positive paper outcomes within risk limits",()=>{
 const decision={id:"trend-B"};
 const trades=Array.from({length:10},(_,i)=>({
  kind:"futures",strategyId:decision.id,net:i<8?2:-1,returnPct:i<8?0.01:-0.005,
  closed:new Date(i*1000).toISOString()
 }));
 const result=agents.performanceAnalyst(decision,trades,"futures");
 assert.equal(result.ok,true);
 assert.equal(result.ready,true);
 assert.equal(result.samples,10);
 assert.ok(result.profitFactor>=1.1);
 assert.ok(result.maxDrawdown<=0.05);
});

test("regime research rejects malformed prices and unknown trade directions",()=>{
 const closes=Array.from({length:100},(_,i)=>100+i);
 const findRegime=(prices,side)=>agents.review({decision:{id:"regime-check",side},closes:prices,
  kind:"spot",history:[],profile:{volatility:0.001,tooVolatile:false},context:{}}).agents.find(agent=>agent.name==="Piyasa rejimi");
 const valid=findRegime(closes,"LONG");
 assert.equal(valid.ok,true);
 const malformed=closes.slice();malformed[90]="190";
 const invalidPrices=findRegime(malformed,"LONG");
 assert.equal(invalidPrices.ok,false);
 assert.match(invalidPrices.reason,/geçersiz/);
 const invalidSide=findRegime(closes,"BUY");
 assert.equal(invalidSide.ok,false);
 assert.match(invalidSide.reason,/geçerli yön/);
});

test("agent review exposes a complete and internally consistent decision count", () => {
  const result = agents.review({
    decision:null, closes:[], kind:"spot", history:[], profile:null, context:{}
  });
  assert.equal(result.allowed, false);
  assert.equal(result.total, result.agents.length);
  assert.equal(result.approved, result.agents.filter(agent => agent.ok).length);
  assert.ok(result.agents.length >= 8);
});

test("OHLCV anomaly gate rejects impossible candle geometry", () => {
  const bars = Array.from({length:25}, (_, i) => ({
    open:100, high:101, low:99, close:100, volume:100, time:i
  }));
  bars[24] = {open:100, high:99, low:101, close:100, volume:100, time:24};
  const result = agents.anomalyAgent(bars);
  assert.equal(result.ok, false);
  assert.match(result.reason, /geçersiz/);
});

test("OHLCV anomaly gate rejects candles whose close lies outside the range", () => {
  const bars = Array.from({length:25}, (_, i) => ({
    open:100, high:101, low:99, close:100, volume:100, time:i
  }));
  bars[24].close = 102;
  const result = agents.anomalyAgent(bars);
  assert.equal(result.ok, false);
  assert.match(result.reason, /geçersiz/);
});

test("anomaly agent rejects overflowed volume and range ratios",()=>{
 const bars=Array.from({length:25},()=>({open:100,high:101,low:99,close:100,volume:Number.MIN_VALUE}));
 bars[24]={open:100,high:101,low:99,close:100,volume:Number.MAX_VALUE};
 const result=agents.anomalyAgent(bars);
 assert.equal(result.ok,false);
 assert.match(result.reason,/sayısal olarak hesaplanamadı/);
 const ordinary=Array.from({length:25},()=>({open:100,high:101,low:99,close:100,volume:1000}));
 assert.equal(agents.anomalyAgent(ordinary).ok,true);
});

test("trade outcome review ignores untrusted coercible reason and net fields",()=>{
 const hostile={toString(){throw new Error("unexpected coercion")},valueOf(){throw new Error("unexpected coercion")}};
 assert.doesNotThrow(()=>agents.reviewOutcome({reason:Symbol("bad"),net:hostile}));
 assert.equal(agents.reviewOutcome({reason:Symbol("bad"),net:hostile}),
  "İşlem kaydı doğrulanamadı; net sonuç sayısal değil.");
 assert.equal(agents.reviewOutcome({reason:"",net:NaN}),
  "İşlem kaydı doğrulanamadı; net sonuç sayısal değil.");
 assert.match(agents.reviewOutcome({reason:"STOP triggered",net:-1}),/Stop-loss/);
 assert.equal(agents.reviewOutcome({reason:"STOP triggered",net:NaN}),
  "İşlem kaydı doğrulanamadı; net sonuç sayısal değil.");
 assert.equal(agents.reviewOutcome({reason:"LIQUIDATION",net:Infinity}),
  "İşlem kaydı doğrulanamadı; net sonuç sayısal değil.");
 assert.match(agents.reviewOutcome({reason:"",net:-1}),/Zarar/);
});

test("agent review fails closed when untrusted input getters throw",()=>{
 const hostile=new Proxy({}, {get(_target,key){
  if(key==="decision")throw new Error("blocked decision access");
  return undefined;
 }});
 assert.doesNotThrow(()=>agents.review(hostile));
 const result=agents.review(hostile);
 assert.equal(result.allowed,false);
 assert.equal(result.approved,0);
 assert.equal(result.agents[0].name,"Girdi doğrulayıcı");
 assert.equal(result.total,result.agents.length);
 assert.match(result.reason,/güvenli erişim/);
 const nestedHostile={decision:new Proxy({}, {get(_target,key){
  if(key==="side")throw new Error("blocked nested side access");
  return undefined;
 }}),context:{}};
 assert.doesNotThrow(()=>agents.review(nestedHostile));
 const nestedResult=agents.review(nestedHostile);
 assert.equal(nestedResult.allowed,false);
 assert.equal(nestedResult.agents[0].name,"Girdi doğrulayıcı");
});

test("trade outcome review fails closed without invoking accessor or inherited fields",()=>{
 let getterCalls=0;
 const hostileNet=new Proxy({}, {getOwnPropertyDescriptor(){throw new Error("blocked descriptor access");}});
 const hostileReason={net:1,get reason(){getterCalls++;throw new Error("blocked reason access");}};
 const inherited=Object.create({net:5,reason:"TAKE"});
 const expected="İşlem kaydı doğrulanamadı; alanlara güvenli erişim sağlanamadı.";
 assert.doesNotThrow(()=>agents.reviewOutcome(hostileNet));
 assert.equal(agents.reviewOutcome(hostileNet),expected);
 assert.equal(agents.reviewOutcome(hostileReason),expected);
 assert.equal(getterCalls,0);
 assert.equal(agents.reviewOutcome(inherited),expected);
 assert.match(agents.reviewOutcome({net:-1,reason:"STOP"}),/Stop-loss/);
});
 
test("agent review fails closed for revoked top-level and nested proxies",()=>{
 const top=Proxy.revocable({},{});top.revoke();
 assert.doesNotThrow(()=>agents.review(top.proxy));
 const topResult=agents.review(top.proxy);
 assert.equal(topResult.allowed,false);
 assert.equal(topResult.approved,0);
 assert.equal(topResult.total,1);
 assert.equal(topResult.agents[0].name,"Girdi doğrulayıcı");
 const nested=Proxy.revocable({},{});nested.revoke();
 const nestedResult=agents.review({decision:nested.proxy,context:{}});
 assert.equal(nestedResult.allowed,false);
 assert.equal(nestedResult.approved,0);
 assert.equal(nestedResult.total,1);
 assert.equal(nestedResult.agents[0].name,"Girdi doğrulayıcı");
});


test("historical critic ignores accessor and inherited evidence without invoking getters",()=>{
 const decision={id:"safe-history"};
 const context={entryContext:{valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}};
 const valid=Array.from({length:5},()=>({kind:"spot",strategyId:decision.id,net:1,returnPct:0.01}));
 let getterCalls=0;
 const accessor={kind:"spot",strategyId:decision.id,net:1,returnPct:0.01};
 Object.defineProperty(accessor,"returnPct",{get(){getterCalls++;return 0.01;}});
 const inherited=Object.create({kind:"spot",strategyId:decision.id,net:1,returnPct:0.01});
 const result=agents.criticAgent(decision,[accessor,inherited,...valid],"spot",context);
 assert.equal(getterCalls,0);
 assert.equal(result.samples,5);
 assert.equal(result.ok,true);
});

test("historical critic fails closed on hostile or revoked evidence proxies",()=>{
 const hostile=new Proxy({}, {getOwnPropertyDescriptor(){throw new Error("blocked history descriptor");}});
 assert.doesNotThrow(()=>agents.criticAgent({id:"safe-history"},[hostile],"spot",{entryContext:{}}));
 assert.equal(agents.criticAgent({id:"safe-history"},[hostile],"spot",{entryContext:{}}).ok,false);
 const revoked=Proxy.revocable({},{});revoked.revoke();
 assert.doesNotThrow(()=>agents.criticAgent({id:"safe-history"},[revoked.proxy],"spot",{entryContext:{}}));
 assert.equal(agents.criticAgent({id:"safe-history"},[revoked.proxy],"spot",{entryContext:{}}).ok,false);
});

test("historical critic rejects accessor-backed optional audit fields",()=>{
 let getterCalls=0;
 const trade={kind:"spot",strategyId:"safe-history",net:1,returnPct:0.01};
 Object.defineProperty(trade,"positionClosed",{get(){getterCalls++;return true;}});
 const result=agents.criticAgent({id:"safe-history"},[trade],"spot",{entryContext:{}});
 assert.equal(getterCalls,0);
 assert.equal(result.samples,0);
 assert.equal(result.ok,true);
});

test("historical critic rejects accessor-backed strategy and context metadata",()=>{
 let getterCalls=0;
 const decision={};Object.defineProperty(decision,"id",{get(){getterCalls++;return "safe-history";}});
 const context={};Object.defineProperty(context,"entryContext",{get(){getterCalls++;return {};}});
 const result=agents.criticAgent(decision,[],"spot",context);
 assert.equal(getterCalls,0);
 assert.equal(result.ok,false);
 assert.match(result.reason,/strateji/);
});


test("market analysis moving averages scan trailing windows without slice allocations", () => {
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const averageStart=source.indexOf("function average(");
 const averageEnd=source.indexOf("function regimeAgent(",averageStart);
 assert.ok(averageStart>=0&&averageEnd>averageStart);
 const averageImplementation=source.slice(averageStart,averageEnd);
 assert.ok(averageImplementation.includes("for(let i=start;i<start+n;i++)"));
 assert.ok(averageImplementation.includes("for(let i=start+n;i<end;i++)"));
 assert.ok(!averageImplementation.includes(".slice("));
 assert.ok(!averageImplementation.includes(".reduce("));
 for(const name of ["regimeAgent","signalAgent","scanCandidate","captureContext"]){
  const start=source.indexOf("function "+name+"(");
  const next=source.indexOf("\\n function ",start+10);
  const implementation=source.slice(start,next<0?source.length:next);
  assert.ok(!implementation.includes(".slice(-80)"),name+" should not copy the 80-sample trend window");
  assert.ok(!implementation.includes(".slice(-100)"),name+" should not copy the 100-sample trend window");
 }
 const closes=Array.from({length:160},(_,i)=>100+Math.sin(i/7)*1.5+i*0.04);
 const legacyEma=(values,period)=>{
  const k=2/(period+1);
  let value=values.slice(0,period).reduce((sum,item)=>sum+item,0)/period;
  for(let i=period;i<values.length;i++)value=values[i]*k+value*(1-k);
  return value;
 };
 const expectedFast=legacyEma(closes.slice(-80),20);
 const expectedSlow=legacyEma(closes.slice(-100),50);
 const context=agents.captureContext(closes,"LONG",{volatility:0.001});
 assert.equal(context.valid,true);
 assert.ok(Math.abs(context.trendStrength-(expectedFast-expectedSlow)/expectedSlow)<1e-12);
 const quality={eligible:true,snapshotAt:Date.now(),turnover24h:5000000,spreadPct:0.001};
 const candidate=agents.scanCandidate(closes,"LONG",quality);
 assert.ok(Math.abs(candidate.trendStrength-(expectedFast-expectedSlow)/expectedSlow)<1e-12);
});


test("coin scanner computes momentum and volatility with allocation-free rolling statistics",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function scanCandidate(");
 const end=source.indexOf("function counterThesisAgent(",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.ok(!implementation.includes(".slice("));
 assert.ok(!implementation.includes("const returns=[]"));
 assert.ok(!implementation.includes(".reduce("));
 const closes=Array.from({length:140},(_,i)=>100+Math.sin(i/5)*2+i*0.08);
 const quality={eligible:true,snapshotAt:Date.now(),turnover24h:6000000,spreadPct:0.001};
 const result=agents.scanCandidate(closes,"LONG",quality);
 const moves=closes.slice(-13);
 let aligned=0,total=0;
 for(let i=1;i<moves.length;i++){
  const move=moves[i]-moves[i-1];
  if(move!==0){total++;if(move>0)aligned++;}
 }
 const returns=[];
 for(let i=closes.length-20;i<closes.length;i++)returns.push(Math.log(closes[i]/closes[i-1]));
 const mean=returns.reduce((sum,value)=>sum+value,0)/returns.length;
 const legacyVolatility=Math.sqrt(returns.reduce((sum,value)=>sum+(value-mean)**2,0)/returns.length);
 assert.ok(Math.abs(result.momentumConsistency-(aligned/total))<1e-12);
 assert.ok(Math.abs(result.volatility-legacyVolatility)<1e-12);
 const malformed=closes.slice();malformed[malformed.length-1]=Infinity;
 assert.equal(agents.scanCandidate(malformed,"LONG",quality).ok,false);
});


test("counter-thesis scans the trailing twelve moves without allocating a slice",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function counterThesisAgent(");
 const end=source.indexOf("function crossExchangeAgent(",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.ok(!implementation.includes(".slice("));
 const closes=Array.from({length:40},(_,i)=>120+Math.sin(i/3)*2-i*0.15);
 for(const side of ["LONG","SHORT"]){
  const actual=agents.counterThesisAgent(closes,side);
  let adverse=0,observed=0,adverseMagnitude=0,totalMagnitude=0;
  for(let i=closes.length-12;i<closes.length;i++){
   const move=Math.log(closes[i]/closes[i-1]);
   if(Math.abs(move)<0.00001)continue;
   observed++;totalMagnitude+=Math.abs(move);
   if((side==="LONG"&&move<0)||(side==="SHORT"&&move>0)){
    adverse++;adverseMagnitude+=Math.abs(move);
   }
  }
  assert.equal(actual.observedMoves,observed);
  assert.equal(actual.adverseMoves,adverse);
  assert.ok(Math.abs(actual.adverseMagnitudeRatio-(totalMagnitude?adverseMagnitude/totalMagnitude:0))<1e-12);
 }
});


test("OHLCV anomaly analysis reuses one indexed scratch buffer for rolling medians",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function anomalyAgent(");
 const end=source.indexOf("function portfolioRiskAgent(",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.ok(!implementation.includes(".slice("));
 assert.ok(!implementation.includes(".map("));
 assert.ok(!implementation.includes(".some("));
 assert.equal((implementation.match(/new Array\(24\)/g)||[]).length,1);
 const bars=Array.from({length:40},(_,i)=>({
  open:100,high:100.4+(i%5)*0.1,low:99.6-(i%3)*0.1,
  close:100+(i%2)*0.1,volume:80+(i%7)*9,time:i
 }));
 bars[39]={open:100,high:103,low:97,close:100,volume:900,time:39};
 const actual=agents.anomalyAgent(bars);
 const sample=bars.slice(-25);
 const medianVolume=sample.slice(0,24).map(b=>b.volume).sort((a,b)=>a-b)[12];
 const medianRange=sample.slice(0,24).map(b=>(b.high-b.low)/b.close).sort((a,b)=>a-b)[12];
 assert.ok(Math.abs(actual.volumeRatio-sample[24].volume/medianVolume)<1e-12);
 assert.ok(Math.abs(actual.rangeRatio-(((sample[24].high-sample[24].low)/sample[24].close)/medianRange))<1e-12);
 const invalid=bars.slice();invalid[invalid.length-1].close=0;
 assert.equal(agents.anomalyAgent(invalid).ok,false);
});


test("performance analyst retains only the latest 30 strategy outcomes during one history scan",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function performanceAnalyst(");
 const end=source.indexOf("function skepticAgent(",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.ok(!implementation.includes(".filter("));
 assert.ok(!implementation.includes(".sort("));
 assert.ok(!implementation.includes(".slice("));
 assert.ok(implementation.includes("if(rows.length>30)rows.shift()"));
 const decision={id:"bounded-history"};
 const history=Array.from({length:1250},(_,i)=>({
  kind:i%4===0?"futures":"spot",strategyId:i%7===0?"other":decision.id,
  net:i%5===0?-0.1:1,returnPct:i%5===0?-0.001:0.001,
  closed:new Date((i*37)%1250*1000).toISOString()
 }));
 const expected=history.filter(t=>t&&t.kind==="spot"&&t.strategyId===decision.id&&t.positionClosed!==false)
  .sort((a,b)=>Date.parse(a.closed)-Date.parse(b.closed)).slice(-30);
 const expectedNet=expected.reduce((sum,t)=>sum+t.net,0);
 const result=agents.performanceAnalyst(decision,history,"spot");
 assert.equal(result.samples,30);
 assert.ok(Math.abs(result.net-expectedNet)<1e-12);
 const invalid=[...history,{kind:"spot",strategyId:decision.id,net:1,returnPct:0.01,closed:"invalid-date"}];
 const rejected=agents.performanceAnalyst(decision,invalid,"spot");
 assert.equal(rejected.ok,false);
 assert.equal(rejected.invalidRecords,1);
});


test("market context RSI scans the trailing fifteen closes without allocating a slice",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function captureContext(");
 const end=source.indexOf("function similarLoss(",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.ok(!implementation.includes(".slice("));
 assert.ok(implementation.includes("for(let i=Math.max(1,a.length-14);i<a.length;i++)"));
 const closes=Array.from({length:180},(_,i)=>100+Math.sin(i/4)*2+i*0.025);
 for(const prices of [closes,closes.slice(0,8)]){
  const recent=prices.slice(-15);
  let gains=0,losses=0;
  for(let i=1;i<recent.length;i++){
   const delta=recent[i]-recent[i-1];
   if(delta>0)gains+=delta;else losses-=delta;
  }
  const expected=gains===0&&losses===0?50:losses===0?100:100-100/(1+gains/losses);
  const actual=agents.captureContext(prices,"LONG",{volatility:0.001});
  assert.ok(Math.abs(actual.rsi-expected)<1e-12);
 }
 const flat=agents.captureContext(Array(20).fill(100),"LONG",{volatility:0.001});
 assert.equal(flat.rsi,50);
});


test("historical critic retains a bounded outcome window without intermediate history arrays",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function criticAgent(");
 const end=source.indexOf("function anomalyAgent(",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 for(const method of [".filter(",".map(",".slice(",".reduce("])assert.ok(!implementation.includes(method),method+" should not allocate history intermediates");
 assert.ok(implementation.includes("if(outcomes.length>=30)continue"));
 const decision={id:"bounded-critic"};
 const entryContext={side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid",valid:true};
 const history=Array.from({length:12000},(_,i)=>({
  kind:i%5===0?"futures":"spot",strategyId:i%11===0?"other":decision.id,
  net:i%7===0?-1:2,returnPct:i%7===0?-0.001:0.002,
  entryContext,positionClosed:i%13===0?false:true
 }));
 const legacy=history.filter(trade=>{
  if(!trade||typeof trade!=="object")return false;
  const row={};
  for(const key of ["kind","strategyId","positionClosed","net","returnPct","entryContext"]){
   const value=Object.getOwnPropertyDescriptor(trade,key)?.value;
   if(value!==undefined)row[key]=value;
  }
  return row.kind==="spot"&&row.strategyId===decision.id&&row.positionClosed!==false&&
   Number.isFinite(row.net)&&Number.isFinite(row.returnPct)&&row.returnPct>-1;
 }).slice(0,30);
 const expectedAverage=legacy.reduce((sum,trade)=>sum+trade.returnPct,0)/legacy.length;
 const result=agents.criticAgent(decision,history,"spot",{entryContext});
 assert.equal(result.samples,30);
 assert.equal(result.similarSamples,30);
 assert.ok(Math.abs(result.averageReturn-expectedAverage)<1e-12);
});


test("market analysis validates direction without allocating temporary side arrays",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 for(const fn of ["scanCandidate","captureContext"]){
  const start=source.indexOf("function "+fn+"(");
  const end=source.indexOf("\n function ",start+10);
  const implementation=source.slice(start,end<0?undefined:end);
  assert.ok(start>=0);
  assert.ok(!implementation.includes('["LONG","SHORT"]'),fn+" should not allocate a direction array");
  assert.ok(implementation.includes('side!=="LONG"&&side!=="SHORT"')||implementation.includes('(side==="LONG"||side==="SHORT")'));
 }
 const closes=Array.from({length:100},(_,i)=>100+i*0.1);
 const marketQuality={eligible:true,turnover24h:3000000,spreadPct:0.001,snapshotAt:Date.now()};
 const scan=agents.scanCandidate(closes,"LONG",marketQuality);
 assert.equal(scan.ok,true);
 assert.equal(agents.scanCandidate(closes,"SIDEWAYS",marketQuality).ok,false);
 assert.equal(agents.captureContext(closes,"SIDEWAYS",{volatility:0.001}).valid,false);
 assert.equal(agents.captureContext(closes,"LONG",{volatility:0.001}).valid,true);
});


test("market analysis validates full price history with indexed loops instead of every callbacks",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 for(const fn of ["scanCandidate","captureContext"]){
  const start=source.indexOf("function "+fn+"(");
  const end=source.indexOf("\n function ",start+10);
  const implementation=source.slice(start,end<0?undefined:end);
  assert.ok(start>=0);
  assert.ok(!implementation.includes(".every("),fn+" should avoid callback-based full-history validation");
  assert.ok(implementation.includes("for(let i=0;i<a.length;i++)")||implementation.includes("for(let i=0;valid&&i<a.length;i++)"));
 }
 const closes=Array.from({length:100},(_,i)=>100+i*0.1);
 const malformed=closes.slice();
 malformed[0]=0;
 const quality={eligible:true,turnover24h:3000000,spreadPct:0.001,snapshotAt:Date.now()};
 assert.equal(agents.scanCandidate(malformed,"LONG",quality).ok,false);
 assert.equal(agents.captureContext(malformed,"LONG",{volatility:0.001}).valid,false);
 assert.equal(agents.captureContext(closes,"LONG",{volatility:0.001}).valid,true);
});


test("market regime validates direction and prices with allocation-free scalar checks",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../agent-system.js"),"utf8");
 const start=source.indexOf("function regimeAgent(");
 const end=source.indexOf("\n function ",start+10);
 const implementation=source.slice(start,end<0?undefined:end);
 assert.ok(start>=0);
 assert.ok(!implementation.includes(".includes("));
 assert.ok(!implementation.includes(".every("));
 assert.ok(implementation.includes('(side!=="LONG"&&side!=="SHORT")'));
 assert.ok(implementation.includes("for(let i=0;i<closes.length;i++)"));
 const closes=Array.from({length:100},(_,i)=>100+i*0.2);
 assert.equal(agents.review({decision:{side:"LONG"},closes}).agents.find(agent=>agent.name==="Piyasa rejimi").ok,true);
 assert.equal(agents.review({decision:{side:"SHORT"},closes}).agents.find(agent=>agent.name==="Piyasa rejimi").ok,false);
 assert.equal(agents.review({decision:{side:"SIDEWAYS"},closes}).agents.find(agent=>agent.name==="Piyasa rejimi").ok,false);
 const malformed=closes.slice();
 malformed[0]=0;
 assert.equal(agents.review({decision:{side:"LONG"},closes:malformed}).agents.find(agent=>agent.name==="Piyasa rejimi").ok,false);
});

test("research context rejects missing, malformed, and accessor-backed volatility profiles",()=>{
 const closes=Array(20).fill(100);
 for(const profile of [{}, {volatility:-0.1}, {volatility:NaN}, {volatility:Infinity}]){
  const context=agents.captureContext(closes,"LONG",profile);
  assert.equal(context.valid,false);
  assert.equal(context.volatilityPct,0);
 }
 const accessor={};
 Object.defineProperty(accessor,"volatility",{get(){throw new Error("unsafe profile access");}});
 assert.doesNotThrow(()=>agents.captureContext(closes,"LONG",accessor));
 assert.equal(agents.captureContext(closes,"LONG",accessor).valid,false);
 const revoked=Proxy.revocable({},{});revoked.revoke();
 assert.doesNotThrow(()=>agents.captureContext(closes,"LONG",revoked.proxy));
 assert.equal(agents.captureContext(closes,"LONG",revoked.proxy).valid,false);
});


test("critic ignores unvalidated or accessor-backed historical market contexts",()=>{
 const decision={id:"strict-context"};
 const valid={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const invalid={side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const accessor={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal"};
 Object.defineProperty(accessor,"rsiBucket",{get(){throw new Error("unsafe context");}});
 const rows=[invalid,accessor,{...valid,valid:false}].map(entryContext=>({
  kind:"spot",strategyId:decision.id,net:-1,returnPct:-0.01,entryContext
 }));
 const result=agents.criticAgent(decision,rows,"spot",{entryContext:valid});
 assert.equal(result.ok,true);
 assert.equal(result.similarSamples,0);
});
test("critic rejects accessor-backed current learning context even with positive history",()=>{
 let getterCalls=0;
 const context={};
 Object.defineProperty(context,"entryContext",{get(){getterCalls++;return {valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};}});
 const history=Array.from({length:5},()=>({kind:"spot",strategyId:"strict-current-context",net:1,returnPct:0.01}));
 const result=agents.criticAgent({id:"strict-current-context"},history,"spot",context);
 assert.equal(getterCalls,0);
 assert.equal(result.ok,false);
 assert.equal(result.ready,false);
 assert.match(result.reason,/güvenli erişim/);
});

test("historical critic rejects missing current context when research history is sufficient",()=>{
 const history=Array.from({length:5},()=>({
  kind:"spot",strategyId:"missing-current-context",net:1,returnPct:0.01,
  entryContext:{valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 }));
 const missing=agents.criticAgent({id:"missing-current-context"},history,"spot",{});
 assert.equal(missing.ok,false);
 assert.equal(missing.ready,false);
 assert.equal(missing.samples,5);
 assert.match(missing.reason,/Güncel öğrenme bağlamı eksik veya geçersiz/);
 const invalid=agents.criticAgent({id:"missing-current-context"},history,"spot",{
  entryContext:{side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 });
 assert.equal(invalid.ok,false);
 const malformed=agents.criticAgent({id:"missing-current-context"},history,"spot",{
  entryContext:{valid:true,side:"SIDEWAYS",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 });
 assert.equal(malformed.ok,false);
 assert.equal(malformed.ready,false);
});

test("historical critic computes finite online mean without overflowing large valid returns",()=>{
 const history=Array.from({length:5},()=>({
  kind:"spot",strategyId:"large-finite-returns",net:1,returnPct:1e308,
  entryContext:{valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 }));
 const result=agents.criticAgent({id:"large-finite-returns"},history,"spot",{
  entryContext:{valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 });
 assert.equal(result.ok,true);
 assert.equal(result.samples,5);
 assert.equal(result.averageReturn,1e308);
});

test("historical critic rejects accessor-backed current context fields without invoking getters",()=>{
 let getterCalls=0;
 const entryContext={valid:true,trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 Object.defineProperty(entryContext,"side",{get(){getterCalls++;return "LONG";}});
 const history=Array.from({length:5},()=>({
  kind:"spot",strategyId:"accessor-current-context",net:1,returnPct:0.01,
  entryContext:{valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"}
 }));
 const result=agents.criticAgent({id:"accessor-current-context"},history,"spot",{entryContext});
 assert.equal(getterCalls,0);
 assert.equal(result.ok,false);
 assert.equal(result.ready,false);
 assert.equal(result.samples,5);
});


test("historical critic rejects missing or empty market kind instead of matching untyped history",()=>{
 const decision={id:"missing-kind"};
 const entryContext={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const history=Array.from({length:5},()=>({strategyId:decision.id,net:1,returnPct:0.01,entryContext}));
 for(const kind of [undefined,""]){
  const result=agents.criticAgent(decision,history,kind,{entryContext});
  assert.equal(result.ok,false);
  assert.equal(result.ready,false);
  assert.equal(result.samples,0);
  assert.match(result.reason,/geçerli piyasa türü/);
 }
 const valid=agents.criticAgent(decision,history.map(row=>({...row,kind:"spot"})),"spot",{entryContext});
 assert.equal(valid.samples,5);
});


test("historical critic rejects whitespace-only market kind",()=>{
 const decision={id:"whitespace-kind"};
 const entryContext={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const history=Array.from({length:5},()=>({kind:"spot",strategyId:decision.id,net:1,returnPct:0.01,entryContext}));
 const result=agents.criticAgent(decision,history,"   ",{entryContext});
 assert.equal(result.ok,false);
 assert.equal(result.ready,false);
 assert.equal(result.samples,0);
 assert.match(result.reason,/geçerli piyasa türü/);
});


test("historical critic normalizes surrounding whitespace in market kind",()=>{
 const decision={id:"trimmed-kind"};
 const entryContext={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const history=Array.from({length:5},()=>({kind:"spot",strategyId:decision.id,net:1,returnPct:0.01,entryContext}));
 const result=agents.criticAgent(decision,history,"  spot  ",{entryContext});
 assert.equal(result.ok,true);
 assert.equal(result.samples,5);
 assert.equal(result.averageReturn,0.01);
});


test("historical critic normalizes whitespace in stored market kind",()=>{
 const decision={id:"trimmed-history-kind"};
 const entryContext={valid:true,side:"LONG",trendBucket:"weak",volatilityBucket:"normal",rsiBucket:"mid"};
 const history=Array.from({length:5},()=>({kind:"  spot  ",strategyId:decision.id,net:1,returnPct:0.01,entryContext}));
 const result=agents.criticAgent(decision,history,"spot",{entryContext});
 assert.equal(result.ok,true);
 assert.equal(result.samples,5);
 assert.equal(result.averageReturn,0.01);
});
