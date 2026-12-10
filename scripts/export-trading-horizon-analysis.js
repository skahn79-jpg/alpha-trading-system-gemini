"use strict";

const fs = require("node:fs");
const { loadCalendarSnapshot } = require("../lib/calendar/calendar-snapshot");
const { buildTradingHorizonAnalysis } = require("../lib/spark/trading-horizon-analysis");
const { createPostgresPredictor } = require("../lib/storage/prediction-postgres");
const { createPaperPgPool } = require("../lib/paper/postgres/pg-pool");

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function readPredictionRecords(source) {
  if (source === undefined) return undefined;
  if (source !== "--postgres") return readJson(source);

  const connectionString = process.env.PREDICTION_DATABASE_URL?.trim();
  if (!connectionString) {
    throw Object.assign(new Error("PREDICTION_STORE_CONFIG_INVALID"), { code: "PREDICTION_STORE_CONFIG_INVALID" });
  }
  const pool = createPaperPgPool({ connectionString });
  try {
    return await createPostgresPredictor({ pool }).listPredictionRecords();
  } finally {
    await pool.end();
  }
}

async function main(args) {
  const [snapshotPath, calendarPath, predictionSource] = args;
  if (args.length < 1 || args.length > 3) {
    console.error("Usage: node scripts/export-trading-horizon-analysis.js MARKET_CLOSE_JSON [CALENDAR_JSON [PREDICTIONS_JSON|--postgres]]");
    process.exitCode = 1;
    return;
  }
  const snapshot = readJson(snapshotPath);
  const calendar = calendarPath ? loadCalendarSnapshot(readJson(calendarPath)).provider : undefined;
  const predictions = await readPredictionRecords(predictionSource);
  const output = buildTradingHorizonAnalysis(snapshot, calendar, predictions);
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
}

main(process.argv.slice(2)).catch((error) => {
  const safeCodes = ["HORIZON_INVALID_SNAPSHOT", "HORIZON_INVALID_PREDICTION_LOG",
    "PREDICTION_STORE_CONFIG_INVALID", "PREDICTION_STORE_UNINITIALIZED", "PREDICTION_STORE_DB_ERROR"];
  console.error(safeCodes.includes(error.code) ? error.code : "HORIZON_EXPORT_FAILED");
  process.exitCode = 1;
});
