'use strict';

const LABELS = Object.freeze(['보유', '분할익절', '추격금지', '관망']);

function pct1(fraction) {
  if (!Number.isFinite(fraction)) return null;
  return `${(fraction * 100).toFixed(1)}%`;
}

function meets(value, threshold) {
  if (!Number.isFinite(value) || !Number.isFinite(threshold)) return false;
  return value + 1e-9 >= threshold;
}

/**
 * Deterministic one-line holding verdict.
 * First match wins. MOS Enter is not a sell signal.
 * No order size and no limit price are produced.
 */
function decideHoldingVerdict(input = {}) {
  const close = Number.isFinite(input.close) ? input.close : null;
  const chaseBounce = Number.isFinite(input.chaseBounce) ? input.chaseBounce : 0.08;
  const partialBounce = Number.isFinite(input.partialBounce) ? input.partialBounce : 0.08;
  const threshold = Number.isFinite(input.partialProfitThreshold) ? input.partialProfitThreshold : 0.15;
  const fomoFg = Number.isFinite(input.fomoFg) ? input.fomoFg : 75;
  const spikeSince = Number.isFinite(input.spikeSince) ? input.spikeSince : 0.03;
  const gapLimit = Number.isFinite(input.gapOpenThreshold) ? input.gapOpenThreshold : 0.02;
  const psy = Array.isArray(input.psyReasons) ? input.psyReasons : [];
  const spike = Array.isArray(input.spikeReasons) ? input.spikeReasons : [];

  if (close == null) {
    return { label: '관망', reasonCodes: ['DATA_MISSING'] };
  }

  const bounce = Number.isFinite(input.bounceFrom5dLow) ? input.bounceFrom5dLow : null;
  if (psy.includes('PSY_CHASE') || (bounce != null && bounce > chaseBounce)) {
    const detail = bounce != null ? `PSY_CHASE 반등 ${pct1(bounce)}` : 'PSY_CHASE';
    return { label: '추격금지', reasonCodes: [detail] };
  }
  const spikeHit = spike.find((r) => r === 'SPIKE_CHASE_1M' || r === 'SPIKE_CHASE_SINCE_SIGNAL' || r === 'GAP_OPEN');
  const retSince = Number.isFinite(input.retSinceSignal) ? input.retSinceSignal : null;
  const gapOpen = Number.isFinite(input.gapOpen) ? input.gapOpen : null;
  if (spikeHit || (retSince != null && meets(retSince, spikeSince)) || (gapOpen != null && meets(gapOpen, gapLimit))) {
    if (gapOpen != null && gapOpen >= gapLimit) {
      return { label: '추격금지', reasonCodes: [`GAP_OPEN 갭 ${pct1(gapOpen)}`] };
    }
    if (retSince != null && retSince >= spikeSince) {
      return { label: '추격금지', reasonCodes: [`SPIKE_CHASE 신호 후 ${pct1(retSince)}`] };
    }
    return { label: '추격금지', reasonCodes: [spikeHit] };
  }

  const fear = Number.isFinite(input.fearGreed) ? input.fearGreed : null;
  const fMkt = input.fMkt === 0 || input.fMkt === 1 ? input.fMkt : null;
  if (psy.includes('PSY_FOMO') || (fear != null && meets(fear, fomoFg) && fMkt === 0)) {
    const detail = fear != null ? `PSY_FOMO 공포탐욕 ${fear}` : 'PSY_FOMO';
    return { label: '추격금지', reasonCodes: [detail] };
  }

  const avg = Number.isFinite(input.avgPrice) && input.avgPrice > 0 ? input.avgPrice : null;
  const pnlFrac = avg != null ? close / avg - 1 : null;
  const aboveMa = input.aboveMa20 === true;
  if ((pnlFrac != null && meets(pnlFrac, threshold)) || (bounce != null && bounce > partialBounce && aboveMa)) {
    if (pnlFrac != null && pnlFrac >= threshold) {
      return { label: '분할익절', reasonCodes: [`PARTIAL_PROFIT ${pct1(pnlFrac)}`] };
    }
    return { label: '분할익절', reasonCodes: [`PARTIAL_BOUNCE_MA20 반등 ${pct1(bounce)}`] };
  }

  if (input.coolDownActive || psy.includes('PSY_QCOOL') || input.fatigue || psy.includes('PSY_FATIGUE')) {
    if (input.coolDownActive || psy.includes('PSY_QCOOL')) {
      return { label: '관망', reasonCodes: ['PSY_QCOOL'] };
    }
    return { label: '관망', reasonCodes: ['PSY_FATIGUE'] };
  }

  return { label: '보유', reasonCodes: ['HOLD 원칙 유지'] };
}

module.exports = {
  LABELS,
  decideHoldingVerdict,
};
