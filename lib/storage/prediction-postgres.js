"use strict";

const predictor = require("../../predictor");
const { createMemoryStore } = require("./memory-store");
const { createPaperPgPool } = require("../paper/postgres/pg-pool");

function storageError(code, cause) {
  return Object.assign(new Error(code, { cause }), { code });
}

function createPostgresPredictor({ pool, calendar, nowFn }) {
  async function query(sql, params) {
    try {
      return await pool.query(sql, params);
    } catch (error) {
      throw storageError("PREDICTION_STORE_DB_ERROR", error);
    }
  }

  async function readSnapshot() {
    const { rows } = await query(
      "SELECT revision, predictions, model FROM prediction_store WHERE singleton = TRUE"
    );
    const snapshot = rows[0];
    if (!snapshot) throw storageError("PREDICTION_STORE_UNINITIALIZED");
    return snapshot;
  }

  async function run(method, args, maxAttempts = 1) {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const snapshot = await readSnapshot();

      const store = createMemoryStore(snapshot);
      const result = await predictor.createPredictor({ store, calendar, nowFn })[method](...args);
      if (method === "getModelStats") return result;

      const predictions = JSON.stringify(store.listPredictions());
      const model = JSON.stringify(store.getModel());
      if (predictions === JSON.stringify(snapshot.predictions) && model === JSON.stringify(snapshot.model)) {
        return result;
      }
      const updated = await query(
        `UPDATE prediction_store
         SET predictions = $1::jsonb, model = $2::jsonb, revision = revision + 1
         WHERE singleton = TRUE AND revision = $3`,
        [predictions, model === "null" ? null : model, snapshot.revision]
      );
      if (updated.rowCount === 1) return result;
    }
    throw storageError("PREDICTION_STORE_CONFLICT");
  }

  return {
    predict: (...args) => run("predict", args, 3),
    processMatured: (...args) => run("processMatured", args),
    trainFromHistory: (...args) => run("trainFromHistory", args),
    getModelStats: () => run("getModelStats", []),
    listPredictionRecords: async () => (await readSnapshot()).predictions,
  };
}

function createServerPredictor(env = process.env) {
  if (env.PREDICTION_DATABASE_URL === undefined) return predictor;
  const connectionString = env.PREDICTION_DATABASE_URL.trim();
  if (!connectionString) throw storageError("PREDICTION_STORE_CONFIG_INVALID");
  const pool = createPaperPgPool({ connectionString });
  pool.on("error", () => console.error("[prediction-store] idle connection error"));
  return createPostgresPredictor({ pool });
}

module.exports = { createPostgresPredictor, createServerPredictor };
