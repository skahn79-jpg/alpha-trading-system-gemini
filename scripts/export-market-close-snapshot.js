"use strict";

const fs = require("node:fs");
const { buildMarketCloseSnapshot } = require("../lib/spark/market-close-snapshot");

const [sourcePath, allowlistPath] = process.argv.slice(2);

if (process.argv.length !== 4) {
  console.error("Usage: node scripts/export-market-close-snapshot.js INPUT_JSON ALLOWLIST_JSON");
  process.exitCode = 1;
} else {
  try {
    const source = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
    const allowlist = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
    const snapshot = buildMarketCloseSnapshot(source, allowlist);
    process.stdout.write(JSON.stringify(snapshot, null, 2) + "\n");
  } catch (error) {
    const message = error.code?.startsWith("SNAPSHOT_") ? error.code : "SNAPSHOT_EXPORT_FAILED";
    console.error(message);
    process.exitCode = 1;
  }
}
