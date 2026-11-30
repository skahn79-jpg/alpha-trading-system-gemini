'use strict';

const { V11, RESEARCH, PAPER_LIVE } = require('./mosConfig');

const DISCLAIMER =
  '알림·참고용입니다. 투자 권유가 아닙니다. Paper/Live 실주문은 잠겨 있습니다. 숫자는 전일 종가·공개 시세 기준일 수 있고, 지연·누락이 있을 수 있습니다. 판단과 주문은 본인 책임입니다.';

const DEFAULT_HOLDINGS = Object.freeze([
  Object.freeze({ code: '005930', name: '삼성전자', qty: 8, sectorId: 'KR_SEMIS_IT' }),
  Object.freeze({ code: '000660', name: 'SK하이닉스', qty: 2, sectorId: 'KR_SEMIS_IT' }),
]);

function boolEnv(value, fallback) {
  if (value == null || value === '') return fallback;
  const s = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function parseFraction(value, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  if (n > 1) return n / 100;
  return n;
}

function parseHoldingsJson(raw) {
  if (raw == null || String(raw).trim() === '') {
    return { holdings: DEFAULT_HOLDINGS.map((h) => ({ ...h })), error: null, usedDefault: true };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { holdings: [], error: 'HOLDINGS_CONFIG_INVALID', usedDefault: false };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { holdings: [], error: 'HOLDINGS_CONFIG_INVALID', usedDefault: false };
  }
  const holdings = [];
  for (const row of parsed) {
    const code = String(row.code || '').trim();
    const qty = Number(row.qty);
    const name = String(row.name || '').trim();
    const sectorId = String(row.sectorId || 'KR_SEMIS_IT').trim();
    if (!/^\d{6}$/.test(code) || !name || !Number.isFinite(qty) || qty <= 0) {
      return { holdings: [], error: 'HOLDINGS_CONFIG_INVALID', usedDefault: false };
    }
    holdings.push({ code, name, qty, sectorId });
  }
  return { holdings, error: null, usedDefault: false };
}

function parseAvgPrices(raw) {
  if (raw == null || String(raw).trim() === '') return { avgPrices: {}, error: null };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { avgPrices: {}, error: 'AVG_PRICE_CONFIG_INVALID' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { avgPrices: {}, error: 'AVG_PRICE_CONFIG_INVALID' };
  }
  const avgPrices = {};
  for (const [code, value] of Object.entries(parsed)) {
    if (!/^\d{6}$/.test(code)) return { avgPrices: {}, error: 'AVG_PRICE_CONFIG_INVALID' };
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return { avgPrices: {}, error: 'AVG_PRICE_CONFIG_INVALID' };
    avgPrices[code] = n;
  }
  return { avgPrices, error: null };
}

function parseClosedDates(raw) {
  if (raw == null || String(raw).trim() === '') return [];
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
}

function parseOptionalNumber(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseOptionalInt(raw, fallback) {
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return fallback;
  return n;
}

/**
 * Configurable briefing knobs. Defaults are the locked v1 choices:
 * partial-profit +15%, no fabricated average cost, server holdings 005930x8 / 000660x2, LLM off.
 */
function resolveBriefingConfig(env = process.env, overrides = {}) {
  const holdingsParsed = overrides.holdings
    ? { holdings: overrides.holdings, error: null, usedDefault: false }
    : parseHoldingsJson(env.BRIEFING_HOLDINGS);
  const avgParsed = overrides.avgPrices
    ? { avgPrices: overrides.avgPrices, error: null }
    : parseAvgPrices(env.BRIEFING_AVG_PRICES);

  const fearRaw = overrides.fearGreed !== undefined ? overrides.fearGreed : parseOptionalNumber(env.BRIEFING_FEAR_GREED);
  const fearGreed = fearRaw == null ? null : Number(fearRaw);

  return {
    paperLive: PAPER_LIVE,
    version: V11.version,
    partialProfitThreshold: parseFraction(
      overrides.partialProfitThreshold != null ? overrides.partialProfitThreshold : env.BRIEFING_PARTIAL_PROFIT_PCT,
      0.15
    ),
    partialBounce: parseFraction(env.BRIEFING_PARTIAL_BOUNCE, V11.psychology.chaseBounce),
    chaseBounce: parseFraction(env.BRIEFING_CHASE_BOUNCE, V11.psychology.chaseBounce),
    fomoFg: Number.isFinite(Number(env.BRIEFING_FOMO_FG)) ? Number(env.BRIEFING_FOMO_FG) : V11.psychology.fomoFg,
    spikeSince: RESEARCH.spike.chasePctSinceSignal,
    gapOpen: RESEARCH.spike.gapOpenPct,
    dailyEnterCap: V11.psychology.dailyEnterCap,
    holdingsSource: String(overrides.holdingsSource || env.BRIEFING_HOLDINGS_SOURCE || 'config').trim().toLowerCase(),
    holdings: holdingsParsed.holdings,
    holdingsConfigError: holdingsParsed.error,
    avgPrices: avgParsed.avgPrices,
    avgConfigError: avgParsed.error,
    llmNews: overrides.llmNews != null ? !!overrides.llmNews : boolEnv(env.BRIEFING_LLM_NEWS, false),
    pushOnClosed: overrides.pushOnClosed != null ? !!overrides.pushOnClosed : boolEnv(env.BRIEFING_PUSH_ON_CLOSED, false),
    fearGreed: Number.isFinite(fearGreed) ? fearGreed : null,
    entersToday: overrides.entersToday != null ? overrides.entersToday : parseOptionalInt(env.BRIEFING_ENTERS_TODAY, 0),
    closedDates: parseClosedDates(env.BRIEFING_CLOSED_DATES),
    disclaimer: DISCLAIMER,
  };
}

module.exports = {
  DISCLAIMER,
  DEFAULT_HOLDINGS,
  resolveBriefingConfig,
  parseFraction,
  parseHoldingsJson,
  parseAvgPrices,
};
