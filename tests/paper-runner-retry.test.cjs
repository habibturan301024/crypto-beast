"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Paper = require("../server/paper-runner.cjs");

function response(status, payload = { ok: true }) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

test("market data request retries a transient network failure and then succeeds", async () => {
  let calls = 0;
  const delays = [];
  const result = await Paper.getJson("https://example.test/market", {
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      return response(200, { data: [1] });
    },
    sleep: async ms => delays.push(ms)
  });
  assert.deepEqual(result, { data: [1] });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [200]);
});

test("market data request retries HTTP 429 and 5xx with bounded exponential delays", async () => {
  let calls = 0;
  const delays = [];
  const result = await Paper.getJson("https://example.test/market", {
    maxAttempts: 3,
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? response(429) : calls === 2 ? response(503) : response(200, { ok: true });
    },
    sleep: async ms => delays.push(ms)
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [200, 400]);
});

test("market data request does not retry permanent client errors", async () => {
  let calls = 0;
  await assert.rejects(
    Paper.getJson("https://example.test/market", {
      fetchImpl: async () => { calls++; return response(400); },
      sleep: async () => assert.fail("permanent HTTP 400 must not sleep or retry")
    }),
    /Market data HTTP 400/
  );
  assert.equal(calls, 1);
});

test("market data request stops after the configured bounded attempt count", async () => {
  let calls = 0;
  const delays = [];
  await assert.rejects(
    Paper.getJson("https://example.test/market", {
      maxAttempts: 3,
      fetchImpl: async () => { calls++; return response(503); },
      sleep: async ms => delays.push(ms)
    }),
    /Market data HTTP 503/
  );
  assert.equal(calls, 3);
  assert.deepEqual(delays, [200, 400]);
});

test("default market request retry budget is two attempts with an eight-second timeout", async () => {
  let calls = 0;
  const delays = [];
  await assert.rejects(
    Paper.getJson("https://example.test/market", {
      fetchImpl: async (_url, options) => {
        calls++;
        assert.ok(options.signal instanceof AbortSignal);
        return response(503);
      },
      sleep: async ms => delays.push(ms)
    }),
    /Market data HTTP 503/
  );
  assert.equal(calls, 2);
  assert.deepEqual(delays, [200]);
});

test("market request timeout can be overridden but remains within safe bounds", async () => {
  const originalTimeout = AbortSignal.timeout;
  const observed = [];
  AbortSignal.timeout = ms => {
    observed.push(ms);
    return originalTimeout(1000);
  };
  try {
    await Paper.getJson("https://example.test/market", {
      requestTimeoutMs: 5000,
      fetchImpl: async () => response(200)
    });
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
  assert.deepEqual(observed, [5000]);
});

test("retry classifier only retries transient HTTP and transport failures", () => {
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("busy"), { status: 429 })), true);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("upstream"), { status: 503 })), true);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("server boundary"), { status: 599 })), true);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("invalid HTTP status"), { status: 600 })), false);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("invalid HTTP status"), { status: 99 })), false);
  assert.equal(Paper.isRetryableMarketError(Object.assign(new Error("bad request"), { status: 400 })), false);
  assert.equal(Paper.isRetryableMarketError(new TypeError("fetch failed")), true);
  assert.equal(Paper.isRetryableMarketError(new Error("invalid market payload")), false);
});
test("market request slot handoff never allows more than six active requests", async () => {
  for (let i = 0; i < 6; i++) await Paper.acquireMarketSlot();

  let seventhAcquired = false;
  const seventh = Paper.acquireMarketSlot().then(() => { seventhAcquired = true; });
  Paper.releaseMarketSlot();

  let eighthAcquired = false;
  const eighth = Paper.acquireMarketSlot().then(() => { eighthAcquired = true; });
  await seventh;
  await Promise.resolve();
  assert.equal(seventhAcquired, true);
  assert.equal(eighthAcquired, false, "a new request must not steal a slot already handed to a waiter");

  Paper.releaseMarketSlot();
  await eighth;
  assert.equal(eighthAcquired, true);
  for (let i = 0; i < 6; i++) Paper.releaseMarketSlot();
});

test("reference prices use one bulk Binance Spot book-ticker request for requested symbols", async () => {
  let calls = 0, requestedUrl = "";
  const prices = await Paper.fetchReferencePrices("spot", ["BTCUSDT", "ETHUSDT", "BTCUSDT"], async url => {
    calls++; requestedUrl = url;
    return response(200, [
      { symbol:"BTCUSDT", bidPrice:"99", askPrice:"101" },
      { symbol:"ETHUSDT", bidPrice:"199", askPrice:"201" },
      { symbol:"XRPUSDT", bidPrice:"1", askPrice:"1.01" },
      { symbol:"DOGEUSDT", bidPrice:"0", askPrice:"0.1" }
    ]);
  });
  assert.equal(calls, 1);
  assert.match(requestedUrl, /ticker\/bookTicker\?symbols=/);
  assert.equal(prices.size, 2);
  assert.equal(prices.get("BTCUSDT").price, 100);
  assert.equal(prices.get("ETHUSDT").price, 200);
  assert.equal(prices.get("BTCUSDT").source, "Binance best bid/ask midpoint");
  assert.ok(Number.isFinite(prices.get("BTCUSDT").timestamp));
});

test("reference prices reject stale Binance Futures quotes and fill missing symbols from Bybit", async () => {
  const now = Date.now();
  const calls = [];

  const prices = await Paper.fetchReferencePrices(
    "futures",
    ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    async url => {
      calls.push(url);

      if (url.includes("binance.com")) {
        return response(200, [
          { symbol:"BTCUSDT", bidPrice:"99", askPrice:"101", time:now },
          { symbol:"ETHUSDT", bidPrice:"99", askPrice:"101", time:now-120000 },
          { symbol:"SOLUSDT", bidPrice:"0", askPrice:"101", time:now }
        ]);
      }

      assert.equal(
        url,
        "https://api.bybit.com/v5/market/tickers?category=linear"
      );

      return response(200, {
        retCode: 0,
        retMsg: "OK",
        time: now,
        result: {
          list: [
            { symbol:"ETHUSDT", bid1Price:"199", ask1Price:"201" },
            { symbol:"SOLUSDT", bid1Price:"149", ask1Price:"151" }
          ]
        }
      });
    }
  );

  assert.equal(calls.length, 2);
  assert.equal(prices.size, 3);

  assert.equal(prices.get("BTCUSDT").price, 100);
  assert.equal(prices.get("BTCUSDT").source, "Binance best bid/ask midpoint");

  assert.equal(prices.get("ETHUSDT").price, 200);
  assert.match(prices.get("ETHUSDT").source, /Bybit V5 linear/);

  assert.equal(prices.get("SOLUSDT").price, 150);
  assert.match(prices.get("SOLUSDT").source, /Bybit V5 linear/);

  assert.ok(prices.get("BTCUSDT").ageMs >= 0);
});

test("reference price fetch skips empty targets and rejects unknown market kinds", async () => {
  let calls = 0;
  const empty = await Paper.fetchReferencePrices("spot", [], async () => { calls++; throw new Error("must not fetch"); });
  assert.equal(empty.size, 0);
  assert.equal(calls, 0);
  await assert.rejects(Paper.fetchReferencePrices("margin", ["BTCUSDT"], async () => response(200, [])), /market kind/i);
});

test("market scan batches rotate without dropping or duplicating symbols", () => {
  const markets = [
    ...Array.from({length:15},(_,i)=>({kind:"spot",symbol:"S"+String(i).padStart(2,"0")+"USDT"})),
    ...Array.from({length:15},(_,i)=>({kind:"futures",symbol:"F"+String(i).padStart(2,"0")+"USDT"}))
  ];
  const seen = new Set();
  let cursor = 0;
  for (let cycle = 0; cycle < 15; cycle++) {
    const batch = Paper.selectMarketBatch(markets, [], cursor, Math.min(2, 30-seen.size));
    assert.equal(batch.markets.length, Math.min(2, 30-seen.size));
    for (const market of batch.markets) {
      const key = market.kind + ":" + market.symbol;
      assert.equal(seen.has(key), false);
      seen.add(key);
    }
    cursor = batch.cursorEnd;
  }
  assert.equal(seen.size, 30);
  assert.equal(cursor, 0);
});

test("open positions are always included outside the rotating scan budget", () => {
  const markets = Array.from({length:15},(_,i)=>({kind:"spot",symbol:"S"+String(i).padStart(2,"0")+"USDT"}));
  const positions = [{kind:"futures",symbol:"BTCUSDT"},{kind:"spot",symbol:"S03USDT"}];
  const batch = Paper.selectMarketBatch(markets, positions, 0);
  assert.equal(batch.positionMarketCount, 2);
  assert.equal(batch.selectedScanCount, 2);
  assert.equal(batch.markets.length, 4);
  assert.ok(batch.markets.some(x=>x.kind==="futures"&&x.symbol==="BTCUSDT"));
  assert.equal(batch.markets.filter(x=>x.kind==="spot"&&x.symbol==="S03USDT").length,1);
});

test("market scan cursor is normalized and scan batches never exceed the configured cap", () => {
  const markets = Array.from({length:20},(_,i)=>({kind:"spot",symbol:"S"+String(i).padStart(2,"0")+"USDT"}));
  const batch = Paper.selectMarketBatch(markets, [], 999, 1000);
  assert.equal(batch.markets.length, 2);
  assert.equal(batch.cursorStart, 19);
  assert.equal(batch.cursorEnd, 1);
  const invalid = Paper.selectMarketBatch(markets, [], -1, 0);
  assert.equal(invalid.markets.length, 0);
  assert.equal(invalid.cursorStart, 0);
});

test("market request budget reports spot, futures and optional backfill calls", () => {
  assert.deepEqual(Paper.marketRequestBudget("spot"), {requests:{candles:1,fundingHistory:0,orderBook:1,historyBackfill:0},total:2});
  assert.deepEqual(Paper.marketRequestBudget("futures",true), {requests:{candles:1,fundingHistory:1,orderBook:2,historyBackfill:1},total:5});
  assert.throws(()=>Paper.marketRequestBudget("margin"),/Market kind/);
});
test("market diagnostics retain request counts and non-negative timings", () => {
  const state={marketDiagnostics:[]};
  Paper.appendMarketDiagnostics(state,"futures","BTCUSDT",Date.now()-25,20,5,true);
  assert.equal(state.marketDiagnostics[0].totalRequests,5);
  assert.deepEqual(state.marketDiagnostics[0].requestCounts,{candles:1,fundingHistory:1,orderBook:2,historyBackfill:1});
  assert.ok(state.marketDiagnostics[0].durationMs>=0&&state.marketDiagnostics[0].primaryFetchMs>=0&&state.marketDiagnostics[0].historyBackfillMs>=0);
});
test("safe paper checkpoint round-trips completed market count and diagnostics", () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"crypto-beast-checkpoint-")),file=path.join(dir,"bot-state.json");
  try{
    const state=Paper.fresh();
    state.checkpoint={completedMarkets:1};
    state.runDiagnostics={at:"2026-12-25T00:00:00.000Z",processedMarkets:3,requestCounts:{total:8}};
    state.marketDiagnostics=[{kind:"spot",symbol:"BTCUSDT",durationMs:12,totalRequests:2}];
    Paper.saveCheckpoint(state,file,3);
    const saved=Paper.loadState(file);
    assert.equal(saved.mode,"paper-only");
    assert.equal(saved.checkpoint.phase,"market-processing");
    assert.equal(saved.checkpoint.completedMarkets,3);
    assert.deepEqual(saved.runDiagnostics,state.runDiagnostics);
    assert.deepEqual(saved.marketDiagnostics,state.marketDiagnostics);
    assert.equal(saved.accountingReconciliation.valid,true);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test("Binance Spot HTTP 451 falls back to Bybit Spot ticker", async () => {
  const calls = [];
  const now = Date.now();

  const prices = await Paper.fetchReferencePrices(
    "spot",
    ["BTCUSDT"],
    async url => {
      calls.push(url);

      if (url.includes("binance.com")) return response(451);

      return response(200, {
        retCode: 0,
        retMsg: "OK",
        time: now,
        result: {
          list: [{
            symbol: "BTCUSDT",
            bid1Price: "99900",
            ask1Price: "100100"
          }]
        }
      });
    }
  );

  assert.equal(calls.length, 2);
  assert.match(calls[0], /binance\.com/);
  assert.match(calls[1], /bybit\.com.*category=spot/);
  assert.equal(prices.get("BTCUSDT").price, 100000);
  assert.match(prices.get("BTCUSDT").source, /Bybit V5 spot/);
});

test("Binance Futures failure falls back to Bybit Linear Futures ticker", async () => {
  const calls = [];
  const now = Date.now();

  const prices = await Paper.fetchReferencePrices(
    "futures",
    ["ETHUSDT"],
    async url => {
      calls.push(url);

      if (url.includes("binance.com")) return response(451);

      return response(200, {
        retCode: 0,
        retMsg: "OK",
        time: now,
        result: {
          list: [{
            symbol: "ETHUSDT",
            bid1Price: "2999",
            ask1Price: "3001"
          }]
        }
      });
    }
  );

  assert.equal(calls.length, 2);
  assert.match(calls[1], /bybit\.com.*category=linear/);
  assert.equal(prices.get("ETHUSDT").price, 3000);
  assert.match(prices.get("ETHUSDT").source, /Bybit V5 linear/);
});

test("reference prices preserve valid Binance quotes when Bybit fallback fails", async () => {
  const calls = [];

  const prices = await Paper.fetchReferencePrices(
    "spot",
    ["BTCUSDT", "ETHUSDT"],
    async url => {
      calls.push(url);

      if (url.includes("binance.com")) {
        return response(200, [
          { symbol:"BTCUSDT", bidPrice:"99", askPrice:"101" },
          { symbol:"ETHUSDT", bidPrice:"0", askPrice:"101" }
        ]);
      }

      return response(451);
    }
  );

  assert.equal(calls.length, 2);
  assert.equal(prices.size, 1);
  assert.equal(prices.get("BTCUSDT").price, 100);
  assert.equal(prices.get("ETHUSDT"), undefined);
  assert.match(prices.fallbackError, /Bybit.*451/);
});

test("reference prices fail closed when both Binance and Bybit are unavailable", async () => {
  const calls = [];

  await assert.rejects(
    Paper.fetchReferencePrices("spot", ["BTCUSDT"], async url => {
      calls.push(url);
      return response(451);
    }),
    /Reference price providers failed.*Binance.*451.*Bybit.*451/
  );

  assert.equal(calls.length, 2);
});
