'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { once } = require('events');
const { createBriefingRouter } = require('../lib/alerts/briefingRoutes');
const { resolveBriefingConfig } = require('../lib/alerts/briefingConfig');

function shiftDate(end, delta) {
  const [y, m, d] = end.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

function series() {
  const bars = 40;
  const end = '2026-11-25';
  const last = 70000;
  const rows = [];
  for (let i = 0; i < bars; i += 1) {
    const close = i === bars - 21 ? Math.round(last / 0.94) : (i === bars - 1 ? last : last + 100);
    rows.push({
      date: shiftDate(end, i - (bars - 1)).replace(/-/g, ''),
      open: close,
      high: 100000,
      low: Math.round(close * 0.99),
      close,
      price: 123,
      nxtPrice: 456,
    });
  }
  return rows;
}

async function listen(app) {
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

function request(server, method, urlPath, { headers = {}, body = null } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch { json = { raw }; }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on('error', reject);
    if (body != null) req.write(JSON.stringify(body));
    req.end();
  });
}

describe('morning briefing API', { concurrency: 1 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'morning-briefing-'));
  const pushes = [];
  let server;
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ALERT_CHECK_SECRET: process.env.ALERT_CHECK_SECRET,
    BRIEFING_TRIGGER_SECRET: process.env.BRIEFING_TRIGGER_SECRET,
  };

  before(async () => {
    delete process.env.ALERT_CHECK_SECRET;
    delete process.env.BRIEFING_TRIGGER_SECRET;
    delete process.env.NODE_ENV;
    const app = express();
    app.use(express.json());
    app.use('/api/alerts/briefing', createBriefingRouter({
      storeDir: dir,
      now: () => new Date('2026-11-26T08:00:00+09:00'),
      config: resolveBriefingConfig({}, {}),
      fetchDailyCandles: async () => series(),
      fetchMacro: async () => ({
        asOf: '2026-11-25',
        vix: 28,
        dVix5d: 0,
        dFx5d: 0,
        usdKrw: 1400,
        krUsDdGap: 0,
        bits: { C_vix: 1, C_fx: 0, C_kr: 0 },
        kospi: [],
      }),
      fetchUsOvernight: async () => ({
        session: 'RTH_CLOSE',
        unavailable: false,
        items: [{ symbol: 'SPY', name: 'S&P 500 ETF', close: 500, changePct: 0.2, asOf: '2026-11-25', session: 'RTH_CLOSE', unavailable: false }],
      }),
      fetchNews: async () => ({ unavailable: false, llm: false, summary: null, byTicker: {}, general: [] }),
      fetchFred: async () => ({ ok: true, mood: 'mixed', moodLabel: '혼조', indicators: [] }),
      sendPush: async (payload) => {
        pushes.push(payload);
        return { ok: true, sent: 1 };
      },
    }));
    server = await listen(app);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('returns 404 until a briefing is stored, then serves prev_close data', async () => {
    const missing = await request(server, 'GET', '/api/alerts/briefing/latest');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.unavailable, true);

    const created = await request(server, 'POST', '/api/alerts/briefing/morning', {
      body: { push: true, date: '2026-11-26' },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.ok, true);
    assert.equal(created.json.paperLive, false);
    assert.equal(created.json.wouldExecEnter, false);
    assert.equal(created.json.priceBasis, 'prev_close');
    assert.equal(created.json.nxtExcluded, true);
    assert.equal(created.json.holdings[0].prevClose, 70000);
    assert.equal(created.json.holdings[0].pnl, null);
    assert.equal(created.json.push.ok, true);
    assert.equal(pushes.length, 1);
    assert.match(pushes[0].title, /아침 브리핑/);
    assert.match(pushes[0].body, /투자 권유 아님/);
    assert.equal(pushes[0].extra.deeplink, 'alpha://dashboard');

    const again = await request(server, 'POST', '/api/alerts/briefing/morning', {
      body: { push: true, date: '2026-11-26' },
    });
    assert.equal(again.json.cached, true);
    assert.equal(pushes.length, 1);

    const latest = await request(server, 'GET', '/api/alerts/briefing/latest');
    assert.equal(latest.status, 200);
    assert.equal(latest.json.marketDate, '2026-11-26');
    const morning = await request(server, 'GET', '/api/alerts/briefing/morning?date=2026-11-26');
    assert.equal(morning.json.cached, true);
    assert.equal(morning.json.wouldExecEnter, false);
  });

  it('rejects a bad trigger secret and sends one failure line', async () => {
    process.env.ALERT_CHECK_SECRET = 'briefing-test-secret';
    const denied = await request(server, 'POST', '/api/alerts/briefing/morning', {
      body: { push: true, force: true, date: '2026-11-26' },
    });
    assert.equal(denied.status, 401);

    const failure = await request(server, 'POST', '/api/alerts/briefing/morning', {
      headers: { 'x-briefing-secret': 'briefing-test-secret' },
      body: { failureNotice: true },
    });
    assert.equal(failure.status, 200);
    assert.equal(failure.json.failureNotice, true);
    assert.equal(failure.json.wouldExecEnter, false);
    assert.match(pushes[pushes.length - 1].body, /오늘 브리핑 실패/);
    delete process.env.ALERT_CHECK_SECRET;
  });

  it('requires the trigger secret in production', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ALERT_CHECK_SECRET;
    const blocked = await request(server, 'POST', '/api/alerts/briefing/morning', {
      body: { date: '2026-11-26' },
    });
    assert.equal(blocked.status, 503);
    delete process.env.NODE_ENV;
  });

  it('is mounted from server.js and does not touch paper trading', () => {
    const serverSrc = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(serverSrc, /app\.use\("\/api\/alerts\/briefing", createBriefingRouter/);
    assert.match(serverSrc, /app\.get\("\/api\/alerts\/mos\/macro"/);
    assert.match(serverSrc, /주문 엔드포인트를 호출하지 않는다/);
  });
});
