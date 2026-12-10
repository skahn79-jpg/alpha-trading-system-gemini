"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");
const express = require("express");
const { buildMarketCloseSnapshot } = require("../lib/spark/market-close-snapshot");
const { buildTradingHorizonAnalysis } = require("../lib/spark/trading-horizon-analysis");
const { createSparkReadRouter } = require("../lib/spark/read-api");

const KEY = "synthetic-read-key";
const dates = ["2026-08-10", "2026-08-11", "2026-08-12", "2026-08-13", "2026-08-14"];
const symbol = "005930";
const other = "000660";

function artifacts() {
  const snapshot = buildMarketCloseSnapshot({
    tradingDate: dates.at(-1),
    dataAsOf: "2026-08-14T17:00:00+09:00",
    series: [symbol, other].map((code) => ({
      symbol: code,
      candles: dates.map((date) => ({
        date, dataAsOf: date + "T16:00:00+09:00", marketSession: "CLOSED", isFinal: true,
        open: 100, high: 110, low: 90, close: 105, volume: 500,
      })),
    })),
  }, [symbol, other]);
  return { snapshot, analysis: buildTradingHorizonAnalysis(snapshot) };
}

function files(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-read-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    SPARK_READ_API_KEY: KEY, APP_API_KEY: "synthetic-app-key", SPARK_ALLOWED_SYMBOLS: symbol,
    SPARK_SNAPSHOT_PATH: path.join(dir, "close.json"), SPARK_ANALYSIS_PATH: path.join(dir, "analysis.json"),
  };
  const { snapshot, analysis } = artifacts();
  fs.writeFileSync(env.SPARK_SNAPSHOT_PATH, JSON.stringify(snapshot));
  fs.writeFileSync(env.SPARK_ANALYSIS_PATH, JSON.stringify(analysis));
  return { env, snapshot, analysis };
}

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  return (pathname, init) => fetch(endpoint + pathname, init ?? { headers: { "X-Spark-Key": KEY } });
}

function mount(env) {
  const app = express();
  app.use("/api/spark", createSparkReadRouter(env));
  return app;
}

test("actual server mounts read-only symbol-scoped snapshot and analysis routes", async (t) => {
  const { env, snapshot, analysis } = files(t);
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const row = snapshot.symbols.find((item) => item.symbol === symbol);
  row.features.accessToken = 123456789;
  row.technical.account = "synthetic-account";
  analysis.analyses.find((item) => item.symbol === symbol).missingData.push("synthetic-secret");
  analysis.horizons[0].authorization = "synthetic-token";
  fs.writeFileSync(env.SPARK_SNAPSHOT_PATH, JSON.stringify(snapshot));
  fs.writeFileSync(env.SPARK_ANALYSIS_PATH, JSON.stringify(analysis));

  const request = await listen(t, require("../server"));
  const response = await request(`/api/spark/snapshot/${symbol}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const view = await response.json();
  assert.equal(view.dataAsOf, snapshot.dataAsOf);
  assert.equal(view.isFinal, true);
  assert.deepEqual(view.symbols.map((row) => row.symbol), [symbol]);
  assert.equal(view.symbols[0].features.accessToken, undefined);

  const result = await request(`/api/spark/analysis/${symbol}`);
  assert.equal(result.status, 200);
  const report = await result.json();
  assert.deepEqual(report.analyses.map((row) => row.symbol), [symbol]);
  assert.deepEqual(report.horizons.map((row) => row.horizonTradingDays), [1, 5, 20, 60]);
  assert.doesNotMatch(JSON.stringify({ view, report }), /synthetic-|accessToken|123456789/);
  assert.equal((await request(`/api/spark/snapshot/${other}`)).status, 404);
  assert.equal((await request(`/api/spark/snapshot/${symbol}?key=${KEY}`, {})).status, 401);
  assert.equal((await request(`/api/spark/snapshot/${symbol}`, { headers: { "X-Spark-Key": env.APP_API_KEY } })).status, 401);
  assert.equal((await request("/api/spark/snapshot/invalid")).status, 400);
  const post = await request(`/api/spark/analysis/${symbol}`, { method: "POST", headers: { "X-Spark-Key": KEY } });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET");
  assert.equal((await request("/api/spark/orders")).status, 404);
});

test("analysis rejects a snapshot mismatch and serves only projected forecasts", async (t) => {
  const { env, analysis } = files(t);
  const get = await listen(t, mount(env));
  const endpoint = `/api/spark/analysis/${symbol}`;
  const row = analysis.analyses.find((item) => item.symbol === symbol);
  const short = analysis.horizons[1];
  Object.assign(short, { targetTradingDate: "2026-08-24", targetDateStatus: "CONFIRMED", calendarError: null });
  row.horizons = structuredClone(analysis.horizons);
  Object.assign(row.horizons[1], {
    upProbability: 0.7, downProbability: 0.3, modelVersion: "trading-horizon-logistic-v1",
    trainingSampleCount: 30, internalWeights: { bias: 1 },
  });
  fs.writeFileSync(env.SPARK_ANALYSIS_PATH, JSON.stringify(analysis));
  const forecast = await (await get(endpoint)).json();
  assert.equal(forecast.analyses[0].horizons[1].upProbability, 0.7);
  assert.equal(forecast.analyses[0].horizons[1].internalWeights, undefined);

  analysis.dataAsOf = "2026-08-14T18:00:00+09:00";
  fs.writeFileSync(env.SPARK_ANALYSIS_PATH, JSON.stringify(analysis));
  const mismatch = await get(endpoint);
  assert.equal(mismatch.status, 503);
  assert.deepEqual(await mismatch.json(), { error: "SPARK_UNAVAILABLE" });

  fs.writeFileSync(env.SPARK_SNAPSHOT_PATH, "broken-input-with-private-content");
  const invalid = await get(`/api/spark/snapshot/${symbol}`);
  assert.equal(invalid.status, 503);
  assert.deepEqual(await invalid.json(), { error: "SPARK_UNAVAILABLE" });
});

test("configuration without a separate key fails closed", async (t) => {
  const { env } = files(t);
  const get = await listen(t, mount({ ...env, SPARK_READ_API_KEY: env.APP_API_KEY }));
  const response = await get(`/api/spark/snapshot/${symbol}`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "SPARK_UNAVAILABLE" });
});
