"use strict";

const { createHash, timingSafeEqual } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const express = require("express");
const { buildFeatures, FEATURE_VERSION } = require("../../predictor");
const { MODEL_VERSION } = require("./trading-horizon-model");
const { parseYmd, parseKstDateTime } = require("../backtest/schemas");
const { HORIZON_TRADING_DAYS, TRADING_DAY_STATUS } = require("../calendar/calendar-provider");

const SYMBOL = /^[0-9]{6}$/;
const FEATURE_FIELDS = Object.keys(buildFeatures());
const PRICE_FIELDS = ["open", "high", "low", "close", "volume"];
const TECHNICAL_FIELDS = ["score", "distanceFromMa20Pct", "rsi", "volumeRatio", "atr14", "resistance"];
const ANALYSIS_FIELDS = [
  "technicalScore", "trendMa20DistancePct", "momentumRsi", "volumeRatio", "atr14", "atrStopPrice",
  "referenceResistancePrice", "riskRewardRatio", "sectorRelativeStrength",
];
const CALENDAR_CODES = new Set(Object.values(TRADING_DAY_STATUS));
const MISSING_FIELDS = new Set(["marketRegime", "krxTradingCalendar", "horizonModel", ...ANALYSIS_FIELDS]);

function digest(key) {
  return createHash("sha256").update(key, "utf8").digest();
}

function assertValid(condition) {
  if (!condition) throw new Error("Invalid Spark data");
}

function numberFields(source, names) {
  return Object.fromEntries(names.map((name) => [name, Number.isFinite(source?.[name]) ? source[name] : null]));
}

function missingFields(source) {
  return Array.isArray(source) ? [...new Set(source.filter((field) => MISSING_FIELDS.has(field)))] : [];
}

function metadata(source, tradingDate) {
  const { dataAsOf, isFinal, marketSession, featureFormulaVersion } = source;
  assertValid(parseYmd(tradingDate).ok && parseKstDateTime(dataAsOf).ok && dataAsOf.slice(0, 10) >= tradingDate
    && isFinal === true && marketSession === "CLOSED" && featureFormulaVersion === FEATURE_VERSION);
  return { dataAsOf, isFinal, marketSession, featureFormulaVersion };
}

function symbolRow(rows, symbol) {
  assertValid(Array.isArray(rows));
  const matches = rows.filter((row) => row?.symbol === symbol);
  assertValid(matches.length <= 1);
  return matches[0];
}

function snapshotView(source, symbol) {
  const { tradingDate } = source;
  const common = metadata(source, tradingDate);
  const row = symbolRow(source.symbols, symbol);
  if (!row) return null;
  const { candleDataAsOf } = row;
  assertValid(parseKstDateTime(candleDataAsOf).ok && candleDataAsOf <= common.dataAsOf
    && candleDataAsOf.slice(0, 10) >= tradingDate);
  const ohlcv = numberFields(row.ohlcv, PRICE_FIELDS);
  assertValid(PRICE_FIELDS.slice(0, 4).every((key) => ohlcv[key] > 0)
    && ohlcv.low <= Math.min(ohlcv.open, ohlcv.close)
    && ohlcv.high >= Math.max(ohlcv.open, ohlcv.close)
    && Number.isSafeInteger(ohlcv.volume) && ohlcv.volume >= 0);
  const features = numberFields(row.features, FEATURE_FIELDS);
  assertValid(Object.values(features).every(Number.isFinite));
  const technical = numberFields(row.technical, TECHNICAL_FIELDS);
  return { tradingDate, ...common, symbols: [{ symbol, candleDataAsOf, ohlcv, features, technical }] };
}

function horizonViews(rows, baseDate) {
  assertValid(Array.isArray(rows) && rows.length === Object.keys(HORIZON_TRADING_DAYS).length);
  return Object.entries(HORIZON_TRADING_DAYS).map(([horizon, days]) => {
    const matches = rows.filter((row) => row?.horizon === horizon);
    assertValid(matches.length === 1);
    const row = matches[0];
    const { targetTradingDate, targetDateStatus, upProbability, downProbability, modelVersion } = row;
    const confirmed = targetDateStatus === "CONFIRMED";
    assertValid(row.horizonTradingDays === days && (confirmed
      ? parseYmd(targetTradingDate).ok && targetTradingDate > baseDate
      : targetTradingDate === null && CALENDAR_CODES.has(targetDateStatus)));
    const noForecast = upProbability === null && downProbability === null && modelVersion === null;
    assertValid(noForecast || (confirmed && modelVersion === MODEL_VERSION
      && Number.isFinite(upProbability) && upProbability >= 0 && upProbability <= 1
      && Number.isFinite(downProbability) && downProbability >= 0 && downProbability <= 1
      && Math.abs(upProbability + downProbability - 1) < 1e-12));
    return {
      horizon, horizonTradingDays: days, targetTradingDate, targetDateStatus,
      calendarError: CALENDAR_CODES.has(row.calendarError) ? row.calendarError : null,
      upProbability, downProbability, modelVersion,
      ...(Number.isSafeInteger(row.trainingSampleCount) && row.trainingSampleCount >= 0
        ? { trainingSampleCount: row.trainingSampleCount } : {}),
      missingData: missingFields(row.missingData),
    };
  });
}

function analysisView(source, snapshot, symbol) {
  const { baseTradingDate } = source;
  const common = metadata(source, baseTradingDate);
  assertValid(baseTradingDate === snapshot.tradingDate && common.dataAsOf === snapshot.dataAsOf
    && common.featureFormulaVersion === snapshot.featureFormulaVersion);
  const row = symbolRow(source.analyses, symbol);
  if (!row) return null;
  const [snapshotRow] = snapshot.symbols;
  assertValid(row.baseClose === snapshotRow.ohlcv.close && row.candleDataAsOf === snapshotRow.candleDataAsOf);
  const horizons = horizonViews(source.horizons, baseTradingDate);
  const analysis = {
    symbol, baseClose: row.baseClose, candleDataAsOf: row.candleDataAsOf,
    marketRegime: "UNKNOWN", ...numberFields(row, ANALYSIS_FIELDS),
    missingData: missingFields(row.missingData),
  };
  if (row.horizons !== undefined) {
    analysis.horizons = horizonViews(row.horizons, baseTradingDate);
    assertValid(analysis.horizons.every((item, index) => (
      item.targetTradingDate === horizons[index].targetTradingDate
      && item.targetDateStatus === horizons[index].targetDateStatus
    )));
  }
  return { baseTradingDate, ...common, horizons, analyses: [analysis] };
}

async function loadJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

function createSparkReadRouter(env = process.env) {
  const router = express.Router();
  const key = env.SPARK_READ_API_KEY?.trim();
  const allowed = new Set((env.SPARK_ALLOWED_SYMBOLS ?? "").split(",").map((item) => item.trim()).filter(Boolean));
  const snapshotFile = env.SPARK_SNAPSHOT_PATH?.trim();
  const analysisFile = env.SPARK_ANALYSIS_PATH?.trim();
  const ready = key && key !== env.APP_API_KEY?.trim() && snapshotFile && analysisFile
    && allowed.size > 0 && [...allowed].every((item) => SYMBOL.test(item));
  const expected = ready ? digest(key) : null;

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "GET") return res.set("Allow", "GET").status(405).json({ error: "SPARK_READ_ONLY" });
    if (!expected) return res.status(503).json({ error: "SPARK_UNAVAILABLE" });
    const supplied = req.get("X-Spark-Key");
    if (!supplied || !timingSafeEqual(expected, digest(supplied))) {
      return res.status(401).json({ error: "SPARK_UNAUTHORIZED" });
    }
    next();
  });

  function getView(readAnalysis) {
    return async (req, res) => {
      const { symbol } = req.params;
      if (!SYMBOL.test(symbol)) return res.status(400).json({ error: "SPARK_INVALID_SYMBOL" });
      if (!allowed.has(symbol)) return res.status(404).json({ error: "SPARK_NOT_FOUND" });
      try {
        const snapshot = snapshotView(await loadJson(snapshotFile), symbol);
        const result = snapshot && readAnalysis
          ? analysisView(await loadJson(analysisFile), snapshot, symbol)
          : snapshot;
        return result ? res.json(result) : res.status(404).json({ error: "SPARK_NOT_FOUND" });
      } catch {
        return res.status(503).json({ error: "SPARK_UNAVAILABLE" });
      }
    };
  }

  router.get("/snapshot/:symbol", getView(false));
  router.get("/analysis/:symbol", getView(true));
  return router;
}

module.exports = { createSparkReadRouter };
