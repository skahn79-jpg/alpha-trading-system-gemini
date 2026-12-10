"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createJsonFileStore } = require("../lib/storage");
const { createPaperPgPool } = require("../lib/paper/postgres/pg-pool");

async function main(args) {
  const [mode, predictionsFile, modelFile] = args;
  const connectionString = process.env.PREDICTION_MIGRATION_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("PREDICTION_MIGRATION_DATABASE_URL is required");

  let predictions = [];
  let model = null;
  if (mode === "--from-json" && (args.length === 2 || args.length === 3)) {
    const predictionsPath = path.resolve(predictionsFile);
    const modelPath = modelFile
      ? path.resolve(modelFile)
      : path.join(path.dirname(predictionsPath), "ai-model.json");
    const source = createJsonFileStore({ predictionsPath, modelPath });
    ({ predictions, model } = source.holdLockSync(() => {
      fs.accessSync(predictionsPath, fs.constants.R_OK);
      if (modelFile) fs.accessSync(modelPath, fs.constants.R_OK);
      return { predictions: source.listPredictions(), model: source.getModel() };
    }));
    if (modelFile && !model) throw new Error("JSON model unavailable");
  } else if (mode !== "--empty" || args.length !== 1) {
    throw new Error("Usage: --empty OR --from-json PREDICTIONS_JSON [MODEL_JSON]");
  }

  const schema = fs.readFileSync(path.join(__dirname, "../lib/storage/prediction-postgres.sql"), "utf8");
  const pool = createPaperPgPool({ connectionString });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '5000ms'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('alpha.prediction_store.init'))");
      await client.query(schema);
      const inserted = await client.query(
        `INSERT INTO prediction_store (singleton, predictions, model)
         VALUES (TRUE, $1::jsonb, $2::jsonb)
         ON CONFLICT (singleton) DO NOTHING`,
        [JSON.stringify(predictions), model === null ? null : JSON.stringify(model)]
      );
      await client.query("COMMIT");
      console.log(inserted.rowCount === 1
        ? `Prediction store initialized (${predictions.length} predictions)`
        : "Prediction store already initialized");
    } finally {
      // Closing the connection also rolls back any unfinished transaction.
      client.release(true);
    }
  } catch {
    throw new Error("DATABASE_ERROR");
  } finally {
    await pool.end();
  }
}

main(process.argv.slice(2)).catch((error) => {
  const safeCodes = new Set(["ENOENT", "EACCES", "STORE_BUSY", "CORRUPTED_JSON"]);
  const detail = safeCodes.has(error.code) ? error.code : error.code ? "DATABASE_ERROR" : error.message;
  console.error(`Prediction store initialization failed: ${detail}`);
  process.exitCode = 1;
});
