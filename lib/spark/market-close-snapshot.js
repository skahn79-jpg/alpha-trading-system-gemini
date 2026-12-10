"use strict";

const { analyzeCandles } = require("../../analysis");
const { buildFeatures, FEATURE_VERSION } = require("../../predictor");
const { parseKstDateTime } = require("../backtest/schemas");
const { parseTradingDate } = require("../calendar/krx-calendar");
const { formatKstDate } = require("../calendar/kst");

const KRX_SYMBOL = /^[0-9]{6}$/;
const MIN_CANDLES = 5;

function reject(code) {
  throw Object.assign(new Error(code), { code });
}

function normalizeCandle(input, tradingDate, snapshotMs) {
  if (!input || typeof input !== "object") reject("SNAPSHOT_INVALID_CANDLE");
  const { date, dataAsOf, isFinal, marketSession, open, high, low, close, volume } = input;
  const day = parseTradingDate(date);
  const observation = parseKstDateTime(dataAsOf);
  if (!day.ok || !observation.ok) reject("SNAPSHOT_INVALID_CANDLE_TIME");
  if (day.date > tradingDate || observation.ms > snapshotMs) reject("SNAPSHOT_FUTURE_CANDLE");
  if (day.date > formatKstDate(observation.ms)) reject("SNAPSHOT_INVALID_CANDLE_TIME");
  if (isFinal !== true || marketSession !== "CLOSED") reject("SNAPSHOT_CANDLE_NOT_FINAL");
  if (
    ![open, high, low, close].every((price) => Number.isFinite(price) && price > 0)
    || !Number.isSafeInteger(volume) || volume < 0
    || low > Math.min(open, close) || high < Math.max(open, close)
  ) {
    reject("SNAPSHOT_INVALID_OHLCV");
  }
  return { date: day.date, open, high, low, close, volume, dataAsOf };
}

function buildMarketCloseSnapshot(input, allowedSymbols) {
  if (!Array.isArray(allowedSymbols) || allowedSymbols.length === 0
    || !allowedSymbols.every((symbol) => typeof symbol === "string" && KRX_SYMBOL.test(symbol))) {
    reject("SNAPSHOT_INVALID_ALLOWLIST");
  }
  const allowed = new Set(allowedSymbols);
  const { tradingDate, dataAsOf, series } = input ?? {};
  const day = parseTradingDate(tradingDate);
  const cutoff = parseKstDateTime(dataAsOf);
  if (!day.ok || !cutoff.ok || day.date > formatKstDate(cutoff.ms)) {
    reject("SNAPSHOT_INVALID_CUTOFF");
  }
  if (!Array.isArray(series) || series.length === 0) reject("SNAPSHOT_EMPTY_SERIES");

  const seen = new Set();
  const symbols = series.map((entry) => {
    const { symbol, candles } = entry ?? {};
    if (!allowed.has(symbol)) reject("SNAPSHOT_SYMBOL_NOT_ALLOWED");
    if (seen.has(symbol)) reject("SNAPSHOT_DUPLICATE_SYMBOL");
    seen.add(symbol);
    if (!Array.isArray(candles) || candles.length < MIN_CANDLES) {
      reject("SNAPSHOT_INSUFFICIENT_HISTORY");
    }

    const history = candles.map((candle) => normalizeCandle(candle, day.date, cutoff.ms));
    history.sort((a, b) => a.date === b.date ? 0 : a.date > b.date ? -1 : 1);
    if (history.some((candle, index) => index > 0 && candle.date === history[index - 1].date)) {
      reject("SNAPSHOT_DUPLICATE_CANDLE");
    }
    const latest = history[0];
    if (latest.date !== day.date) reject("SNAPSHOT_TARGET_CANDLE_MISSING");
    const analysis = analyzeCandles(history);
    const features = buildFeatures(analysis, latest.close);
    if (!Object.values(features).every(Number.isFinite)) reject("SNAPSHOT_INVALID_FEATURES");

    return {
      symbol,
      ohlcv: { open: latest.open, high: latest.high, low: latest.low, close: latest.close, volume: latest.volume },
      candleDataAsOf: latest.dataAsOf,
      features,
      technical: {
        score: analysis.score,
        distanceFromMa20Pct: analysis.distance?.ma20 ?? null,
        rsi: analysis.rsi ?? null,
        volumeRatio: analysis.volume?.ratio ?? null,
        atr14: analysis.atr?.value ?? null,
        resistance: analysis.supportResistance?.resistance ?? null,
      },
    };
  });
  symbols.sort((a, b) => a.symbol === b.symbol ? 0 : a.symbol < b.symbol ? -1 : 1);

  return {
    tradingDate: day.date,
    dataAsOf,
    isFinal: true,
    marketSession: "CLOSED",
    featureFormulaVersion: FEATURE_VERSION,
    symbols,
  };
}

module.exports = { buildMarketCloseSnapshot };
