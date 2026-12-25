"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const SelfImprove=require("../server/self-improve.cjs");
function trade(overrides={}){return {positionClosed:true,strategyId:"ema-rsi-1",kind:"futures",side:"SHORT",symbol:"BTCUSDT",net:2,notional:100,closed:"2026-12-20T12:00:00.000Z",...overrides};}
test("SELF-IMPROVE groups only closed trades with valid research fields",()=>{
 const groups=SelfImprove.analyzeClosedTrades([trade(),trade({positionClosed:false}),trade({net:NaN}),trade({strategyId:"   "}),trade({kind:"margin"}),trade({symbol:""})]);
 assert.equal(groups.length,1);assert.equal(groups[0].samples,1);assert.equal(groups[0].status,"insufficient-sample");
});
test("SELF-IMPROVE reports net metrics and drawdown chronologically",()=>{
 const groups=SelfImprove.analyzeClosedTrades([trade({closed:"2026-12-20T12:02:00.000Z",net:-4}),trade({closed:"2026-12-20T12:01:00.000Z",net:6})]);
 assert.equal(groups.length,1);assert.equal(groups[0].samples,2);assert.equal(groups[0].wins,1);assert.equal(groups[0].losses,1);
 assert.equal(groups[0].net,2);assert.equal(groups[0].profitFactor,1.5);assert.equal(groups[0].maxDrawdownCash,4);
});
test("SELF-IMPROVE never promotes automatically at the research sample threshold",()=>{
 const rows=Array.from({length:30},(_,i)=>trade({closed:new Date(Date.UTC(2026,11,1,0,i)).toISOString(),net:i%2===0?1:-0.5}));
 const [group]=SelfImprove.analyzeClosedTrades(rows);
 assert.equal(group.status,"research-candidate");assert.equal(group.promotionEligible,false);assert.match(group.nextStep,/independent walk-forward/i);
});
test("SELF-IMPROVE avoids infinite profit factor when no losses exist",()=>{
 const [group]=SelfImprove.analyzeClosedTrades([trade({net:1})]);assert.equal(group.profitFactor,null);
});
test("SELF-IMPROVE rejects non-paper state and invalid audit chain",()=>{
 assert.throws(()=>SelfImprove.buildReport({mode:"live",auditTrail:[]}),/paper-only/);
 assert.throws(()=>SelfImprove.buildReport({mode:"paper-only",auditTrail:[{}]}),/Audit trail verification failed/);
});

test("SELF-IMPROVE builds a safe empty report from an intact paper audit",()=>{
 const report=SelfImprove.buildReport({mode:"paper-only",auditTrail:[]});
 assert.equal(report.mode,"paper-only");
 assert.equal(report.audit.valid,true);
 assert.deepEqual(report.groups,[]);
 assert.equal(report.safety.liveOrdersEnabled,false);
 assert.equal(report.safety.strategyAutoActivation,false);
 assert.equal(report.safety.codeMutationEnabled,false);
});
test("125-item inventory totals and progress counters are internally consistent",()=>{
 const inventory=require("../docs/development-inventory-125.json");
 assert.equal(inventory.totalItems,125);
 assert.equal(inventory.items.length,125);
 assert.equal(inventory.counts.verified,72);
 assert.equal(inventory.counts.planned,93);
 assert.equal(inventory.verifiedPercent,25.6);
 assert.equal(new Set(inventory.items.map(item=>item.id)).size,125);
});

test("SELF-IMPROVE exposes legacy history but never treats it as verified evidence",()=>{
 const legacy=trade({positionClosed:undefined});
 const report=SelfImprove.buildReport({mode:"paper-only",auditTrail:[],history:[legacy]});
 assert.equal(report.closedTradesAnalyzed,0);
 assert.equal(report.evidence.status,"legacy-history-unverified");
 assert.equal(report.evidence.verifiedClosedTrades,0);
 assert.equal(report.evidence.unverifiedLegacyHistoryRecords,1);
 assert.equal(report.evidence.legacyHistoryIncluded,false);
 assert.deepEqual(report.groups,[]);
});
test("SELF-IMPROVE distinguishes an empty state from unverified legacy history",()=>{
 const report=SelfImprove.buildReport({mode:"paper-only",auditTrail:[],history:[]});
 assert.equal(report.evidence.status,"no-closed-trade-evidence");
 assert.equal(report.evidence.unverifiedLegacyHistoryRecords,0);
});
