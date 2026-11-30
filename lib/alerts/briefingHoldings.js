'use strict';

/**
 * Holdings source adapter for the morning briefing.
 *
 * v1 reads server configuration only (default: Samsung Electronics 8, SK Hynix 2).
 * A future read-only KB Securities balance query can implement the same shape.
 * This module does not import broker, order, or paper-trading code and never places orders.
 */

async function resolveBriefingHoldings(config) {
  const source = String(config.holdingsSource || 'config').toLowerCase();
  if (source === 'kb') {
    return {
      ok: false,
      source: 'kb',
      holdings: [],
      unavailable: true,
      reason: 'KB_BALANCE_NOT_WIRED',
    };
  }
  if (source !== 'config') {
    return {
      ok: false,
      source,
      holdings: [],
      unavailable: true,
      reason: 'HOLDINGS_SOURCE_UNKNOWN',
    };
  }
  if (config.holdingsConfigError) {
    return {
      ok: false,
      source: 'config',
      holdings: [],
      unavailable: true,
      reason: config.holdingsConfigError,
    };
  }
  return {
    ok: true,
    source: 'config',
    holdings: (config.holdings || []).map((h) => ({ ...h })),
    unavailable: false,
    reason: null,
  };
}

function avgPriceFor(config, code) {
  if (!config || config.avgConfigError) return null;
  const value = config.avgPrices ? config.avgPrices[code] : null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

module.exports = {
  resolveBriefingHoldings,
  avgPriceFor,
};
