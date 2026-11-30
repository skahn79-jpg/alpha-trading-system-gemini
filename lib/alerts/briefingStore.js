'use strict';

const fs = require('fs');
const path = require('path');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function resolveStoreDir(dir) {
  return dir || process.env.BRIEFING_STORE_DIR || path.join(process.cwd(), 'data', 'morning-briefings');
}

function assertDate(date) {
  const s = String(date || '');
  if (!DATE_RE.test(s)) {
    const err = new Error('INVALID_DATE');
    err.code = 'INVALID_DATE';
    throw err;
  }
  return s;
}

function fileFor(dir, date) {
  return path.join(resolveStoreDir(dir), `${assertDate(date)}.json`);
}

function saveBriefing(briefing, dir) {
  const store = resolveStoreDir(dir);
  fs.mkdirSync(store, { recursive: true });
  const target = fileFor(store, briefing.marketDate);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(briefing, null, 2)}\n`);
  fs.renameSync(tmp, target);
  return briefing;
}

function readBriefing(date, dir) {
  const target = fileFor(dir, date);
  if (!fs.existsSync(target)) return null;
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}

function readLatestBriefing(dir) {
  const store = resolveStoreDir(dir);
  if (!fs.existsSync(store)) return null;
  const files = fs
    .readdirSync(store)
    .filter((name) => DATE_RE.test(name.replace(/\.json$/, '')) && name.endsWith('.json'))
    .sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(store, files[files.length - 1]), 'utf8'));
}

module.exports = {
  resolveStoreDir,
  saveBriefing,
  readBriefing,
  readLatestBriefing,
};
