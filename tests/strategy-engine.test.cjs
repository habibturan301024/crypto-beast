const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("../strategy-engine.js");

test("engine exposes multiple parameter variants", () => {
  assert.equal(engine.configs.length, 3);
  assert.ok(engine.configs.every(x => x.fast < x.slow));
});

test("analysis waits for sufficient history", () => {
  const result = engine.analyze(Array.from({length: 79}, (_, i) => 100 + i), "spot");
  assert.equal(result.ready, false);
  assert.equal(result.side, null);
});

test("flat market produces finite, non-trading backtest metrics", () => {
  const closes = Array.from({length: 180}, () => 100);
  const stats = engine.backtest(closes, engine.configs[1], "futures");
  assert.equal(stats.trades, 0);
  assert.equal(stats.netReturn, 0);
  assert.equal(stats.maxDrawdown, 0);
  assert.ok(Number.isFinite(stats.score) || stats.score === -Infinity);
});

test("flat-market selection safely falls back without inventing a signal", () => {
  const result = engine.analyze(Array.from({length: 180}, () => 100), "futures");
  assert.equal(result.ready, true);
  assert.equal(result.side, null);
  assert.equal(result.fallback, true);
  assert.equal(result.id, engine.configs[1].id);
});

test("analysis reports a separate out-of-sample validation window", () => {
  const closes = Array.from({length: 180}, (_, i) => 100 + Math.sin(i / 8) * 2 + i * 0.01);
  const result = engine.analyze(closes, "futures");
  assert.equal(result.ready, true);
  assert.equal(result.validationSize, 72);
  assert.equal(result.validationStart, 108);
  assert.equal(result.sampleSize, 180);
});

test("paper risk protections and equity accounting remain explicit", () => {
  const fs = require("node:fs");
  const app = fs.readFileSync(require("node:path").join(__dirname, "../app.js"), "utf8");
  assert.match(app, /function riskAllowsEntry\(\)/);
  assert.match(app, /today>=8/);\n  assert.match(app, /function dailyTradeCount\\(\\)/);\n  assert.match(app, /localDayOf\\(t.closed\\)!==state.day/);
  assert.match(app, /lossStreak\(\)>=3/);
  assert.match(app, /DAILY_STOP/);
  assert.match(app, /p\.margin\+p\.unrealized,0/);
  assert.match(app, /dailyReport/);
  assert.match(app, /weeklyReport/);
});
