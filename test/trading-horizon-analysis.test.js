"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { buildMarketCloseSnapshot } = require("../lib/spark/market-close-snapshot");
const { buildTradingHorizonAnalysis } = require("../lib/spark/trading-horizon-analysis");
const { loadCalendarSnapshot } = require("../lib/calendar/calendar-snapshot");
const {
  makeLongCompleteSnapshot,
  makeMainCompleteSnapshot,
  makePartialSnapshot,
  LONG_PLUS_1,
  LONG_PLUS_5,
  LONG_PLUS_20,
  LONG_PLUS_60,
} = require("./fixtures/synthetic-calendar-snapshot");

function loadCalendar(fixture) {
  const loaded = loadCalendarSnapshot(fixture, { mode: "TEST", allowSyntheticFixture: true });
  assert.equal(loaded.ok, true);
  return loaded.provider;
}

function closeSnapshot() {
  const dates = ["2099-12-28", "2099-12-29", "2099-12-30", "2100-01-04", "2100-01-05"];
  return buildMarketCloseSnapshot({
    tradingDate: "2100-01-05",
    dataAsOf: "2100-01-05T17:00:00+09:00",
    series: [{
      symbol: "005930",
      candles: dates.map((date) => ({
        date, dataAsOf: date + "T16:00:00+09:00", isFinal: true, marketSession: "CLOSED",
        open: 100, high: 110, low: 90, close: 100, volume: 500,
      })),
    }],
  }, ["005930"]);
}

test("reuses the existing horizon enum and calendar across holidays through 60 sessions", () => {
  const snapshot = closeSnapshot();
  const before = structuredClone(snapshot);
  const calendar = loadCalendar(makeLongCompleteSnapshot());
  const result = buildTradingHorizonAnalysis(snapshot, calendar);
  assert.deepEqual(snapshot, before);
  assert.equal(result.dataAsOf, snapshot.dataAsOf);
  assert.equal(result.isFinal, true);
  assert.equal(result.marketSession, "CLOSED");
  assert.equal(result.featureFormulaVersion, snapshot.featureFormulaVersion);
  assert.deepEqual(result.horizons.map(({ horizon, horizonTradingDays, targetTradingDate }) =>
    [horizon, horizonTradingDays, targetTradingDate]), [
    ["ULTRA_SHORT", 1, LONG_PLUS_1],
    ["SHORT", 5, LONG_PLUS_5],
    ["MEDIUM", 20, LONG_PLUS_20],
    ["LONG", 60, LONG_PLUS_60],
  ]);
  for (const horizon of result.horizons) {
    assert.equal(horizon.targetDateStatus, "CONFIRMED");
    assert.equal(horizon.upProbability, null);
    assert.equal(horizon.downProbability, null);
    assert.equal(horizon.modelVersion, null);
    assert.deepEqual(horizon.missingData, ["horizonModel"]);
  }
});

test("preserves covered horizons and returns calendar errors for future gaps", () => {
  const snapshot = closeSnapshot();
  const limited = buildTradingHorizonAnalysis(snapshot, loadCalendar(makeMainCompleteSnapshot()));
  assert.equal(limited.horizons[1].targetTradingDate, LONG_PLUS_5);
  const long = limited.horizons[3];
  assert.equal(long.targetTradingDate, null);
  assert.equal(long.calendarError, "CALENDAR_RANGE_INSUFFICIENT");
  assert.ok(long.missingData.includes("krxTradingCalendar"));

  const partial = buildTradingHorizonAnalysis(snapshot, loadCalendar(makePartialSnapshot()));
  assert.equal(partial.horizons[2].targetTradingDate, null);
  assert.equal(partial.horizons[2].targetDateStatus, "CALENDAR_PENDING");

  const missing = buildTradingHorizonAnalysis(snapshot);
  assert.deepEqual(missing.horizons.map(({ targetTradingDate }) => targetTradingDate), [null, null, null, null]);
});

test("retains existing technical score and marks unavailable axes on old snapshots", () => {
  const snapshot = closeSnapshot();
  const [analysis] = buildTradingHorizonAnalysis(snapshot).analyses;
  assert.equal(analysis.technicalScore, snapshot.symbols[0].technical.score);
  assert.equal(analysis.marketRegime, "UNKNOWN");
  assert.equal(analysis.sectorRelativeStrength, null);
  assert.ok(analysis.missingData.includes("sectorRelativeStrength"));
  assert.ok(analysis.missingData.includes("atrStopPrice"));

  delete snapshot.symbols[0].technical;
  const [legacy] = buildTradingHorizonAnalysis(snapshot).analyses;
  assert.equal(legacy.technicalScore, null);
  assert.equal(legacy.baseClose, 100);
  assert.ok(legacy.missingData.includes("technicalScore"));
});

test("computes the ATR stop and resistance-based risk/reward from available observations", () => {
  const snapshot = closeSnapshot();
  Object.assign(snapshot.symbols[0].technical, { atr14: 5, resistance: 125 });
  const [analysis] = buildTradingHorizonAnalysis(snapshot).analyses;
  assert.equal(analysis.atrStopPrice, 90);
  assert.equal(analysis.referenceResistancePrice, 125);
  assert.equal(analysis.riskRewardRatio, 2.5);

  snapshot.symbols[0].technical.atr14 = 60;
  const [invalidStop] = buildTradingHorizonAnalysis(snapshot).analyses;
  assert.equal(invalidStop.atrStopPrice, null);
  assert.equal(invalidStop.riskRewardRatio, null);
});

test("rejects open snapshots and candles observed after dataAsOf", () => {
  const snapshot = closeSnapshot();
  assert.throws(() => buildTradingHorizonAnalysis({ ...snapshot, isFinal: false }), { code: "HORIZON_INVALID_SNAPSHOT" });
  snapshot.symbols[0].candleDataAsOf = "2100-01-05T17:00:01+09:00";
  assert.throws(() => buildTradingHorizonAnalysis(snapshot), { code: "HORIZON_INVALID_SNAPSHOT" });
});

test("CLI exports JSON and preserves the calendar loader's production access error", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trading-horizon-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const snapshotPath = path.join(dir, "snapshot.json");
  const calendarPath = path.join(dir, "calendar.json");
  const source = JSON.stringify(closeSnapshot());
  fs.writeFileSync(snapshotPath, source);
  fs.writeFileSync(calendarPath, JSON.stringify(makeLongCompleteSnapshot()));
  const script = path.join(__dirname, "../scripts/export-trading-horizon-analysis.js");
  const result = spawnSync(process.execPath, [script, snapshotPath, calendarPath], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const analysis = JSON.parse(result.stdout);
  assert.equal(analysis.horizons.length, 4);
  assert.ok(analysis.horizons.every(({ targetTradingDate, calendarError }) =>
    targetTradingDate === null && calendarError === "SYNTHETIC_FIXTURE_NOT_ALLOWED"));
  assert.equal(fs.readFileSync(snapshotPath, "utf8"), source);
});
