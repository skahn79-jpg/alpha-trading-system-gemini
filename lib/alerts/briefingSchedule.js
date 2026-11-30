'use strict';

/**
 * Weekday KST slots for the Mac launchd runner.
 * 07:55 healthcheck, 08:00 run, 08:10 retry, 08:25 final retry.
 * The runner sends the one-line failure push only after the final retry fails.
 */
function decideBriefingSlot({ weekday, hour, minute, state = null } = {}) {
  const dow = Number(weekday);
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isInteger(dow) || !Number.isInteger(h) || !Number.isInteger(m)) {
    return { action: 'noop', reason: 'invalid_clock' };
  }
  if (dow === 0 || dow === 6) return { action: 'skip', reason: 'weekend' };
  if (h === 7 && m >= 55 && m <= 59) return { action: 'healthcheck' };
  const ok = !!(state && state.ok);
  if (h === 8 && m >= 0 && m < 10) return { action: 'run' };
  if (h === 8 && m >= 10 && m < 25) {
    if (ok) return { action: 'noop', reason: 'already_ok' };
    return { action: 'retry', attempt: 1 };
  }
  if (h === 8 && m >= 25 && m < 40) {
    if (ok) return { action: 'noop', reason: 'already_ok' };
    if (state && state.failureNotified) return { action: 'noop', reason: 'failure_already_sent' };
    return { action: 'retry_final', attempt: 2 };
  }
  return { action: 'noop', reason: 'outside_window' };
}

module.exports = { decideBriefingSlot };
