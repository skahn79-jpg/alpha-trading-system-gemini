'use strict';

const NEWS_MAX_AGE_MS = 36 * 60 * 60 * 1000;

function normalizeNewsItem(item, tag) {
  if (!item || typeof item !== 'object') return null;
  const title = item.title ? String(item.title).trim() : '';
  const url = item.url || item.link;
  if (!title || !url) return null;
  return {
    title,
    source: item.source ? String(item.source) : null,
    url: String(url),
    publishedAt: item.publishedAt || item.time || null,
    tag: tag || null,
  };
}

function stampStale(item, nowMs) {
  if (!item) return null;
  let stale = null;
  if (item.publishedAt) {
    const t = Date.parse(item.publishedAt);
    stale = Number.isFinite(t) ? nowMs - t > NEWS_MAX_AGE_MS : null;
  }
  return { ...item, stale };
}

function normalizeNewsList(items, tag, limit, nowMs) {
  const out = [];
  for (const item of items || []) {
    const row = stampStale(normalizeNewsItem(item, tag), nowMs);
    if (!row) continue;
    out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Keep an LLM sentence only when it cites an input URL and does not invent numbers
 * or a buy/sell instruction. Otherwise the caller must keep the original title.
 */
function sanitizeNewsSummary(summary, items) {
  if (typeof summary !== 'string') return null;
  const text = summary.trim();
  if (!text) return null;
  const rows = Array.isArray(items) ? items : [];
  const urls = rows.map((i) => i && (i.url || i.link)).filter(Boolean);
  if (!urls.length || !urls.some((u) => text.includes(String(u)))) return null;
  if (/매수하라|매도하라|목표가/.test(text)) return null;
  const allowedBlob = rows.map((i) => `${i.title || ''} ${i.url || i.link || ''}`).join(' ');
  const allowed = new Set(allowedBlob.match(/\d+(?:\.\d+)?/g) || []);
  const nums = text.match(/\d+(?:\.\d+)?/g) || [];
  for (const n of nums) {
    if (!allowed.has(n)) return null;
  }
  return text;
}

/**
 * One Korean sentence over already-fetched headlines. No prices are computed here.
 * A missing API key returns null so the caller keeps the original titles.
 */
async function summarizeBriefingNews(items, opts = {}) {
  const apiKey = Object.prototype.hasOwnProperty.call(opts, 'apiKey')
    ? opts.apiKey
    : (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  const rows = (items || []).filter((item) => item && item.title && (item.url || item.link));
  if (!apiKey || !rows.length) return null;
  const model = opts.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const lines = rows.map((item) => `- ${item.title} | ${item.source || ''} | ${item.url || item.link}`).join('\n');
  const prompt = [
    '아래 뉴스 제목·출처·URL만 보고 한국어 한 문장으로 요약하세요.',
    '모르면 생략하세요. 가격, 목표가, 등락률, 매수, 매도를 만들지 마세요.',
    '문장 안에 입력 URL 하나를 그대로 넣으세요.',
    lines,
  ].join('\n');
  const generationConfig = { maxOutputTokens: 180, temperature: 0 };
  if (/2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const post = opts.post || (async (target, body) => {
    const axios = require('axios');
    return axios.post(target, body, { timeout: 12000, headers: { 'Content-Type': 'application/json' } });
  });
  const { data } = await post(url, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig,
  });
  const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('\n').trim() || '';
  return sanitizeNewsSummary(text, rows);
}

async function fetchBriefingNews({ holdings = [], watch = [], now = new Date(), llm = false, summarizeNews = null } = {}) {
  const crypto = require('../../crypto-report');
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const names = [];
  const seen = new Set();
  for (const row of [...holdings, ...watch]) {
    if (!row || !row.code || seen.has(row.code)) continue;
    seen.add(row.code);
    names.push(row);
  }
  const byTicker = {};
  let newsFailed = false;
  const [tickerRows, axiosRows, trumpRows] = await Promise.all([
    Promise.all(names.map(async (row) => {
      try {
        const items = await crypto.fetchNewsWithFallback(`${row.name} 주식`, 3);
        return { code: row.code, items: normalizeNewsList(items, row.code, 3, nowMs), failed: false };
      } catch {
        return { code: row.code, items: [], failed: true };
      }
    })),
    crypto.fetchAxiosNews(3).then(
      (axiosNews) => normalizeNewsList(axiosNews && axiosNews.items, 'axios', 3, nowMs),
      () => null
    ),
    crypto.fetchGoogleNews('트럼프 관세 증시', 3).then(
      (trump) => normalizeNewsList(trump, 'trump', 3, nowMs),
      () => null
    ),
  ]);
  for (const row of tickerRows) {
    byTicker[row.code] = row.items;
    if (row.failed) newsFailed = true;
  }
  const general = [];
  if (axiosRows) general.push(...axiosRows);
  else newsFailed = true;
  if (trumpRows) general.push(...trumpRows);
  else newsFailed = true;

  let summary = null;
  if (llm && typeof summarizeNews === 'function') {
    const pool = Object.values(byTicker).flat().concat(general);
    try {
      const raw = await summarizeNews(pool);
      summary = sanitizeNewsSummary(raw, pool);
    } catch {
      summary = null;
    }
  }

  return {
    unavailable: newsFailed && general.length === 0 && Object.values(byTicker).every((rows) => rows.length === 0),
    llm: !!llm,
    summary,
    byTicker,
    general,
  };
}

module.exports = {
  NEWS_MAX_AGE_MS,
  normalizeNewsItem,
  normalizeNewsList,
  sanitizeNewsSummary,
  summarizeBriefingNews,
  fetchBriefingNews,
};
