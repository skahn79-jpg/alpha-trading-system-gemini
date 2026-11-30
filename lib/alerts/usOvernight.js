'use strict';

const US_OVERNIGHT_SYMBOLS = Object.freeze([
  Object.freeze({ symbol: 'SPY', name: 'S&P 500 ETF' }),
  Object.freeze({ symbol: 'QQQ', name: '나스닥 100 ETF' }),
  Object.freeze({ symbol: '^VIX', name: 'VIX' }),
  Object.freeze({ symbol: 'KRW=X', name: 'USD/KRW' }),
  Object.freeze({ symbol: 'SMH', name: '반도체 ETF' }),
]);

function round2(n) {
  return Math.round(n * 100) / 100;
}

function buildUsContext(items) {
  const smh = (items || []).find((i) => i && i.symbol === 'SMH' && Number.isFinite(i.changePct));
  if (!smh) return null;
  const sign = smh.changePct > 0 ? '+' : '';
  return `미국 반도체 ETF(SMH)는 정규장 전일 종가 기준 ${sign}${smh.changePct.toFixed(2)}%입니다. 삼성전자·SK하이닉스와의 관계는 참고 맥락입니다.`;
}

function barsToItem(spec, bars) {
  const session = spec.symbol === 'KRW=X' ? 'DAILY_CLOSE' : 'RTH_CLOSE';
  if (!Array.isArray(bars) || bars.length === 0) {
    return {
      symbol: spec.symbol,
      name: spec.name,
      close: null,
      changePct: null,
      asOf: null,
      session,
      unavailable: true,
    };
  }
  const last = bars[bars.length - 1];
  const prev = bars.length >= 2 ? bars[bars.length - 2] : null;
  const changePct = prev && prev.close ? round2((last.close / prev.close - 1) * 100) : null;
  return {
    symbol: spec.symbol,
    name: spec.name,
    close: last.close,
    changePct,
    asOf: last.date || null,
    session,
    unavailable: false,
  };
}

async function fetchYahooDailyBars(symbol, axiosImpl) {
  const axios = axiosImpl || require('axios');
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`;
  const { data } = await axios.get(url, {
    timeout: 12000,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
  });
  const result = data?.chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0] || {};
  const timestamps = result?.timestamp || [];
  const rows = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    const close = Number(quote.close?.[i]);
    if (!Number.isFinite(close)) continue;
    rows.push({
      date: new Date(timestamps[i] * 1000).toISOString().slice(0, 10),
      close,
    });
  }
  return rows;
}

async function fetchUsOvernightYahoo({ axiosImpl } = {}) {
  const items = await Promise.all(US_OVERNIGHT_SYMBOLS.map(async (spec) => {
    try {
      const bars = await fetchYahooDailyBars(spec.symbol, axiosImpl);
      return barsToItem(spec, bars);
    } catch {
      return barsToItem(spec, []);
    }
  }));
  const any = items.some((i) => !i.unavailable);
  return {
    session: 'RTH_CLOSE',
    priceBasis: 'prev_close',
    unavailable: !any,
    items,
    context: buildUsContext(items),
  };
}

module.exports = {
  US_OVERNIGHT_SYMBOLS,
  buildUsContext,
  barsToItem,
  fetchUsOvernightYahoo,
};
