"use strict";

const fs = require("node:fs");
const { loadCalendarSnapshot } = require("../lib/calendar/calendar-snapshot");
const { buildTradingHorizonAnalysis } = require("../lib/spark/trading-horizon-analysis");

const [snapshotPath, calendarPath] = process.argv.slice(2);
if (process.argv.length < 3 || process.argv.length > 4) {
  console.error("Usage: node scripts/export-trading-horizon-analysis.js MARKET_CLOSE_JSON [CALENDAR_JSON]");
  process.exitCode = 1;
} else {
  try {
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
    const calendar = calendarPath
      ? loadCalendarSnapshot(JSON.parse(fs.readFileSync(calendarPath, "utf8"))).provider
      : undefined;
    process.stdout.write(JSON.stringify(buildTradingHorizonAnalysis(snapshot, calendar), null, 2) + "\n");
  } catch (error) {
    console.error(error.code === "HORIZON_INVALID_SNAPSHOT" ? error.code : "HORIZON_EXPORT_FAILED");
    process.exitCode = 1;
  }
}
