'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { decideHoldingVerdict, LABELS } = require('../lib/alerts/briefingVerdict');
const { resolveBriefingConfig, parseFraction, DEFAULT_HOLDINGS } = require('../lib/alerts/briefingConfig');
const { resolveBriefingHoldings, avgPriceFor } = require('../lib/alerts/briefingHoldings');
const { decideBriefingSlot } = require('../lib/alerts/briefingSchedule');
const { sanitizeNewsSummary, summarizeBriefingNews } = require('../lib/alerts/briefingNews');
const { PAPER_LIVE } = require('../lib/alerts/mosConfig');

const quiet = {
  close: 70000,
  avgPrice: null,
  bounceFrom5dLow: 0.01,
  aboveMa20: false,
  fearGreed: null,
  fMkt: 1,
  psyReasons: [],
  spikeReasons: [],
  fatigue: false,
  partialProfitThreshold: 0.15,
  chaseBounce: 0.08,
  partialBounce: 0.08,
};

describe('morning briefing verdict', () => {
  it('uses only the four labels', () => {
    assert.deepEqual(LABELS, ['보유', '분할익절', '추격금지', '관망']);
  });

  it('watches when the close is missing', () => {
    const v = decideHoldingVerdict({ ...quiet, close: null });
    assert.equal(v.label, '관망');
    assert.deepEqual(v.reasonCodes, ['DATA_MISSING']);
  });

  it('blocks chase before partial profit', () => {
    const v = decideHoldingVerdict({
      ...quiet,
      avgPrice: 50000,
      close: 70000,
      bounceFrom5dLow: 0.092,
    });
    assert.equal(v.label, '추격금지');
    assert.match(v.reasonCodes[0], /PSY_CHASE/);
  });

  it('blocks a gap open', () => {
    const v = decideHoldingVerdict({ ...quiet, gapOpen: 0.025, bounceFrom5dLow: 0.01 });
    assert.equal(v.label, '추격금지');
    assert.match(v.reasonCodes[0], /GAP_OPEN/);
  });

  it('blocks FOMO only when fear is high and F_mkt is 0', () => {
    const blocked = decideHoldingVerdict({ ...quiet, fearGreed: 80, fMkt: 0, bounceFrom5dLow: 0.01 });
    assert.equal(blocked.label, '추격금지');
    const open = decideHoldingVerdict({ ...quiet, fearGreed: 80, fMkt: 1, bounceFrom5dLow: 0.01 });
    assert.equal(open.label, '보유');
  });

  it('marks partial profit at the configured threshold when average cost exists', () => {
    const hit = decideHoldingVerdict({ ...quiet, avgPrice: 100, close: 115, bounceFrom5dLow: 0.01 });
    assert.equal(hit.label, '분할익절');
    const miss = decideHoldingVerdict({ ...quiet, avgPrice: 100, close: 114, bounceFrom5dLow: 0.01 });
    assert.equal(miss.label, '보유');
    const custom = decideHoldingVerdict({
      ...quiet,
      avgPrice: 100,
      close: 112,
      bounceFrom5dLow: 0.01,
      partialProfitThreshold: 0.1,
    });
    assert.equal(custom.label, '분할익절');
  });

  it('does not invent partial profit without an average cost', () => {
    const v = decideHoldingVerdict({ ...quiet, avgPrice: null, close: 140, bounceFrom5dLow: 0.02, aboveMa20: true });
    assert.equal(v.label, '보유');
    assert.equal(v.reasonCodes[0].startsWith('HOLD'), true);
  });

  it('watches on cooldown or fatigue without a sell size', () => {
    const cool = decideHoldingVerdict({ ...quiet, psyReasons: ['PSY_QCOOL'] });
    assert.equal(cool.label, '관망');
    const tired = decideHoldingVerdict({ ...quiet, fatigue: true });
    assert.equal(tired.label, '관망');
    assert.equal(JSON.stringify(tired).includes('qty'), false);
  });

  it('holds by default', () => {
    const v = decideHoldingVerdict(quiet);
    assert.equal(v.label, '보유');
  });
});

describe('morning briefing config', () => {
  it('keeps paper live off and the locked holdings default', () => {
    assert.equal(PAPER_LIVE, false);
    const cfg = resolveBriefingConfig({}, {});
    assert.equal(cfg.paperLive, false);
    assert.equal(cfg.partialProfitThreshold, 0.15);
    assert.equal(cfg.llmNews, false);
    assert.deepEqual(cfg.holdings, DEFAULT_HOLDINGS.map((h) => ({ ...h })));
    assert.deepEqual(cfg.avgPrices, {});
  });

  it('treats 15 as +15%', () => {
    assert.equal(parseFraction('15', 0.15), 0.15);
    assert.equal(parseFraction('0.2', 0.15), 0.2);
  });

  it('rejects a broken holdings document instead of inventing quantities', async () => {
    const cfg = resolveBriefingConfig({ BRIEFING_HOLDINGS: '{not-json' }, {});
    const resolved = await resolveBriefingHoldings(cfg);
    assert.equal(resolved.ok, false);
    assert.equal(resolved.reason, 'HOLDINGS_CONFIG_INVALID');
    assert.deepEqual(resolved.holdings, []);
  });

  it('does not read an average cost that was not configured', () => {
    const cfg = resolveBriefingConfig({}, {});
    assert.equal(avgPriceFor(cfg, '005930'), null);
    const set = resolveBriefingConfig({ BRIEFING_AVG_PRICES: '{"005930":71000}' }, {});
    assert.equal(avgPriceFor(set, '005930'), 71000);
    assert.equal(avgPriceFor(set, '000660'), null);
  });

  it('leaves the KB balance adapter unwired', async () => {
    const cfg = resolveBriefingConfig({}, { holdingsSource: 'kb' });
    const resolved = await resolveBriefingHoldings(cfg);
    assert.equal(resolved.unavailable, true);
    assert.equal(resolved.reason, 'KB_BALANCE_NOT_WIRED');
    assert.deepEqual(resolved.holdings, []);
  });
});

describe('morning briefing schedule', () => {
  it('runs the weekday slots and skips the weekend', () => {
    assert.equal(decideBriefingSlot({ weekday: 6, hour: 8, minute: 0 }).action, 'skip');
    assert.equal(decideBriefingSlot({ weekday: 4, hour: 7, minute: 55 }).action, 'healthcheck');
    assert.equal(decideBriefingSlot({ weekday: 4, hour: 8, minute: 0 }).action, 'run');
    assert.equal(decideBriefingSlot({ weekday: 4, hour: 8, minute: 10, state: { ok: false } }).action, 'retry');
    assert.equal(decideBriefingSlot({ weekday: 4, hour: 8, minute: 10, state: { ok: true } }).action, 'noop');
    assert.equal(decideBriefingSlot({ weekday: 4, hour: 8, minute: 25, state: { ok: false } }).action, 'retry_final');
    assert.equal(decideBriefingSlot({ weekday: 4, hour: 9, minute: 0 }).action, 'noop');
  });
});

describe('morning briefing news guard', () => {
  const items = [{ title: '삼성전자 실적', url: 'https://news.example/a' }];

  it('drops a summary that has no source URL or a new number', () => {
    assert.equal(sanitizeNewsSummary('삼성전자가 좋습니다', items), null);
    assert.equal(sanitizeNewsSummary('목표가 90000 https://news.example/a', items), null);
    assert.equal(sanitizeNewsSummary('상승 12% https://news.example/a', items), null);
  });

  it('keeps a summary that only repeats the linked title', () => {
    const kept = sanitizeNewsSummary('삼성전자 실적 https://news.example/a', items);
    assert.equal(kept, '삼성전자 실적 https://news.example/a');
  });

  it('asks the model only when a key is present and still drops a made-up number', async () => {
    const none = await summarizeBriefingNews(items, { apiKey: '', post: async () => { throw new Error('should not post'); } });
    assert.equal(none, null);
    const kept = await summarizeBriefingNews(items, {
      apiKey: 'test-key',
      post: async () => ({
        data: { candidates: [{ content: { parts: [{ text: '삼성전자 실적 https://news.example/a' }] } }] },
      }),
    });
    assert.equal(kept, '삼성전자 실적 https://news.example/a');
    const dropped = await summarizeBriefingNews(items, {
      apiKey: 'test-key',
      post: async () => ({
        data: { candidates: [{ content: { parts: [{ text: '상승 12% https://news.example/a' }] } }] },
      }),
    });
    assert.equal(dropped, null);
  });
});
