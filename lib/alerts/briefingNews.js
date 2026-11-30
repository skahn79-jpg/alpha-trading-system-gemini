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
  for (const row of names) {
    try {
      const items = await crypto.fetchNewsWithFallback(`${row.name} 주식`, 3);
      byTicker[row.code] = normalizeNewsList(items, row.code, 3, nowMs);
    } catch {
      byTicker[row.code] = [];
      newsFailed = true;
    }
  }
  const general = [];
  try {
    const axiosNews = await crypto.fetchAxiosNews(3);
    general.push(...normalizeNewsList(axiosNews && axiosNews.items, 'axios', 3, nowMs));
  } catch {
    newsFailed = true;
  }
  try {
    const trump = await crypto.fetchGoogleNews('트럼프 관세 증시', 3);
    general.push(...normalizeNewsList(trump, 'trump', 3, nowMs));
  } catch {
    newsFailed = true;
  }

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
  fetchBriefingNews,
};
