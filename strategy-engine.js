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
    { id: "EMA 11/24 · RSI 43–63", fast: 11, slow: 24, longMin: 43, longMax: 63, shortMin: 37, shortMax: 57 }
  ];
  const FEE = 0.001, SLIP = 0.0003;
  function riskProfile(closes) {
    const sample = closes.slice(-21);
    if (sample.length < 10) return { ready: false, volatility: 0, stopPct: 0.01, takePct: 0.018, tooVolatile: false };
    const returns = [];
    for (let i = 1; i < sample.length; i++) returns.push(Math.log(sample[i] / sample[i - 1]));
    const mean = returns.reduce((s, x) => s + x, 0) / returns.length;
    const variance = returns.reduce((s, x) => s + (x - mean) ** 2, 0) / returns.length;
    const volatility = Math.sqrt(variance);
    const stopPct = Math.max(0.008, Math.min(0.02, volatility * 2.5));
    return { ready: true, volatility, stopPct, takePct: stopPct * 1.8, tooVolatile: volatility > 0.008 };
  }
  function estimatedLiquidationPrice(position, feeRate = FEE, maintenanceRate = 0.005) {
    if (!position || position.kind !== "futures" || !Number.isFinite(position.qty) || position.qty <= 0) return null;
    const maintenance = position.notional * maintenanceRate;
    const numerator = position.side === "LONG"
      ? maintenance - position.margin + position.entry * position.qty
      : position.margin + position.entry * position.qty - maintenance;
    const denominator = position.qty * (position.side === "LONG" ? 1 - feeRate : 1 + feeRate);
    const price = numerator / denominator;
    return Number.isFinite(price) && price > 0 ? price : null;
  }
  function fundingPayment(position, markPrice, fundingRate) {
    if (!position || position.kind !== "futures" || !Number.isFinite(markPrice) || markPrice <= 0 || !Number.isFinite(fundingRate)) return 0;
    return position.qty * markPrice * fundingRate * (position.side === "LONG" ? 1 : -1);
  }
  function liquidationTriggered(position, markPrice, feeRate = FEE, maintenanceRate = 0.005) {
    if (!position || position.kind !== "futures" || !Number.isFinite(markPrice) || markPrice <= 0) return false;
    const direction = position.side === "LONG" ? 1 : -1;
    const gross = (markPrice - position.entry) * position.qty * direction;
    const estimatedExitFee = position.qty * markPrice * feeRate;
    const isolatedEquity = position.margin + gross - estimatedExitFee;
    const maintenanceMargin = position.notional * maintenanceRate;
    return isolatedEquity <= maintenanceMargin + 1e-9;
  }
  function ema(a, n) {
    if (a.length < n) return null;
    const k = 2 / (n + 1);
    let v = a.slice(0, n).reduce((s, x) => s + x, 0) / n;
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
  function signalAt(a, i, cfg, kind) {
    if (i < cfg.slow + 15) return null;
    const now = a.slice(0, i + 1), prev = a.slice(0, i);
    const fast = ema(now, cfg.fast), slow = ema(now, cfg.slow);
    const pf = ema(prev, cfg.fast), ps = ema(prev, cfg.slow), rv = rsi(now);
    if ([fast, slow, pf, ps, rv].some(x => x === null)) return null;
    // Trend-continuation entries are more frequent than crossover-only entries.
    // Price must remain on the trend side of the fast EMA; RSI bounds still filter extremes.
    if (fast > slow && now[now.length - 1] >= fast && rv >= cfg.longMin && rv <= cfg.longMax) return "LONG";
    if (kind === "futures" && fast < slow && now[now.length - 1] <= fast && rv >= cfg.shortMin && rv <= cfg.shortMax) return "SHORT";
    return null;
  }
  function backtest(closes, cfg, kind, tradeStartIndex = cfg.slow + 16) {
    let cash = 1, peak = 1, maxDD = 0, position = null, trades = [], grossWin = 0, grossLoss = 0;
    for (let i = Math.max(cfg.slow + 16, tradeStartIndex); i < closes.length - 1; i++) {
      const px = closes[i];
      if (position) {
        const move = (px - position.entry) / position.entry * (position.side === "LONG" ? 1 : -1);
        if (move <= -position.stopPct || move >= position.takePct) {
          const exit = px * (position.side === "LONG" ? 1 - SLIP : 1 + SLIP);
          const pnl = (exit - position.entry) / position.entry * (position.side === "LONG" ? 1 : -1) - 2 * FEE;
          cash *= 1 + pnl;
          trades.push(pnl);
          if (pnl > 0) grossWin += pnl; else grossLoss += Math.abs(pnl);
          position = null;
        }
      }
      if (!position) {
        const profile = riskProfile(closes.slice(0, i + 1));
        const side = profile.tooVolatile ? null : signalAt(closes, i, cfg, kind);
        if (side) {
          const entry = closes[i + 1] * (side === "LONG" ? 1 + SLIP : 1 - SLIP);
          position = { side, entry, stopPct: profile.stopPct, takePct: profile.takePct };
        }
      }
      peak = Math.max(peak, cash);
      maxDD = Math.max(maxDD, peak > 0 ? (peak - cash) / peak : 0);
    }
    if (position) {
      const px = closes[closes.length - 1] * (position.side === "LONG" ? 1 - SLIP : 1 + SLIP);
      const pnl = (px - position.entry) / position.entry * (position.side === "LONG" ? 1 : -1) - 2 * FEE;
      cash *= 1 + pnl; trades.push(pnl);
      if (pnl > 0) grossWin += pnl; else grossLoss += Math.abs(pnl);
    }
    peak = Math.max(peak, cash);
    maxDD = Math.max(maxDD, peak > 0 ? (peak - cash) / peak : 0);
    const wins = trades.filter(x => x > 0).length;
    const netReturn = cash - 1;
    const profitFactor = grossLoss ? grossWin / grossLoss : (grossWin ? 3 : 0);
    const score = trades.length < 3 ? -Infinity : netReturn * 100 + Math.min(profitFactor, 3) * 1.5 - maxDD * 80;
    return { id: cfg.id, trades: trades.length, wins, winRate: trades.length ? wins / trades.length : 0,
      netReturn, profitFactor, maxDrawdown: maxDD, score };
  }
  function analyze(closes, kind, tradeHistory = []) {
    const sample = closes.slice(-300);
    if (sample.length < 80) return { ready: false, id: "Veri toplanıyor", side: null, trades: 0, winRate: 0, netReturn: 0, maxDrawdown: 0 };
    const split = Math.floor(sample.length * 0.6);
    const ranked = CONFIGS.map(cfg => {
      const warmup = cfg.slow + 16;
      const validationStart = Math.max(0, split - warmup);
      const validation = sample.slice(validationStart);
      const tradeStartIndex = split - validationStart;
      const stats = backtest(validation, cfg, kind, tradeStartIndex);
      const outcomes = Array.isArray(tradeHistory) ? tradeHistory
        .filter(t => t && t.kind === kind && t.strategyId === cfg.id && Number.isFinite(t.returnPct))
        .slice(0, 20) : [];
      const learningAvgReturn = outcomes.length
        ? outcomes.reduce((sum, t) => sum + t.returnPct, 0) / outcomes.length : 0;
      // Realized paper outcomes influence ranking only after five attributed trades.
      const learningAdjustment = outcomes.length >= 5
        ? Math.max(-5, Math.min(5, learningAvgReturn * 100)) : 0;
      return { cfg, stats: { ...stats, backtestScore: stats.score,
        learningTrades: outcomes.length, learningAvgReturn, learningAdjustment,
        score: stats.score + learningAdjustment } };
    }).sort((a, b) => b.stats.score - a.stats.score);
    const best = ranked[0];
    const hasEvidence = Number.isFinite(best.stats.score) && best.stats.trades >= 5;
    const fallback = ranked.find(x => x.cfg.fast === 9) || ranked[0];
    const chosen = hasEvidence ? best : fallback;
    const cfg = chosen.cfg;
    const stats = chosen.stats;
    // Refuse fresh entries when the out-of-sample sample does not support the
    // candidate. Existing positions are still managed by the risk engine.
    const learningPass = stats.learningTrades < 5 || stats.learningAvgReturn > 0;
    const qualityPass = hasEvidence && stats.backtestScore > -Infinity &&
      stats.netReturn > 0.001 && stats.profitFactor >= 1.2 &&
      stats.maxDrawdown <= 0.035 && learningPass;
    return { ready: true, id: cfg.id, side: qualityPass ? signalAt(sample, sample.length - 1, cfg, kind) : null,
      trades: stats.trades, winRate: stats.winRate, netReturn: stats.netReturn,
      maxDrawdown: stats.maxDrawdown, profitFactor: stats.profitFactor,
      sampleSize: sample.length, validationSize: sample.length - split, validationStart: split,
      tested: ranked.length, adaptive: true, qualityPass,
      learningTrades: stats.learningTrades, learningAvgReturn: stats.learningAvgReturn,
      learningAdjustment: stats.learningAdjustment,
      fallback: !hasEvidence, reason: !hasEvidence ? "Yeterli doğrulama işlemi yok" :
        !learningPass ? "Bu stratejinin gerçek sanal işlem sonuçları negatif" :
        !qualityPass ? "Doğrulama kalitesi risk eşiğini geçmedi" : "Piyasa testi ve işlem geçmişi uygun" };
  }
  root.CryptoBeastStrategy = { analyze, backtest, riskProfile, liquidationTriggered, estimatedLiquidationPrice, fundingPayment, configs: CONFIGS.map(x => ({...x})) };
  if (typeof module !== "undefined" && module.exports) module.exports = root.CryptoBeastStrategy;
})(typeof globalThis !== "undefined" ? globalThis : this);
