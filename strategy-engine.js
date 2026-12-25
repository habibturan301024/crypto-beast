/* Crypto Beast strategy research engine. Paper-only: no exchange/order APIs. */
(function (root) {
  "use strict";
  // A small, bounded candidate pool is re-scored on every fresh market sample.
  // This is deterministic adaptive optimization, not a claim of an LLM/ML model.
  const CONFIGS = [
    { id: "EMA 5/18 · RSI 48–68", fast: 5, slow: 18, longMin: 48, longMax: 68, shortMin: 32, shortMax: 52 },
    { id: "EMA 7/20 · RSI 46–66", fast: 7, slow: 20, longMin: 46, longMax: 66, shortMin: 34, shortMax: 54 },
    { id: "EMA 8/24 · RSI 45–65", fast: 8, slow: 24, longMin: 45, longMax: 65, shortMin: 35, shortMax: 55 },
    { id: "EMA 9/21 · RSI 48–68", fast: 9, slow: 21, longMin: 48, longMax: 68, shortMin: 32, shortMax: 52 },
    { id: "EMA 10/30 · RSI 47–67", fast: 10, slow: 30, longMin: 47, longMax: 67, shortMin: 33, shortMax: 53 },
    { id: "EMA 12/26 · RSI 45–65", fast: 12, slow: 26, longMin: 45, longMax: 65, shortMin: 35, shortMax: 55 },
    { id: "EMA 14/35 · RSI 44–64", fast: 14, slow: 35, longMin: 44, longMax: 64, shortMin: 36, shortMax: 56 },
    { id: "EMA 6/28 · RSI 50–70", fast: 6, slow: 28, longMin: 50, longMax: 70, shortMin: 30, shortMax: 50 },
    { id: "EMA 11/24 · RSI 43–63", fast: 11, slow: 24, longMin: 43, longMax: 63, shortMin: 37, shortMax: 57 },
    { id: "Range MR · BB20 z1.4 RSI≤48", mode:"range", fast:5, slow:20, rangeWindow:20, entryZ:1.4, longRsiMax:48, shortRsiMin:50 },
    { id: "Range MR · BB24 z1.6 RSI≤45", mode:"range", fast:6, slow:24, rangeWindow:24, entryZ:1.6, longRsiMax:45, shortRsiMin:55 },
    { id: "Range MR · BB30 z1.8 RSI≤42", mode:"range", fast:8, slow:30, rangeWindow:30, entryZ:1.8, longRsiMax:42, shortRsiMin:58 },
    { id: "Range breakout · 20 bars 0.10%", mode:"breakout", fast:5, slow:25, rangeWindow:20, breakoutPct:0.001, longRsiMin:50, longRsiMax:82, shortRsiMin:18, shortRsiMax:50 },
    { id: "Range breakout · 30 bars 0.15%", mode:"breakout", fast:6, slow:30, rangeWindow:30, breakoutPct:0.0015, longRsiMin:52, longRsiMax:80, shortRsiMin:20, shortRsiMax:48 },
    { id: "Range breakout · 40 bars 0.20%", mode:"breakout", fast:8, slow:40, rangeWindow:40, breakoutPct:0.002, longRsiMin:54, longRsiMax:78, shortRsiMin:22, shortRsiMax:46 }
  ];
  const FEE = 0.001, SLIP = 0.0003;
  const MAX_RESEARCH_CANDLES = 1800, MIN_RESEARCH_CANDLES = 1200;
  const MIN_TRAINING_TRADES = 15, MIN_VALIDATION_TRADES = 15;
  function robustMean(values, property = null) {
    if (!values.length) return 0;
    const sorted = new Array(values.length);
    for (let i = 0; i < values.length; i++) {
      sorted[i] = property ? values[i][property] : values[i];
    }
    sorted.sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    // Reuse the sorted scratch buffer for absolute deviations instead of allocating a second array.
    for (let i = 0; i < sorted.length; i++) sorted[i] = Math.abs(sorted[i] - median);
    sorted.sort((a, b) => a - b);
    const madMiddle = Math.floor(sorted.length / 2);
    const mad = sorted.length % 2 ? sorted[madMiddle] :
      (sorted[madMiddle - 1] + sorted[madMiddle]) / 2;
    const radius = Math.max(0.03, 3 * 1.4826 * mad);
    const lower = median - radius, upper = median + radius;
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      const value = property ? values[i][property] : values[i];
      sum += Math.max(lower, Math.min(upper, value));
    }
    return sum / values.length;
  }
  function riskProfile(closes, end = Array.isArray(closes) ? closes.length : 0) {
    const values = Array.isArray(closes) ? closes : [];
    if (!Number.isInteger(end) || end < 0 || end > values.length) {
      return { ready: false, volatility: 0, stopPct: 0.01, takePct: 0.018, tooVolatile: true };
    }
    const start = Math.max(0, end - 21);
    const sampleLength = end - start;
    let returnCount = 0, mean = 0, squaredDeviationSum = 0, largestMove = 0;
    // Validate prices and accumulate Welford variance in one bounded pass.
    for (let i = start; i < end; i++) {
      const price = values[i];
      if (!Number.isFinite(price) || price <= 0) {
        return { ready: false, volatility: 0, stopPct: 0.01, takePct: 0.018, tooVolatile: true };
      }
      if (sampleLength >= 10 && i > start) {
        const previousPrice = values[i - 1];
        const value = price === previousPrice ? 0 : Math.log(price / previousPrice);
        if (!Number.isFinite(value)) {
          return { ready: false, volatility: 0, stopPct: 0.01, takePct: 0.018, tooVolatile: true };
        }
        returnCount++;
        const delta = value - mean;
        mean += delta / returnCount;
        squaredDeviationSum += delta * (value - mean);
        if (value > largestMove) largestMove = value;
        else if (value < -largestMove) largestMove = -value;
      }
    }
    // An incomplete volatility sample cannot establish that conditions are safe.
    if (sampleLength < 10) return { ready: false, volatility: 0, stopPct: 0.01, takePct: 0.018, tooVolatile: true };
    const inverseReturnCount = 1 / returnCount;
    const volatility = Math.sqrt(squaredDeviationSum * inverseReturnCount);
    if (!Number.isFinite(volatility)) {
      return { ready: false, volatility: 0, stopPct: 0.01, takePct: 0.018, tooVolatile: true };
    }
    const stopPct = Math.max(0.008, Math.min(0.02, volatility * 2.5));
    // A single sharp candle must not be diluted by the rolling-window average.
    return { ready: true, volatility, stopPct, takePct: stopPct * 1.8,
      tooVolatile: volatility > 0.008 || largestMove > 0.02 };
  }
  function calculatePositionSize(options = {}) {
    const equity = options.equity, balance = options.balance, price = options.price;
    const stopPct = options.stopPct, openRiskCash = options.openRiskCash === undefined ? 0 : options.openRiskCash;
    const riskFraction = options.riskFraction === undefined ? 0.0035 : options.riskFraction;
    const maxOpenRiskFraction = options.maxOpenRiskFraction === undefined ? 0.0105 : options.maxOpenRiskFraction;
    const walletCapFraction = options.walletCapFraction === undefined ? 1 : options.walletCapFraction;
    const roundTripCostRate = options.roundTripCostRate === undefined ? 0 : options.roundTripCostRate;
    const minNotional = options.minNotional === undefined ? 5 : options.minNotional;
    if (!Number.isFinite(equity) || !Number.isFinite(balance) || !Number.isFinite(price) ||
        !Number.isFinite(stopPct) || !Number.isFinite(openRiskCash) || !Number.isFinite(riskFraction) ||
        !Number.isFinite(maxOpenRiskFraction) || !Number.isFinite(walletCapFraction) ||
        !Number.isFinite(roundTripCostRate) || !Number.isFinite(minNotional) ||
        equity <= 0 || balance < 0 || price <= 0 || stopPct <= 0 || stopPct >= 1 ||
        openRiskCash < 0 || riskFraction <= 0 || riskFraction > 1 ||
        maxOpenRiskFraction <= 0 || maxOpenRiskFraction > 1 ||
        walletCapFraction <= 0 || walletCapFraction > 1 || roundTripCostRate < 0 || minNotional < 0) return null;
    const remainingRisk = Math.max(0, equity * maxOpenRiskFraction - openRiskCash);
    // Fail before sizing arithmetic when the aggregate open-risk budget is exhausted.
    if (!(remainingRisk > 0)) return null;
    const riskCash = Math.min(equity * riskFraction, remainingRisk);
    const perUnitRiskRate = stopPct + roundTripCostRate;
    if (!(riskCash > 0) || !(perUnitRiskRate > 0)) return null;
    const riskLimitedNotional = riskCash / perUnitRiskRate;
    const notional = Math.min(riskLimitedNotional, balance * walletCapFraction);
    if (!Number.isFinite(notional) || notional < minNotional) return null;
    const qty = notional / price;
    const stopLossCash = notional * stopPct;
    const estimatedCostsCash = notional * roundTripCostRate;
    const riskBudgetCash = stopLossCash + estimatedCostsCash;
    if (!Number.isFinite(qty) || !Number.isFinite(notional) || !Number.isFinite(riskCash) ||
        !Number.isFinite(stopLossCash) || !Number.isFinite(estimatedCostsCash) ||
        !Number.isFinite(riskBudgetCash) || !Number.isFinite(remainingRisk) ||
        qty <= 0 || stopLossCash < 0 || estimatedCostsCash < 0 || riskBudgetCash > riskCash + Number.EPSILON * Math.max(1,riskCash)) return null;
    return {qty,notional,riskCash,stopLossCash,estimatedCostsCash,riskBudgetCash,remainingRisk,roundTripCostRate};
  }
  function estimatedLiquidationPrice(position, feeRate = FEE, maintenanceRate = 0.005) {
    if (!position || position.kind !== "futures" || (position.side !== "LONG" && position.side !== "SHORT") ||
        !Number.isFinite(position.qty) || !Number.isFinite(position.entry) ||
        !Number.isFinite(position.notional) || !Number.isFinite(position.margin) ||
        !Number.isFinite(feeRate) || !Number.isFinite(maintenanceRate) ||
        position.qty <= 0 || position.entry <= 0 || position.notional <= 0 || position.margin < 0 ||
        feeRate < 0 || feeRate >= 1 || maintenanceRate < 0 || maintenanceRate >= 1) return null;
    const numerator = position.side === "LONG"
      ? position.entry * position.qty - position.margin
      : position.margin + position.entry * position.qty;
    const denominator = position.qty * (position.side === "LONG"
      ? 1 - feeRate - maintenanceRate : 1 + feeRate + maintenanceRate);
    if (!(denominator > 0)) return null;
    const price = numerator / denominator;
    return Number.isFinite(price) && price > 0 ? price : null;
  }
  function fundingPayment(position, markPrice, fundingRate) {
    if (!position || position.kind !== "futures" || (position.side !== "LONG" && position.side !== "SHORT") ||
        !Number.isFinite(position.qty) || position.qty <= 0 ||
        !Number.isFinite(markPrice) || markPrice <= 0 || !Number.isFinite(fundingRate)) return 0;
    const payment = position.qty * markPrice * fundingRate * (position.side === "LONG" ? 1 : -1);
    // Preserve overflow as non-finite so settlement callers fail closed instead of recording zero funding.
    return payment;
  }
  function liquidationTriggered(position, markPrice, feeRate = FEE, maintenanceRate = 0.005) {
    if (!position || position.kind !== "futures" || (position.side !== "LONG" && position.side !== "SHORT") ||
        !Number.isFinite(position.qty) || !Number.isFinite(position.entry) ||
        !Number.isFinite(position.notional) || !Number.isFinite(position.margin) ||
        !Number.isFinite(markPrice) || !Number.isFinite(feeRate) || !Number.isFinite(maintenanceRate) ||
        position.qty <= 0 || position.entry <= 0 || position.notional <= 0 || position.margin < 0 ||
        markPrice <= 0 || feeRate < 0 || feeRate >= 1 || maintenanceRate < 0 || maintenanceRate >= 1) return false;
    const direction = position.side === "LONG" ? 1 : -1;
    const markNotional = position.qty * markPrice;
    const gross = (markPrice - position.entry) * position.qty * direction;
    const estimatedExitFee = markNotional * feeRate;
    const isolatedEquity = position.margin + gross - estimatedExitFee;
    const maintenanceMargin = markNotional * maintenanceRate;
    return isolatedEquity <= maintenanceMargin + 1e-9;
  }
  function ema(a, n) {
    if (a.length < n) return null;
    const k = 2 / (n + 1);
    let seedSum = 0;
    for (let i = 0; i < n; i++) seedSum += a[i];
    let v = seedSum / n;
    for (let i = n; i < a.length; i++) v = a[i] * k + v * (1 - k);
    return v;
  }
  function rsi(a, n = 14) {
    if (a.length < n + 1) return null;
    let gains = 0, losses = 0;
    for (let i = a.length - n; i < a.length; i++) {
      const d = a[i] - a[i - 1];
      if (d > 0) gains += d; else losses -= d;
    }
    if (!losses) return 100;
    return 100 - 100 / (1 + gains / losses);
  }
  function emaRange(a, end, n) {
    if (end < n) return null;
    const k = 2 / (n + 1);
    let seedSum = 0;
    for (let i = 0; i < n; i++) seedSum += a[i];
    let value = seedSum / n;
    for (let i = n; i < end; i++) value = a[i] * k + value * (1 - k);
    return value;
  }
  function rsiRange(a, end, n = 14) {
    if (end < n + 1) return null;
    let gains = 0, losses = 0;
    for (let i = end - n; i < end; i++) {
      const change = a[i] - a[i - 1];
      if (change > 0) gains += change; else losses -= change;
    }
    if (!losses) return 100;
    return 100 - 100 / (1 + gains / losses);
  }
  function signalAt(a, i, cfg, kind) {
    if (i < cfg.slow + 15) return null;
    const end = i + 1;
    const fast = emaRange(a, end, cfg.fast), slow = emaRange(a, end, cfg.slow);
    const pf = emaRange(a, i, cfg.fast), ps = emaRange(a, i, cfg.slow), rv = rsiRange(a, end);
    if (fast === null || slow === null || pf === null || ps === null || rv === null) return null;
    if (cfg.mode === "range") {
      // Mean-reversion candidates are eligible only in a range regime known at this candle.
      if (classifyMarketRegimeRange(a, end) !== "range") return null;
      const windowStart = Math.max(0, end - cfg.rangeWindow);
      if (end - windowStart < cfg.rangeWindow) return null;
      let sum = 0;
      for (let index = windowStart; index < end; index++) sum += a[index];
      const mean = sum / cfg.rangeWindow;
      let squaredDeviationSum = 0;
      for (let index = windowStart; index < end; index++) squaredDeviationSum += (a[index] - mean) ** 2;
      const deviation = Math.sqrt(squaredDeviationSum / cfg.rangeWindow);
      if (!(deviation > 0) || !Number.isFinite(deviation)) return null;
      const zScore = (a[end - 1] - mean) / deviation;
      if (zScore <= -cfg.entryZ && rv <= cfg.longRsiMax) return "LONG";
      if (kind === "futures" && zScore >= cfg.entryZ && rv >= cfg.shortRsiMin) return "SHORT";
      return null;
    }
    if (cfg.mode === "breakout") {
      // A volatility expansion may break out of a prior range; the breakout candle is excluded from regime/window estimates.
      if (classifyMarketRegimeRange(a, i) !== "range") return null;
      const windowStart = Math.max(0, i - cfg.rangeWindow);
      if (i - windowStart < cfg.rangeWindow || !Number.isFinite(cfg.breakoutPct) || cfg.breakoutPct <= 0) return null;
      let priorHigh = -Infinity, priorLow = Infinity;
      for (let index = windowStart; index < i; index++) {
        if (a[index] > priorHigh) priorHigh = a[index];
        if (a[index] < priorLow) priorLow = a[index];
      }
      const current = a[i];
      if(current>priorHigh*(1+cfg.breakoutPct)&&rv>=cfg.longRsiMin&&rv<=cfg.longRsiMax)return "LONG";
      if(kind==="futures"&&current<priorLow*(1-cfg.breakoutPct)&&rv>=cfg.shortRsiMin&&rv<=cfg.shortRsiMax)return "SHORT";
      return null;
    }
    // Trend-continuation entries are more frequent than crossover-only entries.
    // Price must remain on the trend side of the fast EMA; RSI bounds still filter extremes.
    if (fast > slow && a[i] >= fast && rv >= cfg.longMin && rv <= cfg.longMax) return "LONG";
    if (kind === "futures" && fast < slow && a[i] <= fast && rv >= cfg.shortMin && rv <= cfg.shortMax) return "SHORT";
    return null;
  }
  function scoreSignalConfidence(side, rsiValue, cfg) {
    if (!["LONG","SHORT"].includes(side) || !Number.isFinite(rsiValue) || rsiValue < 0 || rsiValue > 100 || !cfg) return null;
    let lower, upper;
    if (cfg.mode === "range") {
      lower = side === "LONG" ? Math.max(0, (cfg.longRsiMax ?? 0) - 20) : (cfg.shortRsiMin ?? 100);
      upper = side === "LONG" ? (cfg.longRsiMax ?? 0) : Math.min(100, (cfg.shortRsiMin ?? 100) + 20);
    } else {
      lower = side === "LONG" ? cfg.longMin ?? cfg.longRsiMin : cfg.shortMin ?? cfg.shortRsiMin;
      upper = side === "LONG" ? cfg.longMax ?? cfg.longRsiMax : cfg.shortMax ?? cfg.shortRsiMax;
    }
    if (![lower, upper].every(Number.isFinite) || lower < 0 || upper > 100 || lower >= upper ||
        rsiValue < lower || rsiValue > upper) return null;
    const halfWidth = (upper - lower) / 2;
    const edgeDistance = Math.min(rsiValue - lower, upper - rsiValue);
    return Math.max(0, Math.min(1, 0.5 + 0.5 * edgeDistance / halfWidth));
  }
  function normalizeFundingEvents(input) {
    if (!Array.isArray(input)) return [];
    // Reuse canonical sorted funding arrays across repeated stress-test backtests.
    let previousTime = -Infinity, alreadyNormalized = true;
    for (const event of input) {
      if (!event || !Number.isFinite(event.time) || !Number.isFinite(event.rate) ||
          event.time <= previousTime) {
        alreadyNormalized = false;
        break;
      }
      previousTime = event.time;
    }
    if (alreadyNormalized) return input;
    const byTime = new Map();
    const conflicts = new Set();
    for (const event of input) {
      if (!event || !Number.isFinite(event.time) || !Number.isFinite(event.rate)) continue;
      if (byTime.has(event.time) && byTime.get(event.time).rate !== event.rate) {
        conflicts.add(event.time);
      } else if (!byTime.has(event.time)) {
        byTime.set(event.time, event);
      }
    }
    // Conflicting rates for one settlement timestamp are ambiguous; exclude that timestamp.
    for (const time of conflicts) byTime.delete(time);
    return [...byTime.values()].sort((a,b) => a.time - b.time);
  }
  function normalizeBars(input) {
    let orderedBars = [], byTime = null, previousTime = -Infinity;
    const rows = Array.isArray(input) ? input : [];
    for (let i = 0; i < rows.length; i++) {
      const x = rows[i];
      let bar;
      if (typeof x === "number") {
        if (!Number.isFinite(x) || x <= 0) continue;
        bar = { time:i * CANDLE_MS_FOR_TEST, open:x, high:x, low:x, close:x };
      } else {
        if (!x || !Number.isFinite(x.open) || !Number.isFinite(x.high) ||
            !Number.isFinite(x.low) || !Number.isFinite(x.close)) continue;
        const { open, high, low, close } = x;
        if (open <= 0 || high <= 0 || low <= 0 || close <= 0 ||
            high < Math.max(open, close) || low > Math.min(open, close) || high < low) continue;
        bar = { time:Number.isFinite(x.time) ? x.time : i, open, high, low, close,
          volume:Number.isFinite(x.volume)&&x.volume>=0?x.volume:undefined,
          quoteVolume:Number.isFinite(x.quoteVolume)&&x.quoteVolume>=0?x.quoteVolume:
            (Number.isFinite(x.volCcy)&&x.volCcy>=0?x.volCcy:undefined),
          bidAskSpreadRate:Number.isFinite(x.bidAskSpreadRate)&&x.bidAskSpreadRate>=0?x.bidAskSpreadRate:undefined };
      }
      // Keep the common sorted/unique input path allocation-light; fall back only when ordering breaks.
      if (byTime) byTime.set(bar.time, bar);
      else if (bar.time <= previousTime) {
        byTime = new Map(orderedBars.map(existing => [existing.time, existing]));
        byTime.set(bar.time, bar);
        orderedBars = null;
      } else {
        orderedBars.push(bar);
      }
      previousTime = bar.time;
    }
    return byTime ? [...byTime.values()].sort((a,b) => a.time - b.time) : orderedBars;
  }
  function simulateBookFill(book, side, requestedNotional, now = Date.now(), minFillRatio = 0.8, referenceTime = null, maxReferenceLagMs = 60000) {
    const reject = reason => ({accepted:false,reason,requestedNotional,filledNotional:0,filledQty:0,fillRatio:0,cancelledNotional:requestedNotional});
    if (!book || !Array.isArray(book.bids) || !Array.isArray(book.asks) ||
        !Number.isFinite(book.timestamp) || !Number.isFinite(now) ||
        !Number.isFinite(requestedNotional) || requestedNotional <= 0 ||
        !Number.isFinite(minFillRatio) || minFillRatio <= 0 || minFillRatio > 1 ||
        !["LONG","SHORT"].includes(side)) return reject("Order book or order parameters are invalid");
    const ageMs = now - book.timestamp;
    if (ageMs < 0 || ageMs > 15000) return reject("Order book snapshot is stale or from the future");
    if (referenceTime !== null && (!Number.isFinite(referenceTime) || !Number.isFinite(maxReferenceLagMs) ||
        maxReferenceLagMs < 0 || book.timestamp < referenceTime || book.timestamp-referenceTime > maxReferenceLagMs))
      return reject("Order book snapshot is not contemporaneous with the signal candle");
    const bids = book.bids.filter(x=>x&&Number.isFinite(x.price)&&x.price>0&&Number.isFinite(x.quoteNotional)&&x.quoteNotional>0);
    const asks = book.asks.filter(x=>x&&Number.isFinite(x.price)&&x.price>0&&Number.isFinite(x.quoteNotional)&&x.quoteNotional>0);
    if (!bids.length || !asks.length) return reject("Order book has no valid executable depth");
    bids.sort((a,b)=>b.price-a.price); asks.sort((a,b)=>a.price-b.price);
    if (bids[0].price >= asks[0].price) return reject("Order book is crossed or locked");
    const midPrice=(bids[0].price+asks[0].price)/2;
    const spreadPct=(asks[0].price-bids[0].price)/midPrice;
    const levels=side==="LONG"?asks:bids;
    let remaining=requestedNotional,filledNotional=0,filledQty=0,levelsUsed=0;
    for(const level of levels){
      if(remaining<=1e-9)break;
      const take=Math.min(remaining,level.quoteNotional);
      const nextFilledNotional=filledNotional+take;
      const nextFilledQty=filledQty+take/level.price;
      if(!Number.isFinite(nextFilledNotional)||!Number.isFinite(nextFilledQty))
        return reject("Order book depth arithmetic overflow");
      filledNotional=nextFilledNotional; filledQty=nextFilledQty; remaining-=take; levelsUsed++;
    }
    const fillRatio=filledNotional/requestedNotional;
    const averagePrice=filledQty>0?filledNotional/filledQty:null;
    const adverseMove=Number.isFinite(averagePrice)?Math.abs(averagePrice-midPrice)/midPrice:Infinity;
    const impactRate=Math.max(0,adverseMove-spreadPct/2);
    const accepted=fillRatio>=minFillRatio&&Number.isFinite(averagePrice)&&averagePrice>0;
    return {accepted,reason:accepted?(fillRatio<0.999999?"Partial fill simulated; unfilled remainder cancelled":"Order book depth fully covers requested notional"):"Insufficient executable order book depth",
      requestedNotional,filledNotional,filledQty,fillRatio,cancelledNotional:Math.max(0,requestedNotional-filledNotional),
      averagePrice,midPrice,spreadPct,impactRate,levelsUsed,snapshotAgeMs:ageMs};
  }
  function emaWindow(a, start, end, n) {
    if (end - start < n) return null;
    const k = 2 / (n + 1);
    let seedSum = 0;
    for (let i = start; i < start + n; i++) seedSum += a[i];
    let value = seedSum / n;
    for (let i = start + n; i < end; i++) value = a[i] * k + value * (1 - k);
    return value;
  }
  function classifyMarketRegimeRange(closes, end = Array.isArray(closes) ? closes.length : 0) {
    if (!Array.isArray(closes) || !Number.isInteger(end) || end < 60 || end > closes.length) return "unknown";
    const validationStart = Math.max(0, end - 100);
    for (let i = validationStart; i < end; i++) {
      if (!Number.isFinite(closes[i]) || closes[i] <= 0) return "unknown";
    }
    const fast = emaWindow(closes, Math.max(0, end - 80), end, 20);
    const slow = emaWindow(closes, validationStart, end, 50);
    if (!Number.isFinite(fast) || !Number.isFinite(slow) || slow <= 0) return "unknown";
    const spread = (fast - slow) / slow;
    return spread > 0.0005 ? "bull_trend" : spread < -0.0005 ? "bear_trend" : "range";
  }
  function classifyMarketRegime(closes) {
    return classifyMarketRegimeRange(closes);
  }
  function isRegimeStableRange(closes, end = Array.isArray(closes) ? closes.length : 0) {
    if (!Array.isArray(closes) || !Number.isInteger(end) || end < 61 || end > closes.length) return false;
    const current = classifyMarketRegimeRange(closes, end);
    const previous = classifyMarketRegimeRange(closes, end - 1);
    return current !== "unknown" && current === previous;
  }
  function isRegimeStable(closes) {
    return isRegimeStableRange(closes);
  }
  function summarizeRegimePerformance(trades, minimumTrades = 5) {
    const groups = new Map();
    let invalidTrades = 0;
    for (const trade of Array.isArray(trades)?trades:[]) {
      if (!trade || !Number.isFinite(trade.netReturn) || trade.netReturn < -1) {
        invalidTrades++;
        continue;
      }
      const regime = ["bull_trend","bear_trend","range"].includes(trade.regime) ? trade.regime : "unknown";
      if (!groups.has(regime)) groups.set(regime,[]);
      groups.get(regime).push(trade);
    }
    const regimes = [...groups.entries()].map(([regime,items]) => {
      const closeTime = trade => Number.isFinite(trade.closedAt) ? trade.closedAt : Date.parse(trade.closedAt || "");
      const orderedItems = items.every(trade => Number.isFinite(closeTime(trade)))
        ? [...items].sort((a,b) => closeTime(a)-closeTime(b))
        : items;
      let equity=1,peak=1,maxDrawdown=0,grossWin=0,grossLoss=0,wins=0,returnSum=0;
      for (const trade of orderedItems) {
        equity *= 1+trade.netReturn;
        peak=Math.max(peak,equity);
        maxDrawdown=Math.max(maxDrawdown,peak>0?(peak-equity)/peak:0);
        returnSum+=trade.netReturn;
        if(trade.netReturn>0){wins++;grossWin+=trade.netReturn;}else grossLoss+=Math.abs(trade.netReturn);
      }
      return {regime,trades:items.length,wins,winRate:items.length?wins/items.length:0,
        netReturn:equity-1,averageReturn:items.length?returnSum/items.length:0,
        profitFactor:grossLoss?grossWin/grossLoss:(grossWin?3:0),maxDrawdown};
    }).sort((a,b)=>a.regime.localeCompare(b.regime));
    const qualified=regimes.filter(item=>item.trades>=minimumTrades);
    const ready=qualified.length>=2;
    const passed=invalidTrades===0&&ready&&qualified.every(item=>item.netReturn>0&&item.profitFactor>=1.05&&item.maxDrawdown<=0.05);
    return {ready,passed,minimumTrades,representedRegimes:qualified.length,invalidTrades,
      reason:invalidTrades?"Geçersiz veya imkânsız getiri içeren rejim kayıtları var":
        (!ready?"En az iki piyasa rejiminde yeterli bağımsız işlem örneği yok":
          (passed?"Yeterli örnek bulunan piyasa rejimlerinde net performans ve risk eşikleri geçti":
            "En az bir piyasa rejiminde net getiri, kâr faktörü veya düşüş sınırı başarısız")),
      regimes};
  }
  function summarizeStrategyOutcomes(history, minimumTrades = 10, minimumRegimeTrades = 5) {
    const groups = new Map();
    (Array.isArray(history)?history:[]).forEach((trade,index) => {
      if (!trade || !Number.isFinite(Number(trade.net))) return;
      const strategyId = typeof trade.strategyId === "string" && trade.strategyId ? trade.strategyId : "unattributed";
      const kind = trade.kind === "spot" || trade.kind === "futures" ? trade.kind : "unknown";
      const key = strategyId + "|" + kind;
      if (!groups.has(key)) groups.set(key,{strategyId,kind,trades:[]});
      groups.get(key).trades.push({...trade,_sourceIndex:index});
    });
    const summarize = (items, minTrades) => {
      const ordered = [...items].sort((a,b) => {
        const at=Date.parse(a.closed||""); const bt=Date.parse(b.closed||"");
        return (Number.isFinite(at)?at:a._sourceIndex)-(Number.isFinite(bt)?bt:b._sourceIndex);
      });
      let net=0,gross=0,fees=0,executionCosts=0,funding=0,wins=0,gain=0,loss=0;
      let curve=1,peak=1,maxDrawdown=0,returnSum=0,returnCount=0;
      for (const trade of ordered) {
        const value=Number(trade.net); net+=value;
        gross+=Number(trade.gross)||0; fees+=Number(trade.fees)||0;
        executionCosts+=Number(trade.executionCosts)||0; funding+=Number(trade.fundingPaid)||0;
        if(value>0){wins++;gain+=value;}else if(value<0)loss+=Math.abs(value);
        const pct=Number.isFinite(Number(trade.returnPct))?Number(trade.returnPct):
          (Number(trade.notional)>0?value/Number(trade.notional):NaN);
        if(Number.isFinite(pct)&&pct>=-1){curve*=1+pct;peak=Math.max(peak,curve);maxDrawdown=Math.max(maxDrawdown,peak>0?(peak-curve)/peak:0);returnSum+=pct;returnCount++;}
      }
      const notional=ordered.reduce((sum,t)=>sum+(Number(t.notional)>0?Number(t.notional):0),0);
      return {trades:ordered.length,net,gross,fees,executionCosts,funding,
        winRate:ordered.length?wins/ordered.length:0,profitFactor:loss?gain/loss:(gain?Infinity:0),
        averageReturn:returnCount?returnSum/returnCount:0,compoundedReturn:curve-1,
        maxDrawdown,costDragBps:notional?(fees+executionCosts+funding)/notional*10000:0,
        sampleReady:ordered.length>=minTrades};
    };
    return [...groups.values()].map(group=>{
      const summary=summarize(group.trades,minimumTrades);
      const regimeGroups=new Map();
      for(const trade of group.trades){
        const regime=["bull_trend","bear_trend","range"].includes(trade.regime)?trade.regime:"unknown";
        if(!regimeGroups.has(regime))regimeGroups.set(regime,[]);
        regimeGroups.get(regime).push(trade);
      }
      const regimes=[...regimeGroups.entries()].map(([regime,items])=>({regime,...summarize(items,minimumRegimeTrades)}));
      const passed=summary.sampleReady&&summary.net>0&&summary.averageReturn>0&&
        summary.profitFactor>=1.1&&summary.maxDrawdown<=0.05;
      return {strategyId:group.strategyId,kind:group.kind,...summary,passed,regimes};
    }).sort((a,b)=>(Number(b.sampleReady)-Number(a.sampleReady))||
      (b.net-a.net)||b.trades-a.trades);
  }
  function evaluateForwardEvidence(trades, startedAt, now = Date.now(), options = {}) {
    const minimumTrades = Number.isInteger(options.minimumTrades) ? options.minimumTrades : 100;
    const minimumDays = Number.isFinite(options.minimumDays) ? options.minimumDays : 90;
    const minimumProfitFactor = Number.isFinite(options.minimumProfitFactor) ? options.minimumProfitFactor : 1.2;
    const maximumDrawdown = Number.isFinite(options.maximumDrawdown) ? options.maximumDrawdown : 0.10;
    const start = Date.parse(startedAt || "");
    const validWindow = Number.isFinite(start) && Number.isFinite(now) && start <= now;
    const elapsedDays = validWindow ? (now-start)/86400000 : 0;
    const markets = {};
    // Position IDs identify a completed position globally, not independently per market.
    const inWindowClosed = (Array.isArray(trades)?trades:[]).filter(t=>{
      if(!t||t.positionClosed!==true||!["spot","futures"].includes(t.kind))return false;
      const closedAt=Date.parse(t.closed||"");
      return !Number.isFinite(closedAt)||!validWindow||(closedAt>=start&&closedAt<=now);
    });
    const positionIdMarkets = new Map();
    for(const trade of inWindowClosed) if(typeof trade.positionId==="string"&&trade.positionId.trim()){
      const id=trade.positionId.trim();
      if(!positionIdMarkets.has(id))positionIdMarkets.set(id,new Set());
      positionIdMarkets.get(id).add(trade.kind);
    }
    const crossMarketPositionIds = new Set([...positionIdMarkets]
      .filter(([,kinds])=>kinds.size>1).map(([id])=>id));
    for (const kind of ["spot","futures"]) {
      const isFiniteEvidenceNumber=value=>value!==null&&value!==undefined&&
        !(typeof value==="string"&&value.trim()==="")&&Number.isFinite(Number(value));
      const marketTrades=(Array.isArray(trades)?trades:[]).filter(t=>t&&t.kind===kind&&t.positionClosed===true);
      const candidates=marketTrades.filter(t=>{
        const closedAt=Date.parse(t.closed||"");
        return !Number.isFinite(closedAt)||!validWindow||(closedAt>=start&&closedAt<=now);
      });
      const seenRecords=new Set();
      const duplicates=new Set(candidates.filter(trade=>
        typeof trade.positionId==="string"&&crossMarketPositionIds.has(trade.positionId.trim())));
      for(const trade of candidates){
        const normalizedPositionId=typeof trade.positionId==="string"?trade.positionId.trim():"";
        const identity=normalizedPositionId||JSON.stringify([
          trade.kind,trade.symbol,trade.side,trade.opened,trade.closed,trade.net,trade.returnPct
        ]);
        if(seenRecords.has(identity))duplicates.add(trade);
        else seenRecords.add(identity);
      }
      const costFields=["gross","fees","executionCosts","fundingPaid"];
      const costLedgerValid=t=>{
        const hasBreakdown=costFields.some(field=>Object.prototype.hasOwnProperty.call(t,field));
        if(!hasBreakdown)return true; // Legacy records without a cost ledger remain readable.
        if(!costFields.every(field=>isFiniteEvidenceNumber(t[field])))return false;
        const gross=Number(t.gross),fees=Number(t.fees),executionCosts=Number(t.executionCosts);
        const fundingPaid=Number(t.fundingPaid),net=Number(t.net),notional=Number(t.notional);
        if(fees<0||executionCosts<0||!isFiniteEvidenceNumber(t.notional)||notional<=0)return false;
        const ledgerNet=gross-fees-executionCosts-fundingPaid;
        const tolerance=1e-8*Math.max(1,Math.abs(ledgerNet),Math.abs(net));
        // Liquidation records may cap losses below the raw ledger result, but never exceed it.
        return Number.isFinite(ledgerNet)&&net<=ledgerNet+tolerance&&
          Math.abs(Number(t.returnPct)-net/notional)<=1e-8*Math.max(1,Math.abs(net/notional));
      };
      const realizedStateValid=t=>!Object.prototype.hasOwnProperty.call(t,"unrealized")||
        (isFiniteEvidenceNumber(t.unrealized)&&Math.abs(Number(t.unrealized))<=1e-10);
      const closeExecutionValid=t=>{
        const priceFields=["entry","entryFill","exitReference","exit","qty","notional"];
        if(!priceFields.slice(0,-1).some(field=>Object.prototype.hasOwnProperty.call(t,field)))return true;
        if(!priceFields.every(field=>isFiniteEvidenceNumber(t[field]))||
          !["LONG","SHORT"].includes(t.side)||priceFields.some(field=>Number(t[field])<=0))return false;
        const openedAt=Date.parse(t.opened||""),closedAt=Date.parse(t.closed||"");
        if(!Number.isFinite(openedAt)||!Number.isFinite(closedAt)||closedAt<=openedAt)return false;
        // Quote notional per unit must remain close to the recorded reference entry price.
        // A 5% band accommodates simulated spread/impact while rejecting unit/scale mismatches.
        const unitNotional=Number(t.notional)/Number(t.qty);
        const referenceEntry=Number(t.entry);
        if(Math.abs(unitNotional-referenceEntry)>0.05*referenceEntry)return false;
        const direction=t.side==="LONG"?1:-1;
        const expectedRealized=(Number(t.exit)-Number(t.entryFill))*Number(t.qty)*direction;
        const expectedGross=(Number(t.exitReference)-Number(t.entry))*Number(t.qty)*direction;
        const closeTolerance=1e-8*Math.max(1,Math.abs(expectedRealized),Math.abs(expectedGross));
        return isFiniteEvidenceNumber(t.realizedGross)&&
          Math.abs(Number(t.realizedGross)-expectedRealized)<=closeTolerance&&
          Math.abs(Number(t.gross)-expectedGross)<=closeTolerance;
      };
      const invalidRecords=candidates.filter(t=>duplicates.has(t)||!Number.isFinite(Date.parse(t.closed||""))||
        !isFiniteEvidenceNumber(t.net)||!isFiniteEvidenceNumber(t.returnPct)||Number(t.returnPct)<=-1||
        !realizedStateValid(t)||!closeExecutionValid(t)||!costLedgerValid(t)).length;
      const rows=candidates.filter(t=>!duplicates.has(t)&&Number.isFinite(Date.parse(t.closed||""))&&
        isFiniteEvidenceNumber(t.net)&&isFiniteEvidenceNumber(t.returnPct)&&Number(t.returnPct)>-1&&
        realizedStateValid(t)&&closeExecutionValid(t)&&costLedgerValid(t))
        .sort((a,b)=>Date.parse(a.closed)-Date.parse(b.closed)||
          (a.positionId?String(a.positionId):JSON.stringify([a.kind,a.symbol,a.side,a.opened,a.closed,a.net,a.returnPct]))
            .localeCompare(b.positionId?String(b.positionId):JSON.stringify([b.kind,b.symbol,b.side,b.opened,b.closed,b.net,b.returnPct])));
      let net=0,gains=0,losses=0,wins=0,lossTrades=0,breakevenTrades=0;
      let consecutiveLosses=0,maxConsecutiveLosses=0;
      let curve=1,peak=1,drawdown=0,returnSum=0,returnSquares=0,downsideSquares=0;
      for(const trade of rows){
        const value=Number(trade.net);net+=value;
        if(value>0){gains+=value;wins++;consecutiveLosses=0;}
        else if(value<0){losses+=Math.abs(value);lossTrades++;consecutiveLosses++;maxConsecutiveLosses=Math.max(maxConsecutiveLosses,consecutiveLosses);}
        else {breakevenTrades++;consecutiveLosses=0;}
        const pct=Number(trade.returnPct);
        returnSum+=pct;returnSquares+=pct*pct;
        if(pct<0)downsideSquares+=pct*pct;
        curve*=1+pct;peak=Math.max(peak,curve);
        drawdown=Math.max(drawdown,peak>0?(peak-curve)/peak:0);
      }
      const meanReturnPct=rows.length?returnSum/rows.length:0;
      const returnVariance=rows.length?Math.max(0,returnSquares/rows.length-meanReturnPct*meanReturnPct):0;
      const returnVolatility=Math.sqrt(returnVariance);
      const downsideDeviation=rows.length?Math.sqrt(downsideSquares/rows.length):0;
      const sharpeRatio=returnVolatility>0?meanReturnPct/returnVolatility:(meanReturnPct>0?Infinity:0);
      const sortinoRatio=downsideDeviation>0?meanReturnPct/downsideDeviation:(meanReturnPct>0?Infinity:0);
      const returnToDrawdown=drawdown>0?meanReturnPct/drawdown:(meanReturnPct>0?Infinity:0);
      const winRate=rows.length?wins/rows.length:0;
      const averageWin=wins?gains/wins:0;
      const averageLoss=lossTrades?losses/lossTrades:0;
      const winLossRatio=averageLoss>0?averageWin/averageLoss:(averageWin>0?Infinity:0);
      const expectancy=rows.length?net/rows.length:0;
      const componentExpectancy=winRate*averageWin-(rows.length?lossTrades/rows.length:0)*averageLoss;
      const profitFactor=losses?gains/losses:(gains?Infinity:0);
      const aggregateValid=[net,gains,losses,curve,peak,drawdown,returnSum,returnSquares,downsideSquares,
        meanReturnPct,returnVariance,returnVolatility,downsideDeviation,winRate,averageWin,averageLoss,
        expectancy,componentExpectancy].every(Number.isFinite)&&
        (losses===0||Number.isFinite(profitFactor))&&
        (averageLoss===0||Number.isFinite(winLossRatio))&&
        (returnVolatility===0||Number.isFinite(sharpeRatio))&&
        (downsideDeviation===0||Number.isFinite(sortinoRatio))&&
        (drawdown===0||Number.isFinite(returnToDrawdown))&&
        Math.abs(expectancy-componentExpectancy)<=1e-10*Math.max(1,Math.abs(expectancy));
      const integrityIssues=invalidRecords+(aggregateValid?0:1);
      const enough=rows.length>=minimumTrades&&elapsedDays>=minimumDays;
      const passed=enough&&integrityIssues===0&&net>0&&profitFactor>=minimumProfitFactor&&drawdown<=maximumDrawdown;
      markets[kind]={trades:rows.length,candidateTrades:candidates.length,invalidRecords:integrityIssues,
        wins,losses:lossTrades,breakevenTrades,winRate,averageWin,averageLoss,winLossRatio,expectancy,maxConsecutiveLosses,
        meanReturnPct,returnVolatility,sharpeRatio,downsideDeviation,sortinoRatio,returnToDrawdown,
        net:Number.isFinite(net)?net:null,profitFactor,drawdown:Number.isFinite(drawdown)?drawdown:null,
        sampleReady:enough&&integrityIssues===0,passed};
    }
    // Count every in-window record toward sample maturity, including malformed records.
    // Integrity failures then produce a failed result instead of being hidden as missing sample size.
    const unsupportedMarketRecords=(Array.isArray(trades)?trades:[]).filter(t=>{
      if(!t||t.positionClosed!==true||t.kind==="spot"||t.kind==="futures")return false;
      const closedAt=Date.parse(t.closed||"");
      return !Number.isFinite(closedAt)||!validWindow||(closedAt>=start&&closedAt<=now);
    }).length;
    const ready=validWindow&&elapsedDays>=minimumDays&&
      markets.spot.candidateTrades>=minimumTrades&&markets.futures.candidateTrades>=minimumTrades;
    const passed=ready&&unsupportedMarketRecords===0&&markets.spot.passed&&markets.futures.passed;
    return {status:passed?"passed":ready?"failed":"insufficient_data",passed,ready,
      elapsedDays,minimumDays,minimumTrades,minimumProfitFactor,maximumDrawdown,unsupportedMarketRecords,markets,
      reason:passed?"Her iki piyasa türü de ileri dönem net performans eşiklerini geçti":
        ready&&unsupportedMarketRecords?"Desteklenmeyen piyasa türüne ait kapanmış kayıtlar kanıt bütünlüğünü bozdu":
        ready?"Yeterli ileri dönem örneklemi var ancak en az bir piyasa türü kârlılık/risk eşiklerini geçemedi":
        "Gerçek piyasa kârlılığı henüz kanıtlanamaz: en az 90 gün ve hem Spot hem Futures için 100 kapanmış işlem gerekli"};
  }
  function backtest(input, cfg, kind, tradeStartIndex = cfg.slow + 16, fundingEvents = [], costOptions = {}) {
    costOptions = costOptions && typeof costOptions === "object" && !Array.isArray(costOptions) ? costOptions : {};
    const feeRate = Number.isFinite(costOptions.feeRate) && costOptions.feeRate >= 0 ? costOptions.feeRate : FEE;
    const slippageRate = Number.isFinite(costOptions.slippageRate) && costOptions.slippageRate >= 0 ? costOptions.slippageRate : SLIP;
    const configuredSpreadRate = Number.isFinite(costOptions.spreadRate) && costOptions.spreadRate >= 0 ? costOptions.spreadRate : 0;
    const spreadMultiplier = Number.isFinite(costOptions.spreadMultiplier) && costOptions.spreadMultiplier >= 0 ? costOptions.spreadMultiplier : 1;
    const impactCoefficient = Number.isFinite(costOptions.impactCoefficientBps) && costOptions.impactCoefficientBps >= 0 ? costOptions.impactCoefficientBps / 10000 : 0;
    const orderNotionalQuote = Number.isFinite(costOptions.orderNotionalQuote) && costOptions.orderNotionalQuote > 0 ? costOptions.orderNotionalQuote : 0;
    const maxImpactRate = Number.isFinite(costOptions.maxImpactRate) && costOptions.maxImpactRate >= 0 ? costOptions.maxImpactRate : 0.02;
    const executionCostRate = bar => {
      const spread = (Number.isFinite(bar.bidAskSpreadRate) ? bar.bidAskSpreadRate : configuredSpreadRate) * spreadMultiplier;
      const participation = orderNotionalQuote > 0 && Number.isFinite(bar.quoteVolume) && bar.quoteVolume > 0
        ? Math.min(1, orderNotionalQuote / bar.quoteVolume) : 0;
      const impact = Math.min(maxImpactRate, impactCoefficient * Math.sqrt(participation));
      return Math.max(0, spread / 2 + impact);
    };
    const bars = normalizeBars(input), closes = bars.map(x => x.close);
    let cachedExecutionCostBar = null, cachedExecutionCostRate = 0;
    function barExecutionCost(bar) {
      if (cachedExecutionCostBar !== bar) {
        cachedExecutionCostBar = bar;
        cachedExecutionCostRate = executionCostRate(bar);
      }
      return cachedExecutionCostRate;
    }
    // Resolve duplicate funding timestamps deterministically, matching costStressTest.
    const orderedFundingEvents = normalizeFundingEvents(fundingEvents);
    let cash = 1, peak = 1, maxDD = 0, position = null, trades = [];
    let grossWin = 0, grossLoss = 0, wins = 0, lastClosedAt = -Infinity, fundingCursor = 0;
    function finish(exitRaw, reason, exitBar) {
      const exitTime = exitBar.time;
      const direction = position.side === "LONG" ? 1 : -1;
      const exitCost = slippageRate + barExecutionCost(exitBar);
      const exit = exitRaw * (position.side === "LONG" ? 1 - exitCost : 1 + exitCost);
      const netReturn = (exit - position.entry) / position.entry * direction -
        feeRate - (exit / position.entry) * feeRate - position.fundingCostPct;
      cash *= 1 + netReturn;
      trades.push({ side:position.side, entry:position.entry, exit, netReturn, reason,
        openedAt:position.openedAt, closedAt:exitTime, fundingCostPct:position.fundingCostPct, regime:position.regime });
      if (netReturn > 0) { wins++; grossWin += netReturn; } else grossLoss += Math.abs(netReturn);
      position = null;
      lastClosedAt = exitTime;
    }
    const start = Math.max(cfg.slow + 16, tradeStartIndex);
    for (let i = start; i < bars.length; i++) {
      const bar = bars[i];
      let closedThisBar = false;
      if (position) {
        if (kind === "futures" && Array.isArray(fundingEvents)) {
          while (fundingCursor < orderedFundingEvents.length &&
              orderedFundingEvents[fundingCursor].time <= bar.time + CANDLE_MS_FOR_TEST) {
            const event = orderedFundingEvents[fundingCursor++];
            if (event.time > position.lastFundingTime) {
              position.fundingCostPct += event.rate * (position.side === "LONG" ? 1 : -1);
              position.lastFundingTime = event.time;
            }
          }
        }
        const long = position.side === "LONG";
        const stopHit = long ? bar.low <= position.stop : bar.high >= position.stop;
        const takeHit = long ? bar.high >= position.take : bar.low <= position.take;
        if (stopHit) {
          finish(position.stop, "stop", bar);
          closedThisBar = true;
        } else if (takeHit) {
          finish(position.take, "take", bar);
          closedThisBar = true;
        } else if (i - position.openIndex >= 12) {
          const estimate = (bar.close * (long ? 1 - slippageRate - barExecutionCost(bar) : 1 + slippageRate + barExecutionCost(bar)) - position.entry) /
            position.entry * (long ? 1 : -1) - feeRate - feeRate * bar.close / position.entry -
            position.fundingCostPct;
          if (estimate >= 0) {
            finish(bar.close, "time", bar);
            closedThisBar = true;
          }
        }
      }
      if (!position && !closedThisBar && i > 0 && bar.time - lastClosedAt > CANDLE_MS_FOR_TEST) {
        const profile = riskProfile(closes, i);
        const regime = classifyMarketRegimeRange(closes, i);
        // Do not enter on the first candle that changes the trailing regime classification.
        const regimeStable = isRegimeStableRange(closes, i);
        const side = profile.tooVolatile || !regimeStable ? null : signalAt(closes, i - 1, cfg, kind);
        if (side) {
          const rawEntry = bar.open;
          const entryCost = slippageRate + barExecutionCost(bar);
          const entry = rawEntry * (side === "LONG" ? 1 + entryCost : 1 - entryCost);
          const stopPct = profile.stopPct, takePct = profile.takePct;
          position = { side, entry, stop:entry * (side === "LONG" ? 1 - stopPct : 1 + stopPct),
            take:entry * (side === "LONG" ? 1 + takePct : 1 - takePct),
            openIndex:i, openedAt:bar.time, lastFundingTime:bar.time, fundingCostPct:0, regime };
          // Funding events are sorted; seek once at entry, then advance monotonically per bar.
          fundingCursor = 0;
          while (fundingCursor < orderedFundingEvents.length &&
              orderedFundingEvents[fundingCursor].time <= bar.time) fundingCursor++;
          const long = side === "LONG";
          const stopHit = long ? bar.low <= position.stop : bar.high >= position.stop;
          const takeHit = long ? bar.high >= position.take : bar.low <= position.take;
          if (stopHit) { finish(position.stop, "stop", bar.time); closedThisBar = true; }
          else if (takeHit) { finish(position.take, "take", bar.time); closedThisBar = true; }
        }
      }
      const marked = position
        ? cash * (1 + (bar.close * (position.side === "LONG" ? 1 - slippageRate - barExecutionCost(bar) : 1 + slippageRate + barExecutionCost(bar)) - position.entry) / position.entry *
            (position.side === "LONG" ? 1 : -1) - feeRate - (bar.close / position.entry) * feeRate -
            position.fundingCostPct)
        : cash;
      peak = Math.max(peak, marked);
      maxDD = Math.max(maxDD, peak > 0 ? (peak - marked) / peak : 0);
    }
    if (position && bars.length) finish(bars[bars.length - 1].close, "data_end", bars[bars.length - 1]);
    peak = Math.max(peak, cash);
    maxDD = Math.max(maxDD, peak > 0 ? (peak - cash) / peak : 0);
    
    const netReturn = cash - 1;
    const profitFactor = grossLoss ? grossWin / grossLoss : (grossWin ? 3 : 0);
    const score = trades.length < 3 ? -Infinity : netReturn * 100 + Math.min(profitFactor, 3) * 1.5 - maxDD * 80;
    return { id:cfg.id, trades:trades.length, wins, winRate:trades.length?wins/trades.length:0,
      netReturn, profitFactor, maxDrawdown:maxDD, score, tradeDetails:trades };
  }
  function costStressTest(input, cfg, kind, options = {}) {
    // Treat malformed public options as omitted configuration, matching backtest().
    options = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    const bars = normalizeBars(input);
    const fundingEvents = normalizeFundingEvents(options.fundingEvents);
    const baseFee = Number.isFinite(options.feeRate) && options.feeRate >= 0 ? options.feeRate : FEE;
    const baseSlip = Number.isFinite(options.slippageRate) && options.slippageRate >= 0 ? options.slippageRate : SLIP;
    const start = Number.isInteger(options.tradeStartIndex) ? options.tradeStartIndex : cfg.slow + 16;
    const scenarios = [
      {id:"base",feeMultiplier:1,slippageMultiplier:1,spreadMultiplier:1,impactMultiplier:1,fundingMultiplier:1},
      {id:"moderate_cost",feeMultiplier:1.5,slippageMultiplier:1.5,spreadMultiplier:1.5,impactMultiplier:1.5,fundingMultiplier:1},
      {id:"severe_cost",feeMultiplier:2,slippageMultiplier:2,spreadMultiplier:2,impactMultiplier:2,fundingMultiplier:1},
      ...(kind === "futures" && fundingEvents.length ? [{id:"funding_2x",feeMultiplier:1.5,slippageMultiplier:1.5,spreadMultiplier:1.5,impactMultiplier:1.5,fundingMultiplier:2}] : [])
    ];
    const results = scenarios.map(scenario => {
      const stressedFunding = scenario.fundingMultiplier === 1 ? fundingEvents :
        fundingEvents.map(event => ({...event,rate:event.rate*scenario.fundingMultiplier}));
      const baseSpreadRate = Number.isFinite(options.spreadRate)&&options.spreadRate>=0?options.spreadRate:0;
      const impactCoefficientBps = (Number.isFinite(options.impactCoefficientBps)&&options.impactCoefficientBps>=0?options.impactCoefficientBps:0)*scenario.impactMultiplier;
      const stats = backtest(bars,cfg,kind,start,stressedFunding,{feeRate:baseFee*scenario.feeMultiplier,slippageRate:baseSlip*scenario.slippageMultiplier,
        spreadRate:baseSpreadRate,spreadMultiplier:scenario.spreadMultiplier,impactCoefficientBps,orderNotionalQuote:options.orderNotionalQuote,maxImpactRate:options.maxImpactRate});
      return {id:scenario.id,feeRate:baseFee*scenario.feeMultiplier,slippageRate:baseSlip*scenario.slippageMultiplier,
        spreadRate:baseSpreadRate*scenario.spreadMultiplier,spreadMultiplier:scenario.spreadMultiplier,impactCoefficientBps,fundingMultiplier:scenario.fundingMultiplier,trades:stats.trades,netReturn:stats.netReturn,
        profitFactor:stats.profitFactor,maxDrawdown:stats.maxDrawdown};
    });
    const base=results[0], moderate=results[1];
    const fundingStress=results.find(result=>result.id==="funding_2x")||null;
    const fundingStressPass=kind!=="futures"||!options.requireFundingData||
      (!!fundingStress&&fundingStress.trades>=5&&fundingStress.netReturn>0&&fundingStress.profitFactor>=1.05&&fundingStress.maxDrawdown<=0.05);
    let quoteVolumeCount=0,historicalSpreadCount=0;
    for(const bar of bars){
      if(Number.isFinite(bar.quoteVolume)&&bar.quoteVolume>0)quoteVolumeCount++;
      if(Number.isFinite(bar.bidAskSpreadRate))historicalSpreadCount++;
    }
    const quoteVolumeCoverage=bars.length?quoteVolumeCount/bars.length:0;
    const historicalSpreadCoverage=bars.length?historicalSpreadCount/bars.length:0;
    const spreadDataProvided=historicalSpreadCoverage>0||(Number.isFinite(options.spreadRate)&&options.spreadRate>=0);
    const marketImpactTested=Number.isFinite(options.orderNotionalQuote)&&options.orderNotionalQuote>0&&Number.isFinite(options.impactCoefficientBps)&&quoteVolumeCoverage>=0.8;
    const spreadSource=historicalSpreadCoverage===1?"historical_candle_data":(historicalSpreadCoverage>0&&Number.isFinite(options.spreadRate)?"mixed_historical_and_snapshot_proxy":(historicalSpreadCoverage>0?"partial_historical_candle_data":((Number.isFinite(options.spreadRate)&&options.spreadRate>=0)?"current_snapshot_proxy":"not_provided")));
    const fundingDataPass=kind!=="futures"||!options.requireFundingData||fundingEvents.length>=2;
    const liquidityDataPass=!options.requireLiquidityImpact||(marketImpactTested&&spreadDataProvided);
    const executionDataPass=liquidityDataPass&&fundingDataPass;
    const passed=bars.length>=300&&base.trades>=5&&moderate.trades>=5&&base.netReturn>0&&moderate.netReturn>0&&base.maxDrawdown<=0.05&&moderate.maxDrawdown<=0.05&&moderate.profitFactor>=1.05&&executionDataPass&&fundingStressPass;
    return {ready:bars.length>=300,passed,reason:!fundingDataPass?"Vadeli işlem fonlama geçmişi yetersiz":(!fundingStressPass?"İki kat fonlama maliyeti stresinde strateji yeterli sonucu koruyamadı":(!liquidityDataPass?"Spread veya kotasyon hacmi kapsamı gerçekçi yürütme maliyeti doğrulaması için yetersiz":(passed?"Temel ve orta maliyet senaryolarında pozitif net getiri ve risk sınırı korundu":"Maliyet stresinde yeterli işlem, pozitif net getiri veya risk koşulu sağlanmadı"))),
      assumptions:{baseFeeRate:baseFee,baseSlippageRate:baseSlip,fundingEventsProvided:fundingEvents.length,fundingStressTested:kind==="futures"&&fundingEvents.length>0,spreadDataProvided,quoteVolumeCoverage,marketImpactTested,historicalSpreadCoverage,spreadSource,requireLiquidityImpact:!!options.requireLiquidityImpact,requireFundingData:!!options.requireFundingData,fundingDataPass,fundingStressPass},scenarios:results};
  }
  const CANDLE_MS_FOR_TEST = 5 * 60 * 1000;
  function entryContextAt(bars, index, side) {
    const closes = bars.slice(0, index).map(x => x.close);
    const fast = ema(closes.slice(-80), 20), slow = ema(closes.slice(-100), 50);
    const trendStrength = fast && slow ? (fast - slow) / slow : 0;
    const profile = riskProfile(closes);
    const rv = rsi(closes);
    const volatilityPct = profile.volatility || 0;
    return {
      side,
      trendBucket:Math.abs(trendStrength) < 0.0005 ? "flat" : Math.abs(trendStrength) < 0.002 ? "weak" : "strong",
      volatilityBucket:volatilityPct < 0.001 ? "low" : volatilityPct < 0.003 ? "normal" : "high",
      rsiBucket:rv < 40 ? "low" : rv > 60 ? "high" : "mid"
    };
  }
  function patternKey(context) {
    return [context.side, context.trendBucket, context.volatilityBucket, context.rsiBucket].join("|");
  }
  function buildLossPatterns(trades, bars, prepared = null) {
    const normalized = prepared && prepared.bars === bars ? bars : normalizeBars(bars);
    const indexByTime = prepared && prepared.bars === bars
      ? prepared.indexByTime : new Map(normalized.map((bar, index) => [bar.time, index]));
    const groups = new Map();
    for (const trade of Array.isArray(trades) ? trades : []) {
      const index = indexByTime.get(trade.openedAt);
      if (!Number.isInteger(index) || index < 100) continue;
      const context = entryContextAt(normalized, index, trade.side);
      const key = patternKey(context);
      if (!groups.has(key)) groups.set(key, { key, context, trades:0, losses:0, wins:0, netReturn:0 });
      const group = groups.get(key);
      group.trades++;
      group.netReturn += trade.netReturn;
      if (trade.netReturn < 0) group.losses++; else group.wins++;
    }
    return [...groups.values()].map(group => ({
      ...group,
      lossRate:group.trades ? group.losses / group.trades : 0,
      averageReturn:group.trades ? group.netReturn / group.trades : 0,
      blocked:group.trades >= 4 && group.losses / group.trades >= 0.6
    })).sort((a,b) => b.lossRate - a.lossRate || b.trades - a.trades);
  }
  function historicalLossResearch(bars, cfg, kind, fundingEvents = []) {
    const normalized = normalizeBars(bars);
    const split = Math.floor(normalized.length * 0.6);
    const training = normalized.slice(0, split);
    const stats = backtest(training, cfg, kind, cfg.slow + 16, fundingEvents);
    const patterns = buildLossPatterns(stats.tradeDetails, training);
    return {
      trades:stats.trades, losses:stats.trades - stats.wins, netReturn:stats.netReturn,
      patterns, blockedPatterns:patterns.filter(x => x.blocked)
    };
  }
  function recentUniqueOutcomes(tradeHistory, kind, strategyId, targetSymbol) {
    if (!Array.isArray(tradeHistory)) return [];
    const normalizedTarget = targetSymbol
      ? String(targetSymbol).trim().toUpperCase() : null;
    const latestByKey = new Map();
    for (const trade of tradeHistory) {
      if (!trade || trade.kind !== kind || trade.strategyId !== strategyId ||
          (normalizedTarget && (typeof trade.symbol !== "string" ||
            trade.symbol.trim().toUpperCase() !== normalizedTarget)) ||
          !Number.isFinite(trade.returnPct) || trade.returnPct < -1 ||
          typeof trade.closed !== "string") continue;
      const closedTime = Date.parse(trade.closed);
      if (!Number.isFinite(closedTime)) continue;
      const key = trade.id != null ? String(trade.id) : JSON.stringify([
        typeof trade.symbol === "string" ? trade.symbol.trim().toUpperCase() : trade.symbol,
        trade.kind, typeof trade.side === "string" ? trade.side.trim().toUpperCase() : trade.side,
        trade.strategyId, trade.opened, trade.closed, trade.qty, trade.entryFill ?? trade.entry, trade.exit
      ]);
      const previous = latestByKey.get(key);
      if (!previous || closedTime > previous.closedTime) {
        latestByKey.set(key, { trade, closedTime });
      }
    }
    // Keep only the newest 20 outcomes in order; avoid sorting the full history.
    const recent = [];
    for (const outcome of latestByKey.values()) {
      let index = 0;
      while (index < recent.length && recent[index].closedTime >= outcome.closedTime) index++;
      if (index >= 20) continue;
      recent.splice(index, 0, outcome);
      if (recent.length > 20) recent.pop();
    }
    return recent.map(outcome => outcome.trade);
  }


  function indexRecentUniqueOutcomes(tradeHistory, kind, targetSymbol) {
    const indexed = new Map();
    if (!Array.isArray(tradeHistory)) return indexed;
    const normalizedTarget = targetSymbol ? String(targetSymbol).trim().toUpperCase() : null;
    for (const trade of tradeHistory) {
      if (!trade || trade.kind !== kind || typeof trade.strategyId !== "string" ||
          (normalizedTarget && (typeof trade.symbol !== "string" ||
            trade.symbol.trim().toUpperCase() !== normalizedTarget)) ||
          !Number.isFinite(trade.returnPct) || trade.returnPct < -1 ||
          typeof trade.closed !== "string") continue;
      const closedTime = Date.parse(trade.closed);
      if (!Number.isFinite(closedTime)) continue;
      const key = trade.id != null ? String(trade.id) : JSON.stringify([
        typeof trade.symbol === "string" ? trade.symbol.trim().toUpperCase() : trade.symbol,
        trade.kind, typeof trade.side === "string" ? trade.side.trim().toUpperCase() : trade.side,
        trade.strategyId, trade.opened, trade.closed, trade.qty, trade.entryFill ?? trade.entry, trade.exit
      ]);
      let latestByKey = indexed.get(trade.strategyId);
      if (!latestByKey) {
        latestByKey = new Map();
        indexed.set(trade.strategyId, latestByKey);
      }
      const previous = latestByKey.get(key);
      if (!previous || closedTime > previous.closedTime) latestByKey.set(key, {trade,closedTime});
    }
    for (const [strategyId, latestByKey] of indexed) {
      const recent = [];
      for (const outcome of latestByKey.values()) {
        let index = 0;
        while (index < recent.length && recent[index].closedTime >= outcome.closedTime) index++;
        if (index >= 20) continue;
        recent.splice(index,0,outcome);
        if (recent.length > 20) recent.pop();
      }
      indexed.set(strategyId,recent.map(outcome=>outcome.trade));
    }
    return indexed;
  }

  function selectTrainingCandidate(ranked, fallbackFast = 9) {
    const eligible = (Array.isArray(ranked) ? ranked : [])
      .filter(candidate => candidate && candidate.cfg && candidate.trainingStats &&
        candidate.trainingStats.trades >= MIN_TRAINING_TRADES && Number.isFinite(candidate.score))
      .sort((a,b) => b.score - a.score || String(a.cfg.id).localeCompare(String(b.cfg.id)));
    const candidates = Array.isArray(ranked) ? ranked : [];
    const fallback = candidates.find(candidate => candidate && candidate.cfg && candidate.cfg.fast === fallbackFast) ||
      candidates[0] || null;
    return { candidate:eligible[0] || fallback, eligibleCount:eligible.length };
  }

  function analyze(input, kind, tradeHistory = [], fundingEvents = [], costOptions = {}, targetSymbol = null) {
    const sample = normalizeBars(input).slice(-MAX_RESEARCH_CANDLES);
    if (sample.length < MIN_RESEARCH_CANDLES) return { ready:false, id:"Derin test için veri toplanıyor", side:null, trades:0, winRate:0, netReturn:0, maxDrawdown:0, sampleSize:sample.length, requiredSample:MIN_RESEARCH_CANDLES, researchCandidates:[] };
    const closes = sample.map(x => x.close);
    const split = Math.floor(sample.length * 0.6);
    // Share one training-window array across candidate backtests and loss-pattern analysis.
    const trainingSample = sample.slice(0, split);
    const trainingIndexByTime = new Map(trainingSample.map((bar, index) => [bar.time, index]));
    const trainingPatternContext = { bars:trainingSample, indexByTime:trainingIndexByTime };
    // Index historical outcomes once; avoid rescanning the full trade history for every config.
    const learningOutcomesByStrategy = indexRecentUniqueOutcomes(tradeHistory, kind, targetSymbol);
    const ranked = CONFIGS.map(cfg => {
      const trainingStats = backtest(trainingSample, cfg, kind, cfg.slow + 16, fundingEvents, costOptions);
      const historicalPatterns = buildLossPatterns(trainingStats.tradeDetails, trainingSample, trainingPatternContext);
      const blockedPatterns = [];
      for (const pattern of historicalPatterns) {
        if (pattern.blocked) blockedPatterns.push(pattern);
      }
      const historicalLearning = { trades:trainingStats.trades, losses:trainingStats.trades-trainingStats.wins,
        netReturn:trainingStats.netReturn, patterns:historicalPatterns, blockedPatterns };
      const outcomes = learningOutcomesByStrategy.get(cfg.id) || [];
      const learningAvgReturn = robustMean(outcomes, "returnPct");
      const learningConfidence = Math.min(1, outcomes.length / 20);
      const learningAdjustment = outcomes.length >= 5
        ? Math.max(-5, Math.min(5, learningAvgReturn * 100 * learningConfidence)) : 0;
      let recentLossStreak = 0;
      for (const trade of outcomes) {
        if (trade.returnPct >= 0) break;
        recentLossStreak++;
      }
      const learningStreakPenalty = Math.min(3, Math.max(0, recentLossStreak - 2) * 0.5);
      const lossPatternPenalty = historicalLearning.blockedPatterns.length * 2;
      return { cfg, trainingStats, historicalLearning, learningTrades:outcomes.length, learningAvgReturn, learningConfidence,
        learningAdjustment, recentLossStreak, learningStreakPenalty,
        lossPatternPenalty, score:trainingStats.score + learningAdjustment - learningStreakPenalty - lossPatternPenalty };
    }).sort((a,b)=>b.score-a.score || a.cfg.id.localeCompare(b.cfg.id));
    const trainingSelection = selectTrainingCandidate(ranked);
    const best = trainingSelection.candidate;
    const hasTrainingEvidence = trainingSelection.eligibleCount > 0 && Number.isFinite(best.score) &&
      best.trainingStats.netReturn > 0.001 && best.trainingStats.profitFactor >= 1.15 && best.trainingStats.maxDrawdown <= 0.04;
    const fallback = ranked.find(x => x.cfg.fast === 9) || ranked[0];
    const chosen = hasTrainingEvidence ? best : fallback;
    const cfg = chosen.cfg;
    const researchRankings=ranked.slice(0,8);
    if(!researchRankings.some(candidate=>candidate.cfg.id===cfg.id))researchRankings.push(chosen);
    const warmup = cfg.slow + 16;
    const validation = sample.slice(Math.max(0, split - warmup));
    const validationStart = Math.max(0, split - warmup);
    const validationStartTime = sample[split].time;
    const validationEndTime = sample[sample.length-1].time + CANDLE_MS_FOR_TEST;
    const validationFundingEvents = (Array.isArray(fundingEvents)?fundingEvents:[]).filter(event=>event&&Number.isFinite(event.time)&&event.time>=validationStartTime&&event.time<validationEndTime);
    const validationStats = backtest(validation, cfg, kind, split - validationStart, validationFundingEvents, costOptions);
    const regimePerformance = summarizeRegimePerformance(validationStats.tradeDetails,5);
    const costStress = costStressTest(validation, cfg, kind, {
      ...costOptions, tradeStartIndex:split-validationStart, fundingEvents:validationFundingEvents
    });
    const hasEvidence = hasTrainingEvidence && validationStats.trades >= MIN_VALIDATION_TRADES;
    const learningPass = chosen.learningTrades < 5 || chosen.learningAvgReturn > 0;
    const walkForward = walkForwardResearch(sample, kind, { fundingEvents, costOptions });
    const qualityPass = hasEvidence && validationStats.netReturn > 0.001 &&
      validationStats.profitFactor >= 1.25 && validationStats.maxDrawdown <= 0.035 && learningPass &&
      costStress.passed && walkForward.passed && regimePerformance.ready && regimePerformance.passed;
    const signalProfile = riskProfile(closes);
    const proposedSide = signalAt(closes, closes.length - 1, cfg, kind);
    const signalRsi = rsi(closes);
    const signalConfidence = proposedSide ? scoreSignalConfidence(proposedSide, signalRsi, cfg) : null;
    const confidencePass = signalConfidence !== null && signalConfidence >= 0.6;
    const currentContext = proposedSide ? entryContextAt(sample, sample.length, proposedSide) : null;
    const historicalLearning = chosen.historicalLearning;
    const matchingLossPattern = currentContext ? historicalLearning.blockedPatterns.find(p => p.key === patternKey(currentContext)) : null;
    const patternPass = !matchingLossPattern;
    return { ready:true, id:cfg.id, side:qualityPass && patternPass && confidencePass && !signalProfile.tooVolatile
        ? proposedSide : null,
      trades:validationStats.trades, winRate:validationStats.winRate, netReturn:validationStats.netReturn,
      maxDrawdown:validationStats.maxDrawdown, profitFactor:validationStats.profitFactor,
      costStress:{passed:costStress.passed,ready:costStress.ready,scenarios:costStress.scenarios,assumptions:costStress.assumptions},
      walkForward:{ready:walkForward.ready,passed:walkForward.passed,reason:walkForward.reason,validFolds:walkForward.validFolds,passedFolds:walkForward.passedFolds,validationTrades:walkForward.validationTrades,compoundedReturn:walkForward.compoundedReturn,maxDrawdown:walkForward.maxDrawdown,folds:walkForward.folds},
      regimePerformance, signalConfidence, confidencePass,
      trainingTrades:chosen.trainingStats.trades, trainingReturn:chosen.trainingStats.netReturn,
      sampleSize:sample.length, requiredSample:MIN_RESEARCH_CANDLES, maxResearchCandles:MAX_RESEARCH_CANDLES,
      validationSize:sample.length-split, validationStart:split, trainingMinTrades:MIN_TRAINING_TRADES, validationMinTrades:MIN_VALIDATION_TRADES,
      tested:ranked.length, adaptive:true, qualityPass:qualityPass && patternPass && confidencePass,
      researchCandidates:researchRankings.map(candidate=>({id:candidate.cfg.id,
        score:Number.isFinite(candidate.score)?candidate.score:null,
        trainingTrades:candidate.trainingStats.trades,
        trainingReturn:candidate.trainingStats.netReturn,
        trainingProfitFactor:Number.isFinite(candidate.trainingStats.profitFactor)?candidate.trainingStats.profitFactor:null,
        trainingDrawdown:candidate.trainingStats.maxDrawdown,
        learningTrades:candidate.learningTrades,learningAvgReturn:candidate.learningAvgReturn,
        learningConfidence:candidate.learningConfidence,learningAdjustment:candidate.learningAdjustment,
        recentLossStreak:candidate.recentLossStreak,learningStreakPenalty:candidate.learningStreakPenalty,
        blockedPatterns:candidate.historicalLearning.blockedPatterns.length,selected:candidate.cfg.id===cfg.id})),
      historicalLearning:{trainingTrades:historicalLearning.trades, trainingLosses:historicalLearning.losses,
        patternCount:historicalLearning.patterns.length, blockedPatternCount:historicalLearning.blockedPatterns.length,
        matchingPattern:matchingLossPattern ? {key:matchingLossPattern.key,trades:matchingLossPattern.trades,
          losses:matchingLossPattern.losses,lossRate:matchingLossPattern.lossRate,averageReturn:matchingLossPattern.averageReturn} : null,
        patterns:historicalLearning.patterns.slice(0,8).map(p=>({key:p.key,trades:p.trades,losses:p.losses,
          lossRate:p.lossRate,averageReturn:p.averageReturn,blocked:p.blocked}))},
      learningTrades:chosen.learningTrades,
      learningAvgReturn:chosen.learningAvgReturn, learningAdjustment:chosen.learningAdjustment,
      fallback:!hasTrainingEvidence,
      reason:!hasTrainingEvidence ? "Eğitim döneminde yeterli işlem ve getiri kanıtı oluşmadı" :
        validationStats.trades < MIN_VALIDATION_TRADES ? "Bağımsız doğrulama döneminde en az 15 işlem oluşmadı" :
        !learningPass ? "Bu stratejinin gerçek sanal işlem sonuçları negatif" :
        !patternPass ? "Geçmiş mumlarda aynı piyasa koşulunda tekrarlayan zarar örüntüsü bulundu" :
        !costStress.passed ? "Maliyet stres testi geçilemedi" :
        !walkForward.passed ? "Walk-forward ileri dönem tutarlılık testi geçilemedi" :
        !regimePerformance.ready ? "En az iki piyasa rejiminde yeterli doğrulama işlemi yok" :
        !regimePerformance.passed ? "Rejim bazlı performans ve risk eşikleri geçilemedi" :
        !qualityPass ? "Bağımsız doğrulama kalitesi risk eşiğini geçmedi" :
        "Eğitim ve bağımsız doğrulama koşulları uygun" };
  }

  function summarizeWalkForwardRegimeCoverage(folds, minimumTrades = 5, minimumFolds = 2) {
    const groups = new Map();
    for (const fold of Array.isArray(folds) ? folds : []) {
      const seenInFold = new Set();
      const regimes = fold && fold.regimePerformance && Array.isArray(fold.regimePerformance.regimes)
        ? fold.regimePerformance.regimes : [];
      for (const item of regimes) {
        if (!item || typeof item.regime !== "string" || !Number.isFinite(item.trades) ||
            item.trades <= 0 || seenInFold.has(item.regime)) continue;
        seenInFold.add(item.regime);
        if (!groups.has(item.regime)) groups.set(item.regime, {regime:item.regime,trades:0,folds:0,qualifiedFolds:0});
        const summary = groups.get(item.regime);
        summary.trades += item.trades;
        summary.folds++;
        if (item.trades >= minimumTrades) summary.qualifiedFolds++;
      }
    }
    const regimes = [...groups.values()].sort((a,b)=>a.regime.localeCompare(b.regime));
    const qualified = regimes.filter(item => item.trades >= minimumTrades);
    const ready = qualified.length >= 2 &&
      qualified.every(item => item.qualifiedFolds >= minimumFolds);
    return {ready,minimumTrades,minimumFolds,representedRegimes:qualified.length,regimes};
  }

  function aggregateWalkForwardMetrics(folds) {
    // An empty or malformed fold collection is missing validation evidence, not a zero-return result.
    if (!Array.isArray(folds) || folds.length === 0) {
      return { valid:false, compoundedReturn:null, maxDrawdown:null };
    }
    let equity = 1, peak = 1, maxDrawdown = 0;
    for (const fold of folds) {
      if (!fold || !Number.isFinite(fold.validationReturn) || fold.validationReturn <= -1 ||
          !Number.isFinite(fold.validationDrawdown) || fold.validationDrawdown < 0 || fold.validationDrawdown >= 1) {
        return { valid:false, compoundedReturn:null, maxDrawdown:null };
      }
      // The fold's local peak is at least its starting equity. Using the
      // starting equity as that peak gives a conservative cross-fold drawdown bound.
      const worstCaseTrough = equity * (1 - fold.validationDrawdown);
      maxDrawdown = Math.max(maxDrawdown, peak > 0 ? (peak - worstCaseTrough) / peak : 0);
      equity *= 1 + fold.validationReturn;
      if (!Number.isFinite(equity) || equity <= 0) {
        return { valid:false, compoundedReturn:null, maxDrawdown:null };
      }
      peak = Math.max(peak, equity);
      maxDrawdown = Math.max(maxDrawdown, peak > 0 ? (peak - equity) / peak : 0);
    }
    return { valid:true, compoundedReturn:equity - 1, maxDrawdown };
  }
  function walkForwardResearch(input, kind, options = {}) {
    // Public callers may supply null or another non-object; use safe defaults.
    options = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    if (!['spot','futures'].includes(kind)) return {ready:false,passed:false,
      reason:'Walk-forward için desteklenmeyen piyasa türü',sampleSize:0,requiredSample:0,folds:[]};
    const bars = normalizeBars(input).slice(-MAX_RESEARCH_CANDLES);
    const trainSize = Number.isInteger(options.trainSize) ? options.trainSize : 600;
    const testSize = Number.isInteger(options.testSize) ? options.testSize : 200;
    const stepSize = Number.isInteger(options.stepSize) ? options.stepSize : testSize;
    const minFolds = Number.isInteger(options.minFolds) ? options.minFolds : 3;
    const requiredSample = trainSize + testSize + stepSize * (minFolds - 1);
    if (trainSize < 300 || testSize < 100 || stepSize < testSize || minFolds < 3 ||
        !Number.isSafeInteger(requiredSample) || bars.length < requiredSample) {
      return {ready:false,passed:false,reason:"Walk-forward için yeterli, sıralı ve ayrık dönem verisi yok",
        sampleSize:bars.length,requiredSample,folds:[]};
    }
    const folds = [];
    const validationTradeDetails = [];
    for (let testStart=trainSize; testStart+testSize<=bars.length; testStart+=stepSize) {
      const training = bars.slice(testStart-trainSize,testStart);
      const trainStartTime=training.length?training[0].time:-Infinity;
      const trainEndTime=training.length?training[training.length-1].time+CANDLE_MS_FOR_TEST:Infinity;
      const availableFunding=Array.isArray(options.fundingEvents)?options.fundingEvents:[];
      const trainFunding=availableFunding.filter(event=>event&&Number.isFinite(event.time)&&event.time>=trainStartTime&&event.time<trainEndTime);
      const trainingCostOptions=options.costOptions||{};
      const ranked = CONFIGS.map(cfg => {
        const stats = backtest(training,cfg,kind,cfg.slow+16,trainFunding,trainingCostOptions);
        return {cfg,stats};
      }).filter(x=>x.stats.trades>=MIN_TRAINING_TRADES&&Number.isFinite(x.stats.score))
        .sort((a,b)=>b.stats.score-a.stats.score);
      const best = ranked[0];
      if (!best) {
        folds.push({trainStart:testStart-trainSize,trainEnd:testStart,testStart,testEnd:testStart+testSize,
          selectedStrategy:null,trainingTrades:0,validationTrades:0,passed:false,
          reason:"Eğitim penceresinde yeterli işlem kanıtı yok"});
        continue;
      }
      const warmup = best.cfg.slow+16;
      const validationInput = bars.slice(Math.max(0,testStart-warmup),testStart+testSize);
      const testStartTime=bars[testStart].time,testEndTime=bars[testStart+testSize-1].time+CANDLE_MS_FOR_TEST;
      const testFunding=(Array.isArray(options.fundingEvents)?options.fundingEvents:[]).filter(event=>event&&Number.isFinite(event.time)&&event.time>=testStartTime&&event.time<testEndTime);
      const validation = backtest(validationInput,best.cfg,kind,testStart-Math.max(0,testStart-warmup),testFunding,options.costOptions||{});
      const regimePerformance = summarizeRegimePerformance(validation.tradeDetails,5);
      validationTradeDetails.push(...validation.tradeDetails);
      const passed = validation.trades>=5 && validation.netReturn>0 &&
        validation.profitFactor>=1.05 && validation.maxDrawdown<=0.05;
      folds.push({trainStart:testStart-trainSize,trainEnd:testStart,testStart,testEnd:testStart+testSize,
        selectedStrategy:best.cfg.id,trainingTrades:best.stats.trades,trainingReturn:best.stats.netReturn,
        validationTrades:validation.trades,validationReturn:validation.netReturn,
        validationProfitFactor:validation.profitFactor,validationDrawdown:validation.maxDrawdown,
        regimePerformance,passed,reason:passed?"Bağımsız ileri dönem penceresi geçti":"İleri dönem penceresi kalite eşiklerini geçmedi"});
    }
    const validFolds=folds.filter(f=>f.selectedStrategy);
    const totalTrades=validFolds.reduce((sum,f)=>sum+f.validationTrades,0);
    const aggregate=aggregateWalkForwardMetrics(validFolds);
    const regimePerformance=summarizeRegimePerformance(validationTradeDetails,5);
    const regimeFoldCoverage=summarizeWalkForwardRegimeCoverage(validFolds,5,2);
    regimePerformance.foldCoverage=regimeFoldCoverage;
    const compoundedReturn=aggregate.compoundedReturn;
    const wins=validFolds.filter(f=>f.passed).length;
    const maxDrawdown=aggregate.maxDrawdown;
    const passed=aggregate.valid&&validFolds.length>=minFolds&&totalTrades>=MIN_VALIDATION_TRADES&&
      compoundedReturn>0.001&&wins/validFolds.length>=2/3&&maxDrawdown<=0.04&&
      regimePerformance.ready&&regimePerformance.passed&&regimeFoldCoverage.ready;
    const reason=!aggregate.valid?"Walk-forward dönem getirisi veya düşüş verisi geçersiz":
      (!regimePerformance.ready?"En az iki piyasa rejiminde yeterli ileri dönem işlem örneği yok":
        (!regimeFoldCoverage.ready?"Rejim performansı en az iki bağımsız ileri dönem penceresinde yeterli örnekle doğrulanmadı":
          (!regimePerformance.passed?"Walk-forward rejim bazlı net performans veya risk eşikleri geçilemedi":
            (passed?"Ayrık ileri dönem pencereleri ve birden çok rejimde tekrarlanan örnekler tutarlı sonuç verdi":
              "Walk-forward tutarlılık, işlem sayısı veya risk eşiği geçilemedi"))));
    return {ready:true,passed,reason,regimePerformance,
      sampleSize:bars.length,foldCount:folds.length,validFolds:validFolds.length,passedFolds:wins,
      validationTrades:totalTrades,compoundedReturn,maxDrawdown,trainSize,testSize,stepSize,folds};
  }
  root.CryptoBeastStrategy = { analyze, backtest, selectTrainingCandidate, signalAt, simulateBookFill, riskProfile, classifyMarketRegime, summarizeRegimePerformance, summarizeStrategyOutcomes, evaluateForwardEvidence, calculatePositionSize, liquidationTriggered, estimatedLiquidationPrice, fundingPayment, normalizeBars, buildLossPatterns, historicalLossResearch, walkForwardResearch, summarizeWalkForwardRegimeCoverage, aggregateWalkForwardMetrics, costStressTest, isRegimeStable, scoreSignalConfidence, configs: CONFIGS.map(x => ({...x})) };
  if (typeof module !== "undefined" && module.exports) module.exports = root.CryptoBeastStrategy;
})(typeof globalThis !== "undefined" ? globalThis : this);
