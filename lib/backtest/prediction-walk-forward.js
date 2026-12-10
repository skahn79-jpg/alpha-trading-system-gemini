"use strict";

const { FEATURE_VERSION } = require("../../predictor");
const { parseKstDateTime } = require("./schemas");
const { PRICE_ADJUSTMENT_STATUS } = require("./data-validation");
const { generateWalkForwardWindows, MAX_WALK_FORWARD_TRADING_DATES } = require("./walk-forward-validation");
const { HORIZON_TRADING_DAYS } = require("../calendar/calendar-provider");
const { collectHorizonSamples, fitHorizonModel, scoreHorizon } = require("../spark/trading-horizon-model");

const OOS_WINDOW_SIZE = 24;
const MIN_CALIBRATION_SAMPLES = 12;
const BIN_COUNT = 5;
const PRIOR_WEIGHT = 5;

function binIndex(probability) {
  return Math.min(BIN_COUNT - 1, Math.floor(probability * BIN_COUNT));
}

function fitCalibration(samples, model) {
  if (samples.length < MIN_CALIBRATION_SAMPLES
    || !samples.some(({ label }) => label === 0) || !samples.some(({ label }) => label === 1)) return null;
  const bins = Array.from({ length: BIN_COUNT }, () => ({ count: 0, positives: 0, rawSum: 0 }));
  for (const { features, label } of samples) {
    const { upProbability } = scoreHorizon(model, features);
    const bin = bins[binIndex(upProbability)];
    bin.count += 1;
    bin.positives += label;
    bin.rawSum += upProbability;
  }
  return bins.map(({ count, positives, rawSum }) => count === 0
    ? null : (positives + PRIOR_WEIGHT * (rawSum / count)) / (count + PRIOR_WEIGHT));
}

function knownBefore(sample, date) {
  return sample.targetTradingDate < date && sample.evaluatedAt < `${date}T00:00:00+09:00`;
}

function evaluateFold(window, dates, samples, symbol) {
  const calibrationSize = 24 + window.embargoTradingDayCount;
  const calibrationStart = dates[window.trainEndIndex - calibrationSize + 1];
  const training = samples.filter((sample) => sample.baseTradingDate >= window.trainStart
    && sample.baseTradingDate < calibrationStart && knownBefore(sample, calibrationStart));
  const model = fitHorizonModel(training);
  const calibration = samples.filter((sample) => sample.baseTradingDate >= calibrationStart
    && sample.baseTradingDate <= window.trainEnd && knownBefore(sample, window.oosStart));
  const map = model.weights ? fitCalibration(calibration, model) : null;
  const oos = samples.filter((sample) => sample.symbol === symbol
    && sample.baseTradingDate >= window.oosStart && sample.baseTradingDate <= window.oosEnd);
  const fold = {
    foldId: window.foldId, trainStart: window.trainStart, calibrationStart,
    calibrationEnd: window.trainEnd, oosStart: window.oosStart, oosEnd: window.oosEnd,
    trainingSampleCount: training.length, calibrationSampleCount: calibration.length,
    eligibleOosSampleCount: oos.length,
  };
  if (!model.weights || !map || oos.length === 0) {
    const code = !model.weights ? "TRAINING_DATA_INSUFFICIENT"
      : !map ? "CALIBRATION_DATA_INSUFFICIENT" : "SYMBOL_OOS_DATA_MISSING";
    return { fold: { ...fold, status: code }, scores: [] };
  }
  const scores = oos.map(({ label, features }) => {
    const { upProbability: raw } = scoreHorizon(model, features);
    const learned = map[binIndex(raw)];
    return { label, raw, calibrated: learned ?? raw, calibrationApplied: learned !== null };
  });
  return { fold: { ...fold, status: "EVALUATED", ...summarize(scores) }, scores };
}

function summarize(scores) {
  const count = scores.length;
  const mean = (calculate) => count === 0
    ? null : scores.reduce((sum, score) => sum + calculate(score), 0) / count;
  return {
    oosSampleCount: count,
    calibratedSampleCount: scores.filter(({ calibrationApplied }) => calibrationApplied).length,
    meanRawProbability: mean(({ raw }) => raw),
    meanCalibratedProbability: mean(({ calibrated }) => calibrated),
    rawBrier: mean(({ raw, label }) => (raw - label) ** 2),
    calibratedBrier: mean(({ calibrated, label }) => (calibrated - label) ** 2),
    rawAccuracy: mean(({ raw, label }) => Number(Number(raw >= 0.5) === label)),
    calibratedAccuracy: mean(({ calibrated, label }) => Number(Number(calibrated >= 0.5) === label)),
  };
}

function runPredictionWalkForward(records, { symbol, horizon, asOf } = {}) {
  const cutoff = parseKstDateTime(asOf);
  if (!Array.isArray(records) || typeof symbol !== "string" || !/^[0-9]{6}$/.test(symbol)
    || typeof horizon !== "string" || !Object.hasOwn(HORIZON_TRADING_DAYS, horizon) || !cutoff.ok) {
    throw Object.assign(new Error("PREDICTION_BACKTEST_INVALID_INPUT"), { code: "PREDICTION_BACKTEST_INVALID_INPUT" });
  }
  const embargoTradingDayCount = HORIZON_TRADING_DAYS[horizon];
  const trainWindowSize = 60 + 3 * embargoTradingDayCount;
  const samples = collectHorizonSamples(records, {
    baseTradingDate: asOf.slice(0, 10), cutoffMs: cutoff.ms, featureVersion: FEATURE_VERSION,
  }).filter((sample) => sample.horizon === horizon && sample.createdAt.slice(0, 10) === sample.baseTradingDate);
  const observedDates = [...new Set(samples.map(({ baseTradingDate }) => baseTradingDate))].sort();
  const boundedDates = observedDates.slice(-MAX_WALK_FORWARD_TRADING_DATES);
  const stepSize = trainWindowSize + OOS_WINDOW_SIZE + 2 * embargoTradingDayCount;
  const completeLength = boundedDates.length - boundedDates.length % stepSize;
  const dates = completeLength === 0 ? boundedDates : boundedDates.slice(0, completeLength);
  const windows = generateWalkForwardWindows({
    horizonType: horizon, tradingDates: dates, trainWindowSize, oosWindowSize: OOS_WINDOW_SIZE,
    embargoTradingDayCount, stepSize,
  });
  const evaluations = windows.windows.map((window) => evaluateFold(window, dates, samples, symbol));
  const folds = evaluations.map(({ fold }) => fold);
  const completedFoldCount = folds.filter(({ status }) => status === "EVALUATED").length;
  const scores = evaluations.flatMap((evaluation) => evaluation.scores);

  return {
    symbol, horizon, asOf, embargoTradingDayCount,
    status: completedFoldCount < 2 ? "INSUFFICIENT_OOS_FOLDS"
      : scores.some(({ calibrationApplied }) => calibrationApplied) ? "VALIDATED" : "CALIBRATION_OOS_SUPPORT_MISSING",
    windowError: windows.ok ? null : windows.errorCodes[0],
    observedSessionCount: boundedDates.length,
    historyTruncated: observedDates.length > boundedDates.length,
    droppedIncompleteTail: dates.length < boundedDates.length,
    completedFoldCount,
    ...summarize(scores),
    costsApplied: false,
    adjustmentStatus: PRICE_ADJUSTMENT_STATUS.UNKNOWN,
    survivorshipStatus: "NOT_CONTROLLED",
    folds,
  };
}

module.exports = { runPredictionWalkForward };
