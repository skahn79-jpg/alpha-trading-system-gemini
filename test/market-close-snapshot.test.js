"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { analyzeCandles } = require("../analysis");
const { buildFeatures, FEATURE_VERSION } = require("../predictor");
const { buildMarketCloseSnapshot } = require("../lib/spark/market-close-snapshot");

const symbols = ["005930", "000660"];
const dates = ["2026-08-10", "2026-08-11", "2026-08-12", "2026-08-13", "2026-08-14"];

function fixture() {
  return {
    tradingDate: dates.at(-1),
    dataAsOf: "2026-08-14T17:00:00+09:00",
    authorization: "synthetic-secret",
    series: symbols.map((symbol, index) => ({
      symbol,
      account: "synthetic-account",
      candles: dates.map((date, offset) => ({
        date,
        dataAsOf: date + "T16:00:00+09:00",
        isFinal: true,
        marketSession: "CLOSED",
        open: 100,
        high: 110,
        low: 90,
        close: 100 + index + offset,
        volume: 500,
        token: "synthetic-token",
      })),
    })),
  };
}

test("exports deterministic OHLCV and existing features without mutating or copying extra input fields", () => {
  const input = fixture();
  const before = structuredClone(input);
  const snapshot = buildMarketCloseSnapshot(input, symbols);
  assert.deepEqual(input, before);
  assert.deepEqual(snapshot.symbols.map(({ symbol }) => symbol), ["000660", "005930"]);
  assert.equal(snapshot.dataAsOf, input.dataAsOf);
  assert.equal(snapshot.tradingDate, input.tradingDate);
  assert.equal(snapshot.isFinal, true);
  assert.equal(snapshot.marketSession, "CLOSED");
  assert.equal(snapshot.featureFormulaVersion, FEATURE_VERSION);
  const [first] = snapshot.symbols;
  assert.deepEqual(first.ohlcv, { open: 100, high: 110, low: 90, close: 105, volume: 500 });
  assert.equal(first.candleDataAsOf, "2026-08-14T16:00:00+09:00");
  assert.deepEqual(first.features, buildFeatures(analyzeCandles(before.series[1].candles), 105));
  assert.doesNotMatch(JSON.stringify(snapshot), /synthetic-secret|synthetic-account|synthetic-token/);
  input.series.reverse();
  for (const series of input.series) series.candles.reverse();
  assert.deepEqual(buildMarketCloseSnapshot(input, symbols), snapshot);
});

test("rejects any date or observation after the respective cutoff", () => {
  const input = fixture();
  const candle = input.series[0].candles.at(-1);
  candle.dataAsOf = "2026-08-14T17:00:01+09:00";
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_FUTURE_CANDLE" });
  candle.date = "20260818";
  candle.dataAsOf = "2026-08-14T16:00:00+09:00";
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_FUTURE_CANDLE" });
});

test("late timestamps never convert provisional bars into final bars", () => {
  const input = fixture();
  const candle = input.series[0].candles.at(-1);
  candle.isFinal = false;
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_CANDLE_NOT_FINAL" });
  candle.isFinal = true;
  candle.marketSession = "OPEN";
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_CANDLE_NOT_FINAL" });
});

test("rejects a missing target instead of substituting an earlier close", () => {
  const input = fixture();
  const series = input.series[0];
  series.candles.pop();
  series.candles.unshift({ ...series.candles[0], date: "2026-08-07" });
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_TARGET_CANDLE_MISSING" });
});

test("rejects disallowed symbols, bad OHLCV, duplicate dates, and timezone-less timestamps", () => {
  const input = fixture();
  assert.throws(() => buildMarketCloseSnapshot(input, [symbols[0]]), { code: "SNAPSHOT_SYMBOL_NOT_ALLOWED" });
  const candle = input.series[0].candles.at(-1);
  candle.low = 109;
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_INVALID_OHLCV" });
  candle.low = 90;
  candle.date = "20260813";
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_DUPLICATE_CANDLE" });
  input.dataAsOf = "2026-08-14T17:00:00";
  assert.throws(() => buildMarketCloseSnapshot(input, symbols), { code: "SNAPSHOT_INVALID_CUTOFF" });
});

test("CLI emits JSON only after all inputs pass and leaves both files intact", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "market-close-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(__dirname, "../scripts/export-market-close-snapshot.js");
  const sourcePath = path.join(dir, "source.json");
  const allowlistPath = path.join(dir, "allowlist.json");
  const source = JSON.stringify(fixture());
  const allowlist = JSON.stringify(symbols);
  fs.writeFileSync(sourcePath, source);
  fs.writeFileSync(allowlistPath, allowlist);
  const run = () => spawnSync(process.execPath, [script, sourcePath, allowlistPath], { encoding: "utf8" });

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), buildMarketCloseSnapshot(JSON.parse(source), symbols));
  assert.equal(fs.readFileSync(sourcePath, "utf8"), source);
  assert.equal(fs.readFileSync(allowlistPath, "utf8"), allowlist);

  fs.writeFileSync(allowlistPath, '["123456"]');
  const rejected = run();
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr.trim(), "SNAPSHOT_SYMBOL_NOT_ALLOWED");
});
