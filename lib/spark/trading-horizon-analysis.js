"use strict";

const { parseYmd, parseKstDateTime } = require("../backtest/schemas");
const {
  HORIZON_TRADING_DAYS,
  createUnavailableCalendarProvider,
} = require("../calendar/calendar-provider");

const { buildHorizonModels, scoreHorizon } = require("./trading-horizon-model");

const ATR_STOP_MULTIPLIER = 2;

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function invalidSnapshot() {
  throw Object.assign(new Error("HORIZON_INVALID_SNAPSHOT"), { code: "HORIZON_INVALID_SNAPSHOT" });
}

function buildTradingHorizonAnalysis(snapshot, calendar = createUnavailableCalendarProvider(), predictionRecords) {
  if (predictionRecords !== undefined && !Array.isArray(predictionRecords)) {
    throw Object.assign(new Error("HORIZON_INVALID_PREDICTION_LOG"), { code: "HORIZON_INVALID_PREDICTION_LOG" });
  }
  const { tradingDate, dataAsOf, isFinal, marketSession, featureFormulaVersion, symbols } = snapshot ?? {};
  const cutoff = parseKstDateTime(dataAsOf);
  if (!parseYmd(tradingDate).ok || !cutoff.ok || tradingDate > dataAsOf.slice(0, 10)
    || isFinal !== true || marketSession !== "CLOSED"
    || typeof featureFormulaVersion !== "string" || !/^features-v[0-9]+$/.test(featureFormulaVersion)
    || !Array.isArray(symbols) || symbols.length === 0) {
    invalidSnapshot();
  }

  const horizons = Object.entries(HORIZON_TRADING_DAYS).map(([horizon, horizonTradingDays]) => {
    const target = calendar.addTradingDays(tradingDate, horizonTradingDays);
    return {
      horizon,
      horizonTradingDays,
      targetTradingDate: target.ok ? target.targetTradingDate : null,
      targetDateStatus: target.ok ? "CONFIRMED" : target.targetDateStatus ?? "CALENDAR_PENDING",
      calendarError: target.ok ? null : target.code,
      upProbability: null,
      downProbability: null,
      modelVersion: null,
      missingData: target.ok ? ["horizonModel"] : ["krxTradingCalendar", "horizonModel"],
    };
  });

  const models = predictionRecords === undefined ? null : buildHorizonModels(predictionRecords, {
    baseTradingDate: tradingDate,
    cutoffMs: cutoff.ms,
    featureVersion: featureFormulaVersion,
  });
  const seen = new Set();
  const analyses = symbols.map((entry) => {
    const { symbol, ohlcv, candleDataAsOf, technical, features } = entry ?? {};
    const observed = parseKstDateTime(candleDataAsOf);
    const close = ohlcv?.close;
    if (typeof symbol !== "string" || !/^[0-9]{6}$/.test(symbol) || seen.has(symbol)
      || !observed.ok || observed.ms > cutoff.ms || candleDataAsOf.slice(0, 10) < tradingDate
      || !Number.isFinite(close) || close <= 0) {
      invalidSnapshot();
    }
    seen.add(symbol);

    const technicalScore = finiteOrNull(technical?.score);
    const trendMa20DistancePct = finiteOrNull(technical?.distanceFromMa20Pct);
    const momentumRsi = finiteOrNull(technical?.rsi);
    const volumeRatio = finiteOrNull(technical?.volumeRatio);
    const atr14 = finiteOrNull(technical?.atr14);
    const stop = atr14 === null ? null : close - ATR_STOP_MULTIPLIER * atr14;
    const atrStopPrice = stop > 0 && stop < close ? stop : null;
    const resistance = finiteOrNull(technical?.resistance);
    const referenceResistancePrice = resistance > close ? resistance : null;
    const riskRewardRatio = atrStopPrice !== null && referenceResistancePrice !== null
      ? finiteOrNull((referenceResistancePrice - close) / (close - atrStopPrice))
      : null;
    const metrics = {
      technicalScore,
      trendMa20DistancePct,
      momentumRsi,
      volumeRatio,
      atr14,
      atrStopPrice,
      referenceResistancePrice,
      riskRewardRatio,
      sectorRelativeStrength: null,
    };

    return {
      symbol,
      baseClose: close,
      candleDataAsOf,
      marketRegime: "UNKNOWN",
      ...metrics,
      ...(models && {
        horizons: horizons.map((horizon) => {
          const model = models.get(horizon.horizon);
          const probabilities = scoreHorizon(model, horizon.targetTradingDate === null ? null : features);
          return {
            ...horizon,
            ...probabilities,
            missingData: probabilities.modelVersion === null ? [...horizon.missingData] : [],
          };
        }),
      }),
      missingData: ["marketRegime", ...Object.keys(metrics).filter((field) => metrics[field] === null)],
    };
  });

  return { baseTradingDate: tradingDate, dataAsOf, isFinal, marketSession, featureFormulaVersion, horizons, analyses };
}

module.exports = { buildTradingHorizonAnalysis };
