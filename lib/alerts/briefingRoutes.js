'use strict';

const express = require('express');
const { formatKstDate } = require('../calendar/kst');
const { resolveBriefingConfig, DISCLAIMER } = require('./briefingConfig');
const { buildMorningBriefing, buildMorningPush, failurePush } = require('./morningBriefing');
const { saveBriefing, readBriefing, readLatestBriefing } = require('./briefingStore');
const { fetchUsOvernightYahoo } = require('./usOvernight');
const { fetchBriefingNews, summarizeBriefingNews } = require('./briefingNews');
const { getMosMacroSnapshot } = require('./mosMacroSnapshot');
const { buildMacroReport } = require('../../macro');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function readSecret(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  return req.get('x-briefing-secret') || req.query.secret || body.secret || '';
}

function triggerAuthError(req) {
  const secret = process.env.ALERT_CHECK_SECRET || process.env.BRIEFING_TRIGGER_SECRET || '';
  const production = process.env.NODE_ENV === 'production';
  if (production && !secret) {
    return { status: 503, body: { ok: false, error: 'ALERT_CHECK_SECRET required in production' } };
  }
  if (secret && readSecret(req) !== secret) {
    return { status: 401, body: { ok: false, error: 'Invalid secret' } };
  }
  return null;
}

function requestedDate(req, now) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const raw = req.query.date || body.date || formatKstDate(now());
  if (!DATE_RE.test(String(raw))) return null;
  return String(raw);
}

function wantsPush(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  return body.push === true || req.query.push === '1';
}

function wantsForce(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  return body.force === true || req.query.force === '1' || req.query.refresh === '1';
}

function createBriefingRouter(overrides = {}) {
  const router = express.Router();
  const storeDir = overrides.storeDir;
  const now = typeof overrides.now === 'function' ? overrides.now : () => new Date();
  const sendPush = overrides.sendPush || (async (payload) => {
    const apns = require('../../apns');
    return apns.sendPushToAll(payload);
  });
  const fetchDailyCandles = overrides.fetchDailyCandles;
  const fetchMacro = overrides.fetchMacro || (async () => {
    const snap = await getMosMacroSnapshot();
    return snap;
  });
  const fetchUsOvernight = overrides.fetchUsOvernight || (async () => fetchUsOvernightYahoo());
  const fetchFred = overrides.fetchFred || (async () => buildMacroReport());
  const fetchNews = overrides.fetchNews || (async () => {
    const { MOS_BOARD_WATCHLIST } = require('./mosWatchlist');
    const config = overrides.config || resolveBriefingConfig();
    return fetchBriefingNews({
      holdings: config.holdings,
      watch: MOS_BOARD_WATCHLIST,
      now: now(),
      llm: config.llmNews,
      summarizeNews: config.llmNews ? (overrides.summarizeNews || summarizeBriefingNews) : null,
    });
  });

  async function deliver(briefing) {
    const copy = buildMorningPush(briefing);
    const config = overrides.config || resolveBriefingConfig();
    if (briefing.marketClosed && !config.pushOnClosed) {
      return { ok: false, skipped: 'market_closed', sent: 0 };
    }
    try {
      const result = await sendPush({
        title: copy.title,
        body: copy.body,
        extra: {
          type: 'morning-briefing',
          marketDate: briefing.marketDate,
          deeplink: 'alpha://dashboard',
          disclaimer: DISCLAIMER,
        },
      });
      return {
        ok: !!(result && result.ok),
        sent: result && result.sent != null ? result.sent : 0,
        skipped: result && result.reason ? result.reason : null,
      };
    } catch (err) {
      console.warn('[briefing] push failed', err && err.code ? err.code : 'PUSH_FAILED');
      return { ok: false, sent: 0, skipped: 'PUSH_FAILED' };
    }
  }

  async function buildAndStore(date, { push }) {
    const briefing = await buildMorningBriefing({
      now: now(),
      marketDate: date,
      fetchDailyCandles,
      fetchMacro,
      fetchUsOvernight,
      fetchNews,
      fetchFred,
      config: overrides.config,
    });
    briefing.wouldExecEnter = false;
    briefing.paperLive = false;
    let pushResult = { ok: false, skipped: 'not_requested', sent: 0 };
    if (push) pushResult = await deliver(briefing);
    briefing.push = pushResult;
    saveBriefing(briefing, storeDir);
    console.info(`[briefing] ${briefing.marketDate} partial=${briefing.partial} enter=${briefing.mos && briefing.mos.enterCount} push=${pushResult.ok}`);
    return briefing;
  }

  router.get('/latest', (req, res) => {
    const latest = readLatestBriefing(storeDir);
    if (!latest) return res.status(404).json({ ok: false, error: 'NO_BRIEFING', unavailable: true });
    latest.wouldExecEnter = false;
    latest.paperLive = false;
    return res.json(latest);
  });

  router.get('/morning', async (req, res) => {
    try {
      const date = requestedDate(req, now);
      if (!date) return res.status(400).json({ ok: false, error: 'INVALID_DATE' });
      const force = wantsForce(req);
      const existing = readBriefing(date, storeDir);
      if (existing && !force) {
        existing.wouldExecEnter = false;
        existing.paperLive = false;
        return res.json({ ...existing, cached: true });
      }
      const auth = triggerAuthError(req);
      if (auth) return res.status(auth.status).json(auth.body);
      const briefing = await buildAndStore(date, { push: wantsPush(req) });
      return res.json(briefing);
    } catch (err) {
      console.warn('[briefing] build failed', err && err.code ? err.code : 'BRIEFING_BUILD_FAILED');
      return res.status(502).json({ ok: false, error: err && err.code ? err.code : 'BRIEFING_BUILD_FAILED' });
    }
  });

  router.post('/morning', async (req, res) => {
    try {
      const auth = triggerAuthError(req);
      if (auth) return res.status(auth.status).json(auth.body);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (body.failureNotice === true) {
        const copy = failurePush();
        const result = await sendPush({
          title: copy.title,
          body: copy.body,
          extra: { type: 'morning-briefing-failure', disclaimer: DISCLAIMER },
        });
        return res.json({
          ok: false,
          paperLive: false,
          wouldExecEnter: false,
          failureNotice: true,
          push: { ok: !!(result && result.ok), sent: result && result.sent != null ? result.sent : 0 },
        });
      }
      const date = requestedDate(req, now);
      if (!date) return res.status(400).json({ ok: false, error: 'INVALID_DATE' });
      const push = wantsPush(req);
      const force = wantsForce(req);
      const existing = readBriefing(date, storeDir);
      if (existing && !force) {
        if (push && existing.push && existing.push.ok) {
          existing.wouldExecEnter = false;
          existing.paperLive = false;
          return res.json({ ...existing, cached: true });
        }
        if (push && (!existing.push || !existing.push.ok)) {
          const pushResult = await deliver(existing);
          existing.push = pushResult;
          existing.wouldExecEnter = false;
          existing.paperLive = false;
          saveBriefing(existing, storeDir);
          return res.json(existing);
        }
        if (!push) {
          existing.wouldExecEnter = false;
          existing.paperLive = false;
          return res.json({ ...existing, cached: true });
        }
      }
      const briefing = await buildAndStore(date, { push });
      return res.json(briefing);
    } catch (err) {
      console.warn('[briefing] build failed', err && err.code ? err.code : 'BRIEFING_BUILD_FAILED');
      return res.status(502).json({ ok: false, error: err && err.code ? err.code : 'BRIEFING_BUILD_FAILED' });
    }
  });

  return router;
}

module.exports = { createBriefingRouter, triggerAuthError };
