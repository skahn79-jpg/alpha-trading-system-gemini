"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildFeatures, FEATURE_VERSION } = require("../predictor");
const { runPredictionWalkForward } = require("../lib/backtest/prediction-walk-forward");

const base = { symbol: "005930", horizon: "ULTRA_SHORT", asOf: "2026-12-01T17:00:00+09:00" };
const alternate = "000660";

function syntheticLog() {
  const days = [];
  const date = new Date(Date.UTC(2026, 0, 2));
  while (days.length < 180) {
    if (date.getUTCDay() > 0 && date.getUTCDay() < 6) days.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return days.slice(0, -1).flatMap((day, index) => [base.symbol, alternate].map((symbol, group) => {
    const target = days[index + 1];
    return {
      symbol, predictionId: `${symbol}/${day}`, horizonType: "ULTRA_SHORT", horizonTradingDays: 1,
      baseTradingDate: day, targetTradingDate: target, featureVersion: FEATURE_VERSION,
      dataAsOf: day + "T16:00:00+09:00", createdAt: day + "T16:00:01+09:00",
      priceEvaluatedAt: target + "T16:00:00+09:00", evaluatedAt: target + "T16:01:00+09:00",
      evaluationStatus: "EVALUATED", targetDateStatus: "CONFIRMED", candleFinality: "FINAL",
      baseClose: 100, targetClose: (index + group) % 3 === 0 ? 95 : 105,
      features: buildFeatures({ rsi: index % 3 === 0 ? 35 : 65 }, 100),
    };
  }));
}

test("reuses non-overlapping date windows and reports paired metrics for the chosen symbol", () => {
  const input = syntheticLog();
  const original = structuredClone(input);
  const result = runPredictionWalkForward(input, base);
  assert.deepEqual(input, original);
  assert.deepEqual(runPredictionWalkForward([...input].reverse(), base), result);
  assert.equal(result.status, "VALIDATED");
  assert.equal(result.completedFoldCount, 2);
  assert.equal(result.oosSampleCount, 48);
  assert.ok(result.calibratedSampleCount > 0);
  assert.ok(result.rawBrier >= 0 && result.rawBrier <= 1);
  assert.ok(result.calibratedBrier >= 0 && result.calibratedBrier <= 1);
  assert.ok(result.folds[0].oosEnd < result.folds[1].trainStart);
  assert.ok(result.folds[0].trainStart < result.folds[0].calibrationStart);
  assert.ok(result.folds[0].calibrationEnd < result.folds[0].oosStart);
  assert.equal(result.costsApplied, false);
  assert.equal(result.adjustmentStatus, "UNKNOWN");
  assert.equal(result.survivorshipStatus, "NOT_CONTROLLED");
});

test("changing OOS labels changes measured accuracy without changing the frozen probabilities", () => {
  const input = syntheticLog();
  const [first] = runPredictionWalkForward(input, base).folds;
  for (const row of input) {
    if (row.baseTradingDate >= first.oosStart && row.baseTradingDate <= first.oosEnd) {
      row.targetClose = row.targetClose > row.baseClose ? 95 : 105;
    }
  }
  const [changed] = runPredictionWalkForward(input, base).folds;
  assert.equal(changed.meanRawProbability, first.meanRawProbability);
  assert.equal(changed.meanCalibratedProbability, first.meanCalibratedProbability);
  assert.equal(changed.rawAccuracy + first.rawAccuracy, 1);
  assert.equal(changed.calibratedAccuracy + first.calibratedAccuracy, 1);
});

test("purges training and calibration labels that were unresolved at their respective boundaries", () => {
  const input = syntheticLog();
  const [first] = runPredictionWalkForward(input, base).folds;
  const trainingRow = input.find((row) => row.baseTradingDate === first.trainStart);
  const calibrationRow = input.find((row) => row.baseTradingDate === first.calibrationStart);
  trainingRow.evaluatedAt = first.calibrationStart + "T18:00:00+09:00";
  calibrationRow.evaluatedAt = first.oosStart + "T18:00:00+09:00";

  const [changed] = runPredictionWalkForward(input, base).folds;
  assert.equal(changed.trainingSampleCount, first.trainingSampleCount - 1);
  assert.equal(changed.calibrationSampleCount, first.calibrationSampleCount - 1);
  assert.equal(changed.eligibleOosSampleCount, first.eligibleOosSampleCount);
});

test("returns no invented metrics for missing symbols or legacy-only logs", () => {
  const input = syntheticLog();
  const absent = runPredictionWalkForward(input, { ...base, symbol: "111111" });
  assert.equal(absent.completedFoldCount, 0);
  assert.equal(absent.rawBrier, null);
  const legacy = input.map((row) => ({ ...row, horizonType: "LEGACY_7_CALENDAR_DAYS", horizonTradingDays: 7 }));
  const result = runPredictionWalkForward(legacy, base);
  assert.equal(result.status, "INSUFFICIENT_OOS_FOLDS");
  assert.equal(result.windowError, "INSUFFICIENT_WALK_FORWARD_DATA");
  assert.equal(result.calibratedBrier, null);
  assert.throws(() => runPredictionWalkForward(input, { ...base, horizon: "LEGACY_7_CALENDAR_DAYS" }),
    { code: "PREDICTION_BACKTEST_INVALID_INPUT" });
});
