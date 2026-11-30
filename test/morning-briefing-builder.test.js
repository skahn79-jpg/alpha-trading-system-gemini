'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { buildMorningBriefing, buildMorningPush, failurePush } = require('../lib/alerts/morningBriefing');
const { resolveBriefingConfig, DISCLAIMER } = require('../lib/alerts/briefingConfig');
const { MOS_BOARD_WATCHLIST } = require('../lib/alerts/mosWatchlist');

const FIXED_NOW = new Date('2026-11-26T08:00:00+09:00');

function shiftDate(end, delta) {
  const [y, m, d] = end.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

function series(last = 70000) {
  const bars = 40;
  const end = '2026-11-25';
  const rows = [];
  for (let i = 0; i < bars; i += 1) {
    const date = shiftDate(end, i - (bars - 1));
    const close = i === bars - 21 ? Math.round(last / 0.94) : (i === bars - 1 ? last : last + 100);
    rows.push({
      date: date.replace(/-/g, ''),
      open: close,
      high: 100000,
      low: Math.round(close * 0.99),
      close,
      price: 999999,
      nxtPrice: 111,
    });
  }
  return rows;
}

function baseDeps(extra = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      now: FIXED_NOW,
      marketDate: '2026-11-26',
      config: resolveBriefingConfig({}, extra.configOverrides || {}),
      fetchDailyCandles: async (code) => {
        calls.push(code);
        if (extra.fail && extra.fail.has(code)) throw new Error('down');
        return series(extra.prices && extra.prices[code] ? extra.prices[code] : 70000);
      },
      macro: {
        asOf: '2026-11-25',
        vix: 28,
        dVix5d: 0.01,
        dFx5d: 0.001,
        usdKrw: 1400,
        krUsDdGap: 0.01,
        bits: { C_vix: 1, C_fx: 0, C_kr: 0 },
        kospi: [],
      },
      usOvernight: {
        session: 'RTH_CLOSE',
        unavailable: false,
        items: [
          { symbol: 'SPY', name: 'S&P 500 ETF', close: 500, changePct: 0.4, asOf: '2026-11-25', session: 'RTH_CLOSE', unavailable: false },
          { symbol: 'QQQ', name: '나스닥 100 ETF', close: 400, changePct: 0.2, asOf: '2026-11-25', session: 'RTH_CLOSE', unavailable: false },
          { symbol: '^VIX', name: 'VIX', close: 18, changePct: -1, asOf: '2026-11-25', session: 'RTH_CLOSE', unavailable: false },
          { symbol: 'KRW=X', name: 'USD/KRW', close: 1400, changePct: 0.1, asOf: '2026-11-25', session: 'DAILY_CLOSE', unavailable: false },
          { symbol: 'SMH', name: '반도체 ETF', close: 240, changePct: 1.25, asOf: '2026-11-25', session: 'RTH_CLOSE', unavailable: false },
        ],
      },
      news: {
        unavailable: false,
        llm: false,
        summary: null,
        byTicker: { '005930': [{ title: '삼성 소식', source: '예시', url: 'https://news.example/ss', publishedAt: '2026-11-25T12:00:00Z', tag: '005930', stale: false }] },
        general: [],
      },
      fred: {
        ok: true,
        mood: 'mixed',
        moodLabel: '혼조',
        updatedAt: '2026-11-25T00:00:00Z',
        indicators: [
          { id: 'VIXCLS', value: 18.2, date: '2026-11-25' },
          { id: 'DGS10', value: 4.1, date: '2026-11-25' },
          { id: 'DTWEXBGS', value: 121.4, date: '2026-11-25' },
        ],
      },
    },
  };
}

describe('morning briefing builder', () => {
  it('is deterministic and uses prev_close only', async () => {
    const { deps, calls } = baseDeps();
    const a = await buildMorningBriefing(deps);
    const b = await buildMorningBriefing(deps);
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.paperLive, false);
    assert.equal(a.wouldExecEnter, false);
    assert.equal(a.priceBasis, 'prev_close');
    assert.equal(a.nxtExcluded, true);
    assert.equal(a.marketClosed, false);
    assert.equal(a.disclaimer, DISCLAIMER);
    assert.equal(a.holdings.length, 2);
    const samsung = a.holdings.find((h) => h.code === '005930');
    assert.equal(samsung.prevClose, 70000);
    assert.equal(samsung.marketValue, 560000);
    assert.equal(samsung.pnl, null);
    assert.equal(samsung.avgPrice, null);
    assert.equal(samsung.priceBasis, 'prev_close');
    assert.notEqual(samsung.prevClose, 999999);
    assert.equal(a.totals.marketValue, 70000 * 8 + 70000 * 2);
    assert.equal(a.totals.pnl, null);
    assert.equal(a.totals.priceBasis, 'prev_close');
    assert.ok(a.mos.enterCount >= 1);
    assert.ok(a.mos.items.every((item) => item.wouldExecEnter === false));
    assert.equal(a.verdicts.find((v) => v.code === '005930').label, '보유');
    assert.match(a.usOvernight.context, /SMH/);
    assert.match(a.usOvernight.context, /1\.25%/);
    assert.ok(calls.includes('005930'));
    assert.ok(calls.includes('000660'));
    for (const row of MOS_BOARD_WATCHLIST) assert.ok(calls.includes(row.code));
    const blob = JSON.stringify(a);
    assert.equal(blob.includes('"wouldExecEnter":true'), false);
    assert.equal(blob.includes('nxtPrice'), false);
    assert.equal(blob.includes('orderQty'), false);
  });

  it('computes pnl only for an explicitly configured average', async () => {
    const { deps } = baseDeps({
      configOverrides: { avgPrices: { '005930': 50000 } },
    });
    const briefing = await buildMorningBriefing(deps);
    const samsung = briefing.holdings.find((h) => h.code === '005930');
    const hynix = briefing.holdings.find((h) => h.code === '000660');
    assert.equal(samsung.avgPrice, 50000);
    assert.equal(samsung.pnl, (70000 - 50000) * 8);
    assert.equal(samsung.pnlPct, 40);
    assert.equal(briefing.verdicts.find((v) => v.code === '005930').label, '분할익절');
    assert.equal(hynix.pnl, null);
    assert.equal(briefing.totals.pnl, null);
  });

  it('drops a same-day bar so a later rebuild stays on the prior close', async () => {
    const { deps } = baseDeps();
    const inner = deps.fetchDailyCandles;
    deps.fetchDailyCandles = async (code) => {
      const rows = await inner(code);
      rows.push({
        date: '20261126',
        open: 999999,
        high: 999999,
        low: 999999,
        close: 999999,
        price: 1,
        nxtPrice: 2,
      });
      return rows;
    };
    const briefing = await buildMorningBriefing(deps);
    const samsung = briefing.holdings.find((h) => h.code === '005930');
    assert.equal(samsung.prevClose, 70000);
    assert.equal(samsung.asOf, '2026-11-25');
    assert.equal(samsung.priceBasis, 'prev_close');
    assert.notEqual(samsung.prevClose, 999999);
  });

  it('marks a missing price instead of inventing one', async () => {
    const { deps } = baseDeps({ fail: new Set(['005930']) });
    const briefing = await buildMorningBriefing(deps);
    const samsung = briefing.holdings.find((h) => h.code === '005930');
    assert.equal(samsung.prevClose, null);
    assert.equal(samsung.marketValue, null);
    assert.equal(samsung.unavailable, true);
    assert.equal(briefing.verdicts.find((v) => v.code === '005930').label, '관망');
    assert.ok(briefing.missing.includes('PRICE_UNAVAILABLE:005930'));
    assert.equal(briefing.partial, true);
    assert.equal(briefing.ok, true);
  });

  it('marks macro and US sections unavailable without filling numbers', async () => {
    const { deps } = baseDeps();
    deps.macro = null;
    deps.usOvernight = null;
    const briefing = await buildMorningBriefing(deps);
    assert.equal(briefing.macro.unavailable, true);
    assert.equal(briefing.macro.vix, null);
    assert.equal(briefing.macro.bits.C_vix, null);
    assert.equal(briefing.usOvernight.unavailable, true);
    assert.deepEqual(briefing.usOvernight.items, []);
    assert.equal(briefing.usOvernight.context, null);
    assert.ok(briefing.missing.includes('MACRO_UNAVAILABLE'));
    assert.ok(briefing.missing.includes('US_OVERNIGHT_UNAVAILABLE'));
  });

  it('skips the weekend without calling quote fetchers', async () => {
    let called = 0;
    const briefing = await buildMorningBriefing({
      now: new Date('2026-11-28T08:00:00+09:00'),
      marketDate: '2026-11-28',
      config: resolveBriefingConfig({}, {}),
      fetchDailyCandles: async () => {
        called += 1;
        return series();
      },
    });
    assert.equal(briefing.marketClosed, true);
    assert.equal(called, 0);
    assert.equal(briefing.holdings.length, 0);
    assert.equal(briefing.paperLive, false);
    assert.equal(briefing.wouldExecEnter, false);
  });

  it('keeps the push inside 140 Korean characters and never suggests an order', async () => {
    const { deps } = baseDeps();
    const briefing = await buildMorningBriefing(deps);
    const push = buildMorningPush(briefing);
    assert.ok(push.body.length <= 140);
    assert.match(push.title, /아침 브리핑/);
    assert.match(push.body, /보유/);
    assert.match(push.body, /진입 후보/);
    assert.match(push.body, /투자 권유 아님/);
    assert.equal(/매수|매도 \d|주문/.test(push.body), false);
    const fail = failurePush();
    assert.match(fail.body, /오늘 브리핑 실패/);
    assert.ok(fail.body.length <= 140);
  });

  it('does not import broker, paper, or order modules', () => {
    const files = [
      'briefingConfig.js',
      'briefingHoldings.js',
      'briefingVerdict.js',
      'briefingStore.js',
      'briefingSchedule.js',
      'briefingNews.js',
      'briefingRoutes.js',
      'morningBriefing.js',
      'usOvernight.js',
    ];
    const banned = /lib\/paper|kb\/broker|kb\/order|placeOrder|inquire-order|KBSEC_TRADING_ENABLED\s*=\s*['"]true/;
    for (const file of files) {
      const src = fs.readFileSync(path.join(__dirname, '../lib/alerts', file), 'utf8');
      assert.equal(banned.test(src), false, file);
      assert.equal(/Math\.random\(/.test(src), false, file);
    }
  });
});
