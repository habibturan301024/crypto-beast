"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const root = path.join(__dirname, "..");
const statusPath = path.join(root, "server-status.js");
const status = fs.readFileSync(statusPath, "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("dashboard accounting panel script parses and is mounted", () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", statusPath]));
  assert.match(html, /id="accountingReconciliation"/);
  assert.match(status, /function renderAccounting\(data\)/);
  assert.match(status, /renderAccounting\(data\);/);
});

test("dashboard separates legacy records from verified forward evidence", () => {
  assert.match(status, /legacyUnverifiedRecords/);
  assert.match(status, /ileri dönem Spot\/Futures kârlılık kanıtına/);
  assert.match(status, /audit performans örneklemine dahil edilmez/);
});

test("dashboard performance excludes malformed closed-trade records", () => {
  assert.match(status, /function validClosedTrade\(t\)/);
  assert.match(status, /typeof t\.closed===\"string\"/);
  assert.match(status, /typeof t\.net===\"number\" && Number\.isFinite\(t\.net\)/);
  assert.match(status, /history\.filter\(validClosedTrade\)/);
});

test("dashboard rejects closed trades with malformed gross P/L metrics", () => {\n  assert.match(status, /t\\.gross===undefined \\|\\| \\(typeof t\\.gross===\\"number\\" && Number\\.isFinite\\(t\\.gross\\)\\)/);\n});\n\ntest("dashboard rejects closed trades with malformed optional cost and return metrics", () => {
  assert.match(status, /t\.fees===undefined/);
  assert.match(status, /t\.executionCosts===undefined/);
  assert.match(status, /t\.fundingPaid===undefined/);
  assert.match(status, /t\.returnPct===undefined/);
});

test("dashboard history list excludes records rejected by performance validation", () => {
  assert.match(status, /const validHistory=history\.filter\(validClosedTrade\)/);
  assert.match(status, /\$\("remoteHistory"\)\.innerHTML=validHistory\.length\?validHistory\.map/);
});

test("dashboard exposes recent audit entries and hash-chain metadata", () => {
  assert.match(status, /Son audit kayıtları/);
  assert.match(status, /data\.auditTrail\.slice\(-5\)/);
  assert.match(status, /SHA-256/);
  assert.match(status, /accountingReconciliation/);
});


test("dashboard accounting totals exclude malformed closed trades", () => {
  assert.ok(status.includes("allHistory.filter(trade=>validClosedTrade(trade)&&trade.kind===kind)"));
});

test("dashboard reports Spot and Futures accounting evidence independently", () => {
  assert.match(status, /marketAccounting/);
  assert.ok(status.includes("allHistory.filter(trade=>validClosedTrade(trade)&&trade.kind===kind)"));
  assert.match(status, /allAudit\.filter\(record=>record&&record\.trade&&record\.trade\.kind===kind\)/);
  assert.match(status, /MUHASEBE \/ AUDIT/);
});


test("dashboard exposes paper entry quality gates and block reasons without relaxing trade criteria", () => {
  assert.match(html, /id="entryGateDiagnostics"/);
  assert.match(status, /function renderEntryGateDiagnostics\(data\)/);
  assert.match(status, /qualityPassedMarkets/);
  assert.match(status, /topBlockReasons/);
  assert.match(status, /eşikler düşürülmez ve canlı emir gönderilmez/);
});
