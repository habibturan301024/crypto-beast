const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("../strategy-engine.js");

test("paper runner allocates a partial exit proportionally and preserves the open remainder",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const position={id:"spot-BTCUSDT",kind:"spot",symbol:"BTCUSDT",side:"LONG",qty:10,notional:1000,
  margin:1000,initialMargin:1000,fee:1,fundingPaid:0,entry:100,referenceEntryPrice:99,
  entryCostBreakdown:{slippage:0.3,spread:0.5,impact:0.2},riskBudgetCash:10,opened:new Date(1).toISOString(),leverage:1};
 const state={spot:0,futures:0,positions:[position],history:[],auditTrail:[],lastClosedCandle:{}};
 const trade=Paper.recordClose(state,position,105,"Partial stop",0,123,{spreadRate:0.001,impactRate:0.001},4);
 assert.equal(trade.qty,4);
 assert.equal(trade.notional,400);
 const partialExitFee=trade.fees-0.4;
 assert.ok(Math.abs(state.spot-(400+trade.realizedGross-partialExitFee))<1e-9,
  "partial close must release only its proportional margin and realize net execution PnL");
 assert.equal(position.qty,6);
 assert.equal(position.notional,600);
 assert.equal(position.margin,600);
 assert.equal(position.initialMargin,600);
 assert.ok(Math.abs(position.fee-0.6)<1e-9);
 assert.ok(Math.abs(position.riskBudgetCash-6)<1e-9);
 assert.equal(state.positions.length,1);
 assert.equal(state.history.length,0);
 assert.equal(state.auditTrail.length,1);
 // Simulate a persisted partial position created before weighted exit totals were added.
 delete position.realizedTotals.exitQtyValue;
 delete position.realizedTotals.exitReferenceQtyValue;
 const finalTrade=Paper.recordClose(state,position,106,"Final close",0,124,{spreadRate:0.001,impactRate:0.001});
 assert.equal(finalTrade.positionClosed,true);
 assert.equal(finalTrade.qty,10);
 assert.equal(finalTrade.notional,1000);
 assert.ok(Math.abs(state.spot-(1000+finalTrade.realizedGross-(finalTrade.fees-1)))<1e-9,
  "cumulative wallet balance must reconcile to released margin, realized PnL and exit fees");
 assert.equal(finalTrade.positionId,position.id);
 assert.ok(Math.abs(finalTrade.returnPct-finalTrade.net/finalTrade.notional)<1e-12);
 assert.ok(Math.abs(finalTrade.exit-((105*(1-0.0023)*4)+(106*(1-0.0023)*6))/10)<1e-10,
  "terminal execution price must be quantity-weighted across partial and final exits");
 assert.ok(Math.abs(finalTrade.exitReference-(105*4+106*6)/10)<1e-10,
  "terminal reference price must be quantity-weighted across all exit slices");
 assert.ok(Math.abs(finalTrade.realizedGross-(finalTrade.exit-finalTrade.entryFill)*finalTrade.qty)<1e-8);
 assert.ok(Math.abs(finalTrade.gross-(finalTrade.exitReference-finalTrade.entry)*finalTrade.qty)<1e-8);
 assert.equal(state.positions.length,0);
 assert.equal(state.history.length,1);
 assert.equal(state.auditTrail.length,2);
 assert.equal(Paper.verifyAuditTrail(state.auditTrail).valid,true);
 const tampered=state.auditTrail.map(x=>({...x,trade:{...x.trade}}));
 tampered[0].trade.net+=0.01;
 assert.equal(Paper.verifyAuditTrail(tampered).valid,false,
  "audit chain must detect a modified partial-exit record");
});

test("dashboard labels open positions whose exits are waiting for executable liquidity",()=>{
 const fs=require("node:fs");
 const dashboard=fs.readFileSync(require("node:path").join(__dirname,"../server-status.js"),"utf8");
 assert.match(dashboard,/Çıkış bekliyor/);
 assert.match(dashboard,/p\.pendingExit\.reason/);
});

test("paper runner defers stop execution when no fresh executable order book exists",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const position={id:"spot-BTCUSDT",kind:"spot",symbol:"BTCUSDT",side:"LONG",qty:10,notional:1000,
  margin:1000,initialMargin:1000,fee:1,fundingPaid:0,entry:100,referenceEntryPrice:100,
  stop:95,take:110,entryCostBreakdown:{slippage:0,spread:0,impact:0},riskBudgetCash:10,
  opened:new Date(1).toISOString(),leverage:1};
 const state={spot:0,futures:0,positions:[position],history:[],auditTrail:[],lastClosedCandle:{}};
 const candle={time:Date.now()-300000,open:100,high:102,low:94,close:96,quoteVolume:100000};
 Paper.updatePosition(state,position,candle,null);
 assert.equal(state.history.length,0);
 assert.equal(state.positions.length,1);
 assert.equal(position.qty,10);
 assert.equal(position.markPrice,96);
 assert.ok(Number.isFinite(position.unrealized));
 assert.equal(position.pendingExit.reason,"Stop-loss");
 const now=Date.now();
 const book={timestamp:now,midPrice:100,spreadPct:0.02,
  bids:[{price:99,quoteNotional:400}],asks:[{price:101,quoteNotional:1000}]};
 Paper.updatePosition(state,position,{...candle,time:now-300000},{orderBook:book,spreadPct:0.02});
 assert.equal(state.history.length,0);
 assert.equal(state.auditTrail.length,1);
 assert.ok(state.auditTrail[0].trade.qty>3.9&&state.auditTrail[0].trade.qty<4.1);
 assert.ok(position.qty>5.9&&position.qty<6.1);
 assert.equal(position.pendingExit.reason,"Stop-loss");
});

test("paper runner executes only available order book depth on partial position exits",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const now=Date.now();
 const position={id:"spot-ETHUSDT",kind:"spot",symbol:"ETHUSDT",side:"LONG",qty:10,notional:1000,
  margin:1000,initialMargin:1000,fee:1,fundingPaid:0,entry:100,referenceEntryPrice:100,
  entryCostBreakdown:{slippage:0.3,spread:0.5,impact:0.2},riskBudgetCash:10,opened:new Date(1).toISOString(),leverage:1};
 const state={spot:0,futures:0,positions:[position],history:[],auditTrail:[],lastClosedCandle:{}};
 const book={timestamp:now,midPrice:100,spreadPct:0.02,
  bids:[{price:99,quoteNotional:400}],asks:[{price:101,quoteNotional:1000}]};
 const candle={time:now-300000,close:95};
 const trade=Paper.executePaperExit(state,position,95,"Stop-loss",candle,{orderBook:book},{spreadRate:0.01,impactRate:0.001});
 assert.ok(trade.qty>3.9&&trade.qty<4.2);
 assert.ok(position.qty>5.8&&position.qty<6.1);
 assert.equal(state.positions.length,1);
 assert.equal(state.history.length,0);
 assert.equal(state.auditTrail.length,1);
});

test("paper runner uses timestamped order book depth and cancels unfilled entry remainder",()=>{
 const fs=require("node:fs");
 const source=fs.readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 assert.match(source,/\/api\/v5\/market\/books\?instId=/);
 assert.match(source,/\/api\/v5\/public\/instruments\?instType=SWAP/);
 assert.match(source,/api\.binance\.com\/api\/v3\/ticker\/bookTicker/);
 assert.match(source,/fapi\.binance\.com\/fapi\/v1\/ticker\/bookTicker/);
 assert.match(source,/Number\(row\.bidPrice\)/);
 assert.match(source,/Number\(row\.askPrice\)/);
 assert.match(source,/Binance best bid\/ask midpoint/);
 assert.match(source,/crossExchangeDivergencePct<=0\.005/);
 assert.match(source,/marketQuality\.crossExchangeValid===true/);
 assert.match(source,/Strategy\.simulateBookFill\(orderBook,decision\.side,estimatedOrderNotional,Date\.now\(\),0\.8,candle\.time\+CANDLE_MS,60000\)/);
 assert.match(source,/executionFill && executionFill\.accepted/);
 assert.match(source,/bookContemporaneous/);
 assert.match(source,/executionWarnings/);
 assert.match(source,/requestLatencyMs:Date\.now\(\)-requestStartedAt/);
 assert.match(source,/researchCandidates:Array\.isArray\(decision\.researchCandidates\)/);
 assert.match(source,/executionFill, entryContext/);
 const engineSource=fs.readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(engineSource,/researchCandidates:researchRankings\.map/);
 const dashboard=fs.readFileSync(require("node:path").join(__dirname,"../server-status.js"),"utf8");
 assert.match(dashboard,/veri RTT/);
 assert.match(dashboard,/referans yaş/);
 assert.match(dashboard,/Emir defteri/);
 assert.match(dashboard,/topResearchCandidates/);
 assert.match(dashboard,/selectedResearchCandidate/);
 assert.match(dashboard,/agentDetails/);
 assert.match(dashboard,/esc\(agent\.reason\)/);
 const html=fs.readFileSync(require("node:path").join(__dirname,"../index.html"),"utf8");
 assert.match(html,/id="agentDetails"/);
 assert.match(html,/id="profitabilityEvidence"/);
 assert.match(dashboard,/function renderForwardEvidence/);
 assert.match(dashboard,/Hash zinciri doğrulandı/);
});

test("engine exposes trend, range and volatility-breakout research variants", () => {
  assert.equal(engine.configs.length, 15);
  assert.equal(engine.configs.filter(x => !x.mode || x.mode === "trend").length, 9);
  assert.equal(engine.configs.filter(x => x.mode === "range").length, 3);
  assert.equal(engine.configs.filter(x => x.mode === "breakout").length, 3);
  assert.ok(engine.configs.every(x => x.fast < x.slow));
});

test("order book simulator prices a marketable buy across multiple ask levels",()=>{
 const now=100000;
 const book={timestamp:now,bids:[{price:99,quoteNotional:1000}],asks:[
  {price:101,quoteNotional:40},{price:102,quoteNotional:100}
 ]};
 const fill=engine.simulateBookFill(book,"LONG",80,now);
 assert.equal(fill.accepted,true);
 assert.equal(fill.filledNotional,80);
 assert.ok(fill.averagePrice>101&&fill.averagePrice<102);
 assert.equal(fill.levelsUsed,2);
 assert.equal(fill.fillRatio,1);
 assert.ok(fill.impactRate>0);
});

test("order book simulator records partial fills and cancels the remainder",()=>{
 const now=100000;
 const book={timestamp:now,bids:[{price:99,quoteNotional:100}],asks:[
  {price:101,quoteNotional:60}
 ]};
 const fill=engine.simulateBookFill(book,"LONG",100,now,0.5);
 assert.equal(fill.accepted,true);
 assert.equal(fill.filledNotional,60);
 assert.equal(fill.cancelledNotional,40);
 assert.equal(fill.fillRatio,0.6);
 assert.match(fill.reason,/Partial fill/);
});

test("order book simulator fails closed on stale, crossed, and shallow books",()=>{
 const now=100000;
 const valid={timestamp:now,bids:[{price:99,quoteNotional:100}],asks:[{price:101,quoteNotional:100}]};
 assert.equal(engine.simulateBookFill({...valid,timestamp:now-15001},"LONG",50,now).accepted,false);
 assert.equal(engine.simulateBookFill({...valid,bids:[{price:102,quoteNotional:100}]},"LONG",50,now).accepted,false);
 assert.equal(engine.simulateBookFill(valid,"LONG",100,now).accepted,true);
 assert.equal(engine.simulateBookFill(valid,"LONG",100,now,0.95).accepted,true);
 assert.equal(engine.simulateBookFill({...valid,asks:[{price:101,quoteNotional:20}]},"LONG",100,now,0.8).accepted,false);
 assert.equal(engine.simulateBookFill(valid,"LONG",50,now,0.8,now-60001).accepted,false);
 assert.equal(engine.simulateBookFill(valid,"LONG",50,now,0.8,now-1000).accepted,true);
});

test("order book simulator rejects future snapshots and malformed order sizes",()=>{
 const now=100000;
 const book={timestamp:now+1,bids:[{price:99,quoteNotional:100}],asks:[{price:101,quoteNotional:100}]};
 assert.equal(engine.simulateBookFill(book,"LONG",50,now).accepted,false);
 assert.equal(engine.simulateBookFill(book,"LONG",0,now).accepted,false);
 assert.equal(engine.simulateBookFill(book,"BUY",50,now).accepted,false);
});

test("range breakout candidates use only the prior range and require a confirmed compression regime",()=>{
 const config=engine.configs.find(x=>x.mode==="breakout");
 assert.ok(config);
 const prior=Array.from({length:120},(_,i)=>100+(i%2?0.1:-0.1));
 assert.equal(engine.classifyMarketRegime(prior),"range");
 const long=[...prior,100.6];
 assert.equal(engine.signalAt(long,long.length-1,config,"spot"),"LONG");
 const short=[...prior,99.4];
 assert.equal(engine.signalAt(short,short.length-1,config,"futures"),"SHORT");
 const noBreakout=[...prior,100.15];
 assert.equal(engine.signalAt(noBreakout,noBreakout.length-1,config,"futures"),null);
 const trending=Array.from({length:120},(_,i)=>100+i*0.1);
 const falseBreakout=[...trending,trending[trending.length-1]+1];
 assert.notEqual(engine.classifyMarketRegime(trending),"range");
 assert.equal(engine.signalAt(falseBreakout,falseBreakout.length-1,config,"futures"),null);
});

test("analysis waits for sufficient history", () => {
  const result = engine.analyze(Array.from({length: 79}, (_, i) => 100 + i), "spot");
  assert.equal(result.ready, false);
  assert.equal(result.side, null);
});


test("EMA seed computes its initial mean without allocating a sliced array", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function ema(a, n)");
  const end = source.indexOf("\n  function rsi(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /let seedSum = 0;\s*for \(let i = 0; i < n; i\+\+\) seedSum \+= a\[i\];\s*let v = seedSum \/ n;/);
  assert.doesNotMatch(implementation, /a\.slice\(0,\s*n\)/);
});

test("flat market produces finite, non-trading backtest metrics", () => {
  const closes = Array.from({length: 180}, () => 100);
  const stats = engine.backtest(closes, engine.configs[1], "futures");
  assert.equal(stats.trades, 0);
  assert.equal(stats.netReturn, 0);
  assert.equal(stats.maxDrawdown, 0);
  assert.ok(Number.isFinite(stats.score) || stats.score === -Infinity);
});

test("flat-market strategy remains blocked until the deep research window is available", () => {
  const result = engine.analyze(Array.from({length: 180}, () => 100), "futures");
  assert.equal(result.ready, false);
  assert.equal(result.side, null);
  assert.equal(result.requiredSample, 1200);
});

test("trend continuation signal logic does not require a fresh EMA crossover", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /fast > slow && a\[i\] >= fast/);
  assert.doesNotMatch(source, /pf <= ps && fast > slow/);
});


test("strategy learning scales its adjustment down for small historical samples", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const makeHistory = count => engine.configs.flatMap(config =>
    Array.from({length:count}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:0.02,
      closed:new Date(Date.UTC(2026,1,i+1)).toISOString()
    }))
  );
  const small = engine.analyze(closes, "futures", makeHistory(5));
  const full = engine.analyze(closes, "futures", makeHistory(20));
  assert.equal(small.ready, true);
  assert.equal(full.ready, true);
  for (const candidate of small.researchCandidates) {
    assert.equal(candidate.learningTrades, 5);
    assert.equal(candidate.learningConfidence, 0.25);
    assert.ok(Math.abs(candidate.learningAdjustment - 0.5) < 1e-12);
  }
  for (const candidate of full.researchCandidates) {
    assert.equal(candidate.learningTrades, 20);
    assert.equal(candidate.learningConfidence, 1);
    assert.ok(Math.abs(candidate.learningAdjustment - 2) < 1e-12);
  }
});

test("strategy learning ranks candidates using the most recent 20 closed outcomes", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => [
    ...Array.from({length:5}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:0.02,
      closed:new Date(Date.UTC(2026,1,i+1)).toISOString()
    })),
    ...Array.from({length:20}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:-0.01,
      closed:new Date(Date.UTC(2026,0,i+1)).toISOString()
    }))
  ]);
  const result = engine.analyze(closes, "futures", history);
  assert.equal(result.ready, true);
  assert.ok(result.researchCandidates.length > 0);
  for (const candidate of result.researchCandidates) {
    assert.equal(candidate.learningTrades, 20);
    assert.ok(Math.abs(candidate.learningAvgReturn - (-0.0025)) < 1e-12,
      "learning adjustment must use the newest 20 outcomes in newest-first history order");
  }
});

test("strategy learning orders valid closed outcomes by timestamp and ignores invalid timestamps", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => [
    ...Array.from({length:25}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:i >= 5 ? 0.01 : -0.02,
      closed:new Date(Date.UTC(2026,0,i+1)).toISOString()
    })).reverse(),
    {kind:"futures", strategyId:config.id, returnPct:0.9, closed:"not-a-date"}
  ]);
  const result = engine.analyze(closes, "futures", history);
  assert.equal(result.ready, true);
  assert.ok(result.researchCandidates.length > 0);
  for (const candidate of result.researchCandidates) {
    assert.equal(candidate.learningTrades, 20);
    assert.ok(Math.abs(candidate.learningAvgReturn - 0.01) < 1e-12,
      "learning must use the 20 newest valid closed timestamps, independent of input order");
  }
});

test("strategy learning limits the influence of isolated extreme returns", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => [
    ...Array.from({length:19}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:0.01,
      closed:new Date(Date.UTC(2026,1,i+1)).toISOString()
    })),
    {kind:"futures", strategyId:config.id, returnPct:1000,
      closed:new Date(Date.UTC(2026,2,1)).toISOString()}
  ]);
  const result = engine.analyze(closes, "futures", history);
  assert.equal(result.ready, true);
  assert.ok(result.researchCandidates.length > 0);
  for (const candidate of result.researchCandidates) {
    assert.equal(candidate.learningTrades, 20);
    assert.ok(candidate.learningAvgReturn < 0.02,
      "a single extreme return must not dominate the robust learning average");
    assert.ok(candidate.learningAvgReturn >= 0.01,
      "winsorization must preserve the central return level");
  }
});

test("strategy learning ignores duplicate closed trade records before selecting the latest 20", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => {
    const outcomes = Array.from({length:20}, (_,i) => ({
      id:`trade-${config.id}-${i}`, symbol:"BTCUSDT", kind:"futures",
      strategyId:config.id, side:"long", qty:1, entryFill:100+i, exit:101+i,
      opened:new Date(Date.UTC(2026,0,i+1)).toISOString(),
      closed:new Date(Date.UTC(2026,1,i+1)).toISOString(), returnPct:0.01
    }));
    return [...outcomes, {...outcomes[19], returnPct:-0.9}];
  });
  const result = engine.analyze(closes, "futures", history);
  assert.equal(result.ready, true);
  assert.ok(result.researchCandidates.length > 0);
  for (const candidate of result.researchCandidates) {
    assert.equal(candidate.learningTrades, 20);
    assert.ok(Math.abs(candidate.learningAvgReturn - 0.01) < 1e-12,
      "duplicate records must not overweight a closed trade outcome");
  }
});

test("analysis reports a large independent out-of-sample validation window", () => {
  const closes = Array.from({length: 1800}, (_, i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const result = engine.analyze(closes, "futures");
  assert.equal(result.ready, true);
  assert.equal(result.validationSize, 720);
  assert.equal(result.validationStart, 1080);
  assert.equal(result.sampleSize, 1800);
  assert.ok(result.costStress);
  assert.ok(Array.isArray(result.costStress.scenarios));
  assert.ok(Array.isArray(result.researchCandidates));
  assert.ok(result.researchCandidates.length>=8);
  assert.equal(result.researchCandidates.filter(candidate=>candidate.selected).length,1);
});

test("paper risk protections and equity accounting remain explicit", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /function riskAllowsEntry\(\)/);
  assert.doesNotMatch(app, /today>=4/);
  assert.match(app, /function dailyTradeCount\(\)/);
  assert.match(app, /localDayOf\(t\.closed\)!==state\.day/);
  assert.doesNotMatch(app, /lossStreak\(\)>=2/);
  assert.match(app, /DAILY_STOP/);
  assert.match(app, /p\.margin\+p\.unrealized,0/);
  assert.match(app, /dailyReport/);
  assert.match(app, /weeklyReport/);
});

test("risk profile fails closed when the volatility sample is incomplete", () => {
  for (const closes of [[], [100], Array.from({length: 9}, (_, i) => 100 + i)]) {
    const profile = engine.riskProfile(closes);
    assert.equal(profile.ready, false);
    assert.equal(profile.tooVolatile, true);
    assert.equal(profile.stopPct, 0.01);
  }
});
test("risk profile widens stops with volatility and blocks extreme moves", () => {
  const calm = Array.from({length: 30}, (_, i) => 100 + Math.sin(i) * 0.05);
  const volatile = Array.from({length: 30}, (_, i) => 100 * Math.exp((i % 2 ? 1 : -1) * 0.02));
  const calmRisk = engine.riskProfile(calm);
  const volatileRisk = engine.riskProfile(volatile);
  assert.equal(calmRisk.ready, true);
  assert.equal(volatileRisk.tooVolatile, true);
  assert.ok(volatileRisk.stopPct >= calmRisk.stopPct);
  assert.equal(calmRisk.takePct, calmRisk.stopPct * 1.8);
});
test("risk profile scans its bounded trailing window without temporary arrays", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function riskProfile(");
  const end = source.indexOf("\n  function calculatePositionSize", start);
  const implementation = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(implementation, /const start = Math\.max\(0, end - 21\)/);
  assert.equal((implementation.match(/for \(let i = start; i < end; i\+\+\)/g) || []).length, 1,
    "price validation and volatility accumulation should share one window pass");
  assert.doesNotMatch(implementation, /values\.slice\(-21\)|const returns = \[\]|returns\.map\(/);
  const closes = Array.from({length: 30}, (_, i) => 100 + Math.sin(i) * 0.05);
  const profile = engine.riskProfile(closes);
  assert.equal(profile.ready, true);
  assert.equal(profile.tooVolatile, false);
  assert.equal(profile.takePct, profile.stopPct * 1.8);
});

test("risk profile blocks an isolated price shock diluted by the rolling window", () => {
  const closes = Array.from({length: 21}, (_, i) => i >= 10 ? 103 : 100);
  const profile = engine.riskProfile(closes);
  assert.equal(profile.ready, true);
  assert.ok(profile.volatility <= 0.008);
  assert.equal(profile.tooVolatile, true);
});
test("market regime classification uses only the supplied trailing history", () => {
  const rising=Array.from({length:120},(_,i)=>100+i*0.2);
  const falling=Array.from({length:120},(_,i)=>124-i*0.2);
  const flat=Array.from({length:120},()=>100);
  assert.equal(engine.classifyMarketRegime(rising),"bull_trend");
  assert.equal(engine.classifyMarketRegime(falling),"bear_trend");
  assert.equal(engine.classifyMarketRegime(flat),"range");
  assert.equal(engine.classifyMarketRegime([100,101]),"unknown");
});
test("signal confidence is bounded and penalizes RSI values near strategy limits", () => {
  const config = {longMin:40,longMax:60,shortMin:40,shortMax:60};
  assert.equal(engine.scoreSignalConfidence("LONG",50,config),1);
  assert.equal(engine.scoreSignalConfidence("LONG",40,config),0.5);
  assert.equal(engine.scoreSignalConfidence("SHORT",60,config),0.5);
  assert.equal(engine.scoreSignalConfidence("LONG",39,config),null);
  assert.equal(engine.scoreSignalConfidence("LONG",NaN,config),null);
  assert.equal(engine.scoreSignalConfidence("BUY",50,config),null);
  const range = {mode:"range",longRsiMax:48,shortRsiMin:52};
  assert.ok(engine.scoreSignalConfidence("LONG",40,range) > engine.scoreSignalConfidence("LONG",47,range));
});

test("regime stability blocks the first candle after a market regime transition", () => {
  const stable = Array.from({length:120}, (_, i) => 100 + i * 0.2);
  assert.equal(engine.classifyMarketRegime(stable), "bull_trend");
  assert.equal(engine.isRegimeStable(stable), true);
  const transition = [...stable.slice(0, 119), 70];
  assert.notEqual(engine.classifyMarketRegime(transition), engine.classifyMarketRegime(transition.slice(0, -1)));
  assert.equal(engine.isRegimeStable(transition), false);
  assert.equal(engine.isRegimeStable(transition.slice(0, 60)), false);
});

test("regime attribution reports net performance and requires two sufficiently sampled regimes", () => {
  const trades=[
    ...Array.from({length:5},()=>({regime:"bull_trend",netReturn:0.02})),
    ...Array.from({length:5},()=>({regime:"range",netReturn:-0.01}))
  ];
  const report=engine.summarizeRegimePerformance(trades,5);
  assert.equal(report.ready,true);
  assert.equal(report.passed,false);
  assert.equal(report.regimes.find(x=>x.regime==="bull_trend").trades,5);
  assert.ok(report.regimes.find(x=>x.regime==="bull_trend").netReturn>0);
  assert.ok(report.regimes.find(x=>x.regime==="range").netReturn<0);
  const sparse=engine.summarizeRegimePerformance(trades.slice(0,5),5);
  assert.equal(sparse.ready,false);
  assert.equal(sparse.passed,false);
  const corrupted=engine.summarizeRegimePerformance([
    ...trades,
    {regime:"bull_trend",netReturn:NaN},
    {regime:"range",netReturn:-1.01}
  ],5);
  assert.equal(corrupted.invalidTrades,2);
  assert.equal(corrupted.ready,true);
  assert.equal(corrupted.passed,false);
  assert.match(corrupted.reason,/Geçersiz veya imkânsız getiri/);
});
test("browser paper history separates reference gross PnL, slippage, fees and funding", () => {
  const fs=require("node:fs");
  const app=fs.readFileSync(require("node:path").join(__dirname,"../app.js"),"utf8");
  assert.match(app,/referenceEntryPrice:price/);
  assert.match(app,/executionCostBreakdown/);
  assert.match(app,/gross-fees-executionCosts-fundingPaid/);
  assert.match(app,/Kayma maliyeti/);
});
test("paper runner separates reference gross PnL, execution costs, fees and funding", () => {
  const fs=require("node:fs");
  const runner=fs.readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
  const dashboard=fs.readFileSync(require("node:path").join(__dirname,"../server-status.js"),"utf8");
  assert.match(runner,/referenceEntryPrice:executionFill\?executionFill\.midPrice:price/);
  assert.match(runner,/executionCostBreakdown/);
  assert.match(runner,/const net = gross - fees - executionCosts - fundingPaid/);
  assert.match(runner,/realizedGross/);
  assert.match(dashboard,/Brüt piyasa K\/Z/);
  assert.match(dashboard,/Spread \/ kayma \/ etki/);
});
test("paper runner persists regime diagnostics and dashboard reports regime coverage", () => {
  const fs=require("node:fs");
  const runner=fs.readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
  const dashboard=fs.readFileSync(require("node:path").join(__dirname,"../server-status.js"),"utf8");
  assert.match(runner,/regimePerformance:decision\.regimePerformance\|\|null/);
  assert.match(dashboard,/Rejim doğrulaması/);
  assert.match(dashboard,/regimePerformance\.passed/);
});
test("backtest treats malformed cost options as safe defaults",()=>{
 const bars=Array.from({length:320},(_,i)=>{
  const close=100+i*0.03+Math.sin(i/5)*0.4;
  return {time:i*300000,open:close,high:close+0.12,low:close-0.12,close};
 });
 const cfg=engine.configs[0];
 const baseline=engine.backtest(bars,cfg,"spot");
 for (const invalid of [null,[], "invalid", 42]) {
  const result=engine.backtest(bars,cfg,"spot",cfg.slow+16,[],invalid);
  assert.deepEqual(result,baseline);
 }
});

test("backtest sorts and validates funding events before settlement",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/const orderedFundingEvents = normalizeFundingEvents\(fundingEvents\)/);
 assert.match(source,/function normalizeFundingEvents\(input\)[\s\S]*conflicts\.add\(event\.time\)[\s\S]*byTime\.delete\(time\)/);
 assert.match(source,/let grossWin = 0, grossLoss = 0, wins = 0, lastClosedAt = -Infinity, fundingCursor = 0/);
 assert.match(source,/while \(fundingCursor < orderedFundingEvents\.length &&[\s\S]*orderedFundingEvents\[fundingCursor\]\.time <= bar\.time \+ CANDLE_MS_FOR_TEST\)/);
 assert.match(source,/fundingCursor = 0;[\s\S]*orderedFundingEvents\[fundingCursor\]\.time <= bar\.time/);
 assert.doesNotMatch(source,/for \(const event of orderedFundingEvents\)/);
});

test("backtest funding loop skips null event records",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/const event = orderedFundingEvents\[fundingCursor\+\+\];[\s\S]*if \(event\.time > position\.lastFundingTime\)/);
});

test("backtest trade regime labels are derived from candles before entry", () => {
  const bars=Array.from({length:160},(_,i)=>({time:i*300000,open:100+i*0.1,high:101+i*0.1,low:99+i*0.1,close:100+i*0.1}));
  const result=engine.backtest(bars,engine.configs[0],"futures");
  assert.ok(result.tradeDetails.every(t=>["bull_trend","bear_trend","range"].includes(t.regime)));
  const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
  assert.match(source,/classifyMarketRegimeRange\(closes, i\)/);
  assert.match(source,/regimePerformance\.ready && regimePerformance\.passed/);
});
test("position sizing validates scalar inputs without allocating a temporary array", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function calculatePositionSize(");
  const end = source.indexOf("\n  function ", start + 12);
  const implementation = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(implementation, /const values = \[equity,balance,price,stopPct/);
  assert.doesNotMatch(implementation, /values\.some\(/);
  assert.doesNotMatch(implementation, /\]\s*\.every\(Number\.isFinite\)/,
    "computed risk outputs should be checked without allocating an array");
  const base = {equity:1000,balance:1000,price:100,stopPct:0.01};
  for (const key of ["equity","balance","price","stopPct","openRiskCash","riskFraction",
    "maxOpenRiskFraction","walletCapFraction","roundTripCostRate","minNotional"]) {
    assert.equal(engine.calculatePositionSize({...base,[key]:NaN}), null, key);
  }
  assert.ok(engine.calculatePositionSize(base));
  assert.equal(engine.calculatePositionSize({
    equity:1000,balance:1000,price:Number.MIN_VALUE,stopPct:0.01
  }), null, "overflowed derived quantity must still fail closed");
});

test("position sizing reserves round-trip costs inside the per-trade risk budget", () => {
  const size = engine.calculatePositionSize({equity:1000,balance:1000,price:100,stopPct:0.01,
    riskFraction:0.0035,maxOpenRiskFraction:0.0105,walletCapFraction:1,roundTripCostRate:0.0026});
  assert.ok(size);
  assert.ok(size.riskBudgetCash <= 3.5000001);
  assert.ok(Math.abs(size.riskBudgetCash-size.notional*0.0126)<1e-9);
  assert.ok(size.estimatedCostsCash>0);
});
test("position sizing shrinks with higher costs and respects remaining portfolio risk", () => {
  const base={equity:1000,balance:1000,price:100,stopPct:0.01,riskFraction:0.0035,
    maxOpenRiskFraction:0.0105,walletCapFraction:1,minNotional:5};
  const cheap=engine.calculatePositionSize({...base,roundTripCostRate:0.001});
  const expensive=engine.calculatePositionSize({...base,roundTripCostRate:0.006});
  assert.ok(cheap.notional>expensive.notional);
  const capped=engine.calculatePositionSize({...base,openRiskCash:10,roundTripCostRate:0.001});
  assert.ok(capped);
  assert.ok(capped.riskBudgetCash<=1.0000001);
  assert.ok(capped.riskBudgetCash<=0.5000001);
  assert.equal(engine.calculatePositionSize({...base,openRiskCash:10.5,roundTripCostRate:0.001}),null);
});
test("position sizing rejects explicitly null risk configuration values", () => {
  const base={equity:1000,balance:1000,price:100,stopPct:0.01};
  for (const key of ["riskFraction","maxOpenRiskFraction","walletCapFraction","roundTripCostRate","minNotional"]) {
    assert.equal(engine.calculatePositionSize({...base,[key]:null}),null,key);
  }
  assert.ok(engine.calculatePositionSize(base));
});

test("position sizing rejects an explicitly null portfolio risk total", () => {
  const base={equity:1000,balance:1000,price:100,stopPct:0.01,roundTripCostRate:0.001};
  assert.equal(engine.calculatePositionSize({...base,openRiskCash:null}),null);
  assert.ok(engine.calculatePositionSize(base));
});

test("position sizing fails closed on invalid prices, stops, and costs", () => {
  const base={equity:1000,balance:1000,price:100,stopPct:0.01,roundTripCostRate:0.002};
  assert.equal(engine.calculatePositionSize({...base,price:0}),null);
  assert.equal(engine.calculatePositionSize({...base,stopPct:0}),null);
  assert.equal(engine.calculatePositionSize({...base,roundTripCostRate:-0.1}),null);
  assert.equal(engine.calculatePositionSize({...base,price:Number.MIN_VALUE}),null);
});
test("position sizing rejects risk and wallet allocation fractions above 100 percent", () => {
  const base={equity:1000,balance:1000,price:100,stopPct:0.01};
  assert.equal(engine.calculatePositionSize({...base,riskFraction:1.01}),null);
  assert.equal(engine.calculatePositionSize({...base,maxOpenRiskFraction:1.01}),null);
  assert.equal(engine.calculatePositionSize({...base,walletCapFraction:1.01}),null);
  assert.ok(engine.calculatePositionSize({...base,riskFraction:1,maxOpenRiskFraction:1,walletCapFraction:1}));
});
test("paper app applies dynamic stop sizing and volatility entry guard", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /profile\.tooVolatile/);
  assert.match(app, /calculatePositionSize/);
  assert.match(app, /riskBudgetCash:sizing\.riskBudgetCash/);
  assert.match(app, /takePct:stopPct\*1\.8/);
});

test("futures liquidation uses isolated margin and maintenance requirement", () => {
  const position = {kind:"futures", side:"LONG", entry:100, qty:1, notional:100, margin:50};
  assert.equal(engine.liquidationTriggered(position, 100), false);
  assert.equal(engine.liquidationTriggered(position, 60), false);
  assert.equal(engine.liquidationTriggered(position, 50), true);
  const short = {...position, side:"SHORT"};
  assert.equal(engine.liquidationTriggered(short, 100), false);
  assert.equal(engine.liquidationTriggered(short, 150), true);
  assert.equal(engine.liquidationTriggered({...position, kind:"spot"}, 1), false);
});
test("futures liquidation maintenance margin follows mark notional", () => {
  const position={kind:"futures",side:"LONG",entry:100,qty:1,notional:100,margin:1};
  assert.equal(engine.liquidationTriggered(position,100),false);
  assert.equal(engine.liquidationTriggered(position,80),true);
  const longPrice=engine.estimatedLiquidationPrice(position);
  assert.ok(longPrice>99 && longPrice<100);
  const shortPrice=engine.estimatedLiquidationPrice({...position,side:"SHORT"});
  assert.ok(shortPrice>100 && shortPrice<101);
  assert.equal(engine.estimatedLiquidationPrice(position,0.9,0.2),null);
});

test("futures liquidation trigger agrees with estimated boundary for both sides", () => {
  const base={kind:"futures",entry:100,qty:2,notional:200,margin:20};
  const feeRate=0.001, maintenanceRate=0.005;
  const long={...base,side:"LONG"};
  const longBoundary=engine.estimatedLiquidationPrice(long,feeRate,maintenanceRate);
  assert.ok(longBoundary>0);
  assert.equal(engine.liquidationTriggered(long,longBoundary+0.01,feeRate,maintenanceRate),false);
  assert.equal(engine.liquidationTriggered(long,longBoundary-0.01,feeRate,maintenanceRate),true);

  const short={...base,side:"SHORT"};
  const shortBoundary=engine.estimatedLiquidationPrice(short,feeRate,maintenanceRate);
  assert.ok(shortBoundary>0);
  assert.equal(engine.liquidationTriggered(short,shortBoundary-0.01,feeRate,maintenanceRate),false);
  assert.equal(engine.liquidationTriggered(short,shortBoundary+0.01,feeRate,maintenanceRate),true);
});

test("futures liquidation reuses mark notional for fee and maintenance calculations", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function liquidationTriggered(");
  const end = source.indexOf("\n  function ema(", start);
  const implementation = source.slice(start, end);
  assert.equal((implementation.match(/position\.qty \* markPrice/g) || []).length, 1);
  const position = {kind:"futures",side:"LONG",entry:100,qty:1,notional:100,margin:1};
  assert.equal(engine.liquidationTriggered(position, 90), true);
  assert.equal(engine.liquidationTriggered(position, 100), false);
  assert.equal(engine.liquidationTriggered({...position,side:"SHORT"}, 110), true);
  assert.equal(engine.liquidationTriggered({...position,side:"SHORT"}, 100), false);
});

test("futures liquidation guards fail closed for invalid side and risk parameters", () => {
  const position={kind:"futures",side:"LONG",entry:100,qty:1,notional:100,margin:50};
  assert.equal(engine.estimatedLiquidationPrice({...position,side:"SIDEWAYS"}),null);
  assert.equal(engine.estimatedLiquidationPrice(position,1,0.005),null);
  assert.equal(engine.estimatedLiquidationPrice(position,0.001,1),null);
  assert.equal(engine.liquidationTriggered({...position,side:"SIDEWAYS"},50),false);
  assert.equal(engine.liquidationTriggered(position,50,-0.01,0.005),false);
  assert.equal(engine.liquidationTriggered(position,50,0.001,1),false);
});
test("paper app falls back from negative or invalid stored risk budgets", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /function positionRiskCash\(p\)/);
  assert.match(app, /p\.riskBudgetCash>=0\)return p\.riskBudgetCash/);
  assert.match(app, /Number\.isFinite\(fallback\)&&fallback>=0\?fallback:Infinity/);
  assert.equal((app.match(/positionRiskCash\(p\)/g)||[]).length, 3);
});

test("open-position equity does not double-charge entry fee", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.ok(app.includes("p.unrealized=raw-(p.qty*price*FEE)"));
  assert.ok(!app.includes("p.unrealized=raw-p.fee-"));
  assert.ok(app.includes("Math.max(0,p.margin+realizedGross-exitFee-liquidationFee)"));
  assert.ok(app.includes("gross-fees-executionCosts-fundingPaid"));
});

test("funding payments debit longs and credit shorts at mark notional", () => {
  const long = {kind:"futures", side:"LONG", qty:2};
  const short = {...long, side:"SHORT"};
  assert.equal(engine.fundingPayment(long, 100, 0.001), 0.2);
  assert.equal(engine.fundingPayment(short, 100, 0.001), -0.2);
  assert.equal(engine.fundingPayment({...long, kind:"spot"}, 100, 0.001), 0);
  assert.equal(engine.fundingPayment({...long, side:"INVALID"}, 100, 0.001), 0);
  assert.equal(engine.fundingPayment({...long, qty:-2}, 100, 0.001), 0);
  assert.equal(engine.fundingPayment({...long, qty:0}, 100, 0.001), 0);
  assert.equal(engine.fundingPayment(long, 100, -0.001), -0.2);
  assert.equal(Number.isFinite(engine.fundingPayment({...long, qty:Number.MAX_VALUE}, 2, 1)), false);
  assert.equal(Number.isFinite(engine.fundingPayment(long, Number.MAX_VALUE, Number.MAX_VALUE)), false);
});
test("paper app subscribes to public funding stream and tracks settlements", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /@markPrice@1s/);
  assert.match(app, /function processFundingUpdate\(/);
  assert.match(app, /p\.fundingRate/);
  assert.match(app, /p\.nextFundingTime<=now/);
  assert.match(app, /fundingPaid/);
  assert.match(app, /initialMargin:margin/);
});

test("closed paper PnL includes funding and caps isolated-margin loss", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /gross-fees-executionCosts-fundingPaid/);
  assert.match(app, /Math\.max\(-\(p\.initialMargin\?\?p\.margin\)-p\.fee/);
  assert.match(app, /Math\.min\(Math\.max\(0,p\.margin\),p\.notional\*0\.005\)/);
});


test("strategy research requires 1200 candles and caps its sample at 1800", () => {
  const short = engine.analyze(Array.from({length: 1199}, (_, i) => 100 + Math.sin(i / 8)), "futures");
  assert.equal(short.ready, false);
  assert.equal(short.sampleSize, 1199);
  const full = engine.analyze(Array.from({length: 2000}, (_, i) => 100 + Math.sin(i / 8) * 2 + i * 0.01), "futures");
  assert.equal(full.sampleSize, 1800);
  assert.equal(full.requiredSample, 1200);
  assert.equal(full.validationSize, 720);
});

test("live app retains 300 closed candles for strategy research", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /if\(arr\.length>300\)arr\.shift\(\)/);
});


test("estimated futures liquidation price is directional and excludes Spot", () => {
  const base = {kind:"futures", entry:100, qty:1, notional:100, margin:50};
  const longPrice = engine.estimatedLiquidationPrice({...base, side:"LONG"});
  const shortPrice = engine.estimatedLiquidationPrice({...base, side:"SHORT"});
  assert.ok(longPrice > 50 && longPrice < 51);
  assert.ok(shortPrice > 149 && shortPrice < 150);
  assert.equal(engine.estimatedLiquidationPrice({...base, kind:"spot", side:"LONG"}), null);
});

test("futures liquidation guards validate scalar inputs without temporary arrays", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  for (const [name, nextName] of [
    ["function estimatedLiquidationPrice(", "function fundingPayment("],
    ["function liquidationTriggered(", "function ema("]
  ]) {
    const start = source.indexOf(name), end = source.indexOf(nextName, start);
    assert.ok(start >= 0 && end > start);
    const implementation = source.slice(start, end);
    assert.doesNotMatch(implementation, /\[position\.[^\]]+\]\.every\(Number\.isFinite\)/);
    assert.match(implementation, /Number\.isFinite\(position\.qty\)/);
  }
  const position = {kind:"futures", side:"LONG", qty:1, entry:100, notional:100, margin:50};
  assert.ok(engine.estimatedLiquidationPrice(position) > 0);
  assert.equal(engine.estimatedLiquidationPrice({...position, qty:Infinity}), null);
  assert.equal(engine.liquidationTriggered(position, 40), true);
  assert.equal(engine.liquidationTriggered(position, NaN), false);
});

test("futures liquidation is checked on every mark-price update", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  const start = app.indexOf("function processFundingUpdate(");
  const end = app.indexOf("\nfunction evaluateEntry(", start);
  const handler = app.slice(start, end);
  assert.match(handler, /p\.unrealized=\(mark-p\.entry\)\*p\.qty\*direction/);
  assert.match(handler, /liquidationTriggered\(p,mark\)/);
  assert.match(handler, /closePosition\(p,mark,"LIQUIDATION"\)/);
});


test("futures stop and take-profit are checked on live mark prices", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  const start = app.indexOf("function processFundingUpdate(");
  const end = app.indexOf("\nfunction evaluateEntry(", start);
  const handler = app.slice(start, end);
  assert.match(handler, /const hit=p\.side==="LONG"\?/);
  assert.match(handler, /closePosition\(p,mark,reason\)/);
  assert.match(handler, /render\(\);/);
});


test("paper bot blocks entries when candle or Futures mark feeds are stale", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /function feedIsFresh\(kind,sym,now=Date\.now\(\)\)/);
  assert.match(app, /now-seen>90000/);
  assert.match(app, /now-mark>5000/);
  assert.match(app, /if\(!feedIsFresh\(kind,sym\)\)/);
  assert.match(app, /markUpdated\[sym\]=Date\.now\(\)/);
});

test("paper bot reconnects missing market sockets when app becomes visible", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /document\.addEventListener\("visibilitychange"/);
  assert.match(app, /if\(!document\.hidden\)/);
  assert.match(app, /if\(!live\)\{if\(reconnectTimers\[kind\]\)/);
});


test("paper state persistence is versioned, validates restored positions, and flushes on page hide", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /schemaVersion:2/);
  assert.match(app, /function validPosition\(p\)/);
  assert.match(app, /const positions=Array\.isArray\(x\.positions\)\?x\.positions\.map\(restorePosition\)\.filter\(Boolean\):\[\]/);
  assert.match(app, /state\.updatedAt=new Date\(\)\.toISOString\(\)/);
  assert.match(app, /window\.addEventListener\("pagehide",save\)/);
  assert.match(app, /if\(document\.hidden\)\{save\(\)\}/);
});

test("restored paper state keeps bounded history and validates wallet and timestamps", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /x\.spot<0/);
  assert.match(app, /x\.futures<0/);
  assert.match(app, /\.slice\(0,100\):\[\]/);
  assert.match(app, /Date\.parse\(p\.opened\)/);
  assert.match(app, /Date\.parse\(t\.closed\)/);
});

test("paper bot skips unobserved funding settlements missed while app was closed", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  const start = app.indexOf("function processFundingUpdate(");
  const end = app.indexOf("\nfunction evaluateEntry(", start);
  const handler = app.slice(start, end);
  assert.match(handler, /const lateBy=now-p\.nextFundingTime/);
  assert.match(handler, /lateBy<=60000/);
  assert.match(handler, /kaçırılan ödeme tahmin edilmedi/);
  assert.match(handler, /p\.lastFundingTime=p\.nextFundingTime/);
});


test("service worker cache version is bumped for the persistence update", () => {
  const fs = require("node:fs");
  const sw = fs.readFileSync(require("node:path").join(__dirname, "../sw.js"), "utf8");
  assert.match(sw, /crypto-beast-v58/);
});


test("background paper runner uses public OKX candles and funding data", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /www\.okx\.com\/api\/v5\/market\/candles/);
  assert.match(runner, /www\.okx\.com\/api\/v5\/public\/mark-price/);
  assert.match(runner, /www\.okx\.com\/api\/v5\/public\/funding-rate-history/);
  assert.match(runner, /row\[8\] !== "1"/);
  assert.match(runner, /api\.binance\.com\/api\/v3\/ticker\/bookTicker/);
  assert.match(runner, /fapi\.binance\.com\/fapi\/v1\/ticker\/bookTicker/);
  assert.match(runner, /Binance best bid\/ask midpoint/);
});

test("background runner stores compact close-only candle history and migrates older state", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /const storedBars = Array\.isArray\(s\.ohlc\[key\]\) \? s\.ohlc\[key\] : \[\]/);
  assert.match(runner, /MAX_HISTORY_CANDLES = 1800/);
  assert.match(runner, /MAX_HISTORY_BACKFILLS_PER_RUN = 4/);
  assert.match(runner, /fetchOlderCandles\(kind, symbol, beforeTime\)/);
  assert.match(runner, /s\.historyBackfillCursor = marketsToProcess\.length \? \(backfillStart \+ backfillKeys\.size\) % marketsToProcess\.length : 0/);
  assert.match(runner, /backfillKeys\.has\(kind \+ ":" \+ symbol\)/);
  assert.match(runner, /s\.ohlc\[key\] = workingBars/);
  assert.match(runner, /history\.push\(candle\.close\)/);
});

test("validation warmup candles are excluded from strategy scoring", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /function backtest\(input, cfg, kind, tradeStartIndex = cfg\.slow \+ 16, fundingEvents = \[\], costOptions = \{\}\)/);
  assert.match(source, /Math\.max\(cfg\.slow \+ 16, tradeStartIndex\)/);
  assert.match(source, /const validationStart = Math\.max\(0, split - warmup\)/);
  assert.match(source, /backtest\(validation, cfg, kind, split - validationStart, validationFundingEvents, costOptions\)/);
});

test("manual pause survives reload and a new local day resets only automatic risk pause", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /running = !state\.paused/);
  assert.match(app, /state\.paused=!running/);
  assert.match(app, /running=!state\.paused/);
  assert.match(app, /save\(\);log\(running\?/);
});

test("overdue funding is skipped on resume instead of charged after a browser gap", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /p\.nextFundingTime<=Date\.now\(\)&&p\.lastFundingTime!==p\.nextFundingTime\)p\.skipFundingSettlement=true/);
  assert.match(app, /!p\.skipFundingSettlement&&lateBy<=60000/);
  assert.match(app, /p\.lastFundingTime=p\.nextFundingTime;p\.skipFundingSettlement=false/);
  assert.match(app, /p\.margin=Math\.max\(0,p\.margin-payment\)/);
});

test("websocket reconnect timers are deduplicated and closed sockets are removed", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /reconnectTimers = \{\}/);
  assert.match(app, /sockets=sockets\.filter\(s=>s!==ws\)/);
  assert.match(app, /if\(reconnectTimers\[kind\]\)clearTimeout/);
  assert.match(app, /reconnectTimers\[kind\]=setTimeout/);
});


test("older saved open positions are migrated instead of discarded", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /function restorePosition\(p\)/);
  assert.match(app, /p\.initialMargin=p\.margin/);
  assert.match(app, /p\.fundingPaid=0/);
  assert.match(app, /\.map\(restorePosition\)\.filter\(Boolean\)/);
});


test("live ticks manage positions while entry signals wait for 15-minute candle closes", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.ok(app.includes('@trade'));
  assert.match(app, /onTick\("spot",sym,price\)/);
  assert.match(app, /onTick\("futures",sym,mark\)/);
  assert.match(app, /@kline_15m/);
  const start = app.indexOf("function onTick(");
  const end = app.indexOf("\nfunction evaluateEntry(", start);
  const handler = app.slice(start, end);
  assert.match(handler, /kind==="spot"\)managePositions/);
  assert.doesNotMatch(handler, /evaluateEntry/);
  assert.match(app, /now-lastEval\[key\]<1000/);
});

test("background paper market polling runs concurrently without changing risk limits", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /MAX_MARKETS_PER_CHECKPOINT = 2/);
  assert.match(runner, /for\(let offset=0;offset<marketsToProcess\.length;offset\+=MAX_MARKETS_PER_CHECKPOINT\)/);
  assert.match(runner, /await Promise\.all\(batch\.map/);
  assert.match(runner, /saveCheckpoint\(s,undefined,completedMarketCount\)/);
  assert.doesNotMatch(runner, /MAX_TRADES_PER_DAY/);
  assert.match(runner, /DAILY_STOP = 0\.015/);
  assert.doesNotMatch(runner, /MAX_POSITIONS/);
});


test("adaptive optimizer tests a bounded candidate pool and blocks weak out-of-sample entries", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /const CONFIGS = \[/);
  assert.match(source, /EMA 14\/35/);
  assert.match(source, /const hasEvidence = hasTrainingEvidence && validationStats\.trades >= MIN_VALIDATION_TRADES/);
  assert.match(source, /validationStats\.netReturn > 0\.001/);
  assert.match(source, /validationStats\.profitFactor >= 1\.25/);
  assert.match(source, /validationStats\.maxDrawdown <= 0\.035/);
  assert.match(source, /qualityPass && patternPass && confidencePass && !signalProfile\.tooVolatile/);
  assert.match(source, /Bağımsız doğrulama döneminde en az 15 işlem oluşmadı/);
});

test("adaptive strategy diagnostics are exposed for the app to explain why entries are blocked", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /adaptive:true, qualityPass/);
  assert.match(source, /reason:!hasTrainingEvidence/);
});


test("forward profitability evidence refuses to certify until both markets pass a 90-day sample",()=>{
 const start=Date.parse(1000),now=Date.parse("2026-04-05T00:00:00.000Z");
 const trades=[];
 for(const kind of ["spot","futures"])for(let i=0;i<100;i++)trades.push({
  kind,positionClosed:true,net:kind==="spot"?1:0.8,returnPct:kind==="spot"?0.001:0.0008,
  closed:new Date(start+i*86400000*0.92).toISOString()
 });
 const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
 assert.equal(result.status,"passed");
 assert.equal(result.markets.spot.trades,100);
 assert.equal(result.markets.futures.trades,100);
 const insufficient=engine.evaluateForwardEvidence(trades.slice(0,199),new Date(start).toISOString(),now);
 assert.equal(insufficient.status,"insufficient_data");
 const losing=trades.map(t=>({...t,net:-1,returnPct:-0.01}));
 assert.equal(engine.evaluateForwardEvidence(losing,new Date(start).toISOString(),now).status,"failed");
 const missingReturn=trades.map((t,i)=>i===0?({...t,returnPct:undefined}):t);
 const malformed=engine.evaluateForwardEvidence(missingReturn,new Date(start).toISOString(),now);
 assert.equal(malformed.status,"failed");
 assert.equal(malformed.markets.spot.invalidRecords,1);
 assert.equal(malformed.markets.spot.candidateTrades,100);
 assert.equal(malformed.markets.spot.sampleReady,false);
 assert.equal(malformed.markets.spot.passed,false);
 const futuresMalformed=trades.map((t,i)=>t.kind==="futures"&&i===100?({...t,returnPct:undefined}):t);
 const isolated=engine.evaluateForwardEvidence(futuresMalformed,new Date(start).toISOString(),now);
 assert.equal(isolated.markets.spot.passed,true);
 assert.equal(isolated.markets.spot.invalidRecords,0);
 assert.equal(isolated.markets.futures.passed,false);
 assert.equal(isolated.markets.futures.invalidRecords,1);
 assert.equal(isolated.status,"failed");
 const impossibleReturn=trades.map((t,i)=>i===0?({...t,returnPct:-1.1}):t);
 assert.equal(engine.evaluateForwardEvidence(impossibleReturn,new Date(start).toISOString(),now).markets.spot.passed,false);
 const nullNet=trades.map((t,i)=>i===0?({...t,net:null}):t);
 assert.equal(engine.evaluateForwardEvidence(nullNet,new Date(start).toISOString(),now).markets.spot.invalidRecords,1);
 const nullReturn=trades.map((t,i)=>i===0?({...t,returnPct:null}):t);
 assert.equal(engine.evaluateForwardEvidence(nullReturn,new Date(start).toISOString(),now).markets.spot.invalidRecords,1);
 const undated=trades.map((t,i)=>i===0?({...t,closed:"not-a-date"}):t);
 assert.equal(engine.evaluateForwardEvidence(undated,new Date(start).toISOString(),now).markets.spot.invalidRecords,1);
});

test("forward evidence rejects overflowed aggregate return and risk metrics",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    for(let i=0;i<100;i++)trades.push({kind,positionId:kind+"-"+i,positionClosed:true,
      net:1,returnPct:i<2?1e308:0.001,closed:new Date(start+i*86400000*0.9).toISOString()});
  }
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(result.ready,true);
  assert.equal(result.status,"failed");
  for(const kind of ["spot","futures"]){
    assert.equal(result.markets[kind].invalidRecords,1);
    assert.equal(result.markets[kind].sampleReady,false);
    assert.equal(result.markets[kind].passed,false);
  }
});

test("forward evidence sorts timestamps and rejects duplicate position records",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=Array.from({length:100},(_,i)=>({kind:"spot",positionId:"spot-"+i,positionClosed:true,
    net:1,returnPct:0.001,closed:new Date(start+(99-i)*86400000/2).toISOString()}));
  const ordered=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(ordered.markets.spot.trades,100);
  assert.equal(ordered.markets.spot.invalidRecords,0);
  const duplicate={...trades[0],closed:trades[0].closed};
  const withDuplicate=[...trades.slice(1),trades[0],duplicate];
  const rejected=engine.evaluateForwardEvidence(withDuplicate,new Date(start).toISOString(),now);
  assert.equal(rejected.markets.spot.candidateTrades,101);
  assert.equal(rejected.markets.spot.trades,100);
  assert.equal(rejected.markets.spot.invalidRecords,1);
  assert.equal(rejected.markets.spot.sampleReady,false);
  assert.equal(rejected.status,"insufficient_data");
});

test("forward evidence normalizes whitespace around position IDs before duplicate checks",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=Array.from({length:100},(_,i)=>({kind:"spot",positionId:"spot-"+i,positionClosed:true,
    net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.9).toISOString()}));
  const paddedDuplicate={...trades[0],positionId:"  spot-0  "};
  const result=engine.evaluateForwardEvidence([...trades,paddedDuplicate],new Date(start).toISOString(),now);
  assert.equal(result.markets.spot.candidateTrades,101);
  assert.equal(result.markets.spot.trades,100);
  assert.equal(result.markets.spot.invalidRecords,1);
  assert.equal(result.markets.spot.sampleReady,false);
  assert.equal(result.status,"insufficient_data");
});
test("forward evidence uses an inclusive observation window and rejects future timestamps",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const make=(closed)=>({kind:"spot",positionClosed:true,net:1,returnPct:0.001,closed:new Date(closed).toISOString()});
  const inWindow=[make(start),...Array.from({length:98},(_,i)=>make(start+Math.floor((i+1)*90/99*86400000))),make(now)];
  const trades=[...inWindow,make(start-1),make(now+1)];
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(result.elapsedDays,90);
  assert.equal(result.markets.spot.candidateTrades,100);
  assert.equal(result.markets.spot.trades,100);
  assert.equal(result.markets.spot.sampleReady,true);
  const futureStart=engine.evaluateForwardEvidence(inWindow,new Date(now+1).toISOString(),now);
  assert.equal(futureStart.elapsedDays,0);
  assert.equal(futureStart.ready,false);
  assert.equal(futureStart.status,"insufficient_data");
});

test("Futures forward evidence requires 100 explicitly closed valid trades across 90 days",()=>{
  const start=Date.parse(1000),now=Date.parse("2026-04-05T00:00:00.000Z");
  const futures=Array.from({length:100},(_,i)=>({kind:"futures",positionClosed:true,net:0.8,returnPct:0.0008,
    closed:new Date(start+i*86400000*0.92).toISOString()}));
  const complete=engine.evaluateForwardEvidence(futures,new Date(start).toISOString(),now);
  assert.equal(complete.markets.futures.candidateTrades,100);
  assert.equal(complete.markets.futures.trades,100);
  assert.equal(complete.markets.futures.sampleReady,true);
  assert.equal(complete.markets.futures.passed,true);
  assert.equal(complete.markets.spot.candidateTrades,0);
  assert.equal(complete.status,"insufficient_data");
  const short=engine.evaluateForwardEvidence(futures.slice(0,99),new Date(start).toISOString(),now);
  assert.equal(short.markets.futures.trades,99);
  assert.equal(short.markets.futures.sampleReady,false);
  assert.equal(short.markets.futures.passed,false);
  const partials=futures.map(trade=>({...trade,positionClosed:false}));
  const partial=engine.evaluateForwardEvidence(partials,new Date(start).toISOString(),now);
  assert.equal(partial.markets.futures.candidateTrades,0);
  assert.equal(partial.markets.futures.passed,false);
});

test("Spot forward evidence requires 100 explicitly closed valid trades across 90 days",()=>{
  const start=Date.parse(1000),now=Date.parse("2026-04-05T00:00:00.000Z");
  const spot=Array.from({length:100},(_,i)=>({kind:"spot",positionClosed:true,net:1,returnPct:0.001,
    closed:new Date(start+i*86400000*0.92).toISOString()}));
  const complete=engine.evaluateForwardEvidence(spot,new Date(start).toISOString(),now);
  assert.equal(complete.markets.spot.candidateTrades,100);
  assert.equal(complete.markets.spot.trades,100);
  assert.equal(complete.markets.spot.sampleReady,true);
  assert.equal(complete.markets.spot.passed,true);
  assert.equal(complete.markets.futures.candidateTrades,0);
  assert.equal(complete.status,"insufficient_data");
  const short=engine.evaluateForwardEvidence(spot.slice(0,99),new Date(start).toISOString(),now);
  assert.equal(short.markets.spot.trades,99);
  assert.equal(short.markets.spot.sampleReady,false);
  assert.equal(short.markets.spot.passed,false);
});

test("Spot and Futures forward evidence samples remain isolated by market kind",()=>{
  const start=Date.parse(1000),now=Date.parse("2026-04-05T00:00:00.000Z");
  const trades=[];
  for(let i=0;i<100;i++)trades.push({kind:"spot",positionClosed:true,net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.92).toISOString()});
  for(let i=0;i<99;i++)trades.push({kind:"futures",positionClosed:true,net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.92).toISOString()});
  trades.push({kind:"margin",positionClosed:true,net:999,returnPct:0.5,closed:new Date(start).toISOString()});
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(result.markets.spot.candidateTrades,100);
  assert.equal(result.markets.spot.trades,100);
  assert.equal(result.markets.spot.passed,true);
  assert.equal(result.markets.futures.candidateTrades,99);
  assert.equal(result.markets.futures.trades,99);
  assert.equal(result.markets.futures.passed,false);
  assert.equal(result.status,"insufficient_data");
});

test("forward evidence rejects position IDs reused across Spot and Futures",()=>{
 const start=Date.parse(1000),now=Date.parse("2026-04-05T00:00:00.000Z");
 const trades=[];
 for(let i=0;i<100;i++)trades.push({kind:"spot",positionId:"spot-"+i,positionClosed:true,net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.92).toISOString()});
 for(let i=0;i<100;i++)trades.push({kind:"futures",positionId:i===0?"spot-0":"futures-"+i,positionClosed:true,net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.92).toISOString()});
 const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
 assert.equal(result.markets.spot.trades,99);
 assert.equal(result.markets.spot.invalidRecords,1);
 assert.equal(result.markets.spot.passed,false);
 assert.equal(result.markets.futures.trades,99);
 assert.equal(result.markets.futures.invalidRecords,1);
 assert.equal(result.markets.futures.passed,false);
 assert.equal(result.status,"failed");
});

test("forward evidence excludes partial exit slices until the position is fully closed",()=>{
 const start=Date.parse(1000),now=Date.parse("2026-04-05T00:00:00.000Z");
 const partials=[];
 for(const kind of ["spot","futures"])for(let i=0;i<100;i++)partials.push({
  kind,positionId:kind+"-"+i,positionClosed:false,net:1,returnPct:0.01,
  closed:new Date(start+i*86400000*0.92).toISOString()
 });
 const result=engine.evaluateForwardEvidence(partials,new Date(start).toISOString(),now);
 assert.equal(result.status,"insufficient_data");
 assert.equal(result.markets.spot.candidateTrades,0);
 assert.equal(result.markets.futures.candidateTrades,0);
 const completed=[...partials.map(t=>({...t,positionClosed:true}))];
 const ready=engine.evaluateForwardEvidence(completed,new Date(start).toISOString(),now);
 assert.equal(ready.status,"passed");
 const ambiguous=partials.map(({positionClosed,...trade})=>trade);
 const unverified=engine.evaluateForwardEvidence(ambiguous,new Date(start).toISOString(),now);
 assert.equal(unverified.status,"insufficient_data");
 assert.equal(unverified.markets.spot.candidateTrades,0);
 assert.equal(unverified.markets.futures.candidateTrades,0);
});

test("strategy outcome comparison separates market types, regimes and sample confidence",()=>{
 const summarize=engine.summarizeStrategyOutcomes;
 const history=[];
 for(let i=0;i<12;i++)history.push({strategyId:"trend-a",kind:"spot",net:0.4,gross:0.6,fees:0.1,executionCosts:0.05,fundingPaid:0.05,notional:100,returnPct:0.004,regime:i<6?"bull_trend":"range",closed:new Date(1700000000000+i*1000).toISOString()});
 for(let i=0;i<3;i++)history.push({strategyId:"trend-a",kind:"futures",net:-0.2,gross:0.1,fees:0.1,executionCosts:0.1,fundingPaid:0.1,notional:100,returnPct:-0.002,regime:"bear_trend"});
 const result=summarize(history);
 const spot=result.find(x=>x.kind==="spot");
 const futures=result.find(x=>x.kind==="futures");
 assert.equal(spot.trades,12);
 assert.equal(spot.sampleReady,true);
 assert.equal(spot.passed,true);
 assert.equal(spot.regimes.find(x=>x.regime==="bull_trend").trades,6);
 assert.equal(spot.costDragBps,20);
 assert.equal(futures.sampleReady,false);
 assert.equal(futures.passed,false);
});

test("strategy learner consumes only matching attributed paper outcomes after enough samples", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(source, /function analyze\(input, kind, tradeHistory = \[\], fundingEvents = \[\], costOptions = \{\}, targetSymbol = null\)/);
  assert.match(source, /trade\.strategyId !== strategyId/);
  assert.match(source, /indexRecentUniqueOutcomes\(tradeHistory, kind, targetSymbol\)/);
  assert.match(source, /learningOutcomesByStrategy\.get\(cfg\.id\) \|\| \[\]/);
  assert.match(source, /outcomes\.length >= 5/);
  assert.match(source, /learningAvgReturn > 0/);
  assert.match(app, /strategyId:p\.strategyId\|\|null,notional:p\.notional,qty:p\.qty/);
  assert.match(runner, /strategyId:p\.strategyId\|\|null/);
  assert.match(runner, /Strategy\.analyze\(workingBars, kind, s\.history, fundingEvents, executionAssumptions\)/);
});


test("multi-agent coordinator requires scanner, trend, signal, risk, and learning approval", () => {
  const agents = require("../agent-system.js");
  const closes = Array.from({length:120}, (_, i) => 100 + i * 0.08 + Math.sin(i / 5) * 0.2);
  const decision = {side:"LONG",id:engine.configs[0].id,qualityPass:true};
  const profile = engine.riskProfile(closes);
  const allowed = agents.review({decision,closes,kind:"spot",history:[],profile,
    context:{feedFresh:true,dailyStopped:false,openPositions:0}});
  assert.equal(allowed.total,12);
  assert.ok(allowed.agents.some(x=>x.name==="Coin tarayıcı"));
  assert.ok(allowed.agents.some(x=>x.name==="Piyasa rejimi"));
  assert.ok(allowed.agents.some(x=>x.name==="Sinyal analisti"));
  assert.ok(allowed.agents.some(x=>x.name==="Risk koruyucusu"));
  assert.ok(allowed.agents.some(x=>x.name==="Hata öğrenme ajanı"));
  const stale = agents.review({decision,closes,kind:"spot",history:[],profile,
    context:{feedFresh:false,dailyStopped:false,openPositions:0}});
  assert.equal(stale.allowed,false);
  assert.match(stale.reason,/Canlı fiyat akışı güncel değil/);
});

test("multi-agent critic diagnoses closed paper outcomes", () => {
  const agents = require("../agent-system.js");
  assert.match(agents.reviewOutcome({reason:"STOP",net:-1}),/Stop-loss/);
  assert.match(agents.reviewOutcome({reason:"LIQUIDATION",net:-5}),/Likidasyon/);
  assert.match(agents.reviewOutcome({reason:"TAKE",net:2}),/başarılı örnek/);
});

test("live paper bot throttles high-frequency market events to one evaluation per second", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /now-lastEval\[key\]<1000/);
  assert.match(app, /decisionCache\[key\]/);
  assert.match(app, /CryptoBeastAgents\.review/);
  assert.match(app, /review\.allowed/);
});

test("scheduled paper runner also uses multi-agent review and records postmortems", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /require\("\.\.\/agent-system\.js"\)/);
  assert.match(runner, /Agents\.review\(/);
  assert.match(runner, /Agents\.reviewOutcome\(/);
});

test("PWA shows one canonical account and does not load a second device trading engine", () => {
  const fs = require("node:fs");
  const html = fs.readFileSync(require("node:path").join(__dirname, "../index.html"), "utf8");
  const sw = fs.readFileSync(require("node:path").join(__dirname, "../sw.js"), "utf8");
  assert.match(html, /server-status\.js/);
  assert.match(html, /agentSummary/);
  assert.match(html, /lockedMargin/);
  assert.match(html, /floatingPnl/);
  assert.doesNotMatch(html, /Nasıl çalışıyor/);
  assert.doesNotMatch(html, /app\.js/);
  assert.match(html, /Tek bot/);
  assert.match(sw, /crypto-beast-v58/);
});

test("live entry signals use completed 15-minute candles while live ticks manage Spot risk", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /@kline_15m/);
  assert.doesNotMatch(app, /@kline_1m/);
  const start = app.indexOf("function onTick(");
  const end = app.indexOf("\nfunction evaluateEntry(", start);
  const handler = app.slice(start, end);
  assert.match(handler, /kind==="spot"\)managePositions/);
  assert.doesNotMatch(handler, /evaluateEntry/);
});

test("background runner fetches 5-minute candles and scheduled workflow runs every 5 minutes", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const workflow = fs.readFileSync(require("node:path").join(__dirname, "../.github/workflows/background-paper-bot.yml"), "utf8");
  assert.match(runner, /&bar=5m&limit=300/);
  assert.match(runner, /&bar=5m&after=/);
  assert.ok(workflow.includes('cron: "*/5 * * * *"'));
});


test("background runner resets old candle history when migrating to 5-minute timeframe", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /candleInterval: "5m"/);
  assert.match(runner, /if \(x\.candleInterval !== "5m"\)/);
  assert.match(runner, /state\.candleInterval = "5m"/);
  assert.match(runner, /state\.candles = \{\}/);
  assert.match(runner, /state\.lastProcessed = \{\}/);
});


test("defensive risk profile reduces exposure and tightens daily loss controls", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(app, /RISK = 0\.0035, DAILY_STOP = 0\.015/);
  assert.doesNotMatch(app, /todayCount>=4/);
  assert.doesNotMatch(app, /state\.positions\.length>=1/);
  assert.match(runner, /RISK = 0\.0035, DAILY_STOP = 0\.015/);
  assert.match(runner, /MAX_OPEN_RISK = 0\.0105/);
  assert.match(runner, /kind === "futures" \? 1 : 0\.25/);
});

test("optimizer demands stronger out-of-sample evidence before a new entry", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /MIN_TRAINING_TRADES = 15, MIN_VALIDATION_TRADES = 15/);
  assert.match(source, /validationStats\.trades >= MIN_VALIDATION_TRADES/);
  assert.match(source, /validationStats\.netReturn > 0\.001/);
  assert.match(source, /validationStats\.profitFactor >= 1\.25/);
  assert.match(source, /validationStats\.maxDrawdown <= 0\.035/);
  assert.match(source, /volatility > 0\.008/);
});


test("manual account reset clears all local paper state and immediately redraws", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /function resetPaperAccount\(\)/);
  assert.match(app, /state=fresh\(\);running=true/);
  assert.match(app, /lastSignal,lastEval,decisionCache,agentStatus,prices,candles/);
  assert.match(app, /addEventListener\("click",resetPaperAccount\)/);
  assert.doesNotMatch(app, /\$\("reset"\)\.onclick/);
});


test("entry count and simultaneous position caps are removed while aggregate open risk remains bounded", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const agents = fs.readFileSync(require("node:path").join(__dirname, "../agent-system.js"), "utf8");
  assert.match(app, /MAX_OPEN_RISK = 0\.0105/);
  assert.match(app, /maxOpenRiskFraction:MAX_OPEN_RISK/);
  assert.doesNotMatch(app, /today>=4|state\.positions\.length>=1|lossStreak\(\)>=2/);
  assert.match(runner, /MAX_OPEN_RISK = 0\.0105/);
  assert.match(runner, /maxOpenRiskFraction:MAX_OPEN_RISK/);
  assert.match(runner, /lossStreak\(s\) >= 2/);
  assert.match(agents, /context\.openRiskPct>=context\.maxOpenRiskPct/);
});


test("dashboard renders detailed data from the single canonical paper account", () => {
  const fs = require("node:fs");
  const html = fs.readFileSync(require("node:path").join(__dirname, "../index.html"), "utf8");
  const remote = fs.readFileSync(require("node:path").join(__dirname, "../server-status.js"), "utf8");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  for (const id of ["remotePositions","remoteHistory","remotePerformance"]) assert.match(html, new RegExp('id="' + id + '"'));
  assert.doesNotMatch(html, /localPerformance|Cihaz:|Sunucu:/);
  assert.match(remote, /function render\(data\)/);
  assert.match(remote, /data\.positions/);
  assert.match(remote, /data\.history/);
  assert.match(runner, /qty:quantity/);
  assert.match(runner, /p\.markPrice = mark/);
});

test("dashboard reads only the shared server account and handles failed reads without showing a fake local balance", () => {

  const fs = require("node:fs");
  const remote = fs.readFileSync(require("node:path").join(__dirname, "../server-status.js"), "utf8");
  const html = fs.readFileSync(require("node:path").join(__dirname, "../index.html"), "utf8");
  assert.ok(remote.includes("cdn.jsdelivr.net/gh/habibturan301024/crypto-beast@bot-state/bot-state.json"));
  assert.ok(remote.includes("Array.isArray(candidate.positions)"));
  assert.ok(remote.includes("Array.isArray(candidate.history)"));
  assert.match(remote, /Hesap verisi alınamadı/);
  assert.doesNotMatch(html, /Cihaz hesabı|Arka plan botunun sanal hesabı/);
});


test("background runner applies a 12-candle 60-minute time exit only at estimated breakeven or profit", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /const CANDLE_MS = 5 \* 60 \* 1000, MAX_HOLD_MS = 12 \* CANDLE_MS/);
  assert.match(runner, /candleCloseTime - openedAt >= MAX_HOLD_MS/);
  assert.match(runner, /estimatedNet >= 0/);
  assert.match(runner, /12 mum \/ 60 dakika süre sınırı/);
  assert.match(runner, /openedAt = Date\.now\(\)/);
  assert.match(runner, /candle\.time \+ CANDLE_MS/);
});


test("background runner blocks same-candle and next-candle re-entry after a close", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /lastClosedCandle/);
  assert.match(runner, /candle\.time - lastClosedAt <= CANDLE_MS/);
  assert.match(runner, /!reentryCooldown/);
  assert.match(runner, /executePaperExit\(s,p,p\.take,"Take-profit",candle,marketQuality,exitCostRates\)/);
  assert.match(runner, /executePaperExit\(s,p,candle\.close,"12 mum \/ 60 dakika süre sınırı",candle,marketQuality,exitCostRates\)/);
  assert.match(runner, /executePaperExit\(s,p,p\.stop,"Stop-loss",candle,marketQuality,exitCostRates\)/);
});

test("background runner pauses new entries after two consecutive daily losses", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /function lossStreak\(s\)/);
  assert.match(runner, /if \(lossStreak\(s\) >= 2\)/);
  assert.match(runner, /Günlük 2 ardışık zarar sonrası yeni girişler durduruldu/);
});


test("strategy training selects parameters before an untouched holdout is scored", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /const trainingSample = sample\.slice\(0, split\)/);
  assert.match(source, /const trainingStats = backtest\(trainingSample, cfg, kind, cfg\.slow \+ 16, fundingEvents, costOptions\)/);
  assert.match(source, /const validationStats = backtest\(validation, cfg, kind, split - validationStart, validationFundingEvents, costOptions\)/);
  assert.match(source, /const hasEvidence = hasTrainingEvidence && validationStats\.trades >= MIN_VALIDATION_TRADES/);
  assert.match(source, /validationStats\.netReturn > 0\.001/);
});

test("numeric backtest candles use five-minute timestamps for cooldown consistency", () => {
  const Strategy = require("../strategy-engine.js");
  const bars = Strategy.normalizeBars([100, 101, 102]);
  assert.equal(bars[1].time - bars[0].time, 5 * 60 * 1000);
});

test("OHLC backtest enters at next candle open and uses intrabar stop-first execution", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /const rawEntry = bar\.open/);
  assert.match(source, /const stopHit = long \? bar\.low <= position\.stop : bar\.high >= position\.stop/);
  assert.match(source, /if \(stopHit\) \{/);
  assert.match(source, /else if \(takeHit\)/);
  assert.match(source, /position\.fundingCostPct \+= event\.rate/);
});

test("background runner persists OHLC candles and applies time-exit re-entry cooldown", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner, /ohlc: x\.ohlc \|\| \{\}/);
  assert.match(runner, /MAX_HISTORY_CANDLES = 1800/);
  assert.match(runner, /workingBars\.push\(candle\)/);
  assert.match(runner, /Strategy\.analyze\(workingBars, kind, s\.history, fundingEvents, executionAssumptions\)/);
  assert.match(runner, /executePaperExit\(s,p,candle\.close,"12 mum \/ 60 dakika süre sınırı",candle,marketQuality,exitCostRates\)/);
  assert.match(runner, /async function fetchFundingHistory\(symbol\)/);
});


test("strategy backtest mirrors the runner's same and next candle re-entry cooldown", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /let grossWin = 0, grossLoss = 0, wins = 0, lastClosedAt = -Infinity/);
  assert.match(source, /lastClosedAt = exitTime/);
  assert.match(source, /bar\.time - lastClosedAt > CANDLE_MS_FOR_TEST/);
});

test("historical loss patterns identify repeated losses in matching entry conditions", () => {
  const bars = Array.from({length:180}, (_,i) => {
    const close = 100 + i * 0.015 + Math.sin(i * 0.7) * 0.025;
    return {time:i*300000,open:close,high:close+0.04,low:close-0.04,close};
  });
  const trades = [110,120,130,140].map((index) => ({
    side:"LONG", openedAt:bars[index].time, netReturn:-0.006
  }));
  const patterns = engine.buildLossPatterns(trades,bars);
  assert.equal(patterns.length,1);
  assert.equal(patterns[0].trades,4);
  assert.equal(patterns[0].losses,4);
  assert.equal(patterns[0].blocked,true);
});

test("historical pattern grouping keeps long and short losses separate", () => {
  const bars = Array.from({length:180}, (_,i) => {
    const close = 100 + i * 0.015 + Math.sin(i * 0.7) * 0.025;
    return {time:i*300000,open:close,high:close+0.04,low:close-0.04,close};
  });
  const trades = [110,120,130,140].map((index) => ({
    side:index===140?"SHORT":"LONG", openedAt:bars[index].time, netReturn:-0.006
  }));
  const patterns = engine.buildLossPatterns(trades,bars);
  assert.equal(patterns.length,2);
  assert.ok(patterns.every(x=>x.trades<4 || x.blocked));
});

test("historical entry context uses only candles available before the entry", () => {
  const bars = Array.from({length:180}, (_,i) => {
    const close = 100 + i * 0.015 + Math.sin(i * 0.7) * 0.025;
    return {time:i*300000,open:close,high:close+0.04,low:close-0.04,close};
  });
  const trades = [{side:"LONG",openedAt:bars[120].time,netReturn:-0.01}];
  const changedFuture = bars.map((bar,i)=>i>120?{...bar,open:bar.open*3,high:bar.high*3,low:bar.low*3,close:bar.close*3}:bar);
  assert.equal(engine.buildLossPatterns(trades,bars)[0].key,engine.buildLossPatterns(trades,changedFuture)[0].key);
});


test("risk profile fails closed when recent market prices are invalid", () => {
  const invalidSamples = [
    Array(20).fill(100).concat([0]),
    Array(20).fill(100).concat([NaN]),
    Array(20).fill(100).concat([-1])
  ];
  for (const sample of invalidSamples) {
    const profile = engine.riskProfile(sample);
    assert.equal(profile.ready, false);
    assert.equal(profile.tooVolatile, true);
    assert.ok(Number.isFinite(profile.stopPct));
  }
});

test("bar normalization rejects impossible OHLC values and non-positive prices", () => {
  const bars = engine.normalizeBars([
    {time:1,open:100,high:102,low:99,close:101},
    {time:2,open:100,high:99,low:98,close:101},
    {time:3,open:100,high:102,low:101,close:99},
    {time:4,open:0,high:2,low:0,close:1},
    {time:5,open:100,high:103,low:98,close:102}
  ]);
  assert.deepEqual(bars.map(bar => bar.time), [1,5]);
});

test("bar normalization deduplicates timestamps and keeps chronological order", () => {
  const bars = engine.normalizeBars([
    {time:300,open:3,high:4,low:2,close:3},
    {time:100,open:1,high:2,low:1,close:2},
    {time:300,open:3,high:5,low:2,close:4}
  ]);
  assert.deepEqual(bars.map(bar => bar.time), [100,300]);
  assert.equal(bars[1].close, 4);
});


test("paper account equity includes estimated exit fees for open positions", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const start = runner.indexOf("function equity(s)");
  const end = runner.indexOf("\nfunction reconcileAccounting", start);
  const equitySource = runner.slice(start, end);
  const helperStart = runner.indexOf("function estimateUnrealizedPosition");
  const helperEnd = runner.indexOf("\nfunction equity", helperStart);
  const estimateSource = runner.slice(helperStart, helperEnd);
  assert.match(estimateSource, /estimatedExitFee/);
  assert.match(estimateSource, /executableExitPrice \* p\.qty \* FEE/);
  assert.match(equitySource, /estimateUnrealizedPosition\(p,mark\)/);
  assert.match(equitySource, /p\.margin \+ \(estimate\.valid \? estimate\.net : 0\)/);
});


test("dashboard drawdown is measured against account equity, not accumulated profit", () => {
  const fs = require("node:fs");
  const dashboard = fs.readFileSync(require("node:path").join(__dirname, "../server-status.js"), "utf8");
  assert.match(dashboard, /function stats\(items, initialCapital = 100\)/);
  assert.match(dashboard, /curve=Number\.isFinite\(initialCapital\)&&initialCapital>0\?initialCapital:100,peak=curve,dd=0/);
  assert.match(dashboard, /stats\(history,Number\(data\.initial\)\|\|100\)/);
});


test("Futures funding refreshes are concurrency-limited and isolated per position", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const start = runner.indexOf("async function processFunding(s, errors = [])");
  const end = runner.indexOf("\nasync function main()", start);
  const source = runner.slice(start, end);
  assert.match(source, /await Promise\.all\(positions\.map/);
  assert.match(source, /await acquireMarketSlot\(\)/);
  assert.match(source, /finally \{\s*releaseMarketSlot\(\)/);
  assert.match(source, /catch \(error\) \{\s*errors\.push\("funding "/);
});


test("exchange candle parser validates raw OHLC before runner stop/take processing", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const start = runner.indexOf("function parseCandleRows(payload, symbol)");
  const end = runner.indexOf("\nasync function fetchCandles", start);
  const source = runner.slice(start, end);
  assert.match(source, /Array\.isArray\(row\)/);
  assert.match(source, /prices\.some\(value => !Number\.isFinite\(value\) \|\| value <= 0\)/);
  assert.match(source, /candle\.high < Math\.max\(candle\.open,candle\.close\)/);
  assert.match(source, /candle\.low > Math\.min\(candle\.open,candle\.close\)/);
  assert.match(source, /byTime\.set\(candle\.time,candle\)/);
  assert.match(source, /\.sort\(\(a,b\) => a\.time - b\.time\)/);
});



test("backtest finalization reuses the known exit candle without rescanning normalized bars", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /function finish\(exitRaw, reason, exitBar\)/);
  assert.match(source, /const exitTime = exitBar\.time/);
  assert.doesNotMatch(source, /bars\.find\(bar=>bar\.time===exitTime\)/);
  assert.match(source, /finish\(position\.stop, "stop", bar\)/);
  assert.match(source, /finish\(position\.take, "take", bar\)/);
  assert.match(source, /finish\(bar\.close, "time", bar\)/);
  assert.match(source, /finish\(bars\[bars\.length - 1\]\.close, "data_end", bars\[bars\.length - 1\]\)/);
});

test("backtest mark-to-market equity includes entry and estimated exit fees", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.ok(source.includes("- feeRate - (bar.close / position.entry) * feeRate -"));
});


test("risk agent blocks stacking a second position in the same market and symbol", () => {
  const Agents = require("../agent-system.js");
  const result = Agents.review({
    decision:null, closes:Array(100).fill(100), kind:"spot",
    history:[], profile:{ready:true,tooVolatile:false},
    context:{feedFresh:true,dailyStopped:false,sameMarketPosition:true,
      openRiskPct:0,maxOpenRiskPct:0.01}
  });
  const risk = result.agents.find(agent => agent.name === "Risk koruyucusu");
  assert.equal(risk.ok,false);
  assert.match(risk.reason,/zaten açık sanal pozisyon/);
});

test("runner passes same-symbol open-position state into the risk agents", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner,/sameMarketPosition:s\.positions\.some\(p=>p\.kind===kind&&p\.symbol===symbol\)/);
});


test("coin scanner ranks aligned momentum and rejects flat or counter-trend candidates", () => {
  const Agents = require("../agent-system.js");
  const rising = Array.from({length:100},(_,i)=>100+i*0.08+Math.sin(i*0.7)*0.03);
  const long = Agents.scanCandidate(rising,"LONG",{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now()});
  const short = Agents.scanCandidate(rising,"SHORT",{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now()});
  const flat = Agents.scanCandidate(Array(100).fill(100),"LONG",{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now()});
  assert.equal(long.ok,true);
  assert.ok(long.score>=55&&long.score<=100);
  assert.equal(short.ok,false);
  assert.equal(flat.ok,false);
});

test("agent review includes the coin scanner as a required entry gate", () => {
  const Agents = require("../agent-system.js");
  const rising = Array.from({length:100},(_,i)=>100+i*0.08+Math.sin(i*0.7)*0.03);
  const marketBars=rising.map((close,i)=>({time:i*300000,open:close,high:close*1.001,low:close*0.999,close,volume:1000}));
  const review = Agents.review({decision:{side:"LONG",id:"test",qualityPass:true,ready:true,fallback:false,trades:18,profitFactor:1.4,maxDrawdown:0.02,netReturn:0.015,sampleSize:1500,validationSize:500},closes:rising,
    kind:"spot",history:[],profile:{ready:true,tooVolatile:false},
    context:{feedFresh:true,dailyStopped:false,sameMarketPosition:false,marketQuality:{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now(),crossExchangeValid:true,crossExchangeDivergencePct:0.001,orderBook:{timestamp:Date.now(),spreadPct:0.0005,depthQuote:5000,requestLatencyMs:100}},executionFill:{accepted:true,fillRatio:1},marketBars,correlatedOpenRiskPct:0,maxCorrelatedRiskPct:0.006,openRiskPct:0,maxOpenRiskPct:1}});
  assert.equal(review.total,12);
  assert.equal(review.agents[0].name,"Coin tarayıcı");
  assert.equal(review.allowed,true);
});


test("coin scanner requires fresh liquidity metadata and rejects thin or wide-spread markets", () => {
  const Agents = require("../agent-system.js");
  const rising = Array.from({length:100},(_,i)=>100+i*0.08+Math.sin(i*0.7)*0.03);
  const healthy = Agents.scanCandidate(rising,"LONG",{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now()});
  const thin = Agents.scanCandidate(rising,"LONG",{eligible:false,turnover24h:500000,spreadPct:0.0005,snapshotAt:Date.now()});
  const wide = Agents.scanCandidate(rising,"LONG",{eligible:true,turnover24h:5000000,spreadPct:0.01,snapshotAt:Date.now()});
  const missing = Agents.scanCandidate(rising,"LONG",null);
  const stale = Agents.scanCandidate(rising,"LONG",{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now()-120000});
  assert.equal(healthy.ok,true);
  assert.equal(thin.ok,false);
  assert.equal(wide.ok,false);
  assert.equal(missing.ok,false);
  assert.equal(stale.ok,false);
});

test("runner ranks OKX ticker liquidity and continues managing open positions outside shortlist", () => {
  const fs = require("node:fs");
  const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  assert.match(runner,/market\/tickers\?instType=/);
  assert.match(runner,/MIN_24H_TURNOVER_USD/);
  assert.match(runner,/MAX_SPREAD_PCT/);
  assert.match(runner,/liquidityScore/);
  assert.match(runner,/Existing positions must still receive stop\/take\/funding\/mark management/);
  assert.match(runner,/qualityByMarket\.get\(kind \+ ":" \+ symbol\) \|\| null/);
});


test("skeptical auditor blocks fallback strategies and weak out-of-sample evidence", () => {
  const Agents = require("../agent-system.js");
  const robust = {ready:true,qualityPass:true,fallback:false,trades:18,profitFactor:1.4,
    maxDrawdown:0.02,netReturn:0.015,sampleSize:1500,validationSize:500};
  assert.equal(Agents.skepticAgent(robust).ok,true);
  assert.equal(Agents.skepticAgent({...robust,fallback:true}).ok,false);
  assert.equal(Agents.skepticAgent({...robust,profitFactor:1.1}).ok,false);
  assert.equal(Agents.skepticAgent({...robust,maxDrawdown:0.05}).ok,false);
  assert.equal(Agents.skepticAgent({...robust,validationSize:20}).ok,false);
  assert.equal(Agents.skepticAgent({...robust,qualityPass:false}).ok,false);
});

test("multi-agent review includes an independent skeptical auditor as a required gate", () => {
  const Agents = require("../agent-system.js");
  const closes = Array.from({length:120},(_,i)=>100+i*0.08+Math.sin(i/5)*0.2);
  const review = Agents.review({decision:{side:"LONG",id:"test",qualityPass:true,ready:true,
    fallback:false,trades:18,profitFactor:1.4,maxDrawdown:0.02,netReturn:0.015,
    sampleSize:1500,validationSize:500},closes,kind:"spot",history:[],
    profile:{ready:true,tooVolatile:false},context:{feedFresh:true,dailyStopped:false,
      sameMarketPosition:false,marketQuality:{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now(),crossExchangeValid:true,crossExchangeDivergencePct:0.001},
      openRiskPct:0,maxOpenRiskPct:1}});
  assert.equal(review.total,12);
  assert.equal(review.agents.at(-1).name,"Şüpheci denetçi");
  assert.equal(review.agents.at(-1).ok,true);
});


test("counter-thesis agent vetoes strong adverse movement and fails closed on weak samples", () => {
  const Agents = require("../agent-system.js");
  const adverseLong = Array.from({length:30},(_,i)=>100-i*0.12);
  const supportiveLong = Array.from({length:30},(_,i)=>100+i*0.12);
  assert.equal(Agents.counterThesisAgent(adverseLong,"LONG").ok,false);
  assert.equal(Agents.counterThesisAgent(supportiveLong,"LONG").ok,true);
  assert.equal(Agents.counterThesisAgent(Array(10).fill(100),"LONG").ok,false);
  assert.equal(Agents.counterThesisAgent(adverseLong,"SIDEWAYS").ok,false);
});

test("counter-thesis agent remains mandatory alongside portfolio and anomaly gates", () => {
  const Agents = require("../agent-system.js");
  const closes = Array.from({length:120},(_,i)=>100+i*0.08+Math.sin(i/5)*0.2);
  const review = Agents.review({decision:{side:"LONG",id:"test",qualityPass:true,ready:true,
    fallback:false,trades:18,profitFactor:1.4,maxDrawdown:0.02,netReturn:0.015,
    sampleSize:1500,validationSize:500},closes,kind:"spot",history:[],
    profile:{ready:true,tooVolatile:false},context:{feedFresh:true,dailyStopped:false,
      sameMarketPosition:false,marketQuality:{eligible:true,turnover24h:5000000,spreadPct:0.0005,snapshotAt:Date.now(),crossExchangeValid:true,crossExchangeDivergencePct:0.001},
      openRiskPct:0,maxOpenRiskPct:1}});
  assert.equal(review.total,12);
  assert.ok(review.agents.some(agent=>agent.name==="Karşı-tez araştırmacısı"));
  assert.equal(review.agents.at(-1).name,"Şüpheci denetçi");
});

test("anomaly auditor vetoes joint extreme volume and candle-range spikes",()=>{
 const Agents=require("../agent-system.js");
 const bars=Array.from({length:25},()=>({open:100,high:100.5,low:99.5,close:100,volume:1000}));
 bars[24]={open:100,high:106,low:94,close:105,volume:12000};
 assert.equal(Agents.anomalyAgent(bars).ok,false);
 assert.equal(Agents.anomalyAgent(bars.slice(0,24)).ok,false);
});
test("portfolio auditor blocks correlated exposure at its configured limit",()=>{
 const Agents=require("../agent-system.js");
 assert.equal(Agents.portfolioRiskAgent({correlatedOpenRiskPct:0.004,maxCorrelatedRiskPct:0.006}).ok,true);
 assert.equal(Agents.portfolioRiskAgent({correlatedOpenRiskPct:0.006,maxCorrelatedRiskPct:0.006}).ok,false);
 assert.equal(Agents.portfolioRiskAgent({}).ok,false);
});
test("aggregate open portfolio risk rejects negative, invalid, and overflowing risk budgets", () => {
 const fs = require("node:fs");
 const runner = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
 assert.match(runner,/function aggregateOpenRiskCash\(s\)/);
 assert.match(runner,/if\(!Number\.isFinite\(risk\)\|\|risk<0\)return Infinity/);
 assert.match(runner,/return Number\.isFinite\(total\)\?total:Infinity/);
 assert.equal((runner.match(/aggregateOpenRiskCash\(s\)/g)||[]).length,4);
});
test("runner derives relative volume anomaly checks from OHLCV and correlates simultaneous positions",()=>{
 const fs=require("node:fs");
 const runner=fs.readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 assert.match(runner,/volume:Number\(row\[5\]\)/);
 assert.match(runner,/snapshotAt = Number\(row\.ts\)/);
 assert.match(runner,/kind === "spot" \? volumeCcy24h : volumeCcy24h \* last/);
 assert.match(runner,/snapshotAgeMs > 90000/);
 assert.match(runner,/function correlation\(a,b\)/);
 assert.match(runner,/corr<0\.85/);
 assert.match(runner,/hasOwnProperty\.call\(p,"riskBudgetCash"\)/);
 assert.match(runner,/return Number\.isFinite\(total\)\?total:Infinity/);
 assert.match(runner,/marketBars:workingBars/);
 assert.match(runner,/maxCorrelatedRiskPct:0\.006/);
});

test("coin scanner rejects missing and stale liquidity snapshot timestamps",()=>{
 const Agents=require("../agent-system.js");
 const rising=Array.from({length:100},(_,i)=>100+i*0.08+Math.sin(i*0.7)*0.03);
 const base={eligible:true,turnover24h:5000000,spreadPct:0.0005};
 assert.equal(Agents.scanCandidate(rising,"LONG",{...base,snapshotAt:Date.now()}).ok,true);
 assert.equal(Agents.scanCandidate(rising,"LONG",base).ok,false);
 assert.equal(Agents.scanCandidate(rising,"LONG",{...base,snapshotAt:Date.now()-90001}).ok,false);
});

test("OKX ticker liquidity uses quote turnover for spot and marked base volume for swaps",()=>{
 const fs=require("node:fs");
 const runner=fs.readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 assert.match(runner,/kind === "spot" \? volumeCcy24h : volumeCcy24h \* last/);
 assert.match(runner,/const volumeCcy24h = Number\(row\.volCcy24h\), snapshotAt = Number\(row\.ts\)/);
 assert.match(runner,/snapshotAgeMs < 0 \|\| snapshotAgeMs > 90000/);
});

test("walk-forward research rejects unsupported market types",()=>{
 const Strategy=require("../strategy-engine.js");
 const result=Strategy.walkForwardResearch(Array.from({length:1800},(_,i)=>100+i*0.01),"margin");
 assert.equal(result.ready,false);
 assert.equal(result.passed,false);
 assert.match(result.reason,/desteklenmeyen piyasa türü/);
 assert.deepEqual(result.folds,[]);
});

test("walk-forward research fails closed when there are too few independent periods",()=>{
 const Strategy=require("../strategy-engine.js");
 const result=Strategy.walkForwardResearch(Array.from({length:1000},(_,i)=>100+i*0.01),"spot");
 assert.equal(result.ready,false);
 assert.equal(result.passed,false);
 assert.ok(result.requiredSample>=1200);
});
test("walk-forward readiness accounts for step spacing between validation folds",()=>{
 const bars=Array.from({length:650},(_,i)=>({time:i*300000,open:100,high:101,low:99,close:100}));
 const result=engine.walkForwardResearch(bars,"spot",{trainSize:300,testSize:100,stepSize:200,minFolds:3});
 assert.equal(result.ready,false);
 assert.equal(result.sampleSize,650);
 assert.equal(result.requiredSample,800);
 assert.equal(result.folds.length,0);
});

test("walk-forward becomes ready at the exact minimum sample boundary",()=>{
 const bars=Array.from({length:800},(_,i)=>({time:i*300000,open:100,high:101,low:99,close:100}));
 const result=engine.walkForwardResearch(bars,"spot",{trainSize:300,testSize:100,stepSize:200,minFolds:3});
 assert.equal(result.ready,true);
 assert.equal(result.sampleSize,800);
 assert.equal(result.foldCount,3);
 assert.equal(result.validFolds,0);
 assert.equal(result.passed,false);
});



test("regime performance computes drawdown in close-time order when trade inputs are shuffled",()=>{
 const trades=[
  {regime:"bull_trend",netReturn:-0.5,closedAt:1000},
  {regime:"bull_trend",netReturn:1,closedAt:2000},
  {regime:"bull_trend",netReturn:-0.5,closedAt:3000}
 ];
 const report=engine.summarizeRegimePerformance([...trades].reverse(),1);
 const bull=report.regimes.find(item=>item.regime==="bull_trend");
 assert.ok(Math.abs(bull.netReturn-(-0.5))<1e-12);
 assert.ok(Math.abs(bull.maxDrawdown-0.5)<1e-12);
});

test("walk-forward exposes out-of-sample regime metrics and blocks regime claims with thin samples",()=>{
 const bars=Array.from({length:1800},(_,i)=>{
  const close=100+Math.sin(i/11)*2+i*0.001;
  return {time:i*300000,open:close,high:close+0.3,low:close-0.3,close};
 });
 const result=engine.walkForwardResearch(bars,"spot",{trainSize:600,testSize:200,stepSize:200,minFolds:3});
 assert.equal(result.ready,true);
 assert.ok(result.regimePerformance);
 assert.equal(result.regimePerformance.minimumTrades,5);
 assert.equal(result.passed,false);
 assert.ok(result.folds.filter(fold=>fold.selectedStrategy).every(fold=>fold.regimePerformance));
});

test("walk-forward regime performance requires repeated evidence across independent folds",()=>{
 const coverage=engine.summarizeWalkForwardRegimeCoverage([
  {regimePerformance:{regimes:[
   {regime:"bull_trend",trades:5},{regime:"bear_trend",trades:5}
  ]}},
  {regimePerformance:{regimes:[
   {regime:"bull_trend",trades:6},{regime:"bear_trend",trades:5}
  ]}},
  {regimePerformance:{regimes:[
   {regime:"bull_trend",trades:4}
  ]}}
 ],5,2);
 assert.equal(coverage.ready,true);
 assert.deepEqual(coverage.regimes,[
  {regime:"bear_trend",trades:10,folds:2,qualifiedFolds:2},
  {regime:"bull_trend",trades:15,folds:3,qualifiedFolds:2}
 ]);
 const concentrated=engine.summarizeWalkForwardRegimeCoverage([
  {regimePerformance:{regimes:[
   {regime:"bull_trend",trades:10},{regime:"bear_trend",trades:5}
  ]}},
  {regimePerformance:{regimes:[{regime:"bull_trend",trades:1}]}},
  {regimePerformance:{regimes:[{regime:"bull_trend",trades:1}]}}
 ],5,2);
 assert.equal(concentrated.ready,false);
 assert.equal(concentrated.regimes.find(x=>x.regime==="bear_trend").qualifiedFolds,1);
});

test("walk-forward research uses non-overlapping forward test windows after each training window",()=>{
 const Strategy=require("../strategy-engine.js");
 const bars=Array.from({length:1800},(_,i)=>({
  time:i*300000,open:100+Math.sin(i/11)*2+i*0.001,
  high:102+Math.sin(i/11)*2+i*0.001,low:98+Math.sin(i/11)*2+i*0.001,
  close:100+Math.sin(i/11)*2+i*0.001
 }));
 const result=Strategy.walkForwardResearch(bars,"spot",{trainSize:600,testSize:200,stepSize:200,minFolds:3});
 assert.equal(result.ready,true);
 assert.ok(result.folds.length>=3);
 for(const fold of result.folds){
  assert.equal(fold.trainEnd,fold.testStart);
  assert.ok(fold.trainStart<fold.trainEnd);
  assert.ok(fold.testEnd>fold.testStart);
 }
 for(let i=1;i<result.folds.length;i++)assert.ok(result.folds[i].testStart>=result.folds[i-1].testEnd);
});


test("backtest exposes explicit fee and slippage overrides while preserving defaults",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/costOptions\.feeRate/);
 assert.match(source,/costOptions\.slippageRate/);
 assert.match(source,/function backtest\(input, cfg, kind, tradeStartIndex = cfg\.slow \+ 16, fundingEvents = \[\], costOptions = \{\}\)/);
});
test("cost stress treats malformed options as safe defaults",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const cfg=engine.configs[0];
 const baseline=engine.costStressTest(bars,cfg,"spot");
 for (const invalid of [null,[], "invalid", 42]) {
  assert.deepEqual(engine.costStressTest(bars,cfg,"spot",invalid),baseline);
 }
});

test("cost stress research reports base, moderate and severe execution-cost scenarios",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"spot");
 assert.equal(result.ready,true);
 assert.deepEqual(result.scenarios.map(x=>x.id),["base","moderate_cost","severe_cost"]);
 assert.ok(result.scenarios.every(x=>Number.isFinite(x.netReturn)));
 assert.ok(result.scenarios[1].feeRate>result.scenarios[0].feeRate);
 assert.ok(result.scenarios[2].slippageRate>result.scenarios[1].slippageRate);
});
test("snapshot spread is multiplied exactly once in execution-cost stress",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close,quoteVolume:250000};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"spot",{
  spreadRate:0.001,orderNotionalQuote:1000,impactCoefficientBps:12,requireLiquidityImpact:true
 });
 assert.equal(result.scenarios[0].spreadRate,0.001);
 assert.equal(result.scenarios[1].spreadRate,0.0015);
 assert.equal(result.scenarios[2].spreadRate,0.002);
});
test("funding normalization reuses already sorted unique settlement arrays",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function normalizeFundingEvents(");
 const end=source.indexOf("\n  function normalizeBars(",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 assert.match(implementation,/let previousTime = -Infinity, alreadyNormalized = true/);
 assert.match(implementation,/event\.time <= previousTime/);
 assert.match(implementation,/if \(alreadyNormalized\) return input;/);
 assert.ok(implementation.indexOf("if (alreadyNormalized) return input;")<implementation.indexOf("const byTime = new Map();"));
 assert.ok(implementation.includes("const byTime = new Map();"),"unsorted or conflicting inputs retain the normalization fallback");
});
test("funding normalization excludes conflicting rates at the same settlement timestamp",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"futures",{
  fundingEvents:[
   {time:200*300000,rate:0.0002},
   {time:200*300000,rate:-0.0003},
   {time:220*300000,rate:0.0001}
  ]
 });
 assert.equal(result.assumptions.fundingEventsProvided,1);
 assert.equal(result.assumptions.fundingStressTested,true);
 assert.equal(result.scenarios.at(-1).id,"funding_2x");
});

test("futures cost stress only claims funding stress when historical funding events are supplied",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const without=engine.costStressTest(bars,engine.configs[0],"futures");
 assert.equal(without.assumptions.fundingStressTested,false);
 assert.equal(without.scenarios.some(x=>x.id==="funding_2x"),false);
 const withEvents=engine.costStressTest(bars,engine.configs[0],"futures",{
  fundingEvents:[{time:200*300000,rate:0.0002}]
 });
 assert.equal(withEvents.assumptions.fundingStressTested,true);
 assert.equal(withEvents.scenarios.at(-1).id,"funding_2x");
});
test("walk-forward funding events are separated into their historical train and test windows",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/trainFunding=.*filter\(event=>event&&Number\.isFinite\(event\.time\)&&event\.time>=trainStartTime&&event\.time<trainEndTime\)/);
 assert.match(source,/testFunding=.*filter\(event=>event&&Number\.isFinite\(event\.time\)&&event\.time>=testStartTime&&event\.time<testEndTime\)/);
});


test("strategy approval requires passing validation-window cost stress",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/const costStress = costStressTest\(validation, cfg, kind/);
 assert.match(source,/costStress\.passed && walkForward\.passed/);
 assert.match(source,/costStress:\{passed:costStress\.passed/);
});


test("cost stress fails closed for a flat market without a minimum trade sample",()=>{
 const flat=Array.from({length:500},(_,i)=>({time:i*300000,open:100,high:100,low:100,close:100}));
 const result=engine.costStressTest(flat,engine.configs[0],"spot");
 assert.equal(result.ready,true);
 assert.equal(result.passed,false);
 assert.ok(result.scenarios.every(x=>x.trades===0));
});
test("doubled funding scenario is explicitly separated from execution-cost multipliers",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"futures",{fundingEvents:[{time:200*300000,rate:0.0002}]});
 const funding=result.scenarios.find(x=>x.id==="funding_2x");
 assert.equal(funding.fundingMultiplier,2);
 assert.equal(funding.feeRate,result.scenarios[1].feeRate);
 assert.equal(funding.slippageRate,result.scenarios[1].slippageRate);
});


test("OHLCV normalization preserves spread and quote-volume microstructure fields",()=>{
 const bars=engine.normalizeBars([{time:1,open:10,high:11,low:9,close:10.5,volume:120,quoteVolume:1260,bidAskSpreadRate:0.001}]);
 assert.equal(bars[0].volume,120);
 assert.equal(bars[0].quoteVolume,1260);
 assert.equal(bars[0].bidAskSpreadRate,0.001);
});
test("execution cost stress reports spread and liquidity impact assumptions",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close,
    quoteVolume:250000,bidAskSpreadRate:0.0008};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"spot",{
  orderNotionalQuote:1000,impactCoefficientBps:12
 });
 assert.equal(result.assumptions.spreadDataProvided,true);
 assert.equal(result.assumptions.quoteVolumeCoverage,1);
 assert.equal(result.assumptions.marketImpactTested,true);
 assert.ok(result.scenarios[1].spreadMultiplier>result.scenarios[0].spreadMultiplier);
 assert.ok(result.scenarios[2].impactCoefficientBps>result.scenarios[1].impactCoefficientBps);
});
test("cost stress does not claim liquidity impact was tested without order size and quote volume",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"spot",{impactCoefficientBps:12});
 assert.equal(result.assumptions.marketImpactTested,false);
 assert.equal(result.assumptions.quoteVolumeCoverage,0);
});


test("strategy analysis forwards measured execution-cost inputs into holdout stress",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/function analyze\(input, kind, tradeHistory = \[\], fundingEvents = \[\], costOptions = \{\}, targetSymbol = null\)/);
 assert.match(source,/\.\.\.costOptions, tradeStartIndex:split-validationStart, fundingEvents:validationFundingEvents/);
});


test("paper runner parses quote-currency candle turnover for liquidity impact estimates",()=>{
 const runner=require("node:fs").readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 assert.match(runner,/quoteVolume:Number\(row\[7\]\)/);
 assert.match(runner,/function executionImpactRate\(candle, notional\)/);
 assert.match(runner,/notional \/ candle\.quoteVolume/);
});
test("paper runner includes spread and market impact in entry, exit and open-position marks",()=>{
 const runner=require("node:fs").readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 assert.match(runner,/const entryExecutionCostRate = SLIP \+ bookSpreadRate \+ bookImpactRate/);
 assert.match(runner,/executePaperExit\(s,p,p\.take,"Take-profit",candle,marketQuality,exitCostRates\)/);
 assert.match(runner,/const estimatedExit = candle\.close/);
 assert.match(runner,/estimateUnrealizedPosition\(p,candle\.close\)/);
 assert.match(runner,/updatePosition\(s, p, candle, candleMarketQuality\)/);
 assert.match(runner,/openPosition\(s, kind, symbol, decision\.side,[\s\S]*candleMarketQuality, candle, entryRegime, executionFill\)/);
});
test("cost research labels current spread as a proxy rather than historical spread data",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/const spreadSource=historicalSpreadCoverage===1\?"historical_candle_data"/);
});


test("production cost approval fails closed when quote-volume coverage is insufficient",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"spot",{
  spreadRate:0.0008,orderNotionalQuote:1000,impactCoefficientBps:12,requireLiquidityImpact:true
 });
 assert.equal(result.assumptions.spreadDataProvided,true);
 assert.equal(result.assumptions.marketImpactTested,false);
 assert.equal(result.passed,false);
 assert.match(result.reason,/kotasyon hacmi/);
});


test("futures cost approval fails closed without sufficient historical funding observations",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close,quoteVolume:250000};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"futures",{
  spreadRate:0.0008,orderNotionalQuote:1000,impactCoefficientBps:12,
  requireLiquidityImpact:true,requireFundingData:true,fundingEvents:[]
 });
 assert.equal(result.assumptions.fundingDataPass,false);
 assert.equal(result.assumptions.fundingStressPass,false);
 assert.equal(result.passed,false);
 assert.match(result.reason,/fonlama geçmişi yetersiz/);
});
test("backtest resolves duplicate funding timestamps consistently with cost stress",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/const orderedFundingEvents = normalizeFundingEvents\(fundingEvents\)/);
});

test("cost stress counts only valid unique funding observations",()=>{
 const bars=Array.from({length:320},(_,i)=>({time:i*300000,open:100,high:101,low:99,close:100}));
 const result=engine.costStressTest(bars,engine.configs[0],"futures",{
  requireFundingData:true,
  fundingEvents:[null,{time:1000,rate:0.0001},{time:1000,rate:0.0001},{time:NaN,rate:0.0002},{time:2000,rate:Infinity}]
 });
 assert.equal(result.assumptions.fundingEventsProvided,1);
 assert.equal(result.assumptions.fundingDataPass,false);
 assert.equal(result.assumptions.fundingStressTested,true);
 assert.equal(result.scenarios.some(s=>s.id==="funding_2x"),true);
});

test("futures cost stress adds a doubled-funding scenario when observations exist",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close,quoteVolume:250000};
 });
 const fundingEvents=[1,2,3].map((n)=>({time:n*10000000,rate:0.0001}));
 const result=engine.costStressTest(bars,engine.configs[0],"futures",{
  spreadRate:0.0008,orderNotionalQuote:1000,impactCoefficientBps:12,
  requireLiquidityImpact:true,requireFundingData:true,fundingEvents
 });
 assert.equal(result.assumptions.fundingDataPass,true);
 const doubled=result.scenarios.find(x=>x.id==="funding_2x");
 assert.ok(doubled);
 assert.equal(result.assumptions.fundingStressPass,doubled.trades>=5&&doubled.netReturn>0&&doubled.profitFactor>=1.05&&doubled.maxDrawdown<=0.05);
});


test("negative spread inputs are not accepted as execution evidence",()=>{
 const bars=Array.from({length:500},(_,i)=>{
  const close=100+i*0.025+Math.sin(i/4)*0.35;
  return {time:i*300000,open:close,high:close+0.08,low:close-0.08,close,quoteVolume:250000};
 });
 const result=engine.costStressTest(bars,engine.configs[0],"spot",{
  spreadRate:-0.001,orderNotionalQuote:1000,impactCoefficientBps:12,requireLiquidityImpact:true
 });
 assert.equal(result.assumptions.spreadDataProvided,false);
 assert.equal(result.passed,false);
});


test("paper account equity marks positions at conservative executable exit value",()=>{
 const runner=require("node:fs").readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 assert.match(runner,/function estimateUnrealizedPosition\(p,[\s\S]*estimatedExitFee/);
 assert.match(runner,/const executableGross = \(executableExitPrice - p\.entry\) \* p\.qty \* direction/);
 assert.match(runner,/return sum \+ p\.margin \+ \(estimate\.valid \? estimate\.net : 0\)/);
});
test("paper runner persists executable exit cost and dashboard uses it in floating PnL",()=>{
 const runner=require("node:fs").readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 const dashboard=require("node:fs").readFileSync(require("node:path").join(__dirname,"../server-status.js"),"utf8");
 assert.match(runner,/p\.estimatedExitCostRate = SLIP \+ extraExecutionCostRate/);
 assert.match(dashboard,/const executableExit=mark\*/);
 assert.match(dashboard,/const executableExit=current\*/);
 assert.match(dashboard,/qty\*executableExit\*0\.001/);
 assert.match(dashboard,/Tahmini çıkış maliyeti/);
});

test("walk-forward funding windows ignore null event entries",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.equal((source.match(/filter\(event=>event&&Number\.isFinite\(event\.time\)&&event\.time>=/g)||[]).length,3);
});

test("walk-forward research safely defaults malformed options",()=>{
 const bars=Array.from({length:1200},(_,i)=>{
  const close=100+Math.sin(i/11)*2+i*0.001;
  return {time:i*300000,open:close,high:close+0.3,low:close-0.3,close};
 });
 const baseline=engine.walkForwardResearch(bars,"spot");
 for(const options of [null,[], "invalid", 42]) {
  const result=engine.walkForwardResearch(bars,"spot",options);
  assert.equal(result.ready,baseline.ready);
  assert.equal(result.sampleSize,baseline.sampleSize);
  assert.equal(result.requiredSample,baseline.requiredSample);
  assert.deepEqual(result.folds,baseline.folds);
 }
});

test("walk-forward sample readiness counts unique candle timestamps",()=>{
 const uniqueBars=Array.from({length:1200},(_,i)=>{
  const close=100+Math.sin(i/11)*2+i*0.001;
  return {time:i*300000,open:close,high:close+0.3,low:close-0.3,close};
 });
 const duplicatedBars=[...uniqueBars.slice(0,1100),...uniqueBars.slice(0,100)];
 const result=engine.walkForwardResearch(duplicatedBars,"spot",{trainSize:600,testSize:200,stepSize:200,minFolds:3});
 assert.equal(result.ready,false);
 assert.equal(result.sampleSize,1100);
 assert.equal(result.requiredSample,1200);
});

test("walk-forward uses execution costs in training and forward validation",()=>{
 const bars=Array.from({length:1800},(_,i)=>{
  const close=100+Math.sin(i/11)*2+i*0.001;
  return {time:i*300000,open:close,high:close+0.3,low:close-0.3,close};
 });
 const result=engine.walkForwardResearch(bars,"spot",{trainSize:600,testSize:200,stepSize:200,minFolds:3,
  costOptions:{feeRate:0.001,slippageRate:0.0003}});
 assert.equal(result.ready,true);
 assert.ok(result.folds.length>=3);
 const selected=result.folds.filter(fold=>fold.selectedStrategy);
 assert.ok(selected.every(fold=>Number.isFinite(fold.trainingReturn)&&Number.isFinite(fold.validationReturn)));
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/backtest\(training,cfg,kind,cfg\.slow\+16,trainFunding,trainingCostOptions\)/);
 assert.match(source,/backtest\(validationInput,best\.cfg,kind,testStart-Math\.max\(0,testStart-warmup\),testFunding,options\.costOptions\|\|\{\}\)/);
});

test("range mean-reversion candidates only signal in a confirmed range regime",()=>{
 const Strategy=require("../strategy-engine.js");
 const config=Strategy.configs.find(item=>item.mode==="range");
 assert.ok(config);
 const lower=Array.from({length:120},(_,i)=>100+(i%2?0.3:-0.3));
 lower[119]=99.4;
 assert.equal(Strategy.classifyMarketRegime(lower),"range");
 assert.equal(Strategy.signalAt(lower,lower.length-1,config,"spot"),"LONG");
 const upper=Array.from({length:120},(_,i)=>100+(i%2?0.3:-0.3));
 upper[119]=100.6;
 assert.equal(Strategy.classifyMarketRegime(upper),"range");
 assert.equal(Strategy.signalAt(upper,upper.length-1,config,"futures"),"SHORT");
 const trending=Array.from({length:120},(_,i)=>100+i*0.1);
 assert.notEqual(Strategy.classifyMarketRegime(trending),"range");
 assert.equal(Strategy.signalAt(trending,trending.length-1,config,"futures"),null);
});

test("automatic strategy approval requires independent walk-forward consistency",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 assert.match(source,/const walkForward = walkForwardResearch\(sample, kind, \{ fundingEvents, costOptions \}\)/);
 assert.match(source,/costStress\.passed && walkForward\.passed/);
 assert.match(source,/walkForward:\{ready:walkForward\.ready,passed:walkForward\.passed/);
});


test("funding mark-price liquidation is queued for a fresh order-book-backed exit",()=>{
 const runner=require("node:fs").readFileSync(require("node:path").join(__dirname,"../server/paper-runner.cjs"),"utf8");
 const start=runner.indexOf("async function processFunding");
 const end=runner.indexOf("\nasync function main()",start);
 assert.ok(start>=0&&end>start);
 const funding=runner.slice(start,end);
 assert.match(funding,/p\.pendingExit\s*=\s*\{reason:"Tahmini likidasyon"/);
 assert.doesNotMatch(funding,/recordClose\(s,\s*p,\s*mark,\s*"Tahmini likidasyon"/);
 assert.match(runner,/if\(p\.pendingExit\)[\s\S]*executePaperExit\(s,p,pending\.referencePrice/);
});


test("paper runner derives floating PnL from spread and quote-volume impact costs",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const now=Date.now();
 const position={id:"spot-BTCUSDT",kind:"spot",symbol:"BTCUSDT",side:"LONG",qty:10,notional:1000,
  margin:1000,initialMargin:1000,fee:1,fundingPaid:0,entry:100,referenceEntryPrice:100,
  stop:90,take:110,entryCostBreakdown:{slippage:0,spread:0,impact:0},riskBudgetCash:10,
  opened:new Date(now-1000).toISOString(),leverage:1};
 const state={spot:0,futures:0,positions:[position],history:[],auditTrail:[],lastClosedCandle:{}};
 const candle={time:now-300000,open:100,high:101,low:99,close:100,quoteVolume:1000};
 Paper.updatePosition(state,position,candle,{spreadPct:0.02});
 const expectedExitCostRate=0.0003+0.01+0.0012;
 assert.ok(Math.abs(position.estimatedExitCostRate-expectedExitCostRate)<1e-12);
 const expectedExecutableExit=100*(1-expectedExitCostRate);
 assert.ok(Math.abs(position.unrealized-(expectedExecutableExit-100)*10)<1e-9);
 assert.equal(state.history.length,0);
});


test("paper runner refuses to reset unreadable or structurally invalid persisted state",()=>{
 const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
 const Paper=require("../server/paper-runner.cjs");
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"crypto-beast-state-"));
 const malformed=path.join(dir,"malformed.json");
 fs.writeFileSync(malformed,'{"schemaVersion":1');
 assert.throws(()=>Paper.loadState(malformed),/refusing to reset persisted state/i);
 assert.equal(fs.readFileSync(malformed,"utf8"),'{"schemaVersion":1');
 const invalid=path.join(dir,"invalid.json");
 fs.writeFileSync(invalid,JSON.stringify({schemaVersion:99,spot:50,futures:50}));
 assert.throws(()=>Paper.loadState(invalid),/refusing to reset persisted state/i);
 const absent=Paper.loadState(path.join(dir,"not-created.json"));
 assert.equal(absent.mode,"paper-only");
 assert.deepEqual(absent.auditTrail,[]);
 assert.ok(Number.isFinite(Date.parse(absent.evidenceStartedAt)));
 fs.rmSync(dir,{recursive:true,force:true});
});

test("paper runner atomically persists a valid paper state snapshot",()=>{
 const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
 const Paper=require("../server/paper-runner.cjs");
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"crypto-beast-save-"));
 const file=path.join(dir,"nested","bot-state.json");
 const state=Paper.fresh();
 state.status="active";
 Paper.saveState(state,file);
 const saved=JSON.parse(fs.readFileSync(file,"utf8"));
 assert.equal(saved.status,"active");
 assert.equal(saved.mode,"paper-only");
 assert.equal(fs.existsSync(file+".tmp"),false);
 fs.rmSync(dir,{recursive:true,force:true});
});


test("walk-forward drawdown compounds across consecutive validation folds", () => {
  const result = engine.aggregateWalkForwardMetrics([
    { validationReturn: -0.10, validationDrawdown: 0.02 },
    { validationReturn: -0.10, validationDrawdown: 0.02 }
  ]);
  assert.equal(result.valid, true);
  assert.ok(Math.abs(result.compoundedReturn - (-0.19)) < 1e-12);
  // The second fold starts below the prior equity peak; its local drawdown
  // must be measured against that earlier peak, not treated in isolation.
  assert.ok(Math.abs(result.maxDrawdown - 0.19) < 1e-12);
});

test("walk-forward aggregate preserves peak drawdown after a later recovery", () => {
  const result = engine.aggregateWalkForwardMetrics([
    {validationReturn:-0.20,validationDrawdown:0.20},
    {validationReturn:0.50,validationDrawdown:0}
  ]);
  assert.equal(result.valid,true);
  assert.ok(Math.abs(result.compoundedReturn - 0.20) < 1e-12);
  assert.ok(Math.abs(result.maxDrawdown - 0.20) < 1e-12);
});

test("walk-forward aggregate rejects impossible returns and drawdown inputs", () => {
  assert.equal(engine.aggregateWalkForwardMetrics([{validationReturn:-1.1,validationDrawdown:0.1}]).valid, false);
  assert.equal(engine.aggregateWalkForwardMetrics([{validationReturn:0.1,validationDrawdown:1}]).valid, false);
  assert.equal(engine.aggregateWalkForwardMetrics([{validationReturn:NaN,validationDrawdown:0.1}]).valid, false);
});

test("walk-forward aggregate rejects equity overflow across individually finite folds", () => {
  const result = engine.aggregateWalkForwardMetrics([
    {validationReturn:Number.MAX_VALUE,validationDrawdown:0},
    {validationReturn:1,validationDrawdown:0}
  ]);
  assert.equal(result.valid,false);
  assert.equal(result.compoundedReturn,null);
  assert.equal(result.maxDrawdown,null);
});

test("walk-forward aggregate rejects empty or malformed fold collections", () => {
  for (const folds of [[], null, undefined, {}]) {
    const result = engine.aggregateWalkForwardMetrics(folds);
    assert.equal(result.valid, false);
    assert.equal(result.compoundedReturn, null);
    assert.equal(result.maxDrawdown, null);
  }
});

test("market quality agents fail closed on negative divergence and spread values",()=>{
 const Agents=require("../agent-system.js");
 assert.equal(Agents.crossExchangeAgent({crossExchangeValid:true,crossExchangeDivergencePct:0.001}).ok,true);
 assert.equal(Agents.crossExchangeAgent({crossExchangeValid:true,crossExchangeDivergencePct:-0.001}).ok,false);
 const now=Date.now();
 const fill={accepted:true,fillRatio:1};
 const valid={orderBook:{timestamp:now,spreadPct:0.001,depthQuote:10000,requestLatencyMs:100}};
 assert.equal(Agents.executionAgent(valid,fill).ok,true);
 assert.equal(Agents.executionAgent({...valid,orderBook:{...valid.orderBook,spreadPct:-0.001}},fill).ok,false);
});

test("forward evidence drawdown is deterministic for trades sharing a close timestamp",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    trades.push({kind,positionId:kind+"-a-win",positionClosed:true,net:10,returnPct:0.5,closed:new Date(start).toISOString()});
    trades.push({kind,positionId:kind+"-b-loss",positionClosed:true,net:-8,returnPct:-0.4,closed:new Date(start).toISOString()});
    for(let i=2;i<100;i++)trades.push({kind,positionId:kind+"-"+String(i).padStart(3,"0"),positionClosed:true,
      net:1,returnPct:0,closed:new Date(start+i*86400000*0.9).toISOString()});
  }
  const forward=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  const reversed=engine.evaluateForwardEvidence([...trades].reverse(),new Date(start).toISOString(),now);
  for(const kind of ["spot","futures"]){
    assert.ok(Math.abs(forward.markets[kind].drawdown-0.4)<1e-12);
    assert.equal(reversed.markets[kind].drawdown,forward.markets[kind].drawdown);
    assert.equal(reversed.markets[kind].net,forward.markets[kind].net);
  }
});
test("forward evidence reports consistent win rate and maximum consecutive losses per market",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    for(let i=0;i<100;i++){
      const loss=i>=40&&i<=42;
      trades.push({kind,positionId:kind+"-"+i,positionClosed:true,
        net:loss?-2:1,returnPct:loss?-0.01:0.01,
        closed:new Date(start+i*86400000*0.9).toISOString()});
    }
  }
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  for(const kind of ["spot","futures"]){
    const market=result.markets[kind];
    assert.equal(market.wins,97);
    assert.equal(market.losses,3);
    assert.equal(market.breakevenTrades,0);
    assert.equal(market.winRate,0.97);
    assert.equal(market.maxConsecutiveLosses,3);
    assert.equal(market.profitFactor,97/6);
    assert.equal(market.trades,market.wins+market.losses+market.breakevenTrades);
  }
});


test("forward evidence reports consistent average win-loss ratio and expectancy per market",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    for(let i=0;i<100;i++){
      const net=i<70?2:i<90?-3:0;
      trades.push({kind,positionId:kind+"-expectancy-"+i,positionClosed:true,
        net,returnPct:net>0?0.01:net<0?-0.01:0,
        closed:new Date(start+i*86400000*0.9).toISOString()});
    }
  }
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  for(const kind of ["spot","futures"]){
    const market=result.markets[kind];
    assert.equal(market.wins,70);
    assert.equal(market.losses,20);
    assert.equal(market.breakevenTrades,10);
    assert.equal(market.averageWin,2);
    assert.equal(market.averageLoss,3);
    assert.ok(Math.abs(market.winLossRatio-2/3)<1e-12);
    assert.equal(market.expectancy,0.8);
    assert.equal(market.expectancy,market.net/market.trades);
    assert.equal(market.profitFactor,140/60);
    assert.equal(market.invalidRecords,0);
  }
});

test("forward evidence handles average loss and win-loss ratio when there are no losing trades",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=["spot","futures"].flatMap(kind=>Array.from({length:100},(_,i)=>({
    kind,positionId:kind+"-no-loss-"+i,positionClosed:true,net:2,returnPct:0.01,
    closed:new Date(start+i*86400000*0.9).toISOString()
  })));
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  for(const kind of ["spot","futures"]){
    const market=result.markets[kind];
    assert.equal(market.averageWin,2);
    assert.equal(market.averageLoss,0);
    assert.equal(market.winLossRatio,Infinity);
    assert.equal(market.expectancy,2);
    assert.equal(market.invalidRecords,0);
  }
});


test("forward evidence risk-adjusted return metrics reconcile per market",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    for(let i=0;i<100;i++){
      const returnPct=i<50?0.02:i<75?-0.01:0;
      trades.push({kind,positionId:kind+"-risk-"+i,positionClosed:true,
        net:returnPct*100,returnPct,
        closed:new Date(start+i*86400000*0.9).toISOString()});
    }
  }
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  const expectedMean=0.0075;
  const expectedVolatility=Math.sqrt(0.00016875);
  const expectedDownsideDeviation=0.005;
  for(const kind of ["spot","futures"]){
    const market=result.markets[kind];
    assert.ok(Math.abs(market.meanReturnPct-expectedMean)<1e-12);
    assert.ok(Math.abs(market.returnVolatility-expectedVolatility)<1e-12);
    assert.ok(Math.abs(market.downsideDeviation-expectedDownsideDeviation)<1e-12);
    assert.ok(Math.abs(market.sharpeRatio-expectedMean/expectedVolatility)<1e-12);
    assert.ok(Math.abs(market.sortinoRatio-1.5)<1e-12);
    assert.ok(Math.abs(market.returnToDrawdown-market.meanReturnPct/market.drawdown)<1e-12);
    assert.equal(market.invalidRecords,0);
  }
});

test("forward evidence risk-adjusted ratios handle zero volatility and downside risk",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=["spot","futures"].flatMap(kind=>Array.from({length:100},(_,i)=>({
    kind,positionId:kind+"-constant-return-"+i,positionClosed:true,net:1,returnPct:0.01,
    closed:new Date(start+i*86400000*0.9).toISOString()
  })));
  const result=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  for(const kind of ["spot","futures"]){
    const market=result.markets[kind];
    assert.equal(market.returnVolatility,0);
    assert.equal(market.downsideDeviation,0);
    assert.equal(market.sharpeRatio,Infinity);
    assert.equal(market.sortinoRatio,Infinity);
    assert.equal(market.returnToDrawdown,Infinity);
    assert.equal(market.invalidRecords,0);
  }
});


test("forward evidence keeps Spot and Futures samples isolated and rejects unsupported closed-market records",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    for(let i=0;i<100;i++)trades.push({
      kind,positionId:kind+"-isolated-"+i,positionClosed:true,
      net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.9).toISOString()
    });
  }
  const clean=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(clean.status,"passed");
  assert.equal(clean.unsupportedMarketRecords,0);
  assert.equal(clean.markets.spot.trades,100);
  assert.equal(clean.markets.futures.trades,100);
  const contaminated=engine.evaluateForwardEvidence([...trades,{
    kind:"margin",positionId:"unsupported-market-1",positionClosed:true,
    net:100000,returnPct:0.5,closed:new Date(start+45*86400000).toISOString()
  }],new Date(start).toISOString(),now);
  assert.equal(contaminated.status,"failed");
  assert.equal(contaminated.passed,false);
  assert.equal(contaminated.unsupportedMarketRecords,1);
  assert.equal(contaminated.markets.spot.trades,100);
  assert.equal(contaminated.markets.futures.trades,100);
  assert.equal(contaminated.markets.spot.net,100);
  assert.equal(contaminated.markets.futures.net,100);
});


test("forward evidence reconciles net return with commissions execution costs and funding per market",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"]){
    for(let i=0;i<100;i++){
      const gross=2,fees=0.2,executionCosts=0.1;
      const fundingPaid=kind==="futures"?(i===1?-0.1:0.2):0;
      const net=gross-fees-executionCosts-fundingPaid;
      trades.push({kind,positionId:kind+"-ledger-"+i,positionClosed:true,
        gross,fees,executionCosts,fundingPaid,net,notional:100,returnPct:net/100,
        closed:new Date(start+i*86400000*0.9).toISOString()});
    }
  }
  const valid=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(valid.status,"passed");
  assert.equal(valid.markets.spot.invalidRecords,0);
  assert.equal(valid.markets.futures.invalidRecords,0);
  assert.ok(Math.abs(valid.markets.futures.net-(99*1.5+1.8))<1e-10);
  const inconsistent=trades.map(t=>t.kind==="futures"&&t.positionId==="futures-ledger-0"
    ?{...t,net:t.net+0.25,returnPct:(t.net+0.25)/t.notional}:t);
  const rejected=engine.evaluateForwardEvidence(inconsistent,new Date(start).toISOString(),now);
  assert.equal(rejected.status,"failed");
  assert.equal(rejected.markets.spot.invalidRecords,0);
  assert.equal(rejected.markets.spot.passed,true);
  assert.equal(rejected.markets.futures.invalidRecords,1);
  assert.equal(rejected.markets.futures.passed,false);
});


test("forward evidence rejects unrealized pnl inside explicitly closed Spot and Futures records",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"])for(let i=0;i<100;i++)trades.push({
    kind,positionId:kind+"-settled-"+i,positionClosed:true,
    net:1,returnPct:0.001,closed:new Date(start+i*86400000*0.9).toISOString()
  });
  const withOpenPnl=[...trades,{
    kind:"futures",positionId:"futures-unsettled-1",positionClosed:true,
    net:100,returnPct:0.1,unrealized:99,
    closed:new Date(start+45*86400000).toISOString()
  }];
  const result=engine.evaluateForwardEvidence(withOpenPnl,new Date(start).toISOString(),now);
  assert.equal(result.status,"failed");
  assert.equal(result.markets.spot.trades,100);
  assert.equal(result.markets.spot.invalidRecords,0);
  assert.equal(result.markets.spot.passed,true);
  assert.equal(result.markets.futures.trades,100);
  assert.equal(result.markets.futures.candidateTrades,101);
  assert.equal(result.markets.futures.invalidRecords,1);
  assert.equal(result.markets.futures.passed,false);
  const settled=engine.evaluateForwardEvidence([...trades,{
    kind:"futures",positionId:"futures-settled-zero",positionClosed:true,
    net:1,returnPct:0.001,unrealized:0,
    closed:new Date(start+45*86400000).toISOString()
  }],new Date(start).toISOString(),now);
  assert.equal(settled.markets.futures.invalidRecords,0);
  assert.equal(settled.markets.futures.trades,101);
});


test("forward evidence reconciles close prices and timestamps for Spot and Futures",()=>{
  const start=Date.parse(1000),now=start+90*86400000;
  const trades=[];
  for(const kind of ["spot","futures"])for(let i=0;i<100;i++)trades.push({
    kind,positionId:kind+"-close-"+i,positionClosed:true,side:"LONG",
    entry:100,entryFill:101,exitReference:110,exit:109,qty:1,
    gross:10,realizedGross:8,fees:0.1,executionCosts:0,fundingPaid:0,notional:100,net:9.9,returnPct:0.099,
    opened:new Date(start+i*86400000*0.9).toISOString(),
    closed:new Date(start+i*86400000*0.9+60000).toISOString()
  });
  const clean=engine.evaluateForwardEvidence(trades,new Date(start).toISOString(),now);
  assert.equal(clean.status,"passed");
  assert.equal(clean.markets.spot.invalidRecords,0);
  assert.equal(clean.markets.futures.invalidRecords,0);
  const mismatchedNotional=trades.map(t=>t.kind==="futures"&&t.positionId==="futures-close-1"
    ?{...t,notional:10000}:t);
  const badSize=engine.evaluateForwardEvidence(mismatchedNotional,new Date(start).toISOString(),now);
  assert.equal(badSize.markets.spot.invalidRecords,0);
  assert.equal(badSize.markets.spot.trades,100);
  assert.equal(badSize.markets.futures.invalidRecords,1);
  assert.equal(badSize.markets.futures.trades,99);
  const corrupted=trades.map(t=>t.kind==="futures"&&t.positionId==="futures-close-0"
    ?{...t,exit:120}:t);
  const rejected=engine.evaluateForwardEvidence(corrupted,new Date(start).toISOString(),now);
  assert.equal(rejected.status,"failed");
  assert.equal(rejected.markets.spot.passed,true);
  assert.equal(rejected.markets.spot.invalidRecords,0);
  assert.equal(rejected.markets.futures.invalidRecords,1);
  assert.equal(rejected.markets.futures.passed,false);
  const reversed=trades.map(t=>t.kind==="spot"&&t.positionId==="spot-close-0"
    ?{...t,opened:new Date(start+120000).toISOString()}:t);
  const timeRejected=engine.evaluateForwardEvidence(reversed,new Date(start).toISOString(),now);
  assert.equal(timeRejected.markets.spot.invalidRecords,1);
  assert.equal(timeRejected.markets.futures.invalidRecords,0);
});


test("paper runner fails closed when the daily loss reference or equity is invalid",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const state=Paper.fresh();
 assert.equal(Paper.dailyLossFraction(state),0);
 state.dailyStart=0;
 assert.equal(Paper.dailyLossFraction(state),Infinity);
 assert.match(Paper.riskReason(state),/risk referansı geçersiz/i);
 state.dailyStart=100;
 state.spot=NaN;
 assert.equal(Paper.dailyLossFraction(state),Infinity);
 assert.match(Paper.riskReason(state),/risk referansı geçersiz/i);
 state.spot=48;
 assert.ok(Math.abs(Paper.dailyLossFraction(state)-0.02)<1e-12);
 assert.match(Paper.riskReason(state),/1,5 sanal zarar sınırı/);
});


test("correlated open risk fails closed when comparison price history is unavailable",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const bars=Array.from({length:40},(_,i)=>({time:i*300000,close:100+i+(i%3)}));
 const state={positions:[{kind:"spot",symbol:"ETHUSDT",side:"LONG",riskBudgetCash:2}],ohlc:{}};
 assert.equal(Paper.correlatedRisk(state,"spot","BTCUSDT",bars,"LONG"),Infinity);
 state.ohlc["spot:ETHUSDT"]=bars.map(x=>({...x}));
 assert.ok(Paper.correlatedRisk(state,"spot","BTCUSDT",bars,"LONG")>=0);
 assert.equal(Paper.correlatedRisk(state,"spot","BTCUSDT",bars,"SHORT"),0);
});

test("correlated open risk fails closed when an open position has an unknown direction",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const bars=Array.from({length:40},(_,i)=>({time:i*300000,close:100+i+(i%3)}));
 const state={positions:[{kind:"spot",symbol:"ETHUSDT",side:"UNKNOWN",riskBudgetCash:2}],ohlc:{}};
 assert.equal(Paper.correlatedRisk(state,"spot","BTCUSDT",bars,"LONG"),Infinity);
 assert.equal(Paper.correlatedRisk(state,"spot","BTCUSDT",bars,"SHORT"),Infinity);
});

test("correlated open risk does not count duplicate candle timestamps as independent samples",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const bars=Array.from({length:40},(_,i)=>({time:Math.floor(i/4)*300000,close:100+i}));
 const other=Array.from({length:40},(_,i)=>({time:Math.floor(i/4)*300000,close:200+i*2}));
 const state={positions:[{kind:"spot",symbol:"ETHUSDT",side:"LONG",riskBudgetCash:2}],
  ohlc:{"spot:ETHUSDT":other}};
 assert.equal(Paper.correlatedRisk(state,"spot","BTCUSDT",bars,"LONG"),Infinity);
});


test("paper runner blocks new entries after the daily paper-trade limit",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const now=new Date();
 const today=now.getFullYear()+"-"+String(now.getMonth()+1).padStart(2,"0")+"-"+String(now.getDate()).padStart(2,"0");
 const state=Paper.fresh();
 state.day=today;
 state.dailyStart=100;
 state.history=Array.from({length:10},(_,i)=>({closed:new Date(now.getTime()-i*1000).toISOString(),net:1}));
 assert.match(Paper.riskReason(state),/Günlük 10 sanal işlem sınırı/);
 state.history.pop();
 assert.equal(Paper.riskReason(state),null);
});

test("daily paper-trade counter fails closed on malformed records and timestamps",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const state=Paper.fresh();
 assert.equal(Paper.tradeCount(state),0);
 const today=new Date().toISOString();
 state.history=[{closed:today,net:1}];
 state.positions=[{opened:today}];
 assert.equal(Paper.tradeCount(state),2);
 state.history[0].closed="not-a-date";
 assert.equal(Paper.tradeCount(state),Infinity);
 assert.match(Paper.riskReason(state),/Günlük işlem sayacı geçersiz/);
 state.history=[];
 state.positions[0].opened="not-a-date";
 assert.equal(Paper.tradeCount(state),Infinity);
 state.positions=[];
 state.day="2026-02-30";
 assert.equal(Paper.tradeCount(state),Infinity);
});

test("daily loss streak fails closed when today's closed trade has invalid net PnL",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const state=Paper.fresh();
 state.history=[{closed:new Date().toISOString(),net:NaN}];
 assert.equal(Paper.tradeCount(state),1);
 assert.match(Paper.riskReason(state),/Günlük 2 ardışık zarar sonrası yeni girişler durduruldu/);
 state.history[0].net="0";
 assert.match(Paper.riskReason(state),/Günlük 2 ardışık zarar sonrası yeni girişler durduruldu/);
 state.history[0].net=-1;
 assert.equal(Paper.riskReason(state),null);
});

test("daily loss streak rejects out-of-order closed trade history",()=>{
 const Paper=require("../server/paper-runner.cjs");
 const state=Paper.fresh();
 const now=Date.now();
 state.history=[
  {closed:new Date(now-60000).toISOString(),net:-1},
  {closed:new Date(now).toISOString(),net:1}
 ];
 assert.match(Paper.riskReason(state),/Günlük 2 ardışık zarar sonrası yeni girişler durduruldu/);
 state.history.reverse();
 assert.equal(Paper.riskReason(state),null);
});


test("strategy learning applies a bounded penalty for a sustained recent loss streak", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => [
    ...Array.from({length:12}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:0.01,
      closed:new Date(Date.UTC(2026,10,i+1)).toISOString()
    })),
    ...Array.from({length:8}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:-0.01,
      closed:new Date(Date.UTC(2026,11,i+1)).toISOString()
    }))
  ]);
  const result = engine.analyze(closes, "futures", history);
  assert.equal(result.ready, true);
  assert.ok(result.researchCandidates.length > 0);
  for (const candidate of result.researchCandidates) {
    assert.equal(candidate.learningTrades, 20);
    assert.equal(candidate.recentLossStreak, 8);
    assert.equal(candidate.learningStreakPenalty, 3);
  }
});


test("strategy learning loss-streak penalty scales predictably, resets on a win, and stays capped", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const makeHistory = (streak, leadingWin = false) => engine.configs.flatMap(config => [
    ...(leadingWin ? [{
      kind:"futures", strategyId:config.id, returnPct:0.01,
      closed:new Date(Date.UTC(2026,11,21)).toISOString()
    }] : []),
    ...Array.from({length:20 - streak - (leadingWin ? 1 : 0)}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:0.01,
      closed:new Date(Date.UTC(2026,10,i+1)).toISOString()
    })),
    ...Array.from({length:streak}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:-0.01,
      closed:new Date(Date.UTC(2026,11,i+1)).toISOString()
    }))
  ]);
  const expected = new Map([[0,0],[2,0],[3,0.5],[4,1],[8,3],[20,3]]);
  for (const [streak, penalty] of expected) {
    const result = engine.analyze(closes, "futures", makeHistory(streak));
    assert.equal(result.ready, true);
    for (const candidate of result.researchCandidates) {
      assert.equal(candidate.recentLossStreak, streak);
      assert.equal(candidate.learningStreakPenalty, penalty);
    }
  }
  const reset = engine.analyze(closes, "futures", makeHistory(4, true));
  assert.equal(reset.ready, true);
  for (const candidate of reset.researchCandidates) {
    assert.equal(candidate.recentLossStreak, 0);
    assert.equal(candidate.learningStreakPenalty, 0);
  }
});

test("strategy learning isolates outcomes by symbol when a symbol is supplied", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => [
    ...Array.from({length:5}, (_,i) => ({
      symbol:"BTCUSDT", kind:"spot", strategyId:config.id, returnPct:-0.01,
      closed:new Date(Date.UTC(2026,10,i+1)).toISOString()
    })),
    ...Array.from({length:5}, (_,i) => ({
      symbol:"ETHUSDT", kind:"spot", strategyId:config.id, returnPct:0.5,
      closed:new Date(Date.UTC(2026,11,i+1)).toISOString()
    }))
  ]);
  const btcOnly = history.filter(trade => trade.symbol === "BTCUSDT");
  const btcWithOtherSymbols = engine.analyze(closes, "spot", history, [], {}, "btcusdt");
  const btcBaseline = engine.analyze(closes, "spot", btcOnly, [], {}, "BTCUSDT");
  assert.equal(btcWithOtherSymbols.ready, true);
  assert.deepEqual(
    btcWithOtherSymbols.researchCandidates.map(c => ({
      id:c.id, learningTrades:c.learningTrades, learningAvgReturn:c.learningAvgReturn,
      learningAdjustment:c.learningAdjustment, recentLossStreak:c.recentLossStreak,
      learningStreakPenalty:c.learningStreakPenalty, score:c.score
    })),
    btcBaseline.researchCandidates.map(c => ({
      id:c.id, learningTrades:c.learningTrades, learningAvgReturn:c.learningAvgReturn,
      learningAdjustment:c.learningAdjustment, recentLossStreak:c.recentLossStreak,
      learningStreakPenalty:c.learningStreakPenalty, score:c.score
    }))
  );
  assert.ok(btcWithOtherSymbols.researchCandidates.every(c => c.learningTrades === 5));
});

test("strategy learning deduplicates fallback outcomes across symbol casing", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const base = {
    kind:"spot", side:"long", strategyId:engine.configs[0].id,
    opened:"2026-11-01T00:00:00.000Z", closed:"2026-11-02T00:00:00.000Z",
    qty:1, entry:100, exit:99, returnPct:-0.01
  };
  const history = [
    ...Array.from({length:4}, (_,i) => ({
      ...base, symbol:"BTCUSDT", opened:new Date(Date.UTC(2026,10,i+1)).toISOString(),
      closed:new Date(Date.UTC(2026,10,i+2)).toISOString()
    })),
    {
      ...base, symbol:"BTCUSDT", opened:"2026-11-10T00:00:00.000Z",
      closed:"2026-11-11T00:00:00.000Z"
    },
    {
      ...base, symbol:" btcusdt ", opened:"2026-11-10T00:00:00.000Z",
      closed:"2026-11-11T00:00:00.000Z"
    }
  ];
  const result = engine.analyze(closes, "spot", history, [], {}, "BTCUSDT");
  const candidate = result.researchCandidates.find(item => item.id === engine.configs[0].id);
  assert.equal(candidate.learningTrades, 5);
  assert.equal(candidate.learningAvgReturn, -0.01);
});

test("strategy learning keeps spot and futures outcomes isolated", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const history = engine.configs.flatMap(config => [
    ...Array.from({length:5}, (_,i) => ({
      kind:"futures", strategyId:config.id, returnPct:-0.01,
      closed:new Date(Date.UTC(2026,10,i+1)).toISOString()
    })),
    ...Array.from({length:5}, (_,i) => ({
      kind:"spot", strategyId:config.id, returnPct:0.5,
      closed:new Date(Date.UTC(2026,11,i+1)).toISOString()
    }))
  ]);
  const futuresOnly = history.filter(trade => trade.kind === "futures");
  const spotOnly = history.filter(trade => trade.kind === "spot");
  const futuresWithSpotNoise = engine.analyze(closes, "futures", history);
  const futuresBaseline = engine.analyze(closes, "futures", futuresOnly);
  const spotWithFuturesNoise = engine.analyze(closes, "spot", history);
  const spotBaseline = engine.analyze(closes, "spot", spotOnly);
  for (const [actual, expected] of [
    [futuresWithSpotNoise, futuresBaseline],
    [spotWithFuturesNoise, spotBaseline]
  ]) {
    assert.equal(actual.ready, true);
    assert.deepEqual(
      actual.researchCandidates.map(c => ({
        id:c.id, learningTrades:c.learningTrades, learningAvgReturn:c.learningAvgReturn,
        learningAdjustment:c.learningAdjustment, recentLossStreak:c.recentLossStreak,
        learningStreakPenalty:c.learningStreakPenalty, score:c.score
      })),
      expected.researchCandidates.map(c => ({
        id:c.id, learningTrades:c.learningTrades, learningAvgReturn:c.learningAvgReturn,
        learningAdjustment:c.learningAdjustment, recentLossStreak:c.recentLossStreak,
        learningStreakPenalty:c.learningStreakPenalty, score:c.score
      }))
    );
  }
});

test("strategy research ranking breaks equal scores deterministically by strategy id", () => {
  const closes = Array.from({length:1800}, () => 100);
  const first = engine.analyze(closes, "futures", []);
  const second = engine.analyze(closes, "futures", []);
  assert.equal(first.ready, true);
  const ranking = first.researchCandidates;
  assert.ok(ranking.length > 1);
  assert.deepEqual(
    ranking.map(candidate => ({id:candidate.id, score:candidate.score})),
    second.researchCandidates.map(candidate => ({id:candidate.id, score:candidate.score}))
  );
  for (let i = 1; i < ranking.length; i++) {
    if (ranking[i - 1].score === ranking[i].score) {
      assert.ok(ranking[i - 1].id.localeCompare(ranking[i].id) <= 0);
    }
  }
});

test("strategy learning excludes mathematically impossible returns below minus 100 percent", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const config = engine.configs[0];
  const history = [
    ...Array.from({length:5}, (_,i) => ({
      kind:"spot", strategyId:config.id, returnPct:-0.01,
      closed:new Date(Date.UTC(2026,10,i+1)).toISOString()
    })),
    {
      kind:"spot", strategyId:config.id, returnPct:-1.5,
      closed:new Date(Date.UTC(2026,11,1)).toISOString()
    },
    {
      kind:"spot", strategyId:config.id, returnPct:-1,
      closed:new Date(Date.UTC(2026,11,2)).toISOString()
    }
  ];
  const result = engine.analyze(closes, "spot", history);
  const candidate = result.researchCandidates.find(item => item.id === config.id);
  assert.equal(candidate.learningTrades, 6);
  assert.ok(Math.abs(candidate.learningAvgReturn - (-0.01 * 5 - 0.04) / 6) < 1e-12);
});


test("strategy learning deduplicates fallback outcomes across side casing", () => {
  const closes = Array.from({length:1800}, (_,i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const base = {
    kind:"spot", side:"LONG", strategyId:engine.configs[0].id,
    opened:"2026-11-10T00:00:00.000Z", closed:"2026-11-11T00:00:00.000Z",
    qty:1, entry:100, exit:99, returnPct:-0.01
  };
  const history = [
    ...Array.from({length:4}, (_,i) => ({
      ...base, opened:new Date(Date.UTC(2026,10,i+1)).toISOString(),
      closed:new Date(Date.UTC(2026,10,i+2)).toISOString()
    })),
    base,
    {...base, side:" long "}
  ];
  const result = engine.analyze(closes, "spot", history);
  const candidate = result.researchCandidates.find(item => item.id === engine.configs[0].id);
  assert.equal(candidate.learningTrades, 5);
  assert.equal(candidate.learningAvgReturn, -0.01);
});


test("strategy outcome summary retains valid total-loss returns at minus 100 percent", () => {
  const result = engine.summarizeStrategyOutcomes([{
    strategyId:"total-loss", kind:"spot", net:-100, notional:100,
    returnPct:-1, closed:"2026-11-01T00:00:00.000Z"
  }]);
  const summary = result.find(item => item.strategyId === "total-loss");
  assert.ok(summary);
  assert.equal(summary.trades, 1);
  assert.equal(summary.averageReturn, -1);
  assert.equal(summary.compoundedReturn, -1);
  assert.equal(summary.maxDrawdown, 1);
});

test("strategy learning selects the newest 20 unique outcomes without sorting full history", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function recentUniqueOutcomes(");
  const end = source.indexOf("function selectTrainingCandidate(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.ok(implementation.includes("const latestByKey = new Map();"));
  assert.ok(implementation.includes("if (recent.length > 20) recent.pop();"));
  assert.doesNotMatch(implementation, /\.sort\(/);
  assert.ok(source.includes("function indexRecentUniqueOutcomes(tradeHistory, kind, targetSymbol)"));
  assert.ok(source.includes("learningOutcomesByStrategy.get(cfg.id) || []"));
});

// Trend-mode indicator checks use bounded indexes; range modes retain their explicit regime windows.
test("signal indicators scan indexed ranges without allocating full prefix arrays", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function signalAt(");
  const end = source.indexOf("function scoreSignalConfidence(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /emaRange\(a, end, cfg\.fast\)/);
  assert.match(implementation, /emaRange\(a, i, cfg\.fast\)/);
  assert.match(implementation, /rsiRange\(a, end\)/);
  const trendBranch = implementation.slice(implementation.indexOf("// Trend-continuation entries"));
  assert.ok(trendBranch.includes("fast > slow && a[i] >= fast"));
  assert.ok(trendBranch.includes("fast < slow && a[i] <= fast"));
});


test("market regime classification scans indexed windows without slice allocations", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function classifyMarketRegimeRange(");
  const end = source.indexOf("function classifyMarketRegime(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.ok(implementation.includes("for (let i = validationStart; i < end; i++)"));
  assert.ok(implementation.includes("emaWindow(closes, Math.max(0, end - 80), end, 20)"));
  assert.ok(implementation.includes("emaWindow(closes, validationStart, end, 50)"));
  assert.ok(!implementation.includes(".slice("));
  assert.ok(!implementation.includes(".some("));
  const signalStart = source.indexOf("function signalAt(");
  const signalEnd = source.indexOf("function scoreSignalConfidence(", signalStart);
  const signal = source.slice(signalStart, signalEnd);
  assert.ok(signal.includes("classifyMarketRegimeRange(a, end)"));
  assert.ok(signal.includes("classifyMarketRegimeRange(a, i)"));
  assert.ok(!signal.includes("classifyMarketRegime(a.slice(0,"));
  const legacyEma = (values, period) => {
    if (values.length < period) return null;
    const k = 2 / (period + 1);
    let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
    for (let i = period; i < values.length; i++) value = values[i] * k + value * (1 - k);
    return value;
  };
  const legacyClassify = values => {
    if (values.length < 60 || values.slice(-100).some(value => !Number.isFinite(value) || value <= 0)) return "unknown";
    const fast = legacyEma(values.slice(-80), 20), slow = legacyEma(values.slice(-100), 50);
    if (!Number.isFinite(fast) || !Number.isFinite(slow) || slow <= 0) return "unknown";
    const spread = (fast - slow) / slow;
    return spread > 0.0005 ? "bull_trend" : spread < -0.0005 ? "bear_trend" : "range";
  };
  for (const length of [60, 79, 80, 99, 100, 180]) {
    const values = Array.from({length}, (_, i) => 100 + Math.sin(i / 7) * 2 + i * 0.03);
    assert.equal(engine.classifyMarketRegime(values), legacyClassify(values));
    for (const endIndex of [60, Math.max(60, length - 1), length]) {
      assert.equal(engine.classifyMarketRegime(values.slice(0, endIndex)), legacyClassify(values.slice(0, endIndex)));
    }
  }
  const invalid = Array.from({length: 120}, (_, i) => 100 + i * 0.01);
  invalid[119] = NaN;
  assert.equal(engine.classifyMarketRegime(invalid), "unknown");
});


test("backtest evaluates historical prefixes by index without allocating close slices", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function backtest(");
  const end = source.indexOf("function costStressTest(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.ok(!implementation.includes("closes.slice(0, i)"));
  assert.ok(implementation.includes("riskProfile(closes, i)"));
  assert.ok(implementation.includes("classifyMarketRegimeRange(closes, i)"));
  assert.ok(implementation.includes("isRegimeStableRange(closes, i)"));
  assert.ok(implementation.includes("signalAt(closes, i - 1, cfg, kind)"));

  const closes = Array.from({length: 220}, (_, i) =>
    100 + Math.sin(i / 8) * 2 + i * 0.025 + Math.cos(i / 19) * 0.4);
  for (const endIndex of [0, 9, 20, 60, 61, 80, 100, 180, 220]) {
    const prefix = closes.slice(0, endIndex);
    assert.deepEqual(engine.riskProfile(closes, endIndex), engine.riskProfile(prefix));
    assert.equal(engine.classifyMarketRegime(closes.slice(0, endIndex)),
      engine.classifyMarketRegime(prefix));
    assert.equal(engine.isRegimeStable(closes.slice(0, endIndex)), engine.isRegimeStable(prefix));
  }
  assert.equal(engine.riskProfile(closes, closes.length + 1).ready, false);
  assert.equal(engine.riskProfile(closes, -1).ready, false);
});


test("range and breakout signals scan indexed windows without temporary arrays", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function signalAt(");
  const end = source.indexOf("function scoreSignalConfidence(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  const rangeBranch = implementation.slice(implementation.indexOf('if (cfg.mode === "range")'), implementation.indexOf('if (cfg.mode === "breakout")'));
  const breakoutBranch = implementation.slice(implementation.indexOf('if (cfg.mode === "breakout")'), implementation.indexOf("// Trend-continuation entries"));
  assert.ok(rangeBranch.includes("for (let index = windowStart; index < end; index++)"));
  assert.ok(rangeBranch.includes("const zScore = (a[end - 1] - mean) / deviation"));
  assert.ok(!rangeBranch.includes(".slice("));
  assert.ok(!rangeBranch.includes(".reduce("));
  assert.ok(breakoutBranch.includes("for (let index = windowStart; index < i; index++)"));
  assert.ok(breakoutBranch.includes("if (a[index] > priorHigh) priorHigh = a[index]"));
  assert.ok(breakoutBranch.includes("if (a[index] < priorLow) priorLow = a[index]"));
  assert.ok(!breakoutBranch.includes(".slice("));
  assert.ok(!breakoutBranch.includes("Math.max(..."));
  assert.ok(!breakoutBranch.includes("Math.min(..."));
});


test("signal readiness guard checks indicator values without allocating an array", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function signalAt(");
  const end = source.indexOf("function scoreSignalConfidence(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.ok(implementation.includes("if (fast === null || slow === null || pf === null || ps === null || rv === null) return null;"));
  assert.ok(!implementation.includes("[fast, slow, pf, ps, rv].some("));
});


test("strategy research indexes historical outcomes once before ranking configurations",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function indexRecentUniqueOutcomes(");
 const end=source.indexOf("function analyze(",start);
 assert.ok(start>=0&&end>start);
 const indexer=source.slice(start,end);
 assert.equal((indexer.match(/for\s*\(const trade of tradeHistory\)/g)||[]).length,1);
 assert.ok(indexer.includes("indexed.get(trade.strategyId)"));
 assert.ok(indexer.includes("if (recent.length > 20) recent.pop();"));
 const analyzeStart=source.indexOf("function analyze(");
 const analyzeEnd=source.indexOf("function aggregateWalkForwardMetrics(",analyzeStart);
 const implementation=source.slice(analyzeStart,analyzeEnd);
 assert.ok(implementation.indexOf("indexRecentUniqueOutcomes(tradeHistory, kind, targetSymbol)")<
   implementation.indexOf("const ranked = CONFIGS.map"));
 assert.ok(implementation.includes("learningOutcomesByStrategy.get(cfg.id) || []"));
 assert.ok(!implementation.includes("recentUniqueOutcomes(tradeHistory, kind, cfg.id, targetSymbol)"));
});


test("strategy learning robust mean reads trade returns directly without mapped arrays",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function robustMean(");
 const end=source.indexOf("function riskProfile(",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 assert.ok(implementation.includes("function robustMean(values, property = null)"));
 assert.ok(implementation.includes("const sorted = new Array(values.length)"));
 assert.ok(implementation.includes("for (let i = 0; i < sorted.length; i++) sorted[i] = Math.abs(sorted[i] - median);"));
 assert.ok(!implementation.includes("const deviations = new Array"));
 assert.equal((implementation.match(/new Array\(/g)||[]).length,1);
 assert.ok(implementation.includes("values[i][property]"));
 const calculate=require("node:vm").runInNewContext(implementation+"; robustMean", {});
 const legacy=(values,property=null)=>{
  if(!values.length)return 0;
  const sorted=values.map(value=>property?value[property]:value).sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  const median=sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
  const deviations=sorted.map(value=>Math.abs(value-median)).sort((a,b)=>a-b);
  const madMiddle=Math.floor(deviations.length/2);
  const mad=deviations.length%2?deviations[madMiddle]:(deviations[madMiddle-1]+deviations[madMiddle])/2;
  const radius=Math.max(0.03,3*1.4826*mad),lower=median-radius,upper=median+radius;
  return values.reduce((sum,value)=>sum+Math.max(lower,Math.min(upper,property?value[property]:value)),0)/values.length;
 };
 const values=[-0.12,-0.03,-0.01,0.01,0.02,0.04,0.8];
 const objects=values.map(returnPct=>({returnPct}));
 assert.ok(Math.abs(calculate(values)-legacy(values))<1e-12);
 assert.ok(Math.abs(calculate(objects,"returnPct")-legacy(objects,"returnPct"))<1e-12);
 assert.equal(calculate([]),0);
 const analyzeStart=source.indexOf("function analyze(");
 const analyzeEnd=source.indexOf("function aggregateWalkForwardMetrics(",analyzeStart);
 const analyze=source.slice(analyzeStart,analyzeEnd);
 assert.ok(analyze.includes('robustMean(outcomes, "returnPct")'));
 assert.ok(!analyze.includes("robustMean(outcomes.map("));
});


test("strategy research reuses one training-window array across candidate evaluation",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function analyze(");
 const end=source.indexOf("function aggregateWalkForwardMetrics(",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 assert.ok(implementation.includes("const trainingSample = sample.slice(0, split);"));
 assert.ok(implementation.includes("backtest(trainingSample, cfg"));
 assert.ok(implementation.includes("buildLossPatterns(trainingStats.tradeDetails, trainingSample, trainingPatternContext)"));
 assert.equal((implementation.match(/sample\.slice\(0, split\)/g)||[]).length,1,
  "the training window should be sliced once, outside the candidate loop");
 assert.ok(!implementation.includes("backtest(sample.slice(0, split)"));
 assert.ok(!implementation.includes("buildLossPatterns(trainingStats.tradeDetails, sample.slice(0, split)"));
});


test("strategy candidates reuse one prepared training candle index for loss patterns",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function buildLossPatterns(");
 const end=source.indexOf("function historicalLossResearch(",start);
 assert.ok(start>=0&&end>start);
 const builder=source.slice(start,end);
 assert.ok(builder.includes("prepared && prepared.bars === bars"));
 assert.ok(builder.includes("prepared.indexByTime"));
 const analyzeStart=source.indexOf("function analyze(");
 const analyzeEnd=source.indexOf("function aggregateWalkForwardMetrics(",analyzeStart);
 const analyze=source.slice(analyzeStart,analyzeEnd);
 assert.equal((analyze.match(/new Map\(trainingSample\.map\(\(bar, index\) => \[bar\.time, index\]\)\)/g)||[]).length,1);
 assert.ok(analyze.includes("const trainingPatternContext = { bars:trainingSample, indexByTime:trainingIndexByTime };"));
 assert.ok(analyze.includes("buildLossPatterns(trainingStats.tradeDetails, trainingSample, trainingPatternContext)"));
 assert.ok(!analyze.includes("buildLossPatterns(trainingStats.tradeDetails, trainingSample);"));
});


test("strategy ranking collects blocked loss patterns without per-candidate filter arrays",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function analyze(");
 const end=source.indexOf("function aggregateWalkForwardMetrics(",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 assert.ok(implementation.includes("const blockedPatterns = [];"));
 assert.ok(implementation.includes("for (const pattern of historicalPatterns)"));
 assert.ok(implementation.includes("if (pattern.blocked) blockedPatterns.push(pattern);"));
 assert.ok(implementation.includes("patterns:historicalPatterns, blockedPatterns"));
 assert.ok(!implementation.includes("historicalPatterns.filter(x=>x.blocked)"));
});


test("walk-forward fold reuses one funding-event filter across strategy candidates",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function walkForwardResearch(");
 const end=source.indexOf("root.CryptoBeastStrategy",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 const foldStart=implementation.indexOf("for (let testStart=trainSize;");
 const rankedStart=implementation.indexOf("const ranked = CONFIGS.map(cfg => {",foldStart);
 const validationStart=implementation.indexOf("const testStartTime=",rankedStart);
 assert.ok(foldStart>=0&&rankedStart>foldStart&&validationStart>rankedStart);
 const foldSetup=implementation.slice(foldStart,rankedStart);
 const candidateLoop=implementation.slice(rankedStart,validationStart);
 assert.equal((foldSetup.match(/availableFunding\.filter\(/g)||[]).length,1,
  "funding events should be filtered once per fold");
 assert.ok(foldSetup.includes("const trainFunding=availableFunding.filter("));
 assert.ok(candidateLoop.includes("backtest(training,cfg,kind,cfg.slow+16,trainFunding,trainingCostOptions)"));
 assert.ok(!candidateLoop.includes("fundingEvents).filter("));
 assert.ok(!candidateLoop.includes("availableFunding.filter("));
});


test("backtest advances sorted funding settlements with a monotonic cursor",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function backtest(");
 const end=source.indexOf("function costStressTest(",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 assert.match(implementation,/let grossWin = 0, grossLoss = 0, wins = 0, lastClosedAt = -Infinity, fundingCursor = 0/);
 assert.match(implementation,/while \(fundingCursor < orderedFundingEvents\.length &&[\s\S]*orderedFundingEvents\[fundingCursor\]\.time <= bar\.time \+ CANDLE_MS_FOR_TEST\)/);
 assert.match(implementation,/fundingCursor = 0;[\s\S]*orderedFundingEvents\[fundingCursor\]\.time <= bar\.time/);
 assert.doesNotMatch(implementation,/for \(const event of orderedFundingEvents\)/);
});


test("cost stress reuses baseline funding events across unchanged-cost scenarios",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function costStressTest(");
 const end=source.indexOf("const CANDLE_MS_FOR_TEST",start);
 assert.ok(start>=0&&end>start);
 const implementation=source.slice(start,end);
 assert.match(implementation,/scenario\.fundingMultiplier === 1 \? fundingEvents :[\s\S]*fundingEvents\.map\(event => \(\{\.\.\.event,rate:event\.rate\*scenario\.fundingMultiplier\}\)\)/);
 assert.equal((implementation.match(/fundingEvents\.map\(/g)||[]).length,1,
  "only non-baseline funding scenarios should allocate adjusted event records");
});


test("risk profile computes rolling return variance in one pass",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function riskProfile(");
 const end=source.indexOf("\n  function calculatePositionSize",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.match(implementation,/Welford variance in one bounded pass/);
 assert.match(implementation,/squaredDeviationSum \+= delta \* \(value - mean\)/);
 assert.equal((implementation.match(/Math\.log\(price \/ previousPrice\)/g)||[]).length,1,
  "each non-flat logarithmic return should be calculated once");
 assert.match(implementation,/price === previousPrice \? 0 : Math\.log\(price \/ previousPrice\)/);
 const closes=Array.from({length:45},(_,i)=>100*Math.exp(Math.sin(i*0.37)*0.012+i*0.0002));
 for(const endIndex of [21,30,45]){
  const startIndex=Math.max(0,endIndex-21),returns=[];
  for(let i=startIndex+1;i<endIndex;i++)returns.push(Math.log(closes[i]/closes[i-1]));
  const mean=returns.reduce((sum,value)=>sum+value,0)/returns.length;
  const variance=returns.reduce((sum,value)=>sum+(value-mean)**2,0)/returns.length;
  const expected=Math.sqrt(variance);
  const actual=engine.riskProfile(closes,endIndex);
  assert.equal(actual.ready,true);
  assert.ok(Math.abs(actual.volatility-expected)<1e-12,
   `rolling volatility differs at end index ${endIndex}`);
 }
});

test("risk profile skips logarithm work for unchanged prices without changing volatility", () => {
  const flat = Array.from({length: 21}, () => 100);
  const flatRisk = engine.riskProfile(flat);
  assert.equal(flatRisk.ready, true);
  assert.equal(flatRisk.volatility, 0);
  assert.equal(flatRisk.stopPct, 0.008);
  assert.equal(flatRisk.tooVolatile, false);

  const changing = Array.from({length: 21}, (_, i) => 100 * Math.pow(1.001, i));
  const risk = engine.riskProfile(changing);
  const expected = Math.sqrt(changing.slice(1).reduce((sum, price, i) => {
    const value = Math.log(price / changing[i]);
    return sum + (value - Math.log(1.001)) ** 2;
  }, 0) / 20);
  assert.ok(Math.abs(risk.volatility - expected) < 1e-12);

  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  assert.match(source, /const previousPrice = values\[i - 1\];\s*const value = price === previousPrice \? 0 : Math\.log\(price \/ previousPrice\);/);
});

test("risk profile tracks the largest return without Math.max in its hot loop",()=>{
 const fs=require("node:fs");
 const source=fs.readFileSync(require("node:path").join(__dirname,"../strategy-engine.js"),"utf8");
 const start=source.indexOf("function riskProfile(");
 const end=source.indexOf("\n  function calculatePositionSize",start);
 const implementation=source.slice(start,end);
 assert.ok(start>=0&&end>start);
 assert.match(implementation,/if \(value > largestMove\) largestMove = value;\s*else if \(value < -largestMove\) largestMove = -value;/);
 assert.doesNotMatch(implementation,/largestMove = Math\.max\(/);
 const closes=Array.from({length:21},(_,i)=>i===10?103:100);
 const profile=engine.riskProfile(closes);
 assert.equal(profile.ready,true);
 assert.equal(profile.tooVolatile,true);
 assert.ok(Math.abs(profile.volatility-Math.sqrt((Math.log(1.03)**2*2/20)))<1e-12);
});


test("regime risk summary accumulates average returns in its primary pass", () => {
  const trades = [
    {regime:"bull_trend",netReturn:0.02},
    {regime:"bull_trend",netReturn:-0.01},
    {regime:"range",netReturn:0.03},
    {regime:"range",netReturn:0.01}
  ];
  const report = engine.summarizeRegimePerformance(trades, 2);
  const bull = report.regimes.find(item => item.regime === "bull_trend");
  const range = report.regimes.find(item => item.regime === "range");
  assert.equal(bull.averageReturn, 0.005);
  assert.equal(range.averageReturn, 0.02);
  assert.equal(bull.netReturn, (1.02 * 0.99) - 1);
  assert.equal(range.netReturn, (1.03 * 1.01) - 1);
});


test("liquidation side validation avoids allocating temporary arrays", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  for (const [name, nextName] of [
    ["function estimatedLiquidationPrice(", "function fundingPayment("],
    ["function liquidationTriggered(", "function ema("]
  ]) {
    const start = source.indexOf(name), end = source.indexOf(nextName, start);
    assert.ok(start >= 0 && end > start);
    const implementation = source.slice(start, end);
    assert.match(implementation, /position\.side !== "LONG" && position\.side !== "SHORT"/);
    assert.doesNotMatch(implementation, /\["LONG","SHORT"\]\.includes/);
  }
  const position = {kind:"futures",side:"LONG",entry:100,qty:1,notional:100,margin:50};
  assert.equal(engine.liquidationTriggered(position, 40), true);
  assert.equal(engine.liquidationTriggered({...position,side:"SHORT"}, 150), true);
  for (const side of ["long", "SIDEWAYS", "", null]) {
    assert.equal(engine.liquidationTriggered({...position,side}, 40), false);
  }
});


test("position sizing exits before notional calculations when aggregate risk is exhausted", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function calculatePositionSize(");
  const end = source.indexOf("function estimatedLiquidationPrice(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  const exhaustedGuard = implementation.indexOf("if (!(remainingRisk > 0)) return null;");
  const riskSizing = implementation.indexOf("const riskCash = Math.min(");
  assert.ok(exhaustedGuard >= 0 && riskSizing > exhaustedGuard);
  const base = {equity:1000,balance:1000,price:100,stopPct:0.01,maxOpenRiskFraction:0.01};
  assert.equal(engine.calculatePositionSize({...base,openRiskCash:10}), null);
  assert.equal(engine.calculatePositionSize({...base,openRiskCash:11}), null);
  const available = engine.calculatePositionSize({...base,openRiskCash:9});
  assert.ok(available);
  assert.ok(available.remainingRisk > 0);
});


test("backtest accumulates win counts during trade settlement without a result filter", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function backtest(");
  const end = source.indexOf("function costStressTest(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /let grossWin = 0, grossLoss = 0, wins = 0/);
  assert.match(implementation, /if \(netReturn > 0\) \{ wins\+\+; grossWin \+= netReturn; \}/);
  assert.doesNotMatch(implementation, /trades\.filter\(x => x\.netReturn > 0\)/);
  const bars = Array.from({length:320}, (_,i) => {
    const close = 100 + i * 0.03 + Math.sin(i / 5) * 0.4;
    return {time:i*300000,open:close,high:close+0.12,low:close-0.12,close};
  });
  const result = engine.backtest(bars, engine.configs[0], "spot");
  assert.equal(Number.isInteger(result.wins), true);
  assert.ok(result.wins >= 0 && result.wins <= result.trades);
  assert.equal(result.winRate, result.trades ? result.wins / result.trades : 0);
  assert.equal(result.trades, result.tradeDetails.length);
});


test("bar normalization validates OHLC scalars without temporary arrays", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function normalizeBars(");
  const end = source.indexOf("\n  function ", start + 12);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.doesNotMatch(implementation, /\[x\.open,x\.high,x\.low,x\.close\]\.every/);
  assert.doesNotMatch(implementation, /\[open,high,low,close\]\.some/);
  const bars = Array.from({length:320}, (_,i) => {
    const close = 100 + i * 0.03 + Math.sin(i / 5) * 0.4;
    return {time:i*300000,open:close,high:close+0.12,low:close-0.12,close};
  });
  const expected = engine.backtest(bars, engine.configs[0], "spot");
  const malformed = [
    {time:1,open:null,high:101,low:99,close:100},
    {time:2,open:100,high:NaN,low:99,close:100},
    {time:3,open:100,high:101,low:102,close:100},
    {time:4,open:-1,high:101,low:99,close:100}
  ];
  assert.deepEqual(engine.backtest([...bars,...malformed], engine.configs[0], "spot"), expected);
});


test("cost stress coverage counts quote volume and spread in one pass", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function costStressTest(");
  const end = source.indexOf("\n  function ", start + 12);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /let quoteVolumeCount=0,historicalSpreadCount=0/);
  assert.match(implementation, /for\(const bar of bars\)/);
  assert.doesNotMatch(implementation, /bars\.filter\(bar=>Number\.isFinite\(bar\.(quoteVolume|bidAskSpreadRate)/);
  const bars = Array.from({length:300}, (_,i) => ({
    time:i*300000,open:100,high:101,low:99,close:100,
    ...(i<240?{quoteVolume:1000}:{}),
    ...(i<150?{bidAskSpreadRate:0.0002}:{})
  }));
  const result = engine.costStressTest(bars, engine.configs[0], "spot", {
    orderNotionalQuote:100,impactCoefficientBps:5,spreadRate:0.0002
  });
  assert.equal(result.assumptions.quoteVolumeCoverage,0.8);
  assert.equal(result.assumptions.historicalSpreadCoverage,0.5);
  assert.equal(result.assumptions.marketImpactTested,true);
});


test("paper book fill rejects overflowing executable quantity totals", () => {
  const book = {
    timestamp:1000,
    bids:[{price:0.9e-308,quoteNotional:1e308}],
    asks:[{price:1.1e-308,quoteNotional:1e308}]
  };
  const result = engine.simulateBookFill(book, "LONG", 1e308, 1000);
  assert.equal(result.accepted, false);
  assert.match(result.reason, /arithmetic overflow/i);
  assert.equal(result.filledNotional, 0);
  assert.equal(result.filledQty, 0);
  assert.equal(result.fillRatio, 0);
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function simulateBookFill(");
  const end = source.indexOf("\n  function ", start + 12);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /Number\.isFinite\(nextFilledNotional\).*Number\.isFinite\(nextFilledQty\)/s);
});


test("bar normalization uses an indexed loop and preserves latest valid duplicate timestamps", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function normalizeBars(");
  const end = source.indexOf("\n  function ", start + 12);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /for \(let i = 0; i < rows\.length; i\+\+\)/);
  assert.doesNotMatch(implementation, /\.forEach\(/);
  const bars = engine.normalizeBars([
    100,
    {time:300000,open:101,high:102,low:100,close:101.5},
    {time:300000,open:102,high:103,low:101,close:102.5},
    {time:600000,open:100,high:99,low:98,close:100},
    null
  ]);
  assert.deepEqual(bars, [
    {time:0,open:100,high:100,low:100,close:100},
    {time:300000,open:102,high:103,low:101,close:102.5,volume:undefined,quoteVolume:undefined,bidAskSpreadRate:undefined}
  ]);
});


test("backtest caches each candle execution cost across entry, mark and exit calculations", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function backtest(");
  const end = source.indexOf("function costStressTest(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /let cachedExecutionCostBar = null, cachedExecutionCostRate = 0/);
  assert.match(implementation, /if \(cachedExecutionCostBar !== bar\)[\s\S]*cachedExecutionCostRate = executionCostRate\(bar\)/);
  assert.match(implementation, /const exitCost = slippageRate \+ barExecutionCost\(exitBar\)/);
  assert.equal((implementation.match(/executionCostRate\(bar\)/g)||[]).length, 1, "only the cache helper should calculate a candle cost");
  const bars = Array.from({length:320}, (_,i) => {
    const close = 100 + i * 0.03 + Math.sin(i / 5) * 0.4;
    return {time:i*300000,open:close,high:close+0.12,low:close-0.12,close,
      quoteVolume:100000,bidAskSpreadRate:0.0002};
  });
  const result = engine.backtest(bars, engine.configs[0], "spot", engine.configs[0].slow+16, [], {
    spreadRate:0.0002,impactCoefficientBps:5,orderNotionalQuote:100
  });
  assert.equal(result.trades, result.tradeDetails.length);
  assert.ok(Number.isFinite(result.netReturn));
});


test("bar normalization skips Map and sorting for already ordered unique candles", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../strategy-engine.js"), "utf8");
  const start = source.indexOf("function normalizeBars(");
  const end = source.indexOf("\n  function ", start + 12);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /let orderedBars = \[\], byTime = null, previousTime = -Infinity/);
  assert.match(implementation, /else if \(bar\.time <= previousTime\)[\s\S]*byTime = new Map\(orderedBars\.map/);
  assert.match(implementation, /return byTime \? \[\.\.\.byTime\.values\(\)\]\.sort/);
  const sorted = engine.normalizeBars([
    100,
    {time:300000,open:101,high:102,low:100,close:101.5},
    {time:600000,open:102,high:103,low:101,close:102.5}
  ]);
  assert.deepEqual(sorted.map(bar=>bar.time), [0,300000,600000]);
  const outOfOrder = engine.normalizeBars([
    {time:600000,open:102,high:103,low:101,close:102.5},
    100,
    {time:300000,open:101,high:102,low:100,close:101.5}
  ]);
  assert.deepEqual(outOfOrder.map(bar=>bar.time), [300000,600000]);
});
