"use strict";

const { buildFeatures, predictProb, FEATURE_VERSION } = require("../../predictor");
const { parseYmd, parseKstDateTime } = require("../backtest/schemas");
const { HORIZON_TRADING_DAYS } = require("../calendar/calendar-provider");

const MODEL_VERSION = "trading-horizon-logistic-v1";
const FEATURE_NAMES = Object.keys(buildFeatures()).sort();
const MIN_SAMPLES = 20;
const LEARNING_RATE = 0.05;
const WEIGHT_DECAY = 0.01;
const PASSES = 10;

function featureVector(features) {
  if (!features || !FEATURE_NAMES.every((key) => Number.isFinite(features[key]))) return null;
  // Use the same bounded inputs in training and inference.
  return Object.fromEntries(FEATURE_NAMES.map((key) => [key, Math.max(-5, Math.min(5, features[key]))]));
}

function eligibleSample(record, baseTradingDate, cutoffMs, featureVersion) {
  if (!record || !Object.hasOwn(HORIZON_TRADING_DAYS, record.horizonType)
    || HORIZON_TRADING_DAYS[record.horizonType] !== record.horizonTradingDays
    || record.evaluationStatus !== "EVALUATED" || record.targetDateStatus !== "CONFIRMED"
    || record.candleFinality !== "FINAL" || record.featureVersion !== featureVersion
    || typeof record.predictionId !== "string" || !record.predictionId
    || typeof record.symbol !== "string" || !/^[0-9]{6}$/.test(record.symbol)
    || !Number.isFinite(record.baseClose) || record.baseClose <= 0
    || !Number.isFinite(record.targetClose) || record.targetClose <= 0) {
    return null;
  }

  const {
    dataAsOf, createdAt, baseTradingDate: sampleDate, targetTradingDate, evaluatedAt, priceEvaluatedAt,
  } = record;
  const observed = parseKstDateTime(dataAsOf);
  const created = parseKstDateTime(createdAt);
  const priced = parseKstDateTime(priceEvaluatedAt);
  const settled = parseKstDateTime(evaluatedAt);
  if (!parseYmd(sampleDate).ok || !parseYmd(targetTradingDate).ok
    || sampleDate >= targetTradingDate || targetTradingDate >= baseTradingDate
    || !observed.ok || dataAsOf.slice(0, 10) !== sampleDate
    || !created.ok || created.ms < observed.ms || createdAt.slice(0, 10) >= targetTradingDate
    || !priced.ok || priceEvaluatedAt.slice(0, 10) < targetTradingDate
    || !settled.ok || settled.ms < priced.ms || settled.ms > cutoffMs) {
    return null;
  }

  const features = featureVector(record.features);
  if (!features) return null;
  return {
    id: record.predictionId,
    horizon: record.horizonType,
    key: `${record.horizonType}/${record.symbol}/${sampleDate}`,
    dataAsOf,
    createdAt,
    symbol: record.symbol,
    baseTradingDate: sampleDate,
    targetTradingDate,
    evaluatedAt,
    features,
    label: Number(record.targetClose > record.baseClose),
  };
}

function fit(samples) {
  const weights = Object.fromEntries(FEATURE_NAMES.map((key) => [key, 0]));
  for (let pass = 0; pass < PASSES; pass += 1) {
    for (const sample of samples) {
      const error = sample.label - predictProb(sample.features, weights);
      for (const key of FEATURE_NAMES) {
        weights[key] += LEARNING_RATE * (error * sample.features[key] - WEIGHT_DECAY * weights[key]);
      }
    }
  }
  return weights;
}

function collectHorizonSamples(records, { baseTradingDate, cutoffMs, featureVersion }) {
  if (featureVersion !== FEATURE_VERSION) return [];
  const eligible = records.map((record) => eligibleSample(record, baseTradingDate, cutoffMs, featureVersion))
    .filter(Boolean);
  const idCounts = new Map();
  for (const { id } of eligible) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  eligible.sort((a, b) => {
    if (a.dataAsOf !== b.dataAsOf) return a.dataAsOf < b.dataAsOf ? -1 : 1;
    return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
  });
  const seen = new Set();
  return eligible.filter(({ id, key }) => {
    if (idCounts.get(id) !== 1 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function fitHorizonModel(samples) {
  const sampleCount = samples.length;
  const hasBothLabels = samples.some(({ label }) => label === 0) && samples.some(({ label }) => label === 1);
  const weights = sampleCount >= MIN_SAMPLES && hasBothLabels ? fit(samples) : null;
  return { sampleCount, weights };
}

function buildHorizonModels(records, options) {
  const groups = new Map(Object.keys(HORIZON_TRADING_DAYS).map((horizon) => [horizon, []]));
  for (const sample of collectHorizonSamples(records, options)) groups.get(sample.horizon).push(sample);
  return new Map([...groups].map(([horizon, samples]) => [horizon, fitHorizonModel(samples)]));
}

function scoreHorizon(model, features) {
  const input = model.weights && featureVector(features);
  const upProbability = input ? predictProb(input, model.weights) : null;
  return {
    upProbability,
    downProbability: upProbability === null ? null : 1 - upProbability,
    modelVersion: upProbability === null ? null : MODEL_VERSION,
    trainingSampleCount: model.sampleCount,
  };
}

module.exports = { MODEL_VERSION, buildHorizonModels, collectHorizonSamples, fitHorizonModel, scoreHorizon };
