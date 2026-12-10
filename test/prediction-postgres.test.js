"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createPostgresPredictor, createServerPredictor } = require("../lib/storage/prediction-postgres");
const { createTradingCalendar } = require("../lib/calendar/krx-calendar");
const { BASE_DATE, TRADING_DAYS_2026_08 } = require("./fixtures/krx-calendar");

const calendar = createTradingCalendar(TRADING_DAYS_2026_08);
const nowFn = () => "2026-08-14T15:40:00+09:00";
const legacy = { id: "OLD-2026-08-01", code: "OLD", date: "2026-08-01", status: "resolved" };
const model = { weights: { bias: 0 }, trained: 3, wins: 2, losses: 1, appliedEvaluations: [] };

function predict(api, code) {
  return api.predict(code, { signals: [], rsi: 50, score: 50 }, 70000, {
    horizonType: "SHORT",
    horizonTradingDays: 5,
    candle: { tradingDate: BASE_DATE, isFinal: true, marketSession: "CLOSED" },
  });
}

function mature(api) {
  return api.processMatured(async () => [
    { date: "2026-08-24", close: 71000, isFinal: true, marketSession: "CLOSED" },
  ], { asOf: "2026-08-25" });
}

function createFakePool(snapshot) {
  return {
    snapshot,
    updateError: null,
    async query(sql, params) {
      if (sql.startsWith("SELECT")) return { rows: this.snapshot ? [structuredClone(this.snapshot)] : [] };
      assert.match(sql, /SET predictions = \$1::jsonb, model = \$2::jsonb, revision = revision \+ 1/);
      assert.match(sql, /WHERE singleton = TRUE AND revision = \$3/);
      if (this.updateError) throw this.updateError;
      const [predictions, model, revision] = params;
      if (revision !== this.snapshot.revision) return { rowCount: 0 };
      this.snapshot = { predictions: JSON.parse(predictions), model: JSON.parse(model), revision: revision + 1 };
      return { rowCount: 1 };
    },
  };
}

function usePool(pool) {
  return createPostgresPredictor({ pool, calendar, nowFn });
}

test("default keeps the JSON predictor; a blank Postgres setting is rejected", () => {
  assert.equal(createServerPredictor({}), require("../predictor"));
  assert.throws(() => createServerPredictor({ PREDICTION_DATABASE_URL: "" }), {
    code: "PREDICTION_STORE_CONFIG_INVALID",
  });
});

test("concurrent clients preserve distinct predictions and deduplicate identical input", async () => {
  const pool = createFakePool({ revision: 0, predictions: [legacy], model: null });
  await Promise.all([predict(usePool(pool), "005930"), predict(usePool(pool), "005930"), predict(usePool(pool), "000660")]);
  const stats = await usePool(pool).getModelStats();
  assert.equal(stats.pendingPredictions, 2);
  assert.deepEqual(pool.snapshot.predictions.map(({ code }) => code).sort(), ["000660", "005930", "OLD"]);
});

test("failed maturation leaves the original log and model intact; rerun applies once", async () => {
  const pool = createFakePool({ revision: 0, predictions: [legacy], model: null });
  await predict(usePool(pool), "005930");
  const before = structuredClone(pool.snapshot);
  pool.updateError = new Error("test write failed");
  await assert.rejects(mature(usePool(pool)), { code: "PREDICTION_STORE_DB_ERROR" });
  assert.deepEqual(pool.snapshot, before);
  pool.updateError = null;
  assert.equal((await mature(usePool(pool))).processed, 1);
  assert.equal((await mature(usePool(pool))).processed, 0);
  assert.equal((await usePool(pool).getModelStats()).trained, 1);
  assert.equal(pool.snapshot.predictions[1].targetClose, 71000);
});

test("uninitialized Postgres returns a distinct error", async () => {
  await assert.rejects(usePool(createFakePool(null)).getModelStats(), {
    code: "PREDICTION_STORE_UNINITIALIZED",
  });
});

const testConnection = process.env.PREDICTION_TEST_DATABASE_URL;
test("Postgres SQL, JSON import, repeated initialization and client recreation", { skip: !testConnection }, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: testConnection });
  t.after(() => pool.end());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prediction-import-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const predictionsFile = path.join(dir, "ai-predictions.json");
  const modelFile = path.join(dir, "ai-model.json");
  fs.writeFileSync(predictionsFile, JSON.stringify([legacy]));
  fs.writeFileSync(modelFile, JSON.stringify(model));
  function init(...args) {
    return execFileSync(process.execPath, [
      path.join(__dirname, "../scripts/init-prediction-store.js"), ...args,
    ], {
      env: { ...process.env, PREDICTION_MIGRATION_DATABASE_URL: testConnection },
      encoding: "utf8",
    });
  }

  assert.match(init("--from-json", predictionsFile, modelFile), /initialized \(1 predictions\)/);
  await Promise.all([predict(usePool(pool), "005930"), predict(usePool(pool), "005930")]);
  assert.match(init("--empty"), /already initialized/);
  assert.equal((await mature(usePool(pool))).processed, 1);
  const stats = await usePool(pool).getModelStats();
  assert.equal(stats.pendingPredictions, 0);
  assert.equal(stats.trained, 4);
  const { rows: [snapshot] } = await pool.query("SELECT revision, predictions FROM prediction_store");
  assert.equal(snapshot.revision, "2");
  assert.deepEqual(snapshot.predictions[0], legacy);
});
