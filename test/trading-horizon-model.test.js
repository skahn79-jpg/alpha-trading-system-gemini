"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const test = require("node:test");
const { buildFeatures, FEATURE_VERSION } = require("../predictor");
const { buildTradingHorizonAnalysis } = require("../lib/spark/trading-horizon-analysis");
const { createPostgresPredictor } = require("../lib/storage/prediction-postgres");
const { HORIZON_TRADING_DAYS } = require("../lib/calendar/calendar-provider");
const { loadCalendarSnapshot } = require("../lib/calendar/calendar-snapshot");
const { attachChecksums, makeLongCompleteSnapshot } = require("./fixtures/synthetic-calendar-snapshot");

const calendar = loadCalendarSnapshot(makeLongCompleteSnapshot(), { mode: "TEST", allowSyntheticFixture: true }).provider;
const features = buildFeatures({ rsi: 80 }, 100);
const snapshot = {
  tradingDate: "2100-01-05",
  dataAsOf: "2100-01-05T17:00:00+09:00",
  isFinal: true,
  marketSession: "CLOSED",
  featureFormulaVersion: FEATURE_VERSION,
  symbols: [{ symbol: "005930", ohlcv: { close: 100 }, candleDataAsOf: "2100-01-05T16:00:00+09:00", features }],
};

function records(horizonType, upCount = 15) {
  return Array.from({ length: 20 }, (_, index) => ({
    predictionId: `${horizonType}-${index}`,
    symbol: String(5930 + index).padStart(6, "0"),
    horizonType,
    horizonTradingDays: HORIZON_TRADING_DAYS[horizonType],
    featureVersion: FEATURE_VERSION,
    baseTradingDate: "2099-08-03",
    targetTradingDate: "2099-12-01",
    dataAsOf: "2099-08-03T16:00:00+09:00",
    createdAt: "2099-08-03T16:00:01+09:00",
    priceEvaluatedAt: "2099-12-01T16:30:00+09:00",
    evaluatedAt: "2099-12-01T17:00:00+09:00",
    candleFinality: "FINAL",
    evaluationStatus: "EVALUATED",
    targetDateStatus: "CONFIRMED",
    baseClose: 100,
    targetClose: index < upCount ? 110 : 90,
    features,
  }));
}

function forecast(input, source = snapshot, provider = calendar) {
  return buildTradingHorizonAnalysis(source, provider, input).analyses[0].horizons;
}

test("trains separate deterministic probabilities per trading horizon", () => {
  const input = [...records("ULTRA_SHORT"), ...records("SHORT", 5), ...records("MEDIUM"), ...records("LONG", 5)];
  const unchanged = structuredClone(input);
  const result = forecast(input);
  assert.deepEqual(input, unchanged);
  assert.deepEqual(forecast([...input].reverse()), result);
  assert.deepEqual(result.map(({ trainingSampleCount }) => trainingSampleCount), [20, 20, 20, 20]);
  assert.ok(result[0].upProbability > result[1].upProbability);
  assert.ok(result[2].upProbability > result[3].upProbability);
  for (const output of result) {
    assert.equal(output.modelVersion, "trading-horizon-logistic-v1");
    assert.ok(output.upProbability > 0 && output.upProbability < 1);
    assert.equal(output.upProbability + output.downProbability, 1);
  }
  assert.equal(forecast(records("SHORT", 5))[1].upProbability, result[1].upProbability);
  assert.equal(forecast(records("SHORT", 5))[0].upProbability, null);
});

test("excludes legacy, period mismatches, incomplete records and observations unavailable at cutoff", () => {
  const input = records("SHORT");
  const sample = input[0];
  const exclusions = [
    { horizonType: "LEGACY_7_CALENDAR_DAYS" },
    { horizonType: undefined },
    { horizonTradingDays: 7 },
    { featureVersion: "unspecified" },
    { candleFinality: "NOT_FINAL" },
    { evaluationStatus: "MODEL_UPDATE_PENDING" },
    { targetDateStatus: "CALENDAR_PENDING" },
    { evaluatedAt: "2100-01-05T17:00:01+09:00" },
    { targetTradingDate: "2100-01-05", priceEvaluatedAt: "2100-01-05T16:00:00+09:00",
      evaluatedAt: "2100-01-05T16:00:01+09:00" },
    { priceEvaluatedAt: "2099-11-30T16:00:00+09:00" },
    { createdAt: "2099-12-01T16:00:00+09:00" },
    { dataAsOf: "2099-08-04T16:00:00+09:00" },
    { features: { rsi: 1 } },
  ].map((fields, i) => ({
    ...sample, predictionId: `excluded-${i}`, symbol: String(i + 1).padStart(6, "0"), ...fields,
  }));
  assert.deepEqual(forecast([...exclusions, ...input]), forecast(input));
});

test("deduplicates samples and withholds forecasts without sufficient samples, labels, inputs, or a target", () => {
  const input = records("SHORT");
  const duplicate = { ...input[0], predictionId: "later", dataAsOf: "2099-08-03T16:10:00+09:00",
    createdAt: "2099-08-03T16:10:01+09:00", targetClose: 80 };
  assert.deepEqual(forecast([...input, duplicate]), forecast(input));
  const duplicatedId = forecast([...input, { ...input[0] }])[1];
  assert.equal(duplicatedId.trainingSampleCount, 19);
  assert.equal(duplicatedId.upProbability, null);
  assert.equal(forecast(input.slice(0, 19))[1].upProbability, null);
  assert.equal(forecast(records("SHORT", 20))[1].upProbability, null);
  assert.equal(forecast(input, { ...snapshot, featureFormulaVersion: "features-v2" })[1].upProbability, null);
  assert.equal(forecast(input, { ...snapshot, symbols: [{ ...snapshot.symbols[0], features: {} }] })[1].upProbability, null);
  assert.equal(buildTradingHorizonAnalysis(snapshot, undefined, input).analyses[0].horizons[1].upProbability, null);
});

test("reads existing PostgreSQL prediction records without a write", async () => {
  const input = records("SHORT");
  const calls = [];
  const pool = { async query(sql) {
    calls.push(sql);
    return { rows: [{ predictions: input }] };
  } };
  const result = await createPostgresPredictor({ pool }).listPredictionRecords();
  assert.deepEqual(result, input);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^SELECT .* FROM prediction_store WHERE singleton = TRUE$/);
});

test("trains on settled non-legacy records written by the existing predictor", async () => {
  const { createPredictor } = require("../predictor");
  const { createMemoryStore } = require("../lib/storage");
  const { createTradingCalendar } = require("../lib/calendar/krx-calendar");
  const { TRADING_DAYS_2026_08 } = require("./fixtures/krx-calendar");
  const store = createMemoryStore();
  let now = "2026-08-14T16:00:00+09:00";
  const predictor = createPredictor({
    store, calendar: createTradingCalendar(TRADING_DAYS_2026_08), nowFn: () => now,
  });
  const candle = { tradingDate: "2026-08-14", isFinal: true, marketSession: "CLOSED" };
  for (const { symbol } of records("SHORT")) {
    predictor.predict(symbol, { rsi: 80 }, 100, { candle, horizonType: "SHORT", horizonTradingDays: 5 });
    predictor.predict(symbol, { rsi: 80 }, 100, { candle });
  }

  now = "2026-08-25T17:00:00+09:00";
  const matured = await predictor.processMatured(async (symbol) => [
    { date: "2026-08-21", close: 110, isFinal: true, marketSession: "CLOSED" },
    { date: "2026-08-24", close: Number(symbol) % 2 === 0 ? 110 : 90, isFinal: true, marketSession: "CLOSED" },
  ], { maxPerRun: 40 });
  assert.equal(matured.processed, 40);
  const output = forecast(store.listPredictions());
  assert.deepEqual(output.map(({ trainingSampleCount }) => trainingSampleCount), [0, 20, 0, 0]);
  assert.equal(output[1].modelVersion, "trading-horizon-logistic-v1");
});

const testConnection = process.env.PREDICTION_TEST_DATABASE_URL;

test("real Postgres read-only CLI exports probabilities and preserves the store", { skip: !testConnection }, async (t) => {
  const { Pool } = require("pg");
  const schema = `horizon_model_read_${process.pid}`;
  const db = new URL(testConnection);
  db.searchParams.set("options", `-csearch_path=${schema}`);
  const writer = new Pool({ connectionString: db.href });
  t.after(async () => {
    try {
      await writer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await writer.end();
    }
  });
  await writer.query(`CREATE SCHEMA "${schema}"`);
  await writer.query(fs.readFileSync(path.join(__dirname, "../lib/storage/prediction-postgres.sql"), "utf8"));

  const predictions = [...records("SHORT"), ...records("LEGACY_7_CALENDAR_DAYS")];
  await writer.query(
    "INSERT INTO prediction_store (singleton, predictions, model) VALUES (TRUE, $1::jsonb, $2::jsonb)",
    [JSON.stringify(predictions), JSON.stringify({ trained: 123 })]
  );
  const read = () => writer.query("SELECT revision, predictions, model FROM prediction_store");
  const before = (await read()).rows;
  db.searchParams.set("options", `-csearch_path=${schema} -cdefault_transaction_read_only=on`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "horizon-model-pg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const snapshotPath = path.join(dir, "snapshot.json");
  const calendarPath = path.join(dir, "calendar.json");
  const { coverage, tradingDays, canonicalizationVersion } = makeLongCompleteSnapshot();
  // A synthetic calendar in the verified-file format serves only this isolated CLI test.
  const calendarFile = attachChecksums({
    calendarId: "horizon-model-cli-test",
    calendarVersion: "test-v1",
    canonicalizationVersion,
    coverage,
    tradingDays,
    verificationStatus: "VERIFIED",
  });
  assert.equal(loadCalendarSnapshot(calendarFile).ok, true);
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
  fs.writeFileSync(calendarPath, JSON.stringify(calendarFile));
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(__dirname, "../scripts/export-trading-horizon-analysis.js"),
    snapshotPath, calendarPath, "--postgres",
  ], { env: { ...process.env, PREDICTION_DATABASE_URL: db.href } });

  const horizons = JSON.parse(stdout).analyses[0].horizons;
  assert.deepEqual(horizons.map(({ trainingSampleCount }) => trainingSampleCount), [0, 20, 0, 0]);
  assert.equal(horizons[1].modelVersion, "trading-horizon-logistic-v1");
  assert.ok(horizons[1].upProbability > 0);
  assert.deepEqual((await read()).rows, before);
});
