'use strict';

const { formatKstDate, formatKstDateTimeIso } = require('../calendar/kst');
const { addCalendarDays, isWeekendUtcCivilDate } = require('../calendar/krx-calendar');
const { scoreMosOpportunity } = require('./mosOpportunityScore');
const { rho60VsIndex } = require('./mosMacroSnapshot');
const { MOS_BOARD_WATCHLIST } = require('./mosWatchlist');
const { resolveBriefingConfig, DISCLAIMER } = require('./briefingConfig');
const { resolveBriefingHoldings, avgPriceFor } = require('./briefingHoldings');
const { decideHoldingVerdict } = require('./briefingVerdict');
const { buildUsContext } = require('./usOvernight');

const PUSH_BODY_LIMIT = 140;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round0(n) {
  return Math.round(n);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeCandles(candles) {
  const rows = [];
  for (const c of candles || []) {
    if (!c || typeof c !== 'object') continue;
    let date = String(c.date || '');
    if (/^\d{8}$/.test(date)) date = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
    const close = num(c.close);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || close == null) continue;
    rows.push({
      date,
      open: num(c.open),
      high: num(c.high) != null ? num(c.high) : close,
      low: num(c.low) != null ? num(c.low) : close,
      close,
    });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return rows;
}

function discountFromCandles(candles) {
  if (!candles || candles.length < 30) return null;
  let max = 0;
  let last = null;
  for (const c of candles) {
    if (Number.isFinite(c.high)) max = Math.max(max, c.high);
    last = c.close;
  }
  if (!last || max <= 0) return null;
  return Math.max(0, 1 - last / max);
}

function r20FromCandles(candles) {
  if (!candles || candles.length < 21) return null;
  const last = candles[candles.length - 1].close;
  const prev = candles[candles.length - 21].close;
  if (!last || !prev) return null;
  return last / prev - 1;
}

function bounceFrom5dLow(candles) {
  if (!candles || candles.length < 5) return null;
  const window = candles.slice(-5);
  let low = Infinity;
  for (const c of window) {
    if (Number.isFinite(c.low)) low = Math.min(low, c.low);
  }
  const close = candles[candles.length - 1].close;
  if (!Number.isFinite(low) || low <= 0 || !Number.isFinite(close)) return null;
  return close / low - 1;
}

function aboveMa20(candles) {
  if (!candles || candles.length < 20) return null;
  let sum = 0;
  for (const c of candles.slice(-20)) sum += c.close;
  const ma = sum / 20;
  const close = candles[candles.length - 1].close;
  if (!ma || !Number.isFinite(close)) return null;
  return close > ma;
}

function previousWeekday(ymd) {
  let d = addCalendarDays(ymd, -1);
  while (isWeekendUtcCivilDate(d)) d = addCalendarDays(d, -1);
  return d;
}

function assessMarket(marketDate, config) {
  if (isWeekendUtcCivilDate(marketDate)) {
    return { marketClosed: true, reason: 'weekend', holidayCalendar: 'not_applicable' };
  }
  if ((config.closedDates || []).includes(marketDate)) {
    return { marketClosed: true, reason: 'configured_holiday', holidayCalendar: 'config' };
  }
  return { marketClosed: false, reason: 'weekday', holidayCalendar: 'unavailable' };
}

function clockFrom(input) {
  if (input instanceof Date) return input;
  if (typeof input === 'string' || typeof input === 'number') return new Date(input);
  return new Date();
}

/** Bars on or after marketDate are the session being judged, not the prior close. */
function clipCandlesToPrevClose(candles, marketDate) {
  if (!marketDate) return candles;
  return candles.filter((c) => c.date < marketDate);
}

function valueHolding(row, candles, avgPrice, marketDate) {
  const last = candles.length ? candles[candles.length - 1] : null;
  const prev = candles.length >= 2 ? candles[candles.length - 2] : null;
  const base = {
    code: row.code,
    name: row.name,
    qty: row.qty,
    sectorId: row.sectorId,
    priceBasis: 'prev_close',
    avgPrice: avgPrice == null ? null : avgPrice,
  };
  if (!last) {
    return {
      ...base,
      prevClose: null,
      changePct: null,
      marketValue: null,
      pnl: null,
      pnlPct: null,
      asOf: null,
      stale: null,
      unavailable: true,
    };
  }
  const changePct = prev && prev.close ? round2((last.close / prev.close - 1) * 100) : null;
  let pnl = null;
  let pnlPct = null;
  if (avgPrice != null) {
    pnl = round0((last.close - avgPrice) * row.qty);
    pnlPct = round2((last.close / avgPrice - 1) * 100);
  }
  const expected = previousWeekday(marketDate);
  const stale = last.date < expected;
  return {
    ...base,
    prevClose: last.close,
    changePct,
    marketValue: round0(last.close * row.qty),
    pnl,
    pnlPct,
    asOf: last.date,
    stale,
    unavailable: false,
  };
}

function summarizeFred(report) {
  if (!report || report.ok === false || !Array.isArray(report.indicators)) {
    return { unavailable: true, mood: null, moodLabel: null, vixcls: null, dgs10: null, dxy: null, updatedAt: null };
  }
  const byId = {};
  for (const ind of report.indicators) {
    if (ind && ind.id) byId[ind.id] = ind;
  }
  const pick = (id) => {
    const row = byId[id];
    if (!row || !Number.isFinite(Number(row.value))) return null;
    return { value: Number(row.value), date: row.date || null };
  };
  return {
    unavailable: false,
    mood: report.mood || null,
    moodLabel: report.moodLabel || null,
    updatedAt: report.updatedAt || null,
    cacheNote: 'FRED는 6시간 캐시입니다. 전일 또는 그 이전 공시 수준일 수 있습니다.',
    vixcls: pick('VIXCLS'),
    dgs10: pick('DGS10'),
    dxy: pick('DTWEXBGS'),
  };
}

function watchUniverse(holdings) {
  const byCode = new Map();
  for (const row of holdings || []) byCode.set(row.code, { ...row, market: 'KR' });
  for (const row of MOS_BOARD_WATCHLIST) {
    if (!byCode.has(row.code)) byCode.set(row.code, { code: row.code, name: row.name, sectorId: row.sectorId, market: 'KR', qty: null });
  }
  return [...byCode.values()];
}

function scoreRow(row, candles, macro, config) {
  const d = discountFromCandles(candles);
  const r20 = r20FromCandles(candles);
  const bounce = bounceFrom5dLow(candles);
  const ma = aboveMa20(candles);
  const rho60 = macro && Array.isArray(macro.kospi) ? rho60VsIndex(candles, macro.kospi) : null;
  if (d == null) {
    return {
      code: row.code,
      name: row.name,
      sectorId: row.sectorId,
      d: null,
      deltaStar: null,
      r20,
      rho60,
      S_F_mkt: null,
      minSF: null,
      F_mkt: null,
      Enter: false,
      wouldAlertEnter: false,
      wouldExecEnter: false,
      f: null,
      severity: null,
      bits: null,
      blockReasons: ['MISSING_D'],
      psychology: { reasons: [] },
      spike: { reasons: [] },
      label: '관찰',
      unavailable: true,
      bounceFrom5dLow: bounce,
      aboveMa20: ma,
    };
  }
  const psychology = {};
  if (bounce != null) psychology.bounceFrom5dLow = bounce;
  if (config.fearGreed != null) psychology.fearGreed = config.fearGreed;
  if (config.entersToday >= config.dailyEnterCap) psychology.entersToday = config.entersToday;
  const scored = scoreMosOpportunity({
    ticker: `${row.code}.KS`,
    code: row.code,
    name: row.name,
    sectorId: row.sectorId,
    market: 'KR',
    d,
    r20,
    rho60,
    vix: macro ? macro.vix : null,
    dVix5d: macro ? macro.dVix5d : null,
    dFx5d: macro ? macro.dFx5d : null,
    krUsDdGap: macro ? macro.krUsDdGap : null,
    sessionOverride: 'regular',
    psychology,
  });
  return {
    code: row.code,
    name: row.name,
    sectorId: row.sectorId,
    d: scored.d,
    deltaStar: scored.deltaStar,
    r20,
    rho60,
    S_F_mkt: scored.S_F_mkt ?? null,
    minSF: scored.minSF ?? null,
    F_mkt: scored.F_mkt === 0 || scored.F_mkt === 1 ? scored.F_mkt : null,
    Enter: !!scored.Enter,
    wouldAlertEnter: !!scored.Enter,
    wouldExecEnter: false,
    f: scored.f ?? null,
    severity: scored.psychology?.severity || null,
    bits: scored.bits || null,
    blockReasons: scored.blockReasons || [],
    psychology: { reasons: scored.psychology?.reasons || [] },
    spike: { reasons: scored.spike?.reasons || [] },
    label: scored.Enter ? '진입 후보' : '관찰',
    unavailable: false,
    bounceFrom5dLow: bounce,
    aboveMa20: ma,
  };
}

function emptyClosedPayload({ asOf, marketDate, config, reason }) {
  return {
    ok: true,
    paperLive: false,
    wouldExecEnter: false,
    generatedBy: 'morning-briefing',
    version: config.version,
    asOf,
    marketDate,
    marketClosed: true,
    marketClosedReason: reason,
    priceBasis: 'prev_close',
    nxtExcluded: true,
    partial: false,
    holdingsSource: config.holdingsSource,
    holdings: [],
    totals: { marketValue: null, pnl: null, priceBasis: 'prev_close', priceIncomplete: false },
    verdicts: [],
    mos: { enterCount: 0, items: [], unavailable: true },
    macro: { unavailable: true, bits: { C_vix: null, C_fx: null, C_kr: null }, fredMood: null },
    usOvernight: { session: 'RTH_CLOSE', priceBasis: 'prev_close', unavailable: true, items: [], context: null },
    news: { unavailable: true, llm: false, summary: null, byTicker: {}, general: [] },
    missing: [],
    disclaimer: DISCLAIMER,
    note: '휴장일이라 브리핑을 생략했습니다.',
  };
}

function isSoftMissing(code) {
  if (code === 'KRX_HOLIDAY_CALENDAR_UNAVAILABLE') return true;
  if (code === 'FEAR_GREED_UNAVAILABLE') return true;
  if (code.startsWith('AVG_PRICE_UNSET:')) return true;
  return false;
}

async function resolveSection(provided, fetcher) {
  if (provided !== undefined) return { value: provided, failed: provided == null };
  if (typeof fetcher === 'function') {
    try {
      const value = await fetcher();
      return { value, failed: value == null };
    } catch {
      return { value: null, failed: true };
    }
  }
  return { value: null, failed: true };
}

async function buildMorningBriefing(options = {}) {
  const now = clockFrom(options.now);
  const config = options.config || resolveBriefingConfig(options.env || process.env, options.configOverrides || {});
  const marketDate = options.marketDate || formatKstDate(now);
  const asOf = options.asOf || formatKstDateTimeIso(now);
  const market = assessMarket(marketDate, config);
  if (market.marketClosed) {
    return emptyClosedPayload({ asOf, marketDate, config, reason: market.reason });
  }

  const resolved = await resolveBriefingHoldings(config);
  const missing = [];
  if (market.holidayCalendar === 'unavailable') missing.push('KRX_HOLIDAY_CALENDAR_UNAVAILABLE');
  if (config.fearGreed == null) missing.push('FEAR_GREED_UNAVAILABLE');
  if (config.avgConfigError) missing.push(config.avgConfigError);
  if (!resolved.ok && resolved.reason) missing.push(resolved.reason);

  const holdings = resolved.holdings || [];
  for (const row of holdings) {
    if (avgPriceFor(config, row.code) == null && !config.avgConfigError) missing.push(`AVG_PRICE_UNSET:${row.code}`);
  }

  const universe = watchUniverse(holdings);
  const candleMap = {};
  if (typeof options.fetchDailyCandles !== 'function') {
    for (const row of universe) candleMap[row.code] = { error: 'CANDLE_SOURCE_MISSING' };
  } else {
    await Promise.all(universe.map(async (row) => {
      try {
        const normalized = normalizeCandles(await options.fetchDailyCandles(row.code, 780));
        candleMap[row.code] = clipCandlesToPrevClose(normalized, marketDate);
      } catch {
        candleMap[row.code] = { error: 'CANDLE_FETCH_FAILED' };
      }
    }));
  }

  const [macroSection, usSection, newsSection, fredSection] = await Promise.all([
    resolveSection(options.macro, options.fetchMacro),
    resolveSection(options.usOvernight, options.fetchUsOvernight),
    resolveSection(options.news, options.fetchNews),
    resolveSection(options.fred, options.fetchFred),
  ]);

  const macro = macroSection.value;
  if (macroSection.failed) missing.push('MACRO_UNAVAILABLE');

  const scored = universe.map((row) => {
    const candles = Array.isArray(candleMap[row.code]) ? candleMap[row.code] : [];
    if (candleMap[row.code] && candleMap[row.code].error) missing.push(`PRICE_UNAVAILABLE:${row.code}`);
    return scoreRow(row, candles, macro, config);
  });
  scored.sort((a, b) => Number(b.Enter) - Number(a.Enter) || (b.f || 0) - (a.f || 0) || (b.d || 0) - (a.d || 0));

  const holdingRows = [];
  const verdicts = [];
  let marketValue = 0;
  let valueCount = 0;
  let pnlSum = 0;
  let pnlCount = 0;
  for (const row of holdings) {
    const candles = Array.isArray(candleMap[row.code]) ? candleMap[row.code] : [];
    if (!candles.length) missing.push(`PRICE_UNAVAILABLE:${row.code}`);
    const avg = avgPriceFor(config, row.code);
    const valued = valueHolding(row, candles, avg, marketDate);
    holdingRows.push(valued);
    if (valued.marketValue != null) {
      marketValue += valued.marketValue;
      valueCount += 1;
    }
    if (valued.pnl != null) {
      pnlSum += valued.pnl;
      pnlCount += 1;
    }
    const mos = scored.find((s) => s.code === row.code);
    const verdict = decideHoldingVerdict({
      close: valued.prevClose,
      avgPrice: valued.avgPrice,
      bounceFrom5dLow: mos ? mos.bounceFrom5dLow : bounceFrom5dLow(candles),
      aboveMa20: mos ? mos.aboveMa20 : aboveMa20(candles),
      fearGreed: config.fearGreed,
      fMkt: mos ? mos.F_mkt : null,
      psyReasons: mos?.psychology?.reasons || [],
      spikeReasons: mos?.spike?.reasons || [],
      fatigue: config.entersToday >= config.dailyEnterCap || (mos?.psychology?.reasons || []).includes('PSY_FATIGUE'),
      coolDownActive: false,
      partialProfitThreshold: config.partialProfitThreshold,
      chaseBounce: config.chaseBounce,
      fomoFg: config.fomoFg,
      partialBounce: config.partialBounce,
      spikeSince: config.spikeSince,
      gapOpenThreshold: config.gapOpen,
    });
    verdicts.push({ code: row.code, name: row.name, label: verdict.label, reasonCodes: verdict.reasonCodes });
  }

  let us = usSection.value;
  if (usSection.failed || !us) {
    missing.push('US_OVERNIGHT_UNAVAILABLE');
    us = { session: 'RTH_CLOSE', priceBasis: 'prev_close', unavailable: true, items: [], context: null };
  } else {
    us = {
      session: us.session || 'RTH_CLOSE',
      priceBasis: 'prev_close',
      unavailable: !!us.unavailable,
      items: Array.isArray(us.items) ? us.items : [],
      context: us.context != null ? us.context : buildUsContext(us.items),
    };
    if (us.unavailable) missing.push('US_OVERNIGHT_UNAVAILABLE');
    for (const item of us.items) {
      if (item && item.unavailable) missing.push(`US_SYMBOL_UNAVAILABLE:${item.symbol}`);
    }
  }

  let news = newsSection.value;
  if (newsSection.failed || !news) {
    missing.push('NEWS_UNAVAILABLE');
    news = { unavailable: true, llm: false, summary: null, byTicker: {}, general: [] };
  } else if (news.unavailable) {
    missing.push('NEWS_UNAVAILABLE');
  }

  const fred = summarizeFred(fredSection.failed ? null : fredSection.value);
  if (fred.unavailable) missing.push('FRED_UNAVAILABLE');

  const macroBits = macro && macro.bits ? macro.bits : { C_vix: null, C_fx: null, C_kr: null };
  const uniqueMissing = [...new Set(missing)];
  const partial = uniqueMissing.some((code) => !isSoftMissing(code));
  const allAvg = holdings.length > 0 && pnlCount === holdings.length;
  const priceIncomplete = valueCount !== holdings.length;

  return {
    ok: true,
    paperLive: false,
    wouldExecEnter: false,
    generatedBy: 'morning-briefing',
    version: config.version,
    asOf,
    marketDate,
    marketClosed: false,
    marketClosedReason: null,
    priceBasis: 'prev_close',
    nxtExcluded: true,
    partial,
    holdingsSource: resolved.source,
    holdings: holdingRows,
    totals: {
      marketValue: valueCount ? marketValue : null,
      pnl: allAvg ? pnlSum : null,
      priceBasis: 'prev_close',
      priceIncomplete,
    },
    verdicts,
    mos: {
      enterCount: scored.filter((s) => s.Enter).length,
      unavailable: false,
      items: scored.map((s) => ({
        code: s.code,
        name: s.name,
        sectorId: s.sectorId,
        d: s.d,
        deltaStar: s.deltaStar,
        r20: s.r20,
        rho60: s.rho60,
        S_F_mkt: s.S_F_mkt,
        minSF: s.minSF,
        F_mkt: s.F_mkt,
        Enter: s.Enter,
        wouldAlertEnter: s.wouldAlertEnter,
        wouldExecEnter: false,
        f: s.f,
        severity: s.severity,
        bits: s.bits,
        blockReasons: s.blockReasons,
        psychology: s.psychology,
        label: s.label,
        unavailable: s.unavailable,
      })),
    },
    macro: {
      unavailable: macroSection.failed || !macro,
      asOf: macro ? macro.asOf || null : null,
      vix: macro && macro.vix != null ? macro.vix : null,
      dVix5d: macro && macro.dVix5d != null ? macro.dVix5d : null,
      usdKrw: macro && macro.usdKrw != null ? macro.usdKrw : null,
      dFx5d: macro && macro.dFx5d != null ? macro.dFx5d : null,
      krUsDdGap: macro && macro.krUsDdGap != null ? macro.krUsDdGap : null,
      bits: {
        C_vix: macroBits.C_vix == null ? null : macroBits.C_vix,
        C_fx: macroBits.C_fx == null ? null : macroBits.C_fx,
        C_kr: macroBits.C_kr == null ? null : macroBits.C_kr,
      },
      fred,
      fredMood: fred.mood,
    },
    usOvernight: us,
    news: {
      unavailable: !!news.unavailable,
      llm: !!news.llm && !!news.summary,
      summary: news.summary || null,
      byTicker: news.byTicker || {},
      general: news.general || [],
    },
    missing: uniqueMissing,
    disclaimer: DISCLAIMER,
  };
}

function buildMorningPush(briefing) {
  const parts = String(briefing.marketDate || '').split('-');
  const title = parts.length === 3 ? `아침 브리핑 ${Number(parts[1])}/${Number(parts[2])}` : '아침 브리핑';
  const suffix = ' 알림·참고용. 투자 권유 아님.';
  if (briefing.marketClosed) {
    return { title, body: fitPushBody('오늘은 휴장입니다.', suffix) };
  }
  const chunks = [];
  const drops = (briefing.holdings || []).filter((h) => Number.isFinite(h.changePct) && h.changePct <= -3);
  if (drops.length) {
    chunks.push(`급락 ${drops.map((h) => `${h.name} ${h.changePct.toFixed(1)}%`).join(', ')}`);
  }
  const byCode = new Map((briefing.verdicts || []).map((v) => [v.code, v.label]));
  const line = (briefing.holdings || []).map((h) => `${h.name} ${byCode.get(h.code) || '관망'}`).join(' · ');
  if (line) chunks.push(line);
  chunks.push(`진입 후보 ${briefing.mos?.enterCount || 0}건`);
  return { title, body: fitPushBody(chunks.join(' · '), suffix) };
}

function fitPushBody(core, suffix) {
  const max = PUSH_BODY_LIMIT - suffix.length;
  let text = String(core || '');
  if (text.length > max) text = `${text.slice(0, Math.max(0, max - 1))}…`;
  return `${text}${suffix}`;
}

function failurePush() {
  return {
    title: '아침 브리핑',
    body: '오늘 브리핑 실패. 알림·참고용. 투자 권유 아님.',
  };
}

module.exports = {
  PUSH_BODY_LIMIT,
  normalizeCandles,
  clipCandlesToPrevClose,
  discountFromCandles,
  r20FromCandles,
  bounceFrom5dLow,
  aboveMa20,
  previousWeekday,
  assessMarket,
  buildMorningBriefing,
  buildMorningPush,
  failurePush,
  DISCLAIMER,
};
