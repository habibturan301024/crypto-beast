#!/usr/bin/env node
"use strict";
// Read-only research report over the server paper bot's verified audit trail.
// This command never fetches market data, changes strategy settings, or places orders.
const path = require("node:path");
const Paper = require("./paper-runner.cjs");
const MIN_RESEARCH_TRADES = 30;
function isClosedTrade(trade) {
  return !!trade && typeof trade === "object" && trade.positionClosed === true &&
    typeof trade.strategyId === "string" && trade.strategyId.trim().length > 0 &&
    (trade.kind === "spot" || trade.kind === "futures") &&
    (trade.side === "LONG" || trade.side === "SHORT") &&
    typeof trade.symbol === "string" && trade.symbol.trim().length > 0 &&
    Number.isFinite(trade.net) && Number.isFinite(trade.notional) && trade.notional > 0 &&
    typeof trade.closed === "string" && Number.isFinite(Date.parse(trade.closed));
}
function analyzeClosedTrades(trades, minimumTrades = MIN_RESEARCH_TRADES) {
  if (!Array.isArray(trades)) throw new TypeError("Closed trades must be an array");
  if (!Number.isSafeInteger(minimumTrades) || minimumTrades < 1) throw new RangeError("minimumTrades must be a positive safe integer");
  const groups = new Map();
  for (const trade of trades) {
    if (!isClosedTrade(trade)) continue;
    const key = [trade.strategyId.trim(), trade.kind, trade.side].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(trade);
  }
  return [...groups.entries()].map(([key, rows]) => {
    rows.sort((a,b) => Date.parse(a.closed) - Date.parse(b.closed));
    let net=0,wins=0,grossWins=0,grossLosses=0,equityCurve=0,peak=0,maxDrawdownCash=0;
    for (const trade of rows) {
      net+=trade.net;
      if(trade.net>0){wins++;grossWins+=trade.net;} else if(trade.net<0)grossLosses+=Math.abs(trade.net);
      equityCurve+=trade.net; peak=Math.max(peak,equityCurve); maxDrawdownCash=Math.max(maxDrawdownCash,peak-equityCurve);
    }
    const [strategyId,kind,side]=key.split("|"),enoughEvidence=rows.length>=minimumTrades;
    return {strategyId,kind,side,samples:rows.length,wins,losses:rows.length-wins,
      winRate:rows.length?wins/rows.length:0,net,averageNet:rows.length?net/rows.length:0,
      profitFactor:grossLosses>0?grossWins/grossLosses:null,maxDrawdownCash,
      status:enoughEvidence?"research-candidate":"insufficient-sample",promotionEligible:false,
      nextStep:enoughEvidence?"Run independent walk-forward and cost-stress validation; do not auto-activate.":"Collect more verified closed paper trades before evaluating this group."};
  }).sort((a,b)=>b.samples-a.samples||a.strategyId.localeCompare(b.strategyId));
}
function buildReport(state,minimumTrades=MIN_RESEARCH_TRADES) {
  if(!state||typeof state!=="object"||state.mode!=="paper-only")throw new Error("SELF-IMPROVE accepts paper-only state only");
  const audit=Paper.verifyAuditTrail(state.auditTrail);
  if(!audit.valid)throw new Error("Audit trail verification failed: "+audit.reason);
  const trades=state.auditTrail.map(record=>record&&record.trade).filter(isClosedTrade);
  const legacyHistoryRecords=Array.isArray(state.history)?state.history.length:0;
  const evidenceStatus=trades.length>0?"audit-backed-samples-available":
    legacyHistoryRecords>0?"legacy-history-unverified":"no-closed-trade-evidence";
  return {command:"SELF-IMPROVE",mode:"paper-only",generatedAt:new Date().toISOString(),
    audit:{valid:true,records:audit.records,head:audit.head||null},closedTradesAnalyzed:trades.length,
    evidence:{status:evidenceStatus,verifiedClosedTrades:trades.length,
      unverifiedLegacyHistoryRecords:legacyHistoryRecords,legacyHistoryIncluded:false},
    minimumResearchTrades:minimumTrades,groups:analyzeClosedTrades(trades,minimumTrades),
    safety:{readOnly:true,liveOrdersEnabled:false,strategyAutoActivation:false,codeMutationEnabled:false,paidServicesRequired:false}};
}
function main() {
  const statePath=process.argv[2]?path.resolve(process.argv[2]):path.join(__dirname,"bot-state.json");
  process.stdout.write(JSON.stringify(buildReport(Paper.loadState(statePath)),null,2)+"\n");
}
if(require.main===module){try{main();}catch(error){process.stderr.write("SELF-IMPROVE refused: "+error.message+"\n");process.exitCode=1;}}
module.exports={MIN_RESEARCH_TRADES,isClosedTrade,analyzeClosedTrades,buildReport};
