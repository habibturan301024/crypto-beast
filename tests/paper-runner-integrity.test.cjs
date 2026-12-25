"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Paper = require("../server/paper-runner.cjs");

test("legacy open-position risk reserves round-trip fees and slippage",()=>{
 const legacy={qty:2,entry:100,stop:95};
 const expected=2*(5+100*2*(0.001+0.0003));
 assert.ok(Math.abs(Paper.aggregateOpenRiskCash({positions:[legacy]})-expected)<1e-12);
 assert.equal(Paper.aggregateOpenRiskCash({positions:[{...legacy,riskBudgetCash:3}]}),3);
 assert.equal(Paper.aggregateOpenRiskCash({positions:[{...legacy,stop:NaN}]}),Infinity);
});

test("agent open-risk percentage uses the same conservative aggregate as position sizing",()=>{
 const position={...samplePosition(),qty:2,entry:100,stop:95,markPrice:100};
 delete position.riskBudgetCash;
 const state=Paper.fresh();
 state.positions=[position];
 const expected=Paper.aggregateOpenRiskCash(state)/Paper.equity(state);
 assert.equal(Paper.openRiskCashPercent(state),expected);
 const invalid={...samplePosition(),stop:NaN};
 delete invalid.riskBudgetCash;
 assert.equal(Paper.openRiskCashPercent({...Paper.fresh(),positions:[invalid]}),Infinity);
});

function samplePosition() {
  return {
    id: "spot-BTCUSDT-test",
    kind: "spot",
    symbol: "BTCUSDT",
    side: "LONG",
    strategyId: "test-strategy",
    qty: 1,
    notional: 100,
    margin: 100,
    initialMargin: 100,
    fee: 0.1,
    entry: 100.03,
    referenceEntryPrice: 100,
    entryCostBreakdown: { slippage: 0.03, spread: 0, impact: 0 },
    fundingPaid: 0,
    riskBudgetCash: 1,
    opened: "2026-12-17T00:00:00.000Z",
    openedAt: Date.parse("2026-12-17T00:00:00.000Z")
  };
}

test("audit verifier rejects non-array containers without throwing", () => {
  for (const malformed of [null, undefined, {}, "not-an-array", 42]) {
    const result = Paper.verifyAuditTrail(malformed);
    assert.equal(result.valid, false);
    assert.equal(result.records, 0);
    assert.match(result.reason, /must be an array/i);
  }
});

test("audit chain verifies valid records and rejects modified trade data", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "Take-profit");
  const valid = Paper.verifyAuditTrail(state.auditTrail);
  assert.equal(valid.valid, true);
  assert.equal(valid.records, 1);
  const tampered = structuredClone(state.auditTrail);
  tampered[0].trade.net += 1;
  const invalid = Paper.verifyAuditTrail(tampered);
  assert.equal(invalid.valid, false);
  assert.match(invalid.reason, /hash/);
});

test("audit verification rejects malformed digest encoding and broken hash links", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "hash format fixture");
  const malformedDigest = structuredClone(state.auditTrail);
  malformedDigest[0].hash = "abc";
  const malformed = Paper.verifyAuditTrail(malformedDigest);
  assert.equal(malformed.valid, false);
  assert.match(malformed.reason, /hash format/i);

  const brokenLink = structuredClone(state.auditTrail);
  brokenLink[0].trade.net += 0.01;
  const tampered = Paper.verifyAuditTrail(brokenLink);
  assert.equal(tampered.valid, false);
  assert.match(tampered.reason, /hash/i);
});

test("audit verification rejects malformed trade payloads even when their hash is recomputed", () => {
  const crypto = require("node:crypto");
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "schema test");
  const tampered = structuredClone(state.auditTrail);
  tampered[0].trade.kind = "margin";
  const payload = {sequence:tampered[0].sequence,previousHash:tampered[0].previousHash,trade:tampered[0].trade};
  tampered[0].hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const result = Paper.verifyAuditTrail(tampered);
  assert.equal(result.valid, false);
  assert.match(result.reason, /schema/i);
});

test("audit verification rejects rehashed invalid amounts and inconsistent net P&L", () => {
  const crypto=require("node:crypto");
  const state=Paper.fresh(),position=samplePosition();
  state.positions.push(position);
  Paper.recordClose(state,position,102,"audit accounting schema");
  const rehash=records=>{
    const record=records[0];
    const payload={sequence:record.sequence,previousHash:record.previousHash,trade:record.trade};
    record.hash=crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    return records;
  };
  const negative=structuredClone(state.auditTrail);
  negative[0].trade.notional=-1;
  const invalidAmount=Paper.verifyAuditTrail(rehash(negative));
  assert.equal(invalidAmount.valid,false);
  assert.match(invalidAmount.reason,/schema/i);
  const inconsistent=structuredClone(state.auditTrail);
  inconsistent[0].trade.net+=1;
  const invalidNet=Paper.verifyAuditTrail(rehash(inconsistent));
  assert.equal(invalidNet.valid,false);
  assert.match(invalidNet.reason,/net P&L accounting invariant/i);
});

test("accounting reconciliation rejects malformed closed history identity and return fields",()=>{
  const s=Paper.fresh(),p=samplePosition();
  s.positions.push(p);Paper.recordClose(s,p,102,"malformed history fixture");
  s.history[0].kind="margin";
  s.history[0].returnPct=999;
  const result=Paper.reconcileAccounting(s);
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(issue=>/Invalid history kind\/side/.test(issue)));
  assert.ok(result.issues.some(issue=>/Invalid history returnPct/.test(issue)));
});

test("audit verification rejects rehashed duplicate terminal closes and changed position identity", () => {
  const crypto = require("node:crypto");
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "partial", 0, null, {}, 0.5);
  Paper.recordClose(state, position, 103, "final");

  const duplicate = structuredClone(state.auditTrail);
  const extra = structuredClone(duplicate[1]);
  extra.sequence = 3;
  extra.previousHash = duplicate[1].hash;
  const extraPayload = {sequence:extra.sequence,previousHash:extra.previousHash,trade:extra.trade};
  extra.hash = crypto.createHash("sha256").update(JSON.stringify(extraPayload)).digest("hex");
  duplicate.push(extra);
  const duplicateResult = Paper.verifyAuditTrail(duplicate);
  assert.equal(duplicateResult.valid, false);
  assert.match(duplicateResult.reason, /terminal close/i);

  const changed = structuredClone(state.auditTrail);
  changed[1].trade.symbol = "ETHUSDT";
  const changedPayload = {sequence:changed[1].sequence,previousHash:changed[1].previousHash,trade:changed[1].trade};
  changed[1].hash = crypto.createHash("sha256").update(JSON.stringify(changedPayload)).digest("hex");
  const changedResult = Paper.verifyAuditTrail(changed);
  assert.equal(changedResult.valid, false);
  assert.match(changedResult.reason, /identity changed/i);
});

test("audit verification rejects rehashed duplicate partial trade records", () => {
  const crypto=require("node:crypto");
  const state=Paper.fresh();
  const position=samplePosition();
  state.positions.push(position);
  Paper.recordClose(state,position,102,"duplicate partial fixture",0,null,{},0.5);
  const duplicate=structuredClone(state.auditTrail);
  const extra=structuredClone(duplicate[0]);
  extra.sequence=2;
  extra.previousHash=duplicate[0].hash;
  const payload={sequence:extra.sequence,previousHash:extra.previousHash,trade:extra.trade};
  extra.hash=crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  duplicate.push(extra);
  const result=Paper.verifyAuditTrail(duplicate);
  assert.equal(result.valid,false);
  assert.match(result.reason,/duplicate audit trade record/i);
});

test("recordClose rejects stale duplicate terminal close without changing accounting state", () => {
  const state=Paper.fresh();
  const position=samplePosition();
  state.positions.push(position);
  const first=Paper.recordClose(state,position,102,"first terminal close");
  assert.ok(first);
  const before={spot:state.spot,history:structuredClone(state.history),auditTrail:structuredClone(state.auditTrail),
    positions:structuredClone(state.positions)};
  const duplicate=Paper.recordClose(state,position,102,"stale duplicate terminal close");
  assert.equal(duplicate,null);
  assert.equal(state.spot,before.spot);
  assert.deepEqual(state.history,before.history);
  assert.deepEqual(state.auditTrail,before.auditTrail);
  assert.deepEqual(state.positions,before.positions);
});

test("partial exits stay out of closed-trade history until the position is fully closed", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);

  const partial = Paper.recordClose(state, position, 102, "Partial take-profit", 0, null, {}, 0.5);
  assert.ok(partial);
  assert.equal(partial.positionClosed, false);
  assert.equal(state.history.length, 0);
  assert.equal(state.positions.length, 1);
  assert.equal(position.qty, 0.5);

  const final = Paper.recordClose(state, position, 103, "Final take-profit");
  assert.ok(final);
  assert.equal(final.positionClosed, true);
  assert.equal(state.history.length, 1);
  assert.equal(state.positions.length, 0);
  assert.equal(state.history[0].qty, 1);
  assert.equal(state.history[0].positionClosed, true);
  const audit = Paper.verifyAuditTrail(state.auditTrail);
  assert.equal(audit.valid, true);
  assert.equal(audit.records, 2);
});


test("close accounting rejects invalid quantities and prices without mutating paper state", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  const before = structuredClone(state);
  assert.equal(Paper.recordClose(state, position, 102, "invalid quantity", 0, 12345, {}, NaN), null);
  assert.deepEqual(state, before);
  assert.equal(Paper.recordClose(state, position, NaN, "invalid price"), null);
  assert.deepEqual(state, before);
  assert.equal(Paper.recordClose(state, position, 102, "negative fee", -1), null);
  assert.deepEqual(state, before);
});

test("partial and final close accounting reconcile to the complete position totals", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  const partial = Paper.recordClose(state, position, 102, "Partial exit", 0, null,
    {spreadRate:0.0002, impactRate:0.0001}, 0.4);
  assert.ok(partial);
  const final = Paper.recordClose(state, position, 103, "Final exit", 0, null,
    {spreadRate:0.0003, impactRate:0.0002});
  assert.ok(final);
  const audit = Paper.verifyAuditTrail(state.auditTrail);
  assert.equal(audit.valid, true);
  assert.equal(state.history.length, 1);
  const closed = state.history[0];
  for (const key of ["qty","notional","gross","realizedGross","fees","executionCosts","fundingPaid","net"]) {
    assert.ok(Math.abs(closed[key] - final[key]) < 1e-9, key + " must match the cumulative close result");
  }
  assert.ok(closed.executionCostBreakdown.entrySlippage >= 0);
  assert.ok(closed.executionCostBreakdown.exitSlippage >= 0);
  assert.equal(closed.positionClosed, true);
  assert.equal(closed.qty, 1);
});


test("accrued futures funding is settled exactly once without reducing collateral twice", () => {
  const state = Paper.fresh();
  const position = {...samplePosition(), kind:"futures", fundingPaid:2};
  state.positions.push(position);
  const equityWithFunding = Paper.equity(state);
  position.fundingPaid = 0;
  const equityWithoutFunding = Paper.equity(state);
  assert.ok(Math.abs((equityWithoutFunding - equityWithFunding) - 2) < 1e-9);

  position.fundingPaid = 2;
  const walletBefore = state.futures;
  const marginBefore = position.margin;
  const closed = Paper.recordClose(state, position, 100, "Funding settlement");
  assert.ok(closed);
  const expectedWallet = walletBefore + marginBefore + closed.realizedGross - (position.qty * closed.exit * 0.001) - 2;
  assert.ok(Math.abs(state.futures - expectedWallet) < 1e-9);
  assert.equal(closed.fundingPaid, 2);
});

test("funding credits increase equity and are credited once on close", () => {
  const state = Paper.fresh();
  const position = {...samplePosition(), kind:"futures", fundingPaid:-1.25};
  state.positions.push(position);
  const equityWithCredit = Paper.equity(state);
  position.fundingPaid = 0;
  assert.ok(Math.abs((equityWithCredit - Paper.equity(state)) - 1.25) < 1e-9);
  position.fundingPaid = -1.25;
  const walletBefore = state.futures;
  const marginBefore = position.margin;
  const closed = Paper.recordClose(state, position, 100, "Funding credit");
  assert.ok(closed);
  const expectedWallet = walletBefore + marginBefore + closed.realizedGross -
    (position.qty * closed.exit * 0.001) + 1.25;
  assert.ok(Math.abs(state.futures - expectedWallet) < 1e-9);
  assert.equal(closed.fundingPaid, -1.25);
});

test("open Spot and Futures unrealized PnL reconciles mark, executable exit, all costs and signed funding", () => {
  for (const kind of ["spot","futures"]) {
    for (const side of ["LONG","SHORT"]) {
      const state=Paper.fresh();
      const position={...samplePosition(),kind,side,markPrice:103,
        fundingPaid:kind==="futures"?(side==="LONG"?1.25:-0.5):0,
        estimatedExitCostRates:{slippage:0.0003,spread:0.0002,impact:0.0001}};
      state.positions.push(position);
      const estimate=Paper.estimateUnrealizedPosition(position);
      assert.equal(estimate.valid,true);
      const direction=side==="LONG"?1:-1;
      const rate=0.0006;
      const expectedExit=103*(1-direction*rate);
      const expectedGross=(103-position.entry)*position.qty*direction;
      const expectedExecution=103*position.qty*rate;
      const expectedFee=expectedExit*position.qty*0.001;
      assert.ok(Math.abs(estimate.markPrice-103)<1e-9);
      assert.ok(Math.abs(estimate.executableExitPrice-expectedExit)<1e-9);
      assert.ok(Math.abs(estimate.gross-expectedGross)<1e-9);
      assert.ok(Math.abs(estimate.executionCosts-expectedExecution)<1e-9);
      assert.ok(Math.abs(estimate.executionCostBreakdown.slippage+estimate.executionCostBreakdown.spread+
        estimate.executionCostBreakdown.impact-estimate.executionCosts)<1e-9);
      assert.ok(Math.abs(estimate.estimatedExitFee-expectedFee)<1e-9);
      assert.ok(Math.abs(estimate.net-(expectedGross-expectedExecution-expectedFee-position.fundingPaid))<1e-9);
      assert.ok(Math.abs(Paper.equity(state)-(state.spot+state.futures+position.margin+estimate.net))<1e-9);
    }
  }
  assert.equal(Paper.estimateUnrealizedPosition({...samplePosition(),qty:0},100).valid,false);
});

test("dashboard separates Spot and Futures net, gross, fees, execution costs and funding",()=>{
 const fs=require("node:fs");
 const dashboard=fs.readFileSync(require("node:path").join(__dirname,"../server-status.js"),"utf8");
 assert.match(dashboard,/const marketAccounting=\["spot","futures"\]/);
 assert.match(dashboard,/const net=sum\("net"\),gross=sum\("gross"\),fees=sum\("fees"\),execution=sum\("executionCosts"\),funding=sum\("fundingPaid"\)/);
 assert.match(dashboard,/Net '\+amount\(net\)\+' · brüt '\+amount\(gross\)/);
 assert.match(dashboard,/hash-zincirli kayıt/);
 assert.match(dashboard,/terminalAuditEntries=auditEntries\.filter\(record=>record\.trade\.positionClosed===true\)/);
 assert.match(dashboard,/kısmi audit kaydı/);
});

test("accounting reconciliation report separates Spot and Futures totals and audit record classes",()=>{
 const s=Paper.fresh();
 const spot=samplePosition();spot.id="spot-report";spot.kind="spot";s.positions.push(spot);
 const futures={...samplePosition(),id:"futures-report",kind:"futures",side:"SHORT"};s.positions.push(futures);
 Paper.recordClose(s,spot,102,"spot report");
 Paper.recordClose(s,futures,98,"futures report");
 const report=Paper.reconcileAccounting(s);
 assert.equal(report.valid,true,report.issues.join("; "));
 assert.equal(report.history.byMarket.spot.closed,1);
 assert.equal(report.history.byMarket.futures.closed,1);
 assert.equal(report.audit.terminalRecords,2);
 assert.equal(report.audit.partialRecords,0);
 assert.equal(report.summary.issueCount,0);
});

test("accounting reconciliation accepts consistent closed history and audit records",()=>{
 const s=Paper.fresh(),p=samplePosition();s.positions.push(p);Paper.recordClose(s,p,102,"test");
 const r=Paper.reconcileAccounting(s);assert.equal(r.valid,true,r.issues.join("; "));assert.equal(r.history.closed,1);assert.equal(r.audit.valid,true);
});
test("accounting reconciliation detects altered history",()=>{
 const s=Paper.fresh(),p=samplePosition();s.positions.push(p);Paper.recordClose(s,p,102,"test");s.history[0].net+=0.5;
 const r=Paper.reconcileAccounting(s);assert.equal(r.valid,false);assert.ok(r.issues.some(x=>/Net P&L formula mismatch|History\/audit mismatch/.test(x)));
});
test("accounting reconciliation detects malformed open positions without mutation",()=>{
 const s=Paper.fresh(),p={...samplePosition(),kind:"futures"};s.positions.push(p);p.qty=NaN;const before=structuredClone(s);
 const r=Paper.reconcileAccounting(s);assert.equal(r.valid,false);assert.ok(r.issues.some(x=>/Invalid qty/.test(x)));assert.deepEqual(s,before);
});

test("accounting reconciliation accepts legacy closed history without fabricating audit evidence",()=>{
 const s=Paper.fresh(),p=samplePosition();s.positions.push(p);Paper.recordClose(s,p,102,"legacy fixture");
 const legacy=s.history[0];delete legacy.executionCosts;delete legacy.positionClosed;delete legacy.positionId;s.auditTrail=[];
 const r=Paper.reconcileAccounting(s);assert.equal(r.valid,true,r.issues.join("; "));
 assert.equal(r.history.legacyUnverifiedRecords,1);assert.equal(r.audit.records,0);
});

test("entry gate diagnostics separate Spot/Futures quality approvals and explain blocked candidates", () => {
  const diagnostics = Paper.summarizeEntryGateDiagnostics({
    "spot:BTCUSDT": {kind:"spot",symbol:"BTCUSDT",strategyId:"trend-a",qualityPass:false,
      reason:"Walk-forward test failed",at:"2026-12-17T04:00:00.000Z",
      historicalLearning:{trainingTrades:22},walkForward:{passed:false},
      costStress:{passed:false},regimePerformance:{passed:false}},
    "spot:ETHUSDT": {kind:"spot",symbol:"ETHUSDT",strategyId:"trend-b",qualityPass:true,
      reason:"All strategy gates passed",at:"2026-12-17T04:01:00.000Z",
      historicalLearning:{trainingTrades:30},walkForward:{passed:true},
      costStress:{passed:true},regimePerformance:{passed:true}},
    "futures:BTCUSDT": {kind:"futures",symbol:"BTCUSDT",strategyId:"trend-a",qualityPass:false,
      reason:"Walk-forward test failed",at:"2026-12-17T04:02:00.000Z",
      historicalLearning:{trainingTrades:18},walkForward:{passed:false},
      costStress:{passed:false},regimePerformance:{passed:false}}
  }, "2026-12-17T04:03:00.000Z");
  assert.equal(diagnostics.evaluatedMarkets,3);
  assert.equal(diagnostics.qualityPassedMarkets,1);
  assert.equal(diagnostics.qualityBlockedMarkets,2);
  assert.deepEqual(diagnostics.byMarket.spot,{evaluated:2,qualityPassed:1,qualityBlocked:1});
  assert.deepEqual(diagnostics.byMarket.futures,{evaluated:1,qualityPassed:0,qualityBlocked:1});
  assert.equal(diagnostics.topBlockReasons.filter(x=>x.reason==="Walk-forward test failed").reduce((sum,x)=>sum+x.count,0),2);
  assert.equal(diagnostics.markets[0].symbol,"BTCUSDT");
  assert.equal(diagnostics.markets[0].walkForwardPassed,false);
});

test("audit verification rejects a rehashed close timestamp before the position opened", () => {
  const crypto = require("node:crypto");
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "timestamp integrity");
  const tampered = structuredClone(state.auditTrail);
  tampered[0].trade.closed = "2025-12-17T00:00:00.000Z";
  const payload = {
    sequence: tampered[0].sequence,
    previousHash: tampered[0].previousHash,
    trade: tampered[0].trade
  };
  tampered[0].hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const result = Paper.verifyAuditTrail(tampered);
  assert.equal(result.valid, false);
  assert.match(result.reason, /close precedes position open/i);
});

test("accounting reconciliation rejects closed history when its terminal audit record is missing", () => {
  const state=Paper.fresh();
  const position=samplePosition();
  state.positions.push(position);
  const closed=Paper.recordClose(state,position,102,"missing terminal audit fixture");
  assert.ok(closed);
  state.auditTrail=[];
  const result=Paper.reconcileAccounting(state);
  assert.equal(result.valid,false);
  assert.ok(result.issues.some(issue=>issue.includes("Missing terminal audit "+position.id)));
});

test("recordClose fails closed on an invalid audit chain without settling or removing a position", () => {
  const state=Paper.fresh();
  const prior=samplePosition();
  state.positions.push(prior);
  assert.ok(Paper.recordClose(state,prior,102,"corrupt chain seed"));
  state.auditTrail[0].hash="invalid-hash";
  const next={...samplePosition(),id:"spot-ETHUSDT-audit-block"};
  state.positions.push(next);
  const before={spot:state.spot,futures:state.futures,history:structuredClone(state.history),
    auditTrail:structuredClone(state.auditTrail),positions:structuredClone(state.positions),
    lastClosedCandle:structuredClone(state.lastClosedCandle)};
  const result=Paper.recordClose(state,next,103,"must not settle",0,123456);
  assert.equal(result,null);
  assert.equal(state.spot,before.spot);
  assert.equal(state.futures,before.futures);
  assert.deepEqual(state.history,before.history);
  assert.deepEqual(state.auditTrail,before.auditTrail);
  assert.deepEqual(state.positions,before.positions);
  assert.deepEqual(state.lastClosedCandle,before.lastClosedCandle);
});

test("accounting reconciliation rejects orphan terminal audit records", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "orphan audit fixture");
  state.history = [];
  const result = Paper.reconcileAccounting(state);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => /Terminal audit missing closed history/.test(issue)));
});

test("accounting reconciliation rejects duplicate closed history for one audited position", () => {
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "duplicate history fixture");
  state.history.push(structuredClone(state.history[0]));
  const result = Paper.reconcileAccounting(state);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => /Duplicate closed history position/.test(issue)));
});

test("accounting reconciliation supports bounded history while preserving the complete audit chain", () => {
  const state = Paper.fresh();
  for (let i = 0; i < 101; i++) {
    const position = {...samplePosition(), id:"spot-BTCUSDT-retention-" + i};
    state.positions.push(position);
    Paper.recordClose(state, position, 102 + i / 1000, "history retention fixture");
  }
  assert.equal(state.history.length, 100);
  assert.equal(state.auditTrail.length, 101);
  const result = Paper.reconcileAccounting(state);
  assert.equal(result.valid, true, result.issues.join("; "));
  assert.equal(result.history.closed, 100);
  assert.equal(result.audit.records, 101);

  state.history.pop();
  const tampered = Paper.reconcileAccounting(state);
  assert.equal(tampered.valid, false);
  assert.ok(tampered.issues.some(issue => /Terminal audit missing closed history/.test(issue)));
});

test("Spot accounting reconciliation rejects history identity mismatches against terminal audit",()=>{
 const base=Paper.fresh(),p=samplePosition();base.positions.push(p);Paper.recordClose(base,p,102,"spot identity");
 for(const [field,value] of [["kind","futures"],["symbol","ETHUSDT"],["side","SHORT"],["opened","2026-12-16T00:00:00.000Z"]]){
  const s=structuredClone(base);s.history[0][field]=value;
  const r=Paper.reconcileAccounting(s);
  assert.equal(r.valid,false,field+" mismatch must fail reconciliation");
  assert.ok(r.issues.some(x=>x.includes("History/audit identity mismatch")&&x.endsWith(field)),field);
 }
});

test("Futures accounting reconciliation matches market identity and settled funding to terminal audit",()=>{
 const base=Paper.fresh(),p={...samplePosition(),id:"futures-BTCUSDT-funding",kind:"futures",fundingPaid:-1.25};
 base.positions.push(p);
 const closed=Paper.recordClose(base,p,102,"futures funding reconciliation");
 assert.ok(closed);
 assert.equal(closed.fundingPaid,-1.25);
 const valid=Paper.reconcileAccounting(base);
 assert.equal(valid.valid,true,valid.issues.join("; "));
 for(const [field,value] of [["kind","spot"],["fundingPaid",-0.75]]){
  const altered=structuredClone(base);
  altered.history[0][field]=value;
  const result=Paper.reconcileAccounting(altered);
  assert.equal(result.valid,false,field+" mismatch must fail Futures reconciliation");
  assert.ok(result.issues.some(issue=>
   field==="kind"
    ? issue.includes("History/audit identity mismatch")&&issue.endsWith("kind")
    : issue.includes("History/audit mismatch")&&issue.endsWith("fundingPaid")
  ),field);
 }
});

test("audit verification keeps opening identity unchanged across partial and final close records", () => {
  const crypto = require("node:crypto");
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "partial opening identity", 0, null, {}, 0.5);
  Paper.recordClose(state, position, 103, "final opening identity");

  const tampered = structuredClone(state.auditTrail);
  tampered[1].trade.opened = "2026-12-16T23:59:00.000Z";
  const payload = {
    sequence: tampered[1].sequence,
    previousHash: tampered[1].previousHash,
    trade: tampered[1].trade
  };
  tampered[1].hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");

  const result = Paper.verifyAuditTrail(tampered);
  assert.equal(result.valid, false);
  assert.match(result.reason, /identity changed/i);
});

test("three-stage partial closes preserve cumulative quantity, fees, funding and net P&L", () => {
  const state = Paper.fresh();
  const position = {...samplePosition(), kind:"futures", fundingPaid:2.4,
    fee:0.4, entryCostBreakdown:{slippage:0.03,spread:0.02,impact:0.01}};
  state.positions.push(position);

  const first = Paper.recordClose(state, position, 101, "first partial", 0, null,
    {spreadRate:0.0001, impactRate:0.0001}, 0.25);
  const second = Paper.recordClose(state, position, 102, "second partial", 0, null,
    {spreadRate:0.0002, impactRate:0.0001}, 0.25);
  assert.ok(first && second);
  assert.equal(state.history.length, 0);
  assert.equal(state.auditTrail.length, 2);
  assert.ok(Math.abs(first.qty + second.qty - 0.5) < 1e-9);
  assert.ok(Math.abs(first.fundingPaid + second.fundingPaid - 1.2) < 1e-9);
  assert.ok(Math.abs(position.qty - 0.5) < 1e-9);
  assert.ok(Math.abs(position.fundingPaid - 1.2) < 1e-9);

  const priorTotals = structuredClone(position.realizedTotals);
  const finalSliceState = Paper.fresh();
  const finalSlicePosition = structuredClone(position);
  delete finalSlicePosition.realizedTotals;
  finalSliceState.positions.push(finalSlicePosition);
  const finalSlice = Paper.recordClose(finalSliceState, finalSlicePosition, 103, "isolated final slice");
  const final = Paper.recordClose(state, position, 103, "final partial");
  assert.ok(final && finalSlice);
  assert.equal(final.positionClosed, true);
  assert.equal(state.history.length, 1);
  assert.equal(state.auditTrail.length, 3);
  assert.ok(Math.abs(final.qty - (priorTotals.qty + finalSlice.qty)) < 1e-9);
  assert.ok(Math.abs(final.fundingPaid - (priorTotals.fundingPaid + finalSlice.fundingPaid)) < 1e-9);
  assert.ok(Math.abs(final.fees - (priorTotals.fees + finalSlice.fees)) < 1e-9);
  assert.ok(Math.abs(final.net - (priorTotals.net + finalSlice.net)) < 1e-9);
  assert.equal(state.history[0].positionId, position.id);
  assert.equal(state.history[0].opened, position.opened);
  assert.equal(Paper.reconcileAccounting(state).valid, true);
});

test("Spot and Futures commissions are allocated once across partial and final closes", () => {
  for (const kind of ["spot", "futures"]) {
    const state = Paper.fresh();
    const position = {...samplePosition(), id:kind+"-commission-test", kind, fee:0.1};
    state.positions.push(position);

    const partial = Paper.recordClose(state, position, 102, "commission partial", 0, null, {}, 0.4);
    assert.ok(partial, kind + " partial close should succeed");
    assert.ok(Math.abs(partial.fees - (0.04 + partial.qty * partial.exit * 0.001)) < 1e-9,
      kind + " partial fee must include its proportional entry fee and one exit fee");
    assert.ok(Math.abs(position.fee - 0.06) < 1e-9,
      kind + " remaining entry fee must be preserved");

    const remainingState = Paper.fresh();
    const remainingPosition = structuredClone(position);
    delete remainingPosition.realizedTotals;
    remainingState.positions.push(remainingPosition);
    const remainingOnly = Paper.recordClose(remainingState, remainingPosition, 103, "remaining commission");

    const final = Paper.recordClose(state, position, 103, "commission final");
    assert.ok(final, kind + " final close should succeed");
    assert.ok(Math.abs(final.fees - (partial.fees + remainingOnly.fees)) < 1e-9,
      kind + " cumulative commission must equal the sum of each close slice");
    assert.ok(Math.abs(final.net - (final.gross - final.fees - final.executionCosts - final.fundingPaid)) < 1e-9,
      kind + " net P&L must deduct commissions exactly once");
    assert.equal(state.history.length, 1);
    assert.equal(Paper.reconcileAccounting(state).valid, true);
  }
});

test("Spot and Futures slippage breakdown matches adverse entry and exit fills for both sides", () => {
  for (const kind of ["spot", "futures"]) {
    for (const side of ["LONG", "SHORT"]) {
      const state = Paper.fresh();
      const direction = side === "LONG" ? 1 : -1;
      const entryFill = side === "LONG" ? 100.03 : 99.97;
      const exitReference = 98;
      const position = {
        ...samplePosition(),
        id: kind + "-" + side + "-slippage-test",
        kind,
        side,
        entry: entryFill,
        referenceEntryPrice: 100,
        entryCostBreakdown: {slippage:0.03,spread:0,impact:0}
      };
      state.positions.push(position);
      const exitRates = {spreadRate:0.0002, impactRate:0.0001};
      const closed = Paper.recordClose(state, position, exitReference, "slippage allocation", 0, null, exitRates);
      assert.ok(closed, kind + " " + side + " close should succeed");

      const expectedEntrySlippage = 0.03 * position.qty;
      const expectedExitSlippage = 98 * 0.0003 * position.qty;
      const expectedExitSpread = 98 * 0.0002 * position.qty;
      const expectedExitImpact = 98 * 0.0001 * position.qty;
      assert.ok(Math.abs(closed.executionCostBreakdown.entrySlippage - expectedEntrySlippage) < 1e-9);
      assert.ok(Math.abs(closed.executionCostBreakdown.exitSlippage - expectedExitSlippage) < 1e-9);
      assert.ok(Math.abs(closed.executionCostBreakdown.exitSpread - expectedExitSpread) < 1e-9);
      assert.ok(Math.abs(closed.executionCostBreakdown.exitImpact - expectedExitImpact) < 1e-9);
      const breakdownTotal = Object.values(closed.executionCostBreakdown).reduce((sum, value) => sum + value, 0);
      assert.ok(Math.abs(closed.executionCosts - breakdownTotal) < 1e-9);
      assert.ok(Math.abs(closed.net - (closed.gross - closed.fees - breakdownTotal - closed.fundingPaid)) < 1e-9);
      assert.equal(Paper.reconcileAccounting(state).valid, true);
    }
  }
});

test("partial Futures funding credits retain their sign and settle once across three closes", () => {
  const state = Paper.fresh();
  const position = {...samplePosition(), id:"futures-funding-credit-slices", kind:"futures", fundingPaid:-2.4};
  state.positions.push(position);
  const initialWallet = state.futures;

  const first = Paper.recordClose(state, position, 101, "first funding-credit slice", 0, null, {}, 0.25);
  assert.ok(first);
  assert.ok(Math.abs(first.fundingPaid - (-0.6)) < 1e-9);
  assert.ok(Math.abs(position.fundingPaid - (-1.8)) < 1e-9);

  const second = Paper.recordClose(state, position, 102, "second funding-credit slice", 0, null, {}, 0.25);
  assert.ok(second);
  assert.ok(Math.abs(second.fundingPaid - (-0.6)) < 1e-9);
  assert.ok(Math.abs(position.fundingPaid - (-1.2)) < 1e-9);

  const finalSlicePosition = structuredClone(position);
  delete finalSlicePosition.realizedTotals;
  const finalSliceState = Paper.fresh();
  finalSliceState.positions.push(finalSlicePosition);
  const finalSlice = Paper.recordClose(finalSliceState, finalSlicePosition, 103, "isolated final funding-credit slice");
  const final = Paper.recordClose(state, position, 103, "final funding-credit slice");
  assert.ok(final);
  assert.ok(Math.abs(final.fundingPaid - (first.fundingPaid + second.fundingPaid + finalSlice.fundingPaid)) < 1e-9);
  assert.ok(Math.abs(final.fundingPaid + 2.4) < 1e-9);
  assert.ok(Math.abs(final.net - (final.gross - final.fees - final.executionCosts - final.fundingPaid)) < 1e-9);

  const totalCredit = -final.fundingPaid;
  const totalExitFees = final.fees - 0.1;
  const totalReleasedMargin = 100;
  const totalRealizedGross = final.realizedGross;
  assert.ok(Math.abs(state.futures - (initialWallet + totalReleasedMargin + totalRealizedGross - totalExitFees + totalCredit)) < 1e-8);
  assert.equal(final.positionClosed, true);
  assert.equal(Paper.reconcileAccounting(state).valid, true);
});

test("realized net P&L reconciles benchmark gross, fill gross and every cost component", () => {
  for (const kind of ["spot", "futures"]) {
    for (const side of ["LONG", "SHORT"]) {
      const state = Paper.fresh();
      const position = {
        ...samplePosition(),
        id: kind + "-" + side + "-net-pnl-reconciliation",
        kind,
        side,
        entry: side === "LONG" ? 100.03 : 99.97,
        referenceEntryPrice: 100,
        fee: 0.1,
        fundingPaid: kind === "futures" ? 1.25 : 0,
        entryCostBreakdown: {slippage:0.03,spread:0.01,impact:0.005}
      };
      state.positions.push(position);
      const trade = Paper.recordClose(state, position, 103, "net P&L component reconciliation", 0, null,
        {spreadRate:0.0002,impactRate:0.0001});
      assert.ok(trade, kind + " " + side + " trade should close");
      const breakdownTotal = Object.values(trade.executionCostBreakdown).reduce((sum, value) => sum + value, 0);
      assert.ok(Math.abs(trade.gross - trade.realizedGross - trade.executionCosts) < 1e-9,
        kind + " " + side + " benchmark gross less fill gross must equal execution costs");
      assert.ok(Math.abs(trade.executionCosts - breakdownTotal) < 1e-9,
        kind + " " + side + " execution cost breakdown must reconcile");
      assert.ok(Math.abs(trade.net - (trade.gross - trade.fees - trade.executionCosts - trade.fundingPaid)) < 1e-9,
        kind + " " + side + " net P&L must deduct all costs exactly once");
      assert.ok(Math.abs(trade.net - (trade.realizedGross - trade.fees - trade.fundingPaid)) < 1e-9,
        kind + " " + side + " net P&L must also reconcile from executable fills");
      assert.equal(Paper.reconcileAccounting(state).valid, true);
    }
  }
});


test("paper evidence metrics count only explicitly closed history records",()=>{
  const metrics=Paper.summarizeClosedHistory([
    {positionClosed:true,net:2},
    {positionClosed:false,net:100},
    {net:50},
    null,
    {positionClosed:true,net:-1}
  ]);
  assert.equal(metrics.closedTrades,2);
  assert.equal(metrics.winRate,0.5);
  assert.deepEqual(Paper.summarizeClosedHistory([{positionClosed:false,net:5},{net:3}]),
    {closedTrades:0,winRate:0});
});


test("state loader rejects an explicit non-paper mode and preserves legacy paper-only defaults", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-mode-"));
  const file = path.join(directory, "state.json");
  try {
    const liveState = {...Paper.fresh(), mode:"live"};
    fs.writeFileSync(file, JSON.stringify(liveState));
    assert.throws(() => Paper.loadState(file), /mode is invalid.*non-paper state/i);

    const legacyState = {...Paper.fresh()};
    delete legacyState.mode;
    fs.writeFileSync(file, JSON.stringify(legacyState));
    assert.equal(Paper.loadState(file).mode, "paper-only");
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});


test("paper state persistence refuses a pre-existing temporary symlink", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-"));
  const target = path.join(dir, "bot-state.json");
  const temporary = target + ".tmp";
  const victim = path.join(dir, "outside-target.txt");
  try {
    fs.writeFileSync(victim, "preserve-me");
    fs.symlinkSync(victim, temporary);
    assert.throws(() => Paper.saveState(Paper.fresh(), target), /EEXIST|file already exists/i);
    assert.equal(fs.readFileSync(victim, "utf8"), "preserve-me");
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.lstatSync(temporary).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(temporary), victim);
  } finally {
    fs.rmSync(dir, {recursive:true,force:true});
  }
});

test("paper state persistence fails closed when accounting or audit integrity is invalid", () => {
  assert.equal(Paper.assertPersistableState({valid:true},{valid:true}), true);
  assert.throws(
    () => Paper.assertPersistableState({valid:false,issues:["bad history"]},{valid:true}),
    /persistence blocked: accounting reconciliation is invalid/i
  );
  assert.throws(
    () => Paper.assertPersistableState({valid:true},{valid:false,reason:"broken hash"}),
    /persistence blocked: audit chain is invalid/i
  );
});

test("Futures liquidation penalty uses quantity times trigger reference price",()=>{
 const position={qty:2,notional:200,margin:50};
 assert.equal(Paper.forcedLiquidationFee(position,80),0.8);
 assert.equal(Paper.forcedLiquidationFee({...position,margin:0.5},80),0.5);
 assert.equal(Paper.forcedLiquidationFee({...position,qty:0},80),NaN);
 assert.equal(Paper.forcedLiquidationFee(position,0),NaN);
});

test("funding settlement rejects accumulated overflow without advancing settlement cursor",()=>{
 const position={fundingPaid:Number.MAX_VALUE,lastFundingTime:1000};
 assert.throws(()=>Paper.applyFundingSettlement(position,Number.MAX_VALUE,2000),/overflow/i);
 assert.equal(position.fundingPaid,Number.MAX_VALUE);
 assert.equal(position.lastFundingTime,1000);
});
test("funding settlement validates prior balance and commits balance with cursor atomically",()=>{
 const position={lastFundingTime:1000};
 assert.equal(Paper.applyFundingSettlement(position,2,2000),2);
 assert.equal(position.fundingPaid,2);
 assert.equal(position.lastFundingTime,2000);
 const invalid={fundingPaid:null,lastFundingTime:3000};
 assert.throws(()=>Paper.applyFundingSettlement(invalid,1,4000),/accumulated funding/i);
 assert.equal(invalid.fundingPaid,null);
 assert.equal(invalid.lastFundingTime,3000);
});


test("state loader rejects malformed persisted pause flags instead of treating them as unpaused", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-pause-"));
  const file = path.join(directory, "state.json");
  try {
    const malformed = {...Paper.fresh(), paused: ""};
    fs.writeFileSync(file, JSON.stringify(malformed));
    assert.throws(() => Paper.loadState(file), /state structure is invalid/i);

    const validPaused = {...Paper.fresh(), paused: true};
    fs.writeFileSync(file, JSON.stringify(validPaused));
    assert.equal(Paper.loadState(file).paused, true);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test("state loader rejects symbolic-link state paths without reading their targets", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-symlink-"));
  const file = path.join(directory, "state.json");
  const target = path.join(directory, "external.json");
  try {
    const targetContents = JSON.stringify(Paper.fresh());
    fs.writeFileSync(target, targetContents);
    fs.symlinkSync(target, file);
    assert.throws(() => Paper.loadState(file), /regular file.*symbolic link/i);
    assert.equal(fs.readFileSync(target, "utf8"), targetContents);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});



test("state loader opens persisted snapshots with no-follow descriptor semantics", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-nofollow-"));
  const file = path.join(directory, "state.json");
  const originalOpenSync = fs.openSync;
  let observedNoFollow = false;
  try {
    fs.writeFileSync(file, JSON.stringify({...Paper.fresh(), paused:true}));
    fs.openSync = function(filePath, flags, ...args) {
      observedNoFollow = (flags & fs.constants.O_NOFOLLOW) === fs.constants.O_NOFOLLOW;
      return originalOpenSync.call(this, filePath, flags, ...args);
    };
    const loaded = Paper.loadState(file);
    assert.equal(loaded.paused, true);
    assert.equal(observedNoFollow, true, "state file must be opened without following symbolic links");
  } finally {
    fs.openSync = originalOpenSync;
    fs.rmSync(directory, {recursive:true, force:true});
  }
});


test("state saver preserves a pre-existing temporary file owned by another writer", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-temp-collision-"));
  const file = path.join(directory, "state.json");
  const temporary = file + ".tmp";
  const previous = "{\"preserved\":true}\n";
  const competingWriter = "{\"owner\":\"other-writer\"}\n";
  try {
    fs.writeFileSync(file, previous);
    fs.writeFileSync(temporary, competingWriter);
    assert.throws(() => Paper.saveState(Paper.fresh(), file), /Paper state save failed/i);
    assert.equal(fs.readFileSync(file, "utf8"), previous);
    assert.equal(fs.readFileSync(temporary, "utf8"), competingWriter);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test("state saver creates new state directories with owner-only permissions", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-private-dir-"));
  const directory = path.join(base, "private", "state");
  const file = path.join(directory, "state.json");
  try {
    Paper.saveState(Paper.fresh(), file);
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(base, {recursive:true, force:true});
  }
});

test("state saver publishes snapshots with owner-only file permissions", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-private-mode-"));
  const file = path.join(directory, "state.json");
  try {
    Paper.saveState(Paper.fresh(), file);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(file + ".tmp"), false);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test("state saver rejects oversized snapshots without replacing the previous file", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-save-size-"));
  const file = path.join(directory, "state.json");
  const previous = "{\"preserved\":true}\n";
  try {
    fs.writeFileSync(file, previous);
    const oversized = { ...Paper.fresh(), payload: "x".repeat(32 * 1024 * 1024 + 1) };
    assert.throws(() => Paper.saveState(oversized, file), /snapshot exceeds the 32 MiB safety limit/i);
    assert.equal(fs.readFileSync(file, "utf8"), previous);
    assert.equal(fs.existsSync(file + ".tmp"), false);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test("state loader rejects oversized snapshots before reading their contents", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-size-"));
  const file = path.join(directory, "oversized.json");
  let fd;
  try {
    fd = fs.openSync(file, "w");
    fs.ftruncateSync(fd, 32 * 1024 * 1024 + 1);
    fs.closeSync(fd);
    fd = undefined;
    assert.throws(() => Paper.loadState(file), /exceeds the 32 MiB safety limit/i);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(directory, {recursive:true, force:true});
  }
});


test("state loader rejects negative persisted paper wallet balances", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-negative-balance-"));
  const file = path.join(directory, "state.json");
  try {
    for (const key of ["spot", "futures"]) {
      const malformed = {...Paper.fresh(), [key]: -0.01};
      fs.writeFileSync(file, JSON.stringify(malformed));
      assert.throws(() => Paper.loadState(file), /state structure is invalid/i);
    }

    const valid = {...Paper.fresh(), spot: 0, futures: 0};
    fs.writeFileSync(file, JSON.stringify(valid));
    assert.equal(Paper.loadState(file).spot, 0);
    assert.equal(Paper.loadState(file).futures, 0);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});


test("state loader rejects missing, non-finite, and non-positive initial paper capital", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-state-initial-capital-"));
  const file = path.join(directory, "state.json");
  try {
    for (const initial of [undefined, null, 0, -1]) {
      const malformed = {...Paper.fresh()};
      if (initial === undefined) delete malformed.initial;
      else malformed.initial = initial;
      fs.writeFileSync(file, JSON.stringify(malformed));
      assert.throws(() => Paper.loadState(file), /state structure is invalid/i);
    }
    const valid = {...Paper.fresh(), initial: 100};
    fs.writeFileSync(file, JSON.stringify(valid));
    assert.equal(Paper.loadState(file).initial, 100);
  } finally {
    fs.rmSync(directory, {recursive:true, force:true});
  }
});


test("audit verification rejects rehashed non-canonical timestamps", () => {
  const crypto = require("node:crypto");
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "canonical timestamp fixture");

  for (const [field, value] of [
    ["opened", "2026-12-17T00:00:00+00:00"],
    ["closed", "2026-12-18"]
  ]) {
    const tampered = structuredClone(state.auditTrail);
    tampered[0].trade[field] = value;
    const payload = {
      sequence: tampered[0].sequence,
      previousHash: tampered[0].previousHash,
      trade: tampered[0].trade
    };
    tampered[0].hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const result = Paper.verifyAuditTrail(tampered);
    assert.equal(result.valid, false, field + " must use canonical UTC ISO timestamps");
    assert.match(result.reason, /schema/i);
  }
});


test("audit verification rejects rehashed records without a non-empty reason", () => {
  const crypto = require("node:crypto");
  const state = Paper.fresh();
  const position = samplePosition();
  state.positions.push(position);
  Paper.recordClose(state, position, 102, "reason validation fixture");

  for (const reason of ["", "   ", null]) {
    const tampered = structuredClone(state.auditTrail);
    tampered[0].trade.reason = reason;
    const payload = {
      sequence: tampered[0].sequence,
      previousHash: tampered[0].previousHash,
      trade: tampered[0].trade
    };
    tampered[0].hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const result = Paper.verifyAuditTrail(tampered);
    assert.equal(result.valid, false);
    assert.match(result.reason, /schema/i);
  }
});


test("paper evidence summary counts closed trades and wins in one pass", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const start = source.indexOf("function summarizeClosedHistory(");
  const end = source.indexOf("\nasync function main(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /for \(const trade of history\)/);
  assert.doesNotMatch(implementation, /\.filter\(/);
  assert.deepEqual(Paper.summarizeClosedHistory([
    {positionClosed:true,net:2},
    {positionClosed:false,net:100},
    {positionClosed:true,net:-1},
    {positionClosed:true,net:0},
    null,
    {positionClosed:true,net:0.5}
  ]), {closedTrades:4,winRate:0.5});
  assert.deepEqual(Paper.summarizeClosedHistory([]), {closedTrades:0,winRate:0});
  assert.deepEqual(Paper.summarizeClosedHistory(null), {closedTrades:0,winRate:0});
});


test("paper correlation computes covariance online without return arrays", () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const source = fs.readFileSync(require("node:path").join(__dirname, "../server/paper-runner.cjs"), "utf8");
  const start = source.indexOf("function correlation(");
  const end = source.indexOf("\nfunction legacyPositionRiskCash(", start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /let count=0,meanX=0,meanY=0,cov=0,vx=0,vy=0/);
  assert.doesNotMatch(implementation, /const x=\[\],y=\[\]/);
  const correlation = vm.runInNewContext(implementation + "; correlation", {});
  const a = [], b = [];
  for (let i = 0; i < 80; i++) {
    const time = i * 300000;
    const closeA = 100 * Math.exp(Math.sin(i * 0.31) * 0.01 + i * 0.0002);
    const closeB = 70 * Math.exp(Math.sin(i * 0.31 + 0.08) * 0.012 - i * 0.0001);
    a.push({time,close:closeA});
    b.push({time,close:closeB});
  }
  const legacy = (() => {
    const bm = new Map(b.filter(x=>x&&Number.isFinite(x.time)&&Number.isFinite(x.close)&&x.close>0).map(x=>[x.time,x]));
    const common = [...new Map(a.filter(x=>x&&Number.isFinite(x.time)&&Number.isFinite(x.close)&&x.close>0).map(x=>[x.time,x])).values()].filter(x=>bm.has(x.time)).sort((x,y)=>x.time-y.time);
    const x=[],y=[];
    for(let i=1;i<common.length;i++){const p0=common[i-1],p1=common[i],q0=bm.get(p0.time).close,q1=bm.get(p1.time).close;x.push(Math.log(p1.close/p0.close));y.push(Math.log(q1/q0));}
    const mx=x.reduce((s,v)=>s+v,0)/x.length,my=y.reduce((s,v)=>s+v,0)/y.length;
    let cov=0,vx=0,vy=0;
    for(let i=0;i<x.length;i++){const dx=x[i]-mx,dy=y[i]-my;cov+=dx*dy;vx+=dx*dx;vy+=dy*dy;}
    return vx>0&&vy>0?cov/Math.sqrt(vx*vy):null;
  })();
  assert.ok(Math.abs(correlation(a,b)-legacy)<1e-12);
  assert.equal(correlation(a.slice(0,20),b.slice(0,20)),null);
  assert.equal(correlation(a.map(bar=>({...bar,time:bar.time+1})),b),null);
});


test("paper state saver refuses non-paper mode without replacing the persisted snapshot", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-beast-save-paper-only-"));
  const file = path.join(directory, "state.json");
  const previous = JSON.stringify(Paper.fresh()) + "\n";
  try {
    fs.writeFileSync(file, previous);
    for (const invalid of [
      {...Paper.fresh(),mode:"live"},
      {...Paper.fresh(),mode:""},
      {...Paper.fresh(),mode:undefined},
      null
    ]) {
      assert.throws(() => Paper.saveState(invalid, file), /mode must be paper-only/i);
      assert.equal(fs.readFileSync(file, "utf8"), previous);
    }
    Paper.saveState(Paper.fresh(), file);
    assert.equal(Paper.loadState(file).mode, "paper-only");
  } finally {
    fs.rmSync(directory, {recursive:true,force:true});
  }
});


test("paper runner emits the persisted lastRunAt and checkpoint loaded from disk",()=>{
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"crypto-beast-load-evidence-"));
  const file=path.join(directory,"bot-state.json");
  try{
    const persisted={...Paper.fresh(),lastRunAt:"2026-12-25T07:19:48.140Z",
      updatedAt:"2026-12-25T07:19:48.140Z",marketScanCursor:4,
      checkpoint:{at:"2026-12-25T07:19:48.140Z",phase:"market-processing",
        completedMarkets:4,marketScanCursor:4}};
    Paper.saveState(persisted,file);
    const loaded=Paper.loadState(file);
    assert.deepEqual(Paper.loadedStateEvidence(loaded),{
      mode:"paper-only",lastRunAt:"2026-12-25T07:19:48.140Z",
      checkpoint:{at:"2026-12-25T07:19:48.140Z",phase:"market-processing",
        completedMarkets:4,marketScanCursor:4},marketScanCursor:4
    });
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});


test("paper runner limits each cycle to a timeout-safe market batch and refreshes state update time",()=>{
  assert.equal(Paper.MAX_MARKETS_PER_RUN,2);
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"crypto-beast-updated-at-"));
  const file=path.join(directory,"bot-state.json");
  try{
    const state=Paper.fresh();
    state.updatedAt="2000-01-01T00:00:00.000Z";
    Paper.saveState(state,file);
    const loaded=Paper.loadState(file);
    assert.notEqual(loaded.updatedAt,"2000-01-01T00:00:00.000Z");
    assert.ok(Number.isFinite(Date.parse(loaded.updatedAt)));
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
