#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { decideBriefingSlot } = require('../../lib/alerts/briefingSchedule');

function kstParts(date) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const map = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const weekday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[map.weekday];
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  return {
    weekday,
    hour,
    minute: Number(map.minute),
    date: `${map.year}-${map.month}-${map.day}`,
  };
}

function readState(file, date) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || parsed.date !== date) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeState(file, state) {
  if (!file) return;
  fs.mkdirSync(require('path').dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

function arg(name) {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return null;
  return process.argv[idx + 1] || '';
}

const now = process.env.BRIEFING_NOW ? new Date(process.env.BRIEFING_NOW) : new Date();
const clock = kstParts(now);
const stateFile = arg('--state');
const mark = arg('--mark');
const state = readState(stateFile, clock.date) || {
  date: clock.date,
  ok: false,
  attempts: 0,
  failureNotified: false,
};

if (mark) {
  if (mark === 'ok') state.ok = true;
  if (mark === 'attempt') state.attempts = Number(state.attempts || 0) + 1;
  if (mark === 'failure') state.failureNotified = true;
  state.date = clock.date;
  writeState(stateFile, state);
}

const slot = decideBriefingSlot({
  weekday: clock.weekday,
  hour: clock.hour,
  minute: clock.minute,
  state,
});

process.stdout.write(`action=${slot.action}\n`);
process.stdout.write(`date=${clock.date}\n`);
process.stdout.write(`attempt=${slot.attempt || 0}\n`);
process.stdout.write(`reason=${slot.reason || ''}\n`);
