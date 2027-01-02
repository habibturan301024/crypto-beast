#!/usr/bin/env node
"use strict";

// Scheduled, server-side paper trader. No exchange order endpoints or credentials.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const Strategy = require("../strategy-engine.js");
const Agents = require("../agent-system.js");

const SYMBOLS = ["BTCUSDT","ETHUSDT","BNBUSDT","SOLUSDT","XRPUSDT","ADAUSDT","DOGEUSDT","AVAXUSDT","DOTUSDT","LINKUSDT","LTCUSDT","TRXUSDT","BCHUSDT","SUIUSDT","NEARUSDT","APTUSDT","ARBUSDT","OPUSDT","FILUSDT","ATOMUSDT","ETCUSDT","UNIUSDT","AAVEUSDT","ICPUSDT","INJUSDT","TONUSDT","SHIBUSDT","PEPEUSDT","POLUSDT","XLMUSDT"];
const FEE = 0.001, SLIP = 0.0003, RISK = 0.0035, DAILY_STOP = 0.015, MAX_OPEN_RISK = 0.0105;
const MAX_DAILY_TRADES = 10;
const CANDLE_MS = 5 * 60 * 1000, MAX_HOLD_MS = 12 * CANDLE_MS;
const MAX_CLOSED_HISTORY = 100;
const MAX_HISTORY_CANDLES = 1800;
const MAX_STATE_FILE_BYTES = 32 * 1024 * 1024;
const MAX_HISTORY_BACKFILLS_PER_RUN = 4, MAX_SCAN_SYMBOLS = 15, MAX_MARKETS_PER_RUN = 2, MAX_MARKETS_PER_CHECKPOINT = 2, MIN_24H_TURNOVER_USD = 2000000, MAX_SPREAD_PCT = 0.002;
const STATE_PATH = process.argv[2] || path.join(__dirname, "bot-state.json");

function dayKey(ms = Date.now()) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function fresh() {
  return { schemaVersion: 1, mode: "paper-only", status: "waiting", updatedAt: null, lastRunAt: null,
    spot: 50, futures: 50, initial: 100, positions: [], history: [], auditTrail: [], evidenceStartedAt: new Date().toISOString(), candles: {}, ohlc: {}, lastProcessed: {}, lastClosedCandle: {}, marketScanCursor: 0, candleInterval: "5m",
    day: dayKey(), dailyStart: 100, paused: false, errors: [] };
}
function loadState(filePath = STATE_PATH) {
  let raw;
  let stateFd;
  try {
    // Open without following symlinks, then validate the opened descriptor to avoid
    // a path-swap race between checking the path and reading the persisted state.
    stateFd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const fileStat = fs.fstatSync(stateFd);
    if (!fileStat.isFile()) {
      throw new Error("Paper state path must be a regular file, not a special file");
    }
    if (!Number.isSafeInteger(fileStat.size) || fileStat.size > MAX_STATE_FILE_BYTES) {
      throw new Error("Paper state file exceeds the 32 MiB safety limit");
    }
    raw = fs.readFileSync(stateFd, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return fresh();
    if (error && error.code === "ELOOP") {
      throw new Error("Paper state path must be a regular file, not a symbolic link or special file");
    }
    throw new Error("Paper state read failed; refusing to reset persisted state: " + error.message);
  } finally {
    if (stateFd !== undefined) fs.closeSync(stateFd);
  }
  let x;
  try {
    x = JSON.parse(raw);
  } catch (error) {
    throw new Error("Paper state JSON is invalid; refusing to reset persisted state: " + error.message);
  }
  if (x && typeof x === "object" && !Array.isArray(x) && x.mode !== undefined && x.mode !== "paper-only") {
    throw new Error("Paper state mode is invalid; refusing to load non-paper state");
  }
  if (!x || typeof x !== "object" || Array.isArray(x) || x.schemaVersion !== 1 ||
      !Number.isFinite(x.spot) || !Number.isFinite(x.futures) || x.spot < 0 || x.futures < 0 ||
      !Number.isFinite(x.initial) || x.initial <= 0 ||
      (x.paused !== undefined && typeof x.paused !== "boolean") ||
      ["positions","history","auditTrail","errors"].some(key => x[key] !== undefined && !Array.isArray(x[key])) ||
      ["candles","ohlc","lastProcessed","lastClosedCandle"].some(key =>
        x[key] !== undefined && (!x[key] || typeof x[key] !== "object" || Array.isArray(x[key])))) {
    throw new Error("Paper state structure is invalid; refusing to reset persisted state");
  }
  const state = { ...fresh(), ...x, auditTrail:Array.isArray(x.auditTrail)?x.auditTrail:[], evidenceStartedAt:x.evidenceStartedAt||new Date().toISOString(), candles: x.candles || {}, ohlc: x.ohlc || {}, lastProcessed: x.lastProcessed || {}, lastClosedCandle: x.lastClosedCandle || {},
    positions: Array.isArray(x.positions) ? x.positions : [], history: Array.isArray(x.history) ? x.history : [],
    errors:Array.isArray(x.errors)?x.errors:[] };
  // Do not mix the previous timeframe candle history with the new 5-minute strategy series.
  if (x.candleInterval !== "5m") {
    state.candles = {};
    state.ohlc = {};
    state.lastProcessed = {};
    state.candleInterval = "5m";
  }
  return state;
}
function assertPersistableState(accountingReconciliation, audit) {
  if (!accountingReconciliation || accountingReconciliation.valid !== true) {
    throw new Error("Paper state persistence blocked: accounting reconciliation is invalid");
  }
  if (!audit || audit.valid !== true) {
    throw new Error("Paper state persistence blocked: audit chain is invalid");
  }
  return true;
}
function saveState(state, filePath = STATE_PATH) {
  if (!state || typeof state !== "object" || Array.isArray(state) || state.mode !== "paper-only") {
    throw new Error("Paper state save blocked: mode must be paper-only");
  }
  const target = path.resolve(filePath), temporary = target + ".tmp";
  const snapshot = JSON.stringify(state, null, 2) + "\n";
  if (Buffer.byteLength(snapshot, "utf8") > MAX_STATE_FILE_BYTES) throw new Error("Paper state snapshot exceeds the 32 MiB safety limit");
  fs.mkdirSync(path.dirname(target), {recursive:true,mode:0o700});
  let temporaryCreated=false;
  try {
    fs.writeFileSync(temporary,snapshot,{flag:"wx",mode:0o600}); temporaryCreated=true;
    fs.chmodSync(temporary,0o600); fs.renameSync(temporary,target);
  } catch(error) {
    if(temporaryCreated){try{fs.unlinkSync(temporary);}catch{}}
    throw new Error("Paper state save failed; previous snapshot was preserved: "+error.message);
  }
}
function marketRequestBudget(kind, historyBackfill=false) {
  if(kind!=="spot"&&kind!=="futures") throw new TypeError("Market kind must be spot or futures");
  const requests={candles:1,fundingHistory:kind==="futures"?1:0,orderBook:kind==="futures"?2:1,historyBackfill:historyBackfill?1:0};
  return {requests,total:Object.values(requests).reduce((sum,count)=>sum+count,0)};
}
function appendMarketDiagnostics(state,kind,symbol,startedAt,primaryFetchMs,backfillMs,historyBackfill) {
  state.marketDiagnostics=Array.isArray(state.marketDiagnostics)?state.marketDiagnostics:[];
  const budget=marketRequestBudget(kind,historyBackfill);
  state.marketDiagnostics.push({kind,symbol,durationMs:Math.max(0,Date.now()-startedAt),
    primaryFetchMs:Math.max(0,primaryFetchMs),historyBackfillMs:Math.max(0,backfillMs),
    requestCounts:budget.requests,totalRequests:budget.total});
  if(state.marketDiagnostics.length>30)state.marketDiagnostics.shift();
}
function saveCheckpoint(state,filePath=STATE_PATH,completedMarkets=state.checkpoint&&state.checkpoint.completedMarkets) {
  const accounting=reconcileAccounting(state),audit=verifyAuditTrail(state.auditTrail);
  assertPersistableState(accounting,audit);
  state.accountingReconciliation=accounting;
  state.checkpoint={at:new Date().toISOString(),phase:"market-processing",
    completedMarkets:Number.isSafeInteger(completedMarkets)&&completedMarkets>=0?completedMarkets:0,
    marketScanCursor:Number.isInteger(state.marketScanCursor)?state.marketScanCursor:0};
  saveState(state,filePath);
  return {accounting,audit};
}
let activeMarketRequests = 0;
const marketRequestWaiters = [];
async function acquireMarketSlot() {
  if (activeMarketRequests < 6) {
    activeMarketRequests++;
    return;
  }
  // A queued waiter inherits the released slot; it must not increment again.
  await new Promise(resolve => marketRequestWaiters.push(resolve));
}
function releaseMarketSlot() {
  const next = marketRequestWaiters.shift();
  if (next) next();
  else activeMarketRequests--;
}
function isRetryableMarketError(error) {
  const status = Number(error && error.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
  }
  const name = String(error && error.name || "");
  const code = String(error && error.cause && error.cause.code || error && error.code || "");
  return error instanceof TypeError || name === "AbortError" || name === "TimeoutError" ||
    /^(ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/.test(code);
}
async function getJson(url, retryOptions = {}) {
  const fetchImpl = retryOptions.fetchImpl || fetch;
  const sleep = retryOptions.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const maxAttempts = Number.isInteger(retryOptions.maxAttempts) ? Math.max(1, Math.min(4, retryOptions.maxAttempts)) : 2;
  const baseDelayMs = Number.isFinite(retryOptions.baseDelayMs) ? Math.max(0, retryOptions.baseDelayMs) : 200;
  const requestTimeoutMs = Number.isFinite(retryOptions.requestTimeoutMs)
    ? Math.max(1000, Math.min(15000, retryOptions.requestTimeoutMs)) : 8000;
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetchImpl(url, {
        headers: { "User-Agent": "CryptoBeast-Paper/1.0" },
        signal: AbortSignal.timeout(requestTimeoutMs)
      });
      if (!response.ok) {
        const error = new Error("Market data HTTP " + response.status);
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt + 1 >= maxAttempts || !isRetryableMarketError(error)) throw error;
      await sleep(Math.min(2000, baseDelayMs * (2 ** attempt)));
    }
  }
  throw lastError;
}
function parseCandleRows(payload, symbol) {
  if (payload.code !== "0" || !Array.isArray(payload.data)) throw new Error("OKX candle feed: " + (payload.msg || payload.code) + " " + symbol);
  const byTime = new Map();
  for (const row of payload.data) {
    if (!Array.isArray(row) || row[8] !== "1") continue;
    const candle = { time:Number(row[0]), open:Number(row[1]), high:Number(row[2]), low:Number(row[3]), close:Number(row[4]), volume:Number(row[5]), quoteVolume:Number(row[7]) };
    const prices = [candle.open,candle.high,candle.low,candle.close];
    if (!Number.isFinite(candle.time) || prices.some(value => !Number.isFinite(value) || value <= 0)) continue;
    if (candle.high < Math.max(candle.open,candle.close) ||
        candle.low > Math.min(candle.open,candle.close) || candle.high < candle.low) continue;
    // Keep the latest valid copy of a timestamp and return a strictly ordered series.
    byTime.set(candle.time,candle);
  }
  return [...byTime.values()].sort((a,b) => a.time - b.time);
}
async function fetchLiquidMarkets(kind) {
  const instType = kind === "futures" ? "SWAP" : "SPOT";
  const payload = await getJson("https://www.okx.com/api/v5/market/tickers?instType=" + instType);
  if (payload.code !== "0" || !Array.isArray(payload.data)) throw new Error("OKX ticker feed unavailable for " + kind);
  const allowed = new Set(SYMBOLS);
  const ranked = [];
  for (const row of payload.data) {
    if (!row || typeof row.instId !== "string") continue;
    const symbol = row.instId.replace(/-SWAP$/, "").replace(/-/g, "");
    if (!allowed.has(symbol)) continue;
    const last = Number(row.last), bid = Number(row.bidPx), ask = Number(row.askPx);
    const volumeCcy24h = Number(row.volCcy24h), snapshotAt = Number(row.ts);
    const snapshotAgeMs = Date.now() - snapshotAt;
    if (![last,bid,ask,volumeCcy24h,snapshotAt].every(Number.isFinite) ||
        last <= 0 || bid <= 0 || ask < bid || volumeCcy24h <= 0 ||
        snapshotAgeMs < 0 || snapshotAgeMs > 90000) continue;
    // OKX volCcy24h is quote-currency volume for SPOT, but base-currency volume for SWAP.
    // USDT spot pairs already report USDT turnover; SWAP base volume must be marked by last price.
    const turnover24h = kind === "spot" ? volumeCcy24h : volumeCcy24h * last;
    const spreadPct = (ask - bid) / ((ask + bid) / 2);
    if (!Number.isFinite(turnover24h) || !Number.isFinite(spreadPct) ||
        turnover24h < MIN_24H_TURNOVER_USD || spreadPct > MAX_SPREAD_PCT) continue;
    const liquidityScore = turnover24h / (1 + spreadPct * 10000);
    ranked.push({symbol,turnover24h,spreadPct,liquidityScore,snapshotAt,eligible:true});
  }
  return ranked.sort((a,b)=>b.liquidityScore-a.liquidityScore).slice(0,MAX_SCAN_SYMBOLS);
}
async function fetchReferencePrices(kind, symbols = SYMBOLS, fetchImpl = fetch) {
  if (kind !== "spot" && kind !== "futures") {
    throw new TypeError("Reference market kind must be spot or futures");
  }

  const targets = [...new Set(Array.isArray(symbols) ? symbols : [])]
    .filter(symbol => SYMBOLS.includes(symbol));
  const prices = new Map();
  if (!targets.length) return prices;

  const requestedAt = Date.now();
  let binanceError;

  try {
    const baseUrl = kind === "spot"
      ? "https://api.binance.com/api/v3/ticker/bookTicker"
      : "https://fapi.binance.com/fapi/v1/ticker/bookTicker";
    const url = kind === "spot"
      ? baseUrl + "?symbols=" + encodeURIComponent(JSON.stringify(targets))
      : baseUrl;

    const payload = await getJson(url, { fetchImpl });
    const receivedAt = Date.now();

    if (!Array.isArray(payload)) {
      throw new Error("Binance book ticker payload must be an array");
    }

    const allowed = new Set(targets);

    for (const row of payload) {
      if (!row || !allowed.has(row.symbol)) continue;

      const bid = Number(row.bidPrice);
      const ask = Number(row.askPrice);
      const price = (bid + ask) / 2;
      const exchangeTime = Number(row.time);
      const timestamp = Number.isFinite(exchangeTime) && exchangeTime > 0
        ? exchangeTime : receivedAt;
      const ageMs = receivedAt - timestamp;

      if (!Number.isFinite(bid) || bid <= 0 ||
          !Number.isFinite(ask) || ask < bid ||
          !Number.isFinite(price) || price <= 0 ||
          !Number.isFinite(ageMs) || ageMs < 0 || ageMs > 90000) {
        continue;
      }

      prices.set(row.symbol, {
        price, bid, ask, timestamp, ageMs,
        source: "Binance best bid/ask midpoint",
        observedAt: receivedAt,
        requestLatencyMs: receivedAt - requestedAt
      });
    }

    if (prices.size === targets.length) return prices;

    binanceError = new Error(
      "Binance returned " + prices.size + "/" + targets.length +
      " valid reference prices"
    );
  } catch (error) {
    binanceError = error;
  }

  const category = kind === "spot" ? "spot" : "linear";
  const bybitUrl =
    "https://api.bybit.com/v5/market/tickers?category=" + category;

  try {
    const payload = await getJson(bybitUrl, { fetchImpl });
    const receivedAt = Date.now();

    if (!payload || payload.retCode !== 0 ||
        !payload.result || !Array.isArray(payload.result.list)) {
      throw new Error("Bybit ticker payload invalid: " +
        String(payload && payload.retMsg || "invalid response"));
    }

    const timestamp = Number(payload.time);
    const ageMs = receivedAt - timestamp;

    if (!Number.isFinite(timestamp) || timestamp <= 0 ||
        !Number.isFinite(ageMs) || ageMs < 0 || ageMs > 90000) {
      throw new Error("Bybit ticker timestamp invalid or stale");
    }

    const allowed = new Set(targets);

    for (const row of payload.result.list) {
      if (!row || !allowed.has(row.symbol) || prices.has(row.symbol)) {
        continue;
      }

      const bid = Number(row.bid1Price);
      const ask = Number(row.ask1Price);
      const price = (bid + ask) / 2;

      if (!Number.isFinite(bid) || bid <= 0 ||
          !Number.isFinite(ask) || ask < bid ||
          !Number.isFinite(price) || price <= 0) {
        continue;
      }

      prices.set(row.symbol, {
        price, bid, ask, timestamp, ageMs,
        source: "Bybit V5 " + category + " best bid/ask midpoint",
        observedAt: receivedAt,
        requestLatencyMs: receivedAt - requestedAt
      });
    }

    const missing = targets.filter(symbol => !prices.has(symbol));

    if (missing.length) {
      throw new Error(
        "Missing valid reference prices for: " + missing.join(", ")
      );
    }

    return prices;
  } catch (bybitError) {
    const diagnostic =
      "Reference price fallback incomplete: Binance: " +
      binanceError.message + "; Bybit: " + bybitError.message;

    if (prices.size > 0) {
      prices.fallbackError = diagnostic;
      return prices;
    }

    throw new Error(
      "Reference price providers failed: Binance: " +
      binanceError.message + "; Bybit: " + bybitError.message
    );
  }
}
async function fetchCandles(kind, symbol) {
  const pair = symbol.replace(/USDT$/, "-USDT") + (kind === "futures" ? "-SWAP" : "");
  const payload = await getJson("https://www.okx.com/api/v5/market/candles?instId=" + pair + "&bar=5m&limit=300");
  return parseCandleRows(payload, symbol);
}
async function fetchOlderCandles(kind, symbol, beforeTime) {
  if (!Number.isFinite(beforeTime) || beforeTime <= 0) return [];
  const pair = symbol.replace(/USDT$/, "-USDT") + (kind === "futures" ? "-SWAP" : "");
  const payload = await getJson("https://www.okx.com/api/v5/market/candles?instId=" + pair +
    "&bar=5m&after=" + encodeURIComponent(String(beforeTime)) + "&limit=300");
  return parseCandleRows(payload, symbol).filter(c => c.time < beforeTime);
}

async function fetchOrderBook(kind, symbol) {
  const requestStartedAt=Date.now();
  const instId=symbol.replace(/USDT$/,"-USDT")+(kind==="futures"?"-SWAP":"");
  let contractValue=1,contractValueCurrency=symbol.replace(/USDT$/,"");
  if(kind==="futures"){
    const instrumentPayload=await getJson("https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId="+instId);
    const instrument=instrumentPayload.data&&instrumentPayload.data[0];
    if(instrumentPayload.code!=="0"||!instrument) throw new Error("Futures contract metadata unavailable for "+instId);
    contractValue=Number(instrument.ctVal);
    contractValueCurrency=String(instrument.ctValCcy||"");
    if(!Number.isFinite(contractValue)||contractValue<=0||
       ![symbol.replace(/USDT$/,""),"USDT"].includes(contractValueCurrency))
      throw new Error("Unsupported or invalid Futures contract value currency for "+instId);
  }
  const payload=await getJson("https://www.okx.com/api/v5/market/books?instId="+instId+"&sz=20");
  const data=payload.data&&payload.data[0];
  if(payload.code!=="0"||!data||!Array.isArray(data.bids)||!Array.isArray(data.asks))
    throw new Error("Order book unavailable for "+instId);
  const timestamp=Number(data.ts),ageMs=Date.now()-timestamp;
  if(!Number.isFinite(timestamp)||ageMs<0||ageMs>15000)
    throw new Error("Order book snapshot is stale or has an invalid timestamp for "+instId);
  const convert=(rows)=>{
    const levels=[];
    for(const row of rows){
      if(!Array.isArray(row))continue;
      const price=Number(row[0]),size=Number(row[1]);
      if(!Number.isFinite(price)||price<=0||!Number.isFinite(size)||size<=0)continue;
      const quoteNotional=kind==="spot"?size*price:
        contractValueCurrency==="USDT"?size*contractValue:size*contractValue*price;
      if(Number.isFinite(quoteNotional)&&quoteNotional>0)levels.push({price,quoteNotional});
    }
    return levels;
  };
  const bids=convert(data.bids),asks=convert(data.asks);
  if(!bids.length||!asks.length)throw new Error("Order book has no convertible quote depth for "+instId);
  bids.sort((a,b)=>b.price-a.price);asks.sort((a,b)=>a.price-b.price);
  if(bids[0].price>=asks[0].price)throw new Error("Order book is crossed or locked for "+instId);
  const midPrice=(bids[0].price+asks[0].price)/2;
  const spreadPct=(asks[0].price-bids[0].price)/midPrice;
  const bidDepthQuote=bids.slice(0,10).reduce((sum,x)=>sum+x.quoteNotional,0);
  const askDepthQuote=asks.slice(0,10).reduce((sum,x)=>sum+x.quoteNotional,0);
  return {valid:true,instId,timestamp,bids,asks,midPrice,spreadPct,bidDepthQuote,askDepthQuote,
    depthQuote:Math.min(bidDepthQuote,askDepthQuote),contractValue,contractValueCurrency,
    requestLatencyMs:Date.now()-requestStartedAt};
}

function correlation(a,b){
  if(!Array.isArray(a)||!Array.isArray(b))return null;
  const valid=bars=>new Map(bars.filter(x=>x&&Number.isFinite(x.time)&&Number.isFinite(x.close)&&x.close>0)
    .map(x=>[x.time,x]));
  // Count each candle timestamp once so duplicate bars cannot inflate the sample size.
  const am=valid(a),bm=valid(b);
  const common=[...am.values()].filter(x=>bm.has(x.time)).sort((x,y)=>x.time-y.time);
  if(common.length<32)return null;
  let count=0,meanX=0,meanY=0,cov=0,vx=0,vy=0;
  for(let i=1;i<common.length;i++){
    const p0=common[i-1],p1=common[i],q0=bm.get(p0.time),q1=bm.get(p1.time);
    const r1=Math.log(p1.close/p0.close),r2=Math.log(q1.close/q0.close);
    if(!Number.isFinite(r1)||!Number.isFinite(r2))continue;
    count++;
    const dx=r1-meanX,dy=r2-meanY;
    meanX+=dx/count;
    meanY+=dy/count;
    cov+=dx*(r2-meanY);
    vx+=dx*(r1-meanX);
    vy+=dy*(r2-meanY);
  }
  return count>=30&&vx>0&&vy>0?cov/Math.sqrt(vx*vy):null;
}
function legacyPositionRiskCash(p){
  if(!p||!Number.isFinite(p.qty)||p.qty<=0||!Number.isFinite(p.entry)||p.entry<=0||
     !Number.isFinite(p.stop)||p.stop<=0)return NaN;
  // Older persisted positions lack a stored budget; include a two-sided fee/slippage reserve.
  return p.qty*(Math.abs(p.entry-p.stop)+p.entry*2*(FEE+SLIP));
}
function aggregateOpenRiskCash(s){
  if(!s||!Array.isArray(s.positions))return Infinity;
  return s.positions.reduce((sum,p)=>{
    if(!p||typeof p!=="object")return Infinity;
    const risk=Object.prototype.hasOwnProperty.call(p,"riskBudgetCash")
      ? p.riskBudgetCash : legacyPositionRiskCash(p);
    if(!Number.isFinite(risk)||risk<0)return Infinity;
    const total=sum+risk;
    return Number.isFinite(total)?total:Infinity;
  },0);
}
function openRiskCashPercent(s){
  // Infinity is intentional: the agent risk gate must reject unmeasurable exposure.
  const totalRisk=aggregateOpenRiskCash(s);
  const totalEquity=equity(s);
  return Number.isFinite(totalRisk)&&Number.isFinite(totalEquity)&&totalEquity>0
    ? totalRisk/totalEquity : Infinity;
}
function correlatedRisk(s,kind,symbol,bars,side){
  if(!s||!Array.isArray(s.positions)||!Array.isArray(bars)||
     !["LONG","SHORT"].includes(side))return Infinity;
  return s.positions.reduce((sum,p)=>{
    if(!p||p.kind!==kind||p.symbol===symbol)return sum;
    // An unknown direction cannot be safely excluded from same-side correlation exposure.
    if(!["LONG","SHORT"].includes(p.side))return Infinity;
    if(p.side!==side)return sum;
    const other=s.ohlc&&s.ohlc[p.kind+":"+p.symbol];
    if(!Array.isArray(other))return Infinity;
    const corr=correlation(bars.slice(-80),other.slice(-80));
    if(!Number.isFinite(corr))return Infinity;
    if(corr<0.85)return sum;
    const risk=Object.prototype.hasOwnProperty.call(p,"riskBudgetCash")
      ? p.riskBudgetCash : legacyPositionRiskCash(p);
    if(!Number.isFinite(risk)||risk<0)return Infinity;
    const total=sum+risk;
    return Number.isFinite(total)?total:Infinity;
  },0);
}
function estimateUnrealizedPosition(p, markPrice = p && p.markPrice) {
  if (!p || !Number.isFinite(p.entry) || p.entry <= 0 ||
      !Number.isFinite(p.qty) || p.qty <= 0 ||
      !Number.isFinite(markPrice) || markPrice <= 0 ||
      !["LONG","SHORT"].includes(p.side)) return {valid:false};
  const direction = p.side === "LONG" ? 1 : -1;
  const storedRates = p.estimatedExitCostRates;
  const fallbackRate = Number.isFinite(p.estimatedExitCostRate) && p.estimatedExitCostRate >= 0
    ? p.estimatedExitCostRate : SLIP + MAX_SPREAD_PCT / 2;
  const rates = storedRates && [storedRates.slippage,storedRates.spread,storedRates.impact]
    .every(value => Number.isFinite(value) && value >= 0)
    ? storedRates : {slippage:SLIP,spread:Math.max(0,fallbackRate-SLIP),impact:0};
  const totalExitCostRate = rates.slippage + rates.spread + rates.impact;
  if (!Number.isFinite(totalExitCostRate) || totalExitCostRate >= 1) return {valid:false};
  const executableExitPrice = markPrice * (1 - direction * totalExitCostRate);
  const gross = (markPrice - p.entry) * p.qty * direction;
  const executionCostBreakdown = {
    slippage:markPrice*p.qty*rates.slippage,
    spread:markPrice*p.qty*rates.spread,
    impact:markPrice*p.qty*rates.impact
  };
  const executionCosts = executionCostBreakdown.slippage + executionCostBreakdown.spread + executionCostBreakdown.impact;
  const executableGross = (executableExitPrice - p.entry) * p.qty * direction;
  const estimatedExitFee = executableExitPrice * p.qty * FEE;
  const accruedFunding = Number.isFinite(p.fundingPaid) ? p.fundingPaid : 0;
  const net = executableGross - estimatedExitFee - accruedFunding;
  if (![gross,executionCosts,executableGross,estimatedExitFee,accruedFunding,net].every(Number.isFinite))
    return {valid:false};
  return {valid:true,markPrice,executableExitPrice,gross,executionCosts,executionCostBreakdown,
    executableGross,estimatedExitFee,accruedFunding,net};
}
function equity(s) {
  // Wallets already include entry fees; open-position equity reserves exit costs,
  // the estimated exit fee and signed Futures funding exactly once.
  return s.spot + s.futures + s.positions.reduce((sum,p) => {
    const mark = Number.isFinite(p.markPrice) && p.markPrice > 0 ? p.markPrice : p.entry;
    const estimate = estimateUnrealizedPosition(p,mark);
    return sum + p.margin + (estimate.valid ? estimate.net : 0);
  },0);
}
function reconcileAccounting(s) {
  const issues=[], finite=Number.isFinite;
  const near=(a,b)=>finite(a)&&finite(b)&&Math.abs(a-b)<=1e-8*Math.max(1,Math.abs(a),Math.abs(b));
  if(!s||typeof s!=="object") return {valid:false,issues:["State missing"]};
  for(const key of ["spot","futures","initial"]) if(!finite(s[key])) issues.push("Invalid "+key+" balance");
  const positions=Array.isArray(s.positions)?s.positions:[];
  const history=Array.isArray(s.history)?s.history:[];
  const trail=Array.isArray(s.auditTrail)?s.auditTrail:[];
  if(!Array.isArray(s.positions)||!Array.isArray(s.history)||!Array.isArray(s.auditTrail)) issues.push("Invalid accounting collections");
  const ids=new Set();
  for(const p of positions){
    if(!p||typeof p!=="object"){issues.push("Malformed open position");continue;}
    if(typeof p.id!=="string"||!p.id||ids.has(p.id)) issues.push("Missing or duplicate open position id"); else ids.add(p.id);
    if(!["spot","futures"].includes(p.kind)||!["LONG","SHORT"].includes(p.side)) issues.push("Invalid kind/side "+(p.id||"unknown"));
    for(const k of ["qty","notional","margin","entry","fee"])
      if(!finite(p[k])||p[k]<0||(["qty","notional","entry"].includes(k)&&p[k]<=0)) issues.push("Invalid "+k+" for "+(p.id||"unknown"));
    if(p.fundingPaid!==undefined&&!finite(p.fundingPaid)) issues.push("Invalid funding "+p.id);
    if(p.realizedTotals&&["notional","qty","gross","realizedGross","fees","executionCosts","fundingPaid","net"].some(k=>!finite(p.realizedTotals[k]))) issues.push("Invalid partial totals "+p.id);
  }
  const audit=verifyAuditTrail(trail);
  if(!audit.valid) issues.push("Audit chain invalid: "+audit.reason);
  // Closed history is intentionally bounded. Once full, compare it with the
  // matching newest terminal audit records while retaining the complete hash chain.
  const terminalRecords=audit.valid
    ? trail.filter(r=>r.trade&&r.trade.positionId&&r.trade.positionClosed===true)
    : [];
  const retainedTerminalRecords=history.length>=MAX_CLOSED_HISTORY
    ? terminalRecords.slice(-MAX_CLOSED_HISTORY)
    : terminalRecords;
  const terminal=new Map(retainedTerminalRecords.map(r=>[r.trade.positionId,r.trade]));
  let net=0,fees=0,funding=0,legacyUnverifiedRecords=0;
  const byMarket={spot:{closed:0,net:0,fees:0,executionCosts:0,fundingPaid:0},futures:{closed:0,net:0,fees:0,executionCosts:0,fundingPaid:0}};
  const matchedAuditPositions=new Set();
  for(const t of history){
    if(!t||typeof t!=="object"){issues.push("Malformed closed trade");continue;}
    const legacy=!t.positionId&&t.positionClosed===undefined&&t.executionCosts===undefined;
    if(!legacy){
      if(typeof t.positionId!=="string"||!t.positionId) issues.push("Invalid history positionId");
      if(!["spot","futures"].includes(t.kind)||!["LONG","SHORT"].includes(t.side)) issues.push("Invalid history kind/side "+(t.positionId||"unknown"));
      if(typeof t.symbol!=="string"||!/^[A-Z0-9]{3,15}$/.test(t.symbol)) issues.push("Invalid history symbol "+(t.positionId||"unknown"));
      if(typeof t.opened!=="string"||!finite(Date.parse(t.opened))||typeof t.closed!=="string"||!finite(Date.parse(t.closed))||Date.parse(t.closed)<Date.parse(t.opened))
        issues.push("Invalid history timestamps "+(t.positionId||"unknown"));
      if(!finite(t.qty)||t.qty<=0||!finite(t.notional)||t.notional<=0) issues.push("Invalid history quantity/notional "+(t.positionId||"unknown"));
      if(!finite(t.returnPct)||!near(t.returnPct,t.net/t.notional)) issues.push("Invalid history returnPct "+(t.positionId||"unknown"));
      if(t.executionCostBreakdown!==undefined&&(!t.executionCostBreakdown||typeof t.executionCostBreakdown!=="object"||
        Object.values(t.executionCostBreakdown).some(value=>!finite(value)||value<0)||
        !near(Object.values(t.executionCostBreakdown).reduce((sum,value)=>sum+value,0),t.executionCosts)))
        issues.push("Invalid history execution cost breakdown "+(t.positionId||"unknown"));
    }
    const required=["net","gross","fees","fundingPaid"];
    for(const k of required) if(!finite(t[k])) issues.push("Invalid "+k+" in history");
    let executionCosts=t.executionCosts;
    if(legacy&&required.every(k=>finite(t[k]))){
      // Legacy history predates execution-cost and per-position audit fields.
      // Infer only the arithmetic residual; never manufacture an audit record.
      executionCosts=t.gross-t.fees-t.fundingPaid-t.net;
      if(executionCosts < -1e-8) issues.push("Legacy net P&L residual is negative "+(t.symbol||"unknown"));
      else legacyUnverifiedRecords++;
    } else if(!finite(executionCosts)) issues.push("Invalid executionCosts in history");
    if(required.every(k=>finite(t[k]))&&finite(executionCosts)){
      if(!near(t.net,t.gross-t.fees-executionCosts-t.fundingPaid)) issues.push("Net P&L formula mismatch "+(t.positionId||t.symbol||"unknown"));
      net+=t.net;fees+=t.fees;funding+=t.fundingPaid;
      if(["spot","futures"].includes(t.kind)){
        const market=byMarket[t.kind];market.closed++;market.net+=t.net;market.fees+=t.fees;
        market.executionCosts+=executionCosts;market.fundingPaid+=t.fundingPaid;
      }
    }
    if(t.positionClosed===false||(!legacy&&t.positionClosed!==true)) issues.push("Non-final record in closed history");
    if(t.positionId){
      if(matchedAuditPositions.has(t.positionId)) issues.push("Duplicate closed history position "+t.positionId);
      matchedAuditPositions.add(t.positionId);
      const a=terminal.get(t.positionId);
      if(!a) issues.push("Missing terminal audit "+t.positionId);
      else {
        for(const k of ["kind","symbol","side","opened","closed"])
          if(t[k]!==a[k]) issues.push("History/audit identity mismatch "+t.positionId+" "+k);
        for(const k of ["net","gross","fees","executionCosts","fundingPaid","qty","notional"])
          if(!near(t[k],a[k])) issues.push("History/audit mismatch "+t.positionId+" "+k);
      }
    }
  }
  for(const positionId of terminal.keys()) if(!matchedAuditPositions.has(positionId))
    issues.push("Terminal audit missing closed history "+positionId);
  const currentEquity=equity(s);
  if(!finite(currentEquity)) issues.push("Equity is not finite");
  return {valid:issues.length===0,issues,wallets:{spot:s.spot,futures:s.futures},
    positions:{open:positions.length,spot:positions.filter(p=>p&&p.kind==="spot").length,futures:positions.filter(p=>p&&p.kind==="futures").length},
    history:{closed:history.length,net,fees,fundingPaid:funding,legacyUnverifiedRecords},equity:currentEquity,
    history:{closed:history.length,net,fees,fundingPaid:funding,legacyUnverifiedRecords,byMarket},
    summary:{valid:issues.length===0,issueCount:issues.length},
    audit:{valid:audit.valid,records:audit.records,terminalRecords:terminalRecords.length,
      partialRecords:audit.valid?trail.filter(r=>r.trade&&r.trade.positionClosed===false).length:0,head:audit.head||null}};
}
function tradeCount(s) {
  const dayTimestamp = s && typeof s.day === "string" ? Date.parse(s.day + "T00:00:00Z") : NaN;
  if (!s || typeof s.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s.day) ||
      !Number.isFinite(dayTimestamp) || new Date(dayTimestamp).toISOString().slice(0,10) !== s.day ||
      !Array.isArray(s.history) || !Array.isArray(s.positions)) return Infinity;
  const countForDay = (records, timestampKey) => {
    let count = 0;
    for (const record of records) {
      if (!record || typeof record !== "object" ||
          typeof record[timestampKey] !== "string" ||
          !Number.isFinite(Date.parse(record[timestampKey]))) return Infinity;
      if (dayKey(Date.parse(record[timestampKey])) === s.day) count++;
    }
    return count;
  };
  const closed = countForDay(s.history, "closed");
  const opened = countForDay(s.positions, "opened");
  const total = closed + opened;
  return Number.isSafeInteger(total) ? total : Infinity;
}
function lossStreak(s) {
  if (!s || !Array.isArray(s.history)) return Infinity;
  let n = 0, previousClosed = Infinity;
  for (const t of s.history) {
    if (!t || typeof t !== "object" || typeof t.closed !== "string") return Infinity;
    const closedAt = Date.parse(t.closed);
    if (!Number.isFinite(closedAt) || closedAt > previousClosed) return Infinity;
    previousClosed = closedAt;
    if (dayKey(closedAt) !== s.day) break;
    if (!Number.isFinite(t.net)) return Infinity;
    if (t.net < 0) n++; else break;
  }
  return n;
}
function rollDay(s) {
  const today = dayKey();
  if (s.day !== today) {
    s.day = today;
    s.dailyStart = equity(s);
  }
}
function dailyLossFraction(s) {
  if (!s || !Number.isFinite(s.dailyStart) || s.dailyStart <= 0) return Infinity;
  const currentEquity = equity(s);
  if (!Number.isFinite(currentEquity) || currentEquity < 0) return Infinity;
  const loss = (s.dailyStart - currentEquity) / s.dailyStart;
  return Number.isFinite(loss) ? loss : Infinity;
}
function riskReason(s) {
  rollDay(s);
  if (s.accountingReconciliation && s.accountingReconciliation.valid === false) return "Muhasebe uzlaştırma hatası; yeni girişler durduruldu";
  const dailyTrades = tradeCount(s);
  if (!Number.isSafeInteger(dailyTrades)) return "Günlük işlem sayacı geçersiz; yeni girişler durduruldu";
  const loss = dailyLossFraction(s);
  if (!Number.isFinite(loss)) return "Günlük risk referansı geçersiz; yeni girişler durduruldu";
  if (loss >= DAILY_STOP) return "Günlük %1,5 sanal zarar sınırı";
  if (dailyTrades >= MAX_DAILY_TRADES) return "Günlük 10 sanal işlem sınırı";
  if (lossStreak(s) >= 2) return "Günlük 2 ardışık zarar sonrası yeni girişler durduruldu";
  return null;
}
function auditTradeSignature(trade) {
  if(!trade||typeof trade!=="object") return "";
  const {closed,...stable}=trade;
  return JSON.stringify(stable);
}
function isCanonicalAuditTimestamp(value) {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}
function appendAuditRecord(s, trade) {
  s.auditTrail = Array.isArray(s.auditTrail) ? s.auditTrail : [];
  if (s.auditTrail.some(record => record && record.trade &&
      (record.trade.positionId === trade.positionId && record.trade.positionClosed === true ||
       auditTradeSignature(record.trade) === auditTradeSignature(trade)))) return false;
  const previousHash = s.auditTrail.length ? s.auditTrail[s.auditTrail.length-1].hash : "GENESIS";
  const payload = {sequence:s.auditTrail.length+1,previousHash,trade:{
    positionId:trade.positionId||null,positionClosed:trade.positionClosed!==false,
    strategyId:trade.strategyId,kind:trade.kind,symbol:trade.symbol,side:trade.side,
    notional:trade.notional,qty:trade.qty,opened:trade.opened,closed:trade.closed,
    entry:trade.entry,entryFill:trade.entryFill,exitReference:trade.exitReference,exit:trade.exit,
    realizedGross:trade.realizedGross,
    net:trade.net,gross:trade.gross,fees:trade.fees,executionCosts:trade.executionCosts,
    fundingPaid:trade.fundingPaid,returnPct:trade.returnPct,regime:trade.regime,reason:trade.reason
  }};
  const hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  s.auditTrail.push({...payload,hash});
  return true;
}
function verifyAuditTrail(records) {
  if (!Array.isArray(records)) return {valid:false,records:0,reason:"Audit trail must be an array"};
  let previousHash="GENESIS";
  const positions=new Map(), closedPositions=new Set(), tradeSignatures=new Set();
  for(let i=0;i<records.length;i++){
    const record=records[i];
    if(!record||record.sequence!==i+1||record.previousHash!==previousHash||!record.trade)return {valid:false,records:i,reason:"Sıra veya önceki hash uyuşmuyor"};
    const trade=record.trade;
    const closeFields=["entry","entryFill","exitReference","exit","realizedGross"];
    const hasCloseFields=closeFields.some(key=>Object.prototype.hasOwnProperty.call(trade,key));
    const closeFieldsValid=!hasCloseFields||(closeFields.every(key=>Number.isFinite(trade[key]))&&
      ["entry","entryFill","exitReference","exit"].every(key=>trade[key]>0)&&
      Math.abs(trade.realizedGross-(trade.exit-trade.entryFill)*trade.qty*(trade.side==="LONG"?1:-1))<=
        1e-8*Math.max(1,Math.abs(trade.realizedGross))&&
      Math.abs(trade.gross-(trade.exitReference-trade.entry)*trade.qty*(trade.side==="LONG"?1:-1))<=
        1e-8*Math.max(1,Math.abs(trade.gross)));
    const validTrade=trade&&typeof trade==="object"&&
      typeof trade.positionId==="string"&&trade.positionId.length>0&&
      typeof trade.positionClosed==="boolean"&&
      ["spot","futures"].includes(trade.kind)&&
      ["LONG","SHORT"].includes(trade.side)&&
      typeof trade.symbol==="string"&&/^[A-Z0-9]{3,15}$/.test(trade.symbol)&&
      typeof trade.reason==="string"&&trade.reason.trim().length>0&&
      ["notional","qty","net","gross","fees","executionCosts","fundingPaid","returnPct"].every(key=>Number.isFinite(trade[key]))&&
      trade.notional>0&&trade.qty>0&&trade.fees>=0&&trade.executionCosts>=0&&
      trade.fundingPaid!==undefined&&closeFieldsValid&&
      (!trade.executionCostBreakdown||(typeof trade.executionCostBreakdown==="object"&&
        Object.values(trade.executionCostBreakdown).every(value=>Number.isFinite(value)&&value>=0)&&
        Math.abs(Object.values(trade.executionCostBreakdown).reduce((sum,value)=>sum+value,0)-trade.executionCosts)<=1e-8*Math.max(1,Math.abs(trade.executionCosts))))&&
      isCanonicalAuditTimestamp(trade.opened)&&isCanonicalAuditTimestamp(trade.closed);
    if(!validTrade)return {valid:false,records:i,reason:"Audit trade schema validation failed"};
    if(typeof record.hash!=="string"||!/^[a-f0-9]{64}$/.test(record.hash))
      return {valid:false,records:i,reason:"Audit hash format is invalid"};
    const openedAt=Date.parse(trade.opened), closedAt=Date.parse(trade.closed);
    if(closedAt<openedAt)return {valid:false,records:i,reason:"Audit close precedes position open"};
    if(closedPositions.has(trade.positionId))return {valid:false,records:i,reason:"Audit position already has a terminal close"};
    const signature=auditTradeSignature(trade);
    if(tradeSignatures.has(signature))return {valid:false,records:i,reason:"Duplicate audit trade record"};
    tradeSignatures.add(signature);
    const identity=positions.get(trade.positionId);
    if(identity&&(identity.kind!==trade.kind||identity.symbol!==trade.symbol||identity.side!==trade.side||identity.opened!==trade.opened))
      return {valid:false,records:i,reason:"Audit position identity changed"};
    if(!identity)positions.set(trade.positionId,{kind:trade.kind,symbol:trade.symbol,side:trade.side,opened:trade.opened});
    if(trade.positionClosed===true)closedPositions.add(trade.positionId);
    const payload={sequence:record.sequence,previousHash:record.previousHash,trade:record.trade};
    const expected=crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    if(expected!==record.hash)return {valid:false,records:i,reason:"Kayıt hash doğrulaması başarısız"};
    if(Math.abs(trade.net-(trade.gross-trade.fees-trade.executionCosts-trade.fundingPaid))>1e-8*Math.max(1,Math.abs(trade.net)))
      return {valid:false,records:i,reason:"Audit net P&L accounting invariant failed"};
    previousHash=record.hash;
  }
  return {valid:true,records:records.length,head:previousHash};
}
function recordClose(s, p, price, reason, forcedFee = 0, exitCandleTime = null, exitCostRates = {}, closeQty = p.qty) {
  // Reject malformed accounting inputs before changing cooldowns, balances, positions or audit history.
  if (!s || !p || !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(p.qty) || p.qty <= 0 ||
      !Number.isFinite(p.notional) || p.notional <= 0 ||
      !Number.isFinite(p.margin) || p.margin < 0 ||
      !Number.isFinite(p.fee) || p.fee < 0 ||
      !Number.isFinite(forcedFee) || forcedFee < 0 ||
      !Number.isFinite(closeQty) || closeQty <= 0 || closeQty > p.qty + 1e-9 ||
      !exitCostRates || typeof exitCostRates !== "object" ||
      (exitCostRates.spreadRate !== undefined && (!Number.isFinite(exitCostRates.spreadRate) || exitCostRates.spreadRate < 0)) ||
      (exitCostRates.impactRate !== undefined && (!Number.isFinite(exitCostRates.impactRate) || exitCostRates.impactRate < 0)) ||
      (p.fundingPaid !== undefined && !Number.isFinite(p.fundingPaid))) return null;
  const existingTrail=Array.isArray(s.auditTrail)?s.auditTrail:[];
  if(!verifyAuditTrail(existingTrail).valid) return null;
  if(existingTrail.some(record=>record&&record.trade&&record.trade.positionId===p.id&&record.trade.positionClosed===true)) return null;
  const originalQty=p.qty;
  const quantity=Number.isFinite(closeQty)?Math.min(originalQty,Math.max(0,closeQty)):originalQty;
  const fraction=originalQty>0?quantity/originalQty:0;
  if(!(fraction>0))return null;
  const isFinal=fraction>=1-1e-9;
  const closedNotional=p.notional*fraction;
  const releasedMargin=p.margin*fraction;
  const originalInitialMargin=p.initialMargin??p.margin;
  const allocatedInitialMargin=originalInitialMargin*fraction;
  const allocatedEntryFee=p.fee*fraction;
  const direction = p.side === "LONG" ? 1 : -1;
  const exitSlipRate = SLIP;
  const exitSpreadRate = Number.isFinite(exitCostRates.spreadRate) && exitCostRates.spreadRate >= 0 ? exitCostRates.spreadRate : 0;
  const exitImpactRate = Number.isFinite(exitCostRates.impactRate) && exitCostRates.impactRate >= 0 ? exitCostRates.impactRate : 0;
  const totalExitCost = exitSlipRate + exitSpreadRate + exitImpactRate;
  const exit = price * (p.side === "LONG" ? 1 - totalExitCost : 1 + totalExitCost);
  const realizedGross = (exit - p.entry) * quantity * direction;
  const benchmarkEntry = Number.isFinite(p.referenceEntryPrice) ? p.referenceEntryPrice : p.entry;
  const gross = (price - benchmarkEntry) * quantity * direction;
  const originalBreakdown = p.entryCostBreakdown || {};
  const entryBreakdown = Object.fromEntries(Object.entries(originalBreakdown).map(([key,value])=>[key,(Number(value)||0)*fraction]));
  const entryRateTotal = (Number(entryBreakdown.slippage)||0)+(Number(entryBreakdown.spread)||0)+(Number(entryBreakdown.impact)||0);
  const entryCostTotal = Math.max(0,(p.entry-benchmarkEntry)*quantity*direction);
  const exitCostTotal = Math.max(0,(price-exit)*quantity*direction);
  const entryScale = entryRateTotal>0 ? entryCostTotal/entryRateTotal : 0;
  const exitRateTotal = exitSlipRate+exitSpreadRate+exitImpactRate;
  const exitScale = exitRateTotal>0 ? exitCostTotal/exitRateTotal : 0;
  const executionCostBreakdown = {
    entrySlippage:(Number(entryBreakdown.slippage)||0)*entryScale,
    entrySpread:(Number(entryBreakdown.spread)||0)*entryScale,
    entryImpact:(Number(entryBreakdown.impact)||0)*entryScale,
    exitSlippage:exitSlipRate*exitScale,
    exitSpread:exitSpreadRate*exitScale,
    exitImpact:exitImpactRate*exitScale
  };
  const executionCosts = Object.values(executionCostBreakdown).reduce((sum,value)=>sum+value,0);
  const exitFee = forcedFee || quantity * exit * FEE;
  const fees = allocatedEntryFee + exitFee;
  const fundingPaid = (p.fundingPaid || 0)*fraction;
  const net = gross - fees - executionCosts - fundingPaid;
  const wallet = p.kind === "spot" ? "spot" : "futures";
  const sliceTrade = {positionId:p.id,positionClosed:isFinal,kind:p.kind,symbol:p.symbol,side:p.side,strategyId:p.strategyId||null,
    notional:closedNotional,qty:quantity,margin:allocatedInitialMargin,leverage:p.leverage,
    returnPct:closedNotional>0?net/closedNotional:0,entry:benchmarkEntry,entryFill:p.entry,exit,exitReference:price,
    gross,realizedGross,fees,executionCosts,executionCostBreakdown,fundingPaid,net,reason,opened:p.opened,
    closed:new Date().toISOString(),entryContext:p.entryContext||null,regime:p.entryRegime||"unknown"};
  if(existingTrail.some(record=>record&&record.trade&&auditTradeSignature(record.trade)===auditTradeSignature(sliceTrade))) return null;
  const previous=p.realizedTotals||{notional:0,qty:0,margin:0,gross:0,realizedGross:0,fees:0,
    executionCosts:0,fundingPaid:0,net:0,exitQtyValue:0,exitReferenceQtyValue:0,executionCostBreakdown:{}};
  const previousQty=Number(previous.qty)||0;
  const previousExitQtyValue=Number.isFinite(previous.exitQtyValue)?previous.exitQtyValue:
    (previousQty>0?previousQty*(p.entry+previous.realizedGross/(previousQty*direction)):0);
  const previousExitReferenceQtyValue=Number.isFinite(previous.exitReferenceQtyValue)?previous.exitReferenceQtyValue:
    (previousQty>0?previousQty*(benchmarkEntry+previous.gross/(previousQty*direction)):0);
  const totals={
    notional:previous.notional+closedNotional,qty:previous.qty+quantity,margin:previous.margin+allocatedInitialMargin,
    gross:previous.gross+gross,realizedGross:previous.realizedGross+realizedGross,fees:previous.fees+fees,
    executionCosts:previous.executionCosts+executionCosts,fundingPaid:previous.fundingPaid+fundingPaid,
    net:previous.net+net,exitQtyValue:previousExitQtyValue+exit*quantity,
    exitReferenceQtyValue:previousExitReferenceQtyValue+price*quantity,
    executionCostBreakdown:Object.fromEntries([...new Set([
      ...Object.keys(previous.executionCostBreakdown||{}),...Object.keys(executionCostBreakdown)
    ])].map(key=>[key,(Number(previous.executionCostBreakdown&&previous.executionCostBreakdown[key])||0)+
      (Number(executionCostBreakdown[key])||0)]))
  };
  if(isFinal){
    const closedTrade={...sliceTrade,...totals,positionClosed:true,
      exit:totals.qty>0?totals.exitQtyValue/totals.qty:sliceTrade.exit,
      exitReference:totals.qty>0?totals.exitReferenceQtyValue/totals.qty:sliceTrade.exitReference,
      returnPct:totals.notional>0?totals.net/totals.notional:0};
    delete closedTrade.exitQtyValue;
    delete closedTrade.exitReferenceQtyValue;
    closedTrade.diagnosis=Agents.reviewOutcome(closedTrade);
    if(!appendAuditRecord(s,closedTrade)) return null;
    // Commit wallet/history/position changes only after the terminal audit is durable in state.
    s[wallet] += releasedMargin + realizedGross - exitFee - fundingPaid;
    s.history.unshift(closedTrade);
    s.history=s.history.slice(0,MAX_CLOSED_HISTORY);
    s.positions=s.positions.filter(x=>x.id!==p.id);
    if(Number.isFinite(exitCandleTime)){
      s.lastClosedCandle=s.lastClosedCandle||{};
      s.lastClosedCandle[p.kind+":"+p.symbol]=exitCandleTime;
    }
    return closedTrade;
  }
  if(!appendAuditRecord(s,sliceTrade)) return null;
  // Partial settlement also follows a successfully appended audit record.
  s[wallet] += releasedMargin + realizedGross - exitFee - fundingPaid;
  p.realizedTotals=totals;
  p.qty=originalQty-quantity;
  p.notional=Math.max(0,p.notional-closedNotional);
  p.margin=Math.max(0,p.margin-releasedMargin);
  p.initialMargin=Math.max(0,originalInitialMargin-allocatedInitialMargin);
  p.fee=Math.max(0,p.fee-allocatedEntryFee);
  p.fundingPaid=(p.fundingPaid||0)-fundingPaid;
  p.riskBudgetCash=Math.max(0,(Number(p.riskBudgetCash)||0)*(1-fraction));
  p.entryCostBreakdown=Object.fromEntries(Object.entries(originalBreakdown).map(([key,value])=>[key,(Number(value)||0)*(1-fraction)]));
  if(Number.isFinite(exitCandleTime)){
    s.lastClosedCandle=s.lastClosedCandle||{};
    s.lastClosedCandle[p.kind+":"+p.symbol]=exitCandleTime;
  }
  return sliceTrade;
}
function executePaperExit(s,p,referencePrice,reason,candle,marketQuality,exitCostRates,forcedFee=0){
  const book=marketQuality&&marketQuality.orderBook;
  if(!book||!candle||!Number.isFinite(candle.time))return null;
  const closeSide=p.side==="LONG"?"SHORT":"LONG";
  const requestedNotional=p.qty*book.midPrice;
  const fill=Strategy.simulateBookFill(book,closeSide,requestedNotional,Date.now(),0.000001,
    candle.time+CANDLE_MS,60000);
  if(!(fill.filledQty>0)||!(fill.fillRatio>0))return null;
  const closeQty=Math.min(p.qty,fill.filledQty);
  return recordClose(s,p,fill.midPrice,reason,forcedFee*(closeQty/p.qty),candle.time,
    {spreadRate:fill.spreadPct/2,impactRate:fill.impactRate},closeQty);
}
function executionImpactRate(candle, notional) {
  if (!candle || !Number.isFinite(candle.quoteVolume) || candle.quoteVolume <= 0 ||
      !Number.isFinite(notional) || notional <= 0) return 0;
  const participation = Math.min(1, notional / candle.quoteVolume);
  return Math.min(0.02, 0.0012 * Math.sqrt(participation));
}
function applyFundingSettlement(position, payment, fundingTime) {
  if (!position || !Number.isFinite(payment) || !Number.isFinite(fundingTime))
    throw new Error("Invalid funding settlement values");
  const current = position.fundingPaid === undefined ? 0 : position.fundingPaid;
  if (!Number.isFinite(current)) throw new Error("Invalid accumulated funding balance");
  const next = current + payment;
  if (!Number.isFinite(next)) throw new Error("Funding balance overflow");
  // Advance the cursor only after the new balance has been validated.
  position.fundingPaid = next;
  position.lastFundingTime = fundingTime;
  return next;
}
function forcedLiquidationFee(position, referencePrice, feeRate = 0.005) {
  if (!position || !Number.isFinite(position.qty) || position.qty <= 0 ||
      !Number.isFinite(position.margin) || position.margin < 0 ||
      !Number.isFinite(referencePrice) || referencePrice <= 0 ||
      !Number.isFinite(feeRate) || feeRate < 0) return NaN;
  return Math.min(position.qty * referencePrice * feeRate, position.margin);
}
function updatePosition(s, p, candle, marketQuality = null) {
  const direction = p.side === "LONG" ? 1 : -1;
  if(p.pendingExit){
    const pending=p.pendingExit;
    const remainingFee=Number.isFinite(pending.forcedFee)?pending.forcedFee:0;
    const remainingQty=p.qty;
    const trade=executePaperExit(s,p,pending.referencePrice,pending.reason,candle,marketQuality,
      {spreadRate:0,impactRate:executionImpactRate(candle,p.notional)},remainingFee);
    if(trade){
      if(s.positions.includes(p)&&p.qty<remainingQty&&remainingFee>0)
        p.pendingExit.forcedFee=remainingFee*(p.qty/remainingQty);
      if(!s.positions.includes(p))return;
    }
    const pendingRates={slippage:SLIP,spread:MAX_SPREAD_PCT/2,impact:executionImpactRate(candle,p.notional)};
    p.estimatedExitCostRates=pendingRates;
    p.estimatedExitCostRate=pendingRates.slippage+pendingRates.spread+pendingRates.impact;
    p.markPrice=candle.close;
    const estimate=estimateUnrealizedPosition(p,candle.close);
    if(estimate.valid){p.unrealized=estimate.executableGross;p.unrealizedNet=estimate.net;}
    return;
  }
  const spreadRate = marketQuality && Number.isFinite(marketQuality.spreadPct) && marketQuality.spreadPct >= 0
    ? marketQuality.spreadPct : MAX_SPREAD_PCT;
  const exitCostRates = {spreadRate:spreadRate/2,impactRate:executionImpactRate(candle,p.notional)};
  const extraExecutionCostRate = exitCostRates.spreadRate + exitCostRates.impactRate;
  p.estimatedExitCostRates={slippage:SLIP,spread:exitCostRates.spreadRate,impact:exitCostRates.impactRate};
  p.estimatedExitCostRate = SLIP + extraExecutionCostRate;
  p.markPrice = candle.close;
  const estimate=estimateUnrealizedPosition(p,candle.close);
  if(estimate.valid){p.unrealized=estimate.executableGross;p.unrealizedNet=estimate.net;}
  const adverse = p.side === "LONG" ? candle.low : candle.high;
  if (p.kind === "futures" && Strategy.liquidationTriggered(p, adverse, FEE, 0.005)) {
    const referencePrice = Number.isFinite(p.liquidationPrice) && p.liquidationPrice > 0 ? p.liquidationPrice : adverse;
    const fee = forcedLiquidationFee(p, referencePrice);
    p.pendingExit={reason:"Tahmini likidasyon",referencePrice,forcedFee:fee,triggeredAt:candle.time};
    const trade=executePaperExit(s,p,p.pendingExit.referencePrice,p.pendingExit.reason,candle,marketQuality,exitCostRates,fee);
    if(trade&&s.positions.includes(p)&&p.qty<p.qty+trade.qty)p.pendingExit.forcedFee=fee*(p.qty/(p.qty+trade.qty));
    if(trade&&!s.positions.includes(p))return;
    return;
  }
  // Conservative candle simulation: if both levels are touched, assume stop first.
  const stopHit = direction === 1 ? candle.low <= p.stop : candle.high >= p.stop;
  const takeHit = direction === 1 ? candle.high >= p.take : candle.low <= p.take;
  if (stopHit) {
    p.pendingExit={reason:"Stop-loss",referencePrice:p.stop,forcedFee:0,triggeredAt:candle.time};
    executePaperExit(s,p,p.stop,"Stop-loss",candle,marketQuality,exitCostRates);
    return;
  }
  if (takeHit) {
    p.pendingExit={reason:"Take-profit",referencePrice:p.take,forcedFee:0,triggeredAt:candle.time};
    executePaperExit(s,p,p.take,"Take-profit",candle,marketQuality,exitCostRates);
    return;
  }
  const openedAt = Number.isFinite(p.openedAt) ? p.openedAt : Date.parse(p.opened);
  const candleCloseTime = candle.time + CANDLE_MS;
  if (Number.isFinite(openedAt) && candleCloseTime - openedAt >= MAX_HOLD_MS) {
    const estimatedExit = candle.close * (p.side === "LONG" ? 1 - SLIP - extraExecutionCostRate : 1 + SLIP + extraExecutionCostRate);
    const estimatedNet = (estimatedExit - p.entry) * p.qty * direction -
      p.fee - p.qty * estimatedExit * FEE - (p.fundingPaid || 0);
    // The time limit never forces a loss: wait for estimated net breakeven or better.
    if (estimatedNet >= 0) executePaperExit(s,p,candle.close,"12 mum / 60 dakika süre sınırı",candle,marketQuality,exitCostRates);
  }
}
function openPosition(s, kind, symbol, side, price, profile, strategyId = null, openedAt = Date.now(), entryContext = null, marketQuality = null, candle = null, entryRegime = "unknown", executionFill = null) {
  if (s.paused || riskReason(s)) return;
  if (kind === "spot" && side !== "LONG") return;
  const wallet = kind === "spot" ? "spot" : "futures";
  const balance = s[wallet], currentEquity = equity(s);
  const stopPct = profile && profile.ready ? profile.stopPct : 0.01;
  const spreadRate = marketQuality && Number.isFinite(marketQuality.spreadPct) && marketQuality.spreadPct >= 0 ? marketQuality.spreadPct : MAX_SPREAD_PCT;
  const walletCapFraction = kind === "futures" ? 1 : 0.25;
  const openRiskCash = aggregateOpenRiskCash(s);
  // Reserve both-side fees, slippage, the observed spread and a conservative impact estimate before sizing.
  const impactReserveRate = executionImpactRate(candle,balance*walletCapFraction);
  const roundTripCostRate = 2*(FEE+SLIP) + spreadRate + 2*impactReserveRate;
  const sizing = Strategy.calculatePositionSize({equity:currentEquity,balance,price,stopPct,openRiskCash,
    riskFraction:RISK,maxOpenRiskFraction:MAX_OPEN_RISK,walletCapFraction,roundTripCostRate,minNotional:5});
  if (!sizing || (executionFill && executionFill.accepted !== true)) return;
  const notional = executionFill ? Math.min(sizing.notional,executionFill.filledNotional) : sizing.notional;
  const qty = executionFill ? notional/executionFill.averagePrice : sizing.qty;
  if (!(notional>0) || !(qty>0)) return;
  const leverage = kind === "futures" ? 1 : 1, margin = notional / leverage;
  if (balance < margin) return;
  const bookSpreadRate=executionFill?executionFill.spreadPct/2:spreadRate/2;
  const bookImpactRate=executionFill?executionFill.impactRate:executionImpactRate(candle,notional);
  const entryCostBreakdown = {slippage:notional*SLIP,spread:notional*bookSpreadRate,impact:notional*bookImpactRate};
  const entryExecutionCostRate = SLIP + bookSpreadRate + bookImpactRate;
  const entry = executionFill ? executionFill.averagePrice*(side==="LONG"?1+SLIP:1-SLIP) :
    price * (side === "LONG" ? 1 + entryExecutionCostRate : 1 - entryExecutionCostRate);
  const fee = notional * FEE;
  if (balance < margin + fee) return;
  s[wallet] -= margin + fee;
  s.positions.push({ id: kind + "-" + symbol + "-" + Date.now(), kind, symbol, side, strategyId, entry, qty,
    notional, margin, leverage, fee, initialMargin: margin, riskBudgetCash:sizing.riskBudgetCash*(notional/sizing.notional), entryExecutionCostRate, referenceEntryPrice:executionFill?executionFill.midPrice:price, entryCostBreakdown, fundingPaid: 0, unrealized: 0,
    markPrice: price, stopPct, takePct: stopPct * 1.8, entryContext, entryRegime,
    stop: entry * (side === "LONG" ? 1 - stopPct : 1 + stopPct),
    take: entry * (side === "LONG" ? 1 + stopPct * 1.8 : 1 - stopPct * 1.8),
    opened: new Date(openedAt).toISOString(), openedAt });
}
async function fetchFundingHistory(symbol) {
  const instId = symbol.replace(/USDT$/, "-USDT-SWAP");
  const payload = await getJson("https://www.okx.com/api/v5/public/funding-rate-history?instId=" + instId + "&limit=20");
  if (payload.code !== "0" || !Array.isArray(payload.data)) throw new Error("OKX funding history unavailable for " + symbol);
  return payload.data.map(x => ({ time:Number(x.fundingTime), rate:Number(x.realizedRate ?? x.fundingRate) }))
    .filter(x => Number.isFinite(x.time) && Number.isFinite(x.rate));
}
async function processMarket(s,kind,symbol,allowHistoryBackfill=false,marketQuality=null) {
  const marketStartedAt=Date.now(),primaryFetchStartedAt=Date.now();
  const [rows,fundingEvents,orderBook]=await Promise.all([
    fetchCandles(kind,symbol),
    kind==="futures"?fetchFundingHistory(symbol):Promise.resolve([]),
    fetchOrderBook(kind,symbol).catch(error=>{s.executionWarnings=Array.isArray(s.executionWarnings)?s.executionWarnings:[];s.executionWarnings.push("orderbook "+kind+":"+symbol+": "+error.message);return null;})
  ]);
  const primaryFetchDurationMs=Date.now()-primaryFetchStartedAt;
  const referencePrice=Number(marketQuality&&marketQuality.referencePrice);
  const referenceTimestamp=Number(marketQuality&&marketQuality.referenceTimestamp);
  const referenceAgeMs=Date.now()-referenceTimestamp;
  const crossExchangeDivergencePct=Number.isFinite(referencePrice)&&referencePrice>0&&orderBook?
    Math.abs(orderBook.midPrice-referencePrice)/referencePrice:Infinity;
  const crossExchangeValid=!!(orderBook&&Number.isFinite(referenceTimestamp)&&referenceAgeMs>=0&&
    referenceAgeMs<=90000&&Number.isFinite(crossExchangeDivergencePct)&&crossExchangeDivergencePct<=0.005);
  marketQuality={...(marketQuality||{}),orderBook,crossExchangeValid,crossExchangeDivergencePct,
    referenceAgeMs,referenceSource:marketQuality&&marketQuality.referenceSource||null,
    spreadPct:orderBook?orderBook.spreadPct:(marketQuality&&marketQuality.spreadPct)};
  const key = kind + ":" + symbol;
  s.ohlc = s.ohlc || {};
  const storedBars = Array.isArray(s.ohlc[key]) ? s.ohlc[key] : [];
  let olderRows=[],historyBackfillDurationMs=0;
  const historyBackfillRequested=!!(allowHistoryBackfill&&storedBars.length<MAX_HISTORY_CANDLES&&rows.length);
  if(historyBackfillRequested){
    const backfillStartedAt=Date.now(),beforeTime=storedBars.length?storedBars[0].time:rows[0].time;
    try{olderRows=await fetchOlderCandles(kind,symbol,beforeTime);}
    catch(error){s.errors.push("history "+key+": "+error.message);}
    finally{historyBackfillDurationMs=Date.now()-backfillStartedAt;}
  }
  const lastProcessed = Number(s.lastProcessed[key]) || 0;
  const baseMap = new Map();
  for (const candle of [...olderRows, ...storedBars, ...rows.filter(c => lastProcessed && c.time <= lastProcessed)]) {
    if (candle && Number.isFinite(candle.time)) baseMap.set(candle.time, candle);
  }
  let workingBars = [...baseMap.values()].sort((a,b)=>a.time-b.time).slice(-MAX_HISTORY_CANDLES);
  if (!lastProcessed) {
    const seedMap = new Map([...workingBars, ...rows].map(c => [c.time, c]));
    workingBars = [...seedMap.values()].sort((a,b)=>a.time-b.time).slice(-MAX_HISTORY_CANDLES);
    s.ohlc[key] = workingBars;
    s.candles[key] = workingBars.map(c => c.close);
    s.lastProcessed[key]=rows.length?rows[rows.length-1].time:0;
    appendMarketDiagnostics(s,kind,symbol,marketStartedAt,primaryFetchDurationMs,historyBackfillDurationMs,historyBackfillRequested);
    return;
  }
  let history = workingBars.map(c => c.close).filter(x => Number.isFinite(x) && x > 0);
  const freshRows = rows.filter(c => c.time > lastProcessed).sort((a,b)=>a.time-b.time);
  for (const candle of freshRows) {
    history.push(candle.close);
    workingBars.push(candle);
    if (history.length > MAX_HISTORY_CANDLES) history.shift();
    if (workingBars.length > MAX_HISTORY_CANDLES) workingBars.shift();
    s.ohlc[key] = workingBars.slice();
    const bookContemporaneous=orderBook&&orderBook.timestamp>=candle.time+CANDLE_MS&&
      orderBook.timestamp<=candle.time+CANDLE_MS+60000;
    const candleMarketQuality=bookContemporaneous?marketQuality:null;
    for (const p of [...s.positions]) if (p.kind === kind && p.symbol === symbol) updatePosition(s, p, candle, candleMarketQuality);
    const closes = history;
    const lastClosedAt = s.lastClosedCandle && s.lastClosedCandle[key];
    const reentryCooldown = Number.isFinite(lastClosedAt) && candle.time - lastClosedAt <= CANDLE_MS;
    if (closes.length >= 80 && !riskReason(s) && !s.paused && !reentryCooldown) {
      const profile = Strategy.riskProfile(closes);
      if (!profile.tooVolatile) {
        const walletBalance = s[kind === "spot" ? "spot" : "futures"];
        const openRiskCash = aggregateOpenRiskCash(s);
        const spreadReserve = candleMarketQuality && Number.isFinite(candleMarketQuality.spreadPct) ? candleMarketQuality.spreadPct : MAX_SPREAD_PCT;
        const impactReserve = executionImpactRate(candle,walletBalance*(kind==="futures"?1:0.25));
        const sizingEstimate = Strategy.calculatePositionSize({equity:equity(s),balance:walletBalance,price:candle.close,
          stopPct:profile.stopPct,openRiskCash,riskFraction:RISK,maxOpenRiskFraction:MAX_OPEN_RISK,
          walletCapFraction:kind==="futures"?1:0.25,roundTripCostRate:2*(FEE+SLIP)+spreadReserve+2*impactReserve,minNotional:5});
        const estimatedOrderNotional = sizingEstimate ? sizingEstimate.notional : 0;
        const executionAssumptions = {spreadRate:candleMarketQuality && Number.isFinite(candleMarketQuality.spreadPct)?candleMarketQuality.spreadPct:undefined,
          orderNotionalQuote:estimatedOrderNotional,impactCoefficientBps:12,requireLiquidityImpact:true,requireFundingData:kind==="futures"};
        const decision = Strategy.analyze(workingBars, kind, s.history, fundingEvents, executionAssumptions);
        const executionFill=decision.side&&orderBook?
          Strategy.simulateBookFill(orderBook,decision.side,estimatedOrderNotional,Date.now(),0.8,candle.time+CANDLE_MS,60000):null;
        const correlatedRiskPct=correlatedRisk(s,kind,symbol,workingBars,decision.side)/Math.max(equity(s),0.01);
        const review = Agents.review({ decision, closes, kind, history:s.history, profile,
          context:{ feedFresh:true, dailyStopped:!!riskReason(s), sameMarketPosition:s.positions.some(p=>p.kind===kind&&p.symbol===symbol), marketQuality:candleMarketQuality, marketBars:workingBars, correlatedOpenRiskPct:correlatedRiskPct, maxCorrelatedRiskPct:0.006, executionFill, entryContext:Agents.captureContext(closes, decision.side, profile), openRiskPct:openRiskCashPercent(s), maxOpenRiskPct:MAX_OPEN_RISK } });;
        s.agentDecisions = { at:new Date().toISOString(), kind, symbol, allowed:review.allowed, scan:review.agents.find(a=>a.name==="Coin tarayıcı")||null,
          approved:review.approved, total:review.total, reason:review.reason, agents:review.agents,
          strategyId:decision.id, qualityPass:decision.qualityPass,
          crossExchange:{valid:marketQuality.crossExchangeValid===true,divergencePct:marketQuality.crossExchangeDivergencePct,
            referenceSource:marketQuality.referenceSource||null,referenceAgeMs:marketQuality.referenceAgeMs},
          orderBook:orderBook?{valid:true,spreadPct:orderBook.spreadPct,
            depthQuote:orderBook.depthQuote,snapshotAgeMs:Date.now()-orderBook.timestamp,
            requestLatencyMs:orderBook.requestLatencyMs}:null,
          executionFill:executionFill?{accepted:executionFill.accepted,fillRatio:executionFill.fillRatio,
            filledNotional:executionFill.filledNotional,cancelledNotional:executionFill.cancelledNotional,
            averagePrice:executionFill.averagePrice,requestLatencyMs:orderBook.requestLatencyMs,reason:executionFill.reason}:null,
          historicalLearning:decision.historicalLearning||null, regimePerformance:decision.regimePerformance||null };
        s.strategyLearning = s.strategyLearning || {};
        s.strategyLearning[key] = { at:new Date().toISOString(), kind, symbol, strategyId:decision.id,
          qualityPass:decision.qualityPass, reason:decision.reason,
          researchCandidates:Array.isArray(decision.researchCandidates)?decision.researchCandidates:[],
          selectedStrategy:decision.id,walkForward:decision.walkForward||null,
          costStress:decision.costStress||null,regimePerformance:decision.regimePerformance||null,
          historicalLearning:decision.historicalLearning||null };
        const learningKeys = Object.keys(s.strategyLearning);
        if (learningKeys.length > 30) for (const oldKey of learningKeys.slice(0, learningKeys.length-30)) delete s.strategyLearning[oldKey];
        if (decision.side && review.allowed && marketQuality.crossExchangeValid===true && executionFill && executionFill.accepted) {
          const entryRegime = Strategy.classifyMarketRegime(workingBars.slice(0,-1).map(bar=>bar.close));
          openPosition(s, kind, symbol, decision.side, candle.close, profile, decision.id, candle.time + CANDLE_MS, Agents.captureContext(closes, decision.side, profile), candleMarketQuality, candle, entryRegime, executionFill);
        }
      }
    }
    s.lastProcessed[key] = candle.time;
  }
  s.ohlc[key]=workingBars;
  s.candles[key]=history.slice(-MAX_HISTORY_CANDLES);
  appendMarketDiagnostics(s,kind,symbol,marketStartedAt,primaryFetchDurationMs,historyBackfillDurationMs,historyBackfillRequested);
}
function summarizeEntryGateDiagnostics(strategyLearning, now = new Date().toISOString()) {
  const rows = Object.entries(strategyLearning && typeof strategyLearning === "object" ? strategyLearning : {})
    .map(([key, value]) => value && typeof value === "object" ? {
      key, kind:value.kind, symbol:value.symbol, strategyId:value.strategyId || null,
      qualityPass:value.qualityPass === true, reason:typeof value.reason === "string" ? value.reason : "Karar nedeni kaydedilmedi",
      trainingTrades:Number.isFinite(value.historicalLearning && value.historicalLearning.trainingTrades)
        ? value.historicalLearning.trainingTrades : null,
      walkForwardPassed:value.walkForward && value.walkForward.passed === true,
      costStressPassed:value.costStress && value.costStress.passed === true,
      regimePassed:value.regimePerformance && value.regimePerformance.passed === true,
      at:typeof value.at === "string" ? value.at : null
    } : null)
    .filter(row => row && ["spot","futures"].includes(row.kind) && typeof row.symbol === "string");
  const byMarket = {};
  const reasons = new Map();
  for (const kind of ["spot","futures"]) {
    const marketRows = rows.filter(row => row.kind === kind);
    const passed = marketRows.filter(row => row.qualityPass).length;
    byMarket[kind] = { evaluated:marketRows.length, qualityPassed:passed,
      qualityBlocked:marketRows.length-passed };
    for (const row of marketRows) if (!row.qualityPass) {
      const key = kind + "|" + (row.reason || "Karar nedeni kaydedilmedi");
      reasons.set(key, (reasons.get(key) || 0) + 1);
    }
  }
  const latestAt = rows.map(row => row.at).filter(Boolean).sort().at(-1) || null;
  return {
    updatedAt:now, latestDecisionAt:latestAt, evaluatedMarkets:rows.length,
    qualityPassedMarkets:rows.filter(row => row.qualityPass).length,
    qualityBlockedMarkets:rows.filter(row => !row.qualityPass).length,
    byMarket,
    topBlockReasons:[...reasons.entries()].map(([key,count]) => {
      const split=key.indexOf("|");
      return {kind:key.slice(0,split),reason:key.slice(split+1),count};
    }).sort((a,b)=>b.count-a.count).slice(0,8),
    markets:rows.sort((a,b)=>(b.at||"").localeCompare(a.at||"")).slice(0,30)
  };
}
async function processFunding(s, errors = []) {
  const now = Date.now();
  const positions = s.positions.filter(p => p.kind === "futures");
  await Promise.all(positions.map(async p => {
    await acquireMarketSlot();
    try {
      const instId = p.symbol.replace(/USDT$/, "-USDT-SWAP");
      const [markPayload, fundingPayload, historyPayload] = await Promise.all([
        getJson("https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=" + instId),
        getJson("https://www.okx.com/api/v5/public/funding-rate?instId=" + instId),
        getJson("https://www.okx.com/api/v5/public/funding-rate-history?instId=" + instId + "&limit=20")
      ]);
      const markData = markPayload.data && markPayload.data[0];
      const fundingData = fundingPayload.data && fundingPayload.data[0];
      if (markPayload.code !== "0" || fundingPayload.code !== "0" || historyPayload.code !== "0" ||
          !markData || !fundingData || !Array.isArray(historyPayload.data)) {
        throw new Error("OKX Futures mark/funding feed unavailable for " + instId);
      }
      const mark = Number(markData.markPx);
      const rate = Number(fundingData.fundingRate);
      if (!(mark > 0) || !Number.isFinite(rate)) throw new Error("Invalid mark/funding values for " + instId);
      const lastSeen = Number.isFinite(p.lastFundingTime) ? p.lastFundingTime : Date.parse(p.opened);
      const settlements = historyPayload.data
        .filter(x => Number(x.fundingTime) > lastSeen && Number(x.fundingTime) <= now)
        .sort((a,b) => Number(a.fundingTime) - Number(b.fundingTime));
      for (const settlement of settlements) {
        const realizedRate = Number(settlement.realizedRate ?? settlement.fundingRate);
        if (!Number.isFinite(realizedRate)) continue;
        const payment = Strategy.fundingPayment(p, mark, realizedRate);
        if (!Number.isFinite(payment)) throw new Error("Invalid realized funding payment for " + instId);
        // Keep collateral unchanged; signed funding is tracked once as a liability/credit
        // and settled against the wallet when the position closes.
        applyFundingSettlement(p, payment, Number(settlement.fundingTime));
      }
      p.markPrice = mark;
      p.fundingRate = rate;
      p.nextFundingTime = Number(fundingData.nextFundingTime || fundingData.fundingTime) || null;
      p.liquidationPrice = Strategy.estimatedLiquidationPrice(p, FEE, 0.005);
      const estimate=estimateUnrealizedPosition(p,mark);
      if(estimate.valid){p.unrealized=estimate.executableGross;p.unrealizedNet=estimate.net;}
      if (Strategy.liquidationTriggered(p, mark, FEE, 0.005) && !p.pendingExit) {
        // Mark-price liquidation is a trigger, not an executable fill. Defer
        // accounting until the next fresh order-book-backed exit simulation.
        const fee = forcedLiquidationFee(p, mark);
        p.pendingExit = {reason:"Tahmini likidasyon",referencePrice:mark,forcedFee:fee,triggeredAt:now};
      }
    } catch (error) {
      errors.push("funding " + p.symbol + ": " + error.message);
    } finally {
      releaseMarketSlot();
    }
  }));
}
function selectMarketBatch(markets, positions = [], cursor = 0, limit = MAX_MARKETS_PER_RUN) {
  const unique = new Map();
  for (const market of Array.isArray(markets) ? markets : []) {
    if (!market || !["spot", "futures"].includes(market.kind) || typeof market.symbol !== "string") continue;
    unique.set(market.kind + ":" + market.symbol, { kind:market.kind, symbol:market.symbol });
  }
  const heldKeys = new Set((Array.isArray(positions) ? positions : [])
    .filter(p => p && ["spot", "futures"].includes(p.kind) && typeof p.symbol === "string")
    .map(p => p.kind + ":" + p.symbol));
  const heldMarkets = [...heldKeys].map(key => {
    const [kind, symbol] = key.split(":");
    return unique.get(key) || { kind, symbol };
  }).sort((a,b) => (a.kind + ":" + a.symbol).localeCompare(b.kind + ":" + b.symbol));
  const scanMarkets = [...unique.entries()]
    .filter(([key]) => !heldKeys.has(key))
    .map(([,market]) => market)
    .sort((a,b) => (a.kind + ":" + a.symbol).localeCompare(b.kind + ":" + b.symbol));
  const batchLimit = Number.isInteger(limit) ? Math.max(0, Math.min(MAX_MARKETS_PER_RUN, limit)) : MAX_MARKETS_PER_RUN;
  const start = scanMarkets.length && Number.isInteger(cursor) && cursor >= 0 ? cursor % scanMarkets.length : 0;
  const count = Math.min(batchLimit, scanMarkets.length);
  const selected = [];
  for (let i = 0; i < count; i++) selected.push(scanMarkets[(start + i) % scanMarkets.length]);
  return { markets:[...heldMarkets, ...selected], scanMarketCount:scanMarkets.length,
    selectedScanCount:selected.length, positionMarketCount:heldMarkets.length,
    cursorStart:start, cursorEnd:scanMarkets.length ? (start + count) % scanMarkets.length : 0 };
}
function summarizeClosedHistory(history) {
  if (!Array.isArray(history) || history.length === 0) return {closedTrades:0,winRate:0};
  let closedTrades = 0, wins = 0;
  for (const trade of history) {
    if (!trade || trade.positionClosed !== true) continue;
    closedTrades++;
    if (Number.isFinite(trade.net) && trade.net > 0) wins++;
  }
  return {closedTrades,winRate:closedTrades?wins/closedTrades:0};
}
function loadedStateEvidence(state) {
  return {
    mode:state.mode,
    lastRunAt:state.lastRunAt||null,
    checkpoint:state.checkpoint&&typeof state.checkpoint==="object"?{
      at:state.checkpoint.at||null,
      phase:state.checkpoint.phase||null,
      completedMarkets:Number.isSafeInteger(state.checkpoint.completedMarkets)?state.checkpoint.completedMarkets:null,
      marketScanCursor:Number.isSafeInteger(state.checkpoint.marketScanCursor)?state.checkpoint.marketScanCursor:null
    }:null,
    marketScanCursor:Number.isSafeInteger(state.marketScanCursor)?state.marketScanCursor:0
  };
}
async function main() {
  const cycleStartedAt = Date.now();
  const phaseDurationsMs = { discovery:0, funding:0, marketProcessing:0 };
  const s = loadState();
  console.log("PAPER_STATE_LOADED " + JSON.stringify(loadedStateEvidence(s)));
  rollDay(s);
  s.accountingReconciliation = reconcileAccounting(s);
  const errors = [];
  s.executionWarnings=[];
  const markets=[],qualityByMarket=new Map();
  let discoveryRequestCount=0;
  for(const kind of ["spot","futures"]){
    let ranked=[];
    discoveryRequestCount++;
    try{ranked=await fetchLiquidMarkets(kind);}
    catch(error){errors.push("liquidity "+kind+": "+error.message);}
    let referencePrices=new Map();
    try{
      const referenceTargets=[...ranked.map(x=>x.symbol),...s.positions.filter(p=>p.kind===kind).map(p=>p.symbol)];
      if(referenceTargets.length)discoveryRequestCount++;
      referencePrices=await fetchReferencePrices(kind,referenceTargets);
      if(referencePrices.fallbackError)errors.push("reference "+kind+": "+referencePrices.fallbackError);
    }catch(error){errors.push("reference "+kind+": "+error.message);}
    for (const quality of ranked) {
      const reference=referencePrices.get(quality.symbol);
      quality.referencePrice=reference?reference.price:null;
      quality.referenceTimestamp=reference?reference.timestamp:null;
      quality.referenceSource=reference?reference.source:null;
      qualityByMarket.set(kind + ":" + quality.symbol, quality);
      markets.push({kind,symbol:quality.symbol});
    }
    // Existing positions must still receive stop/take/funding/mark management,
    // even when their market drops out of the liquid scan shortlist.
    for (const position of s.positions.filter(p=>p.kind===kind)) {
      const key=kind+":"+position.symbol;
      if (!markets.some(m=>m.kind===kind&&m.symbol===position.symbol)) markets.push({kind,symbol:position.symbol});
      if(!qualityByMarket.has(key)){
        const reference=referencePrices.get(position.symbol);
        qualityByMarket.set(key,{referencePrice:reference?reference.price:null,
          referenceTimestamp:reference?reference.timestamp:null,referenceSource:reference?reference.source:null});
      }
    }
  }
  phaseDurationsMs.discovery = Date.now() - cycleStartedAt;
  // Rotate bounded scans; advance only across completed markets.
  const scanBatch=selectMarketBatch(markets,s.positions,s.marketScanCursor,MAX_MARKETS_PER_RUN);
  s.marketScanCursor=scanBatch.cursorStart;
  s.marketDiagnostics=[];
  const marketsToProcess=scanBatch.markets;
  const backfillStart = marketsToProcess.length && Number.isInteger(s.historyBackfillCursor) ? s.historyBackfillCursor % marketsToProcess.length : 0;
  const backfillKeys = new Set();
  for (let i = 0; i < Math.min(MAX_HISTORY_BACKFILLS_PER_RUN, marketsToProcess.length); i++) {
    const market = marketsToProcess[(backfillStart + i) % marketsToProcess.length];
    backfillKeys.add(market.kind + ":" + market.symbol);
  }
  s.historyBackfillCursor = marketsToProcess.length ? (backfillStart + backfillKeys.size) % marketsToProcess.length : 0;
  // Refresh mark/funding state first so a liquidation trigger is queued before
  // this run obtains fresh books and processes the next completed candle.
  const fundingStartedAt=Date.now(),fundingErrors=[];
  const fundingRequestCount=s.positions.filter(p=>p.kind==="futures").length*3;
  try{await processFunding(s,fundingErrors);}catch(e){fundingErrors.push("funding: "+e.message);}
  phaseDurationsMs.funding=Date.now()-fundingStartedAt;
  errors.push(...fundingErrors);
  const marketProcessingStartedAt=Date.now();
  const scanMarketKeys=marketsToProcess.slice(scanBatch.positionMarketCount).map(m=>m.kind+":"+m.symbol);
  const completedScanKeys=new Set();
  let completedScanPrefix=0,completedMarketCount=0;
  for(let offset=0;offset<marketsToProcess.length;offset+=MAX_MARKETS_PER_CHECKPOINT){
    const batch=marketsToProcess.slice(offset,offset+MAX_MARKETS_PER_CHECKPOINT);
    const outcomes=await Promise.all(batch.map(async({kind,symbol})=>{
      await acquireMarketSlot();
      try{
        await processMarket(s,kind,symbol,backfillKeys.has(kind + ":" + symbol),qualityByMarket.get(kind + ":" + symbol) || null);
        return {ok:true,kind,symbol};
      }catch(error){return {ok:false,kind,symbol,error};}
      finally{releaseMarketSlot();}
    }));
    const failures=outcomes.filter(result=>!result.ok);
    if(failures.length){
      for(const failure of failures)errors.push(failure.kind+"/"+failure.symbol+": "+failure.error.message);
      s.errors=errors.slice(0,10);
      throw new Error("Market batch checkpoint withheld after "+failures.length+" failed market(s)");
    }
    for(const result of outcomes){
      completedMarketCount++;
      const key=result.kind+":"+result.symbol;
      if(scanMarketKeys.includes(key))completedScanKeys.add(key);
    }
    while(completedScanPrefix<scanMarketKeys.length&&completedScanKeys.has(scanMarketKeys[completedScanPrefix]))completedScanPrefix++;
    s.marketScanCursor=scanMarketKeys.length?(scanBatch.cursorStart+completedScanPrefix)%scanBatch.scanMarketCount:scanBatch.cursorStart;
    s.errors=errors.slice(0,10);
    s.checkpoint={at:new Date().toISOString(),phase:"market-processing",completedMarkets:completedMarketCount,marketScanCursor:s.marketScanCursor};
    s.runDiagnostics={at:s.checkpoint.at,phase:"market-processing",
      phaseDurationsMs:{...phaseDurationsMs,marketProcessing:Date.now()-marketProcessingStartedAt},
      discoveredMarkets:markets.length,availableScanMarkets:scanBatch.scanMarketCount,
      processedMarkets:completedMarketCount,processedScanMarkets:completedScanPrefix,
      alwaysManagedPositionMarkets:scanBatch.positionMarketCount,
      requestCounts:{discovery:discoveryRequestCount,funding:fundingRequestCount,
        marketProcessing:s.marketDiagnostics.reduce((sum,row)=>sum+row.totalRequests,0)}};
    s.runDiagnostics.requestCounts.total=Object.values(s.runDiagnostics.requestCounts).reduce((sum,count)=>sum+count,0);
    saveCheckpoint(s,undefined,completedMarketCount);
  }
  phaseDurationsMs.marketProcessing=Date.now()-marketProcessingStartedAt;
  if(completedScanPrefix===scanMarketKeys.length)s.marketScanCursor=scanBatch.cursorEnd;
  errors.push(...(Array.isArray(s.executionWarnings)?s.executionWarnings:[]));
  s.status = errors.length ? (s.lastRunAt ? "degraded" : "waiting") : "active";
  s.errors = errors.slice(0, 10);
  s.lastRunAt = new Date().toISOString();
  s.updatedAt = s.lastRunAt;
  s.accountingReconciliation = reconcileAccounting(s);
  if (!s.accountingReconciliation.valid) {
    errors.push("accounting: " + s.accountingReconciliation.issues.slice(0,3).join("; "));
    s.status = "degraded";
    s.errors = errors.slice(0,10);
  }
  const audit = verifyAuditTrail(s.auditTrail);
  const auditTrades = audit.valid ? s.auditTrail.map(record=>record.trade).filter(trade=>trade&&trade.positionClosed===true) : [];
  s.profitabilityEvidence = audit.valid ? Strategy.evaluateForwardEvidence(auditTrades,s.evidenceStartedAt,Date.now()) :
    {status:"audit_invalid",passed:false,ready:false,reason:audit.reason,markets:{}};
  s.profitabilityEvidence.audit = {valid:audit.valid,records:audit.records,head:audit.head||null};
  s.entryGateDiagnostics = summarizeEntryGateDiagnostics(s.strategyLearning);
  const closedHistoryMetrics = summarizeClosedHistory(s.history);
  s.runDiagnostics={at:s.lastRunAt,durationMs:Date.now()-cycleStartedAt,phaseDurationsMs,
    discoveredMarkets:markets.length,availableScanMarkets:scanBatch.scanMarketCount,
    processedMarkets:completedMarketCount,processedScanMarkets:completedScanPrefix,
    alwaysManagedPositionMarkets:scanBatch.positionMarketCount,maxScanMarketsPerRun:MAX_MARKETS_PER_RUN,
    scanCursorStart:scanBatch.cursorStart,scanCursorEnd:s.marketScanCursor,
    historyBackfillsScheduled:backfillKeys.size,
    requestCounts:{discovery:discoveryRequestCount,funding:fundingRequestCount,
      marketProcessing:s.marketDiagnostics.reduce((sum,row)=>sum+row.totalRequests,0)},
    marketTimings:s.marketDiagnostics.slice(-30)};
  s.runDiagnostics.requestCounts.total=Object.values(s.runDiagnostics.requestCounts).reduce((sum,count)=>sum+count,0);
  s.metrics = { equity: equity(s), pnl: equity(s) - s.initial, ...closedHistoryMetrics,
    openPositions: s.positions.length, dailyTrades: tradeCount(s), dailyLossPct: s.dailyStart > 0 ? (s.dailyStart - equity(s)) / s.dailyStart : 0,
    riskPause: riskReason(s) };
  assertPersistableState(s.accountingReconciliation,audit);
  s.checkpoint={at:s.lastRunAt,phase:"completed",completedMarkets:completedMarketCount,marketScanCursor:s.marketScanCursor};
  saveState(s);
  console.log(JSON.stringify({status:s.status,lastRunAt:s.lastRunAt,metrics:s.metrics,runDiagnostics:s.runDiagnostics,errors:s.errors},null,2));
  if (errors.length === 10) process.exitCode = 1;
}
if(require.main===module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports={fresh,loadState,loadedStateEvidence,saveState,saveCheckpoint,marketRequestBudget,appendMarketDiagnostics,assertPersistableState,equity,dailyLossFraction,tradeCount,riskReason,aggregateOpenRiskCash,openRiskCashPercent,correlatedRisk,estimateUnrealizedPosition,verifyAuditTrail,reconcileAccounting,recordClose,executePaperExit,updatePosition,forcedLiquidationFee,applyFundingSettlement,fetchOrderBook,getJson,isRetryableMarketError,acquireMarketSlot,releaseMarketSlot,summarizeEntryGateDiagnostics,summarizeClosedHistory,fetchReferencePrices,selectMarketBatch};
