'use strict';

const ind = require('./indicators');

/**
 * Regelbasierte Empfehlungs-Engine.
 *
 * Kombiniert sechs Faktoren (Trend, RSI, MACD, Bollinger, Momentum, Volumen)
 * zu einem Score von -100 (stark bärisch) bis +100 (stark bullisch).
 * Jeder Faktor liefert einen Teil-Score in [-1, 1] und eine Begründung.
 *
 * Das ist technische Analyse, keine Anlageberatung.
 */

const MIN_CANDLES = 35; // MACD(12,26,9) braucht 34 Kerzen

const SIGNALS = ['STRONG SELL', 'SELL', 'HOLD', 'BUY', 'STRONG BUY'];
// Untergrenzen der Score-Bereiche für SELL, HOLD, BUY, STRONG BUY.
// Scores sind ganzzahlig, daher symmetrisch: |Score| ≥ 15 → BUY/SELL, |Score| ≥ 50 → STRONG.
const THRESHOLDS = [-49, -14, 15, 50];
const HYSTERESIS = 3;

const clamp = (x, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, x));
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

function rawSignalIndex(score) {
  let idx = 0;
  for (const t of THRESHOLDS) if (score >= t) idx++;
  return idx;
}

/**
 * Score -> Signal. Mit `prevSignal` wird eine Hysterese angewandt: das Signal
 * wechselt erst, wenn der Score die Grenze um mindestens HYSTERESIS Punkte
 * überschreitet. Das verhindert Flackern bei Live-Kursen nahe einer Schwelle.
 */
function classify(score, prevSignal) {
  const idx = rawSignalIndex(score);
  const prevIdx = SIGNALS.indexOf(prevSignal);
  if (prevIdx === -1 || prevIdx === idx) return SIGNALS[idx];
  if (idx > prevIdx) {
    // Aufwärts: höchste Stufe, deren Untergrenze um HYSTERESIS überschritten ist.
    for (let j = idx; j > prevIdx; j--) {
      if (score >= THRESHOLDS[j - 1] + HYSTERESIS) return SIGNALS[j];
    }
    return SIGNALS[prevIdx];
  }
  // Abwärts: niedrigste Stufe, deren Obergrenze um HYSTERESIS unterschritten ist.
  for (let j = idx; j < prevIdx; j++) {
    if (score < THRESHOLDS[j] - HYSTERESIS) return SIGNALS[j];
  }
  return SIGNALS[prevIdx];
}

function trendFactor(price, s20, s50, s200) {
  if (!isNum(s50) || !isNum(s20)) return null;
  const a = clamp((price / s50 - 1) / 0.05);
  let b;
  let note;
  if (isNum(s200)) {
    b = clamp((s50 / s200 - 1) / 0.05);
    note = s50 >= s200 ? 'SMA50 über SMA200 (Aufwärtstrend)' : 'SMA50 unter SMA200 (Abwärtstrend)';
  } else {
    b = clamp((s20 / s50 - 1) / 0.03);
    note = s20 >= s50 ? 'SMA20 über SMA50' : 'SMA20 unter SMA50';
  }
  note += price >= s50 ? ', Kurs über SMA50' : ', Kurs unter SMA50';
  return { score: (a + b) / 2, note };
}

function rsiFactor(r) {
  if (!isNum(r)) return null;
  let score;
  let note;
  if (r < 30) {
    score = clamp(0.5 + (30 - r) / 30);
    note = `RSI ${r.toFixed(1)} – überverkauft`;
  } else if (r > 70) {
    score = clamp(-0.5 - (r - 70) / 30);
    note = `RSI ${r.toFixed(1)} – überkauft`;
  } else {
    score = ((r - 50) / 20) * 0.4;
    note = `RSI ${r.toFixed(1)} – neutral${r >= 50 ? ', positives Momentum' : ', schwaches Momentum'}`;
  }
  return { score, note };
}

function macdFactor(m, a) {
  const n = m.histogram.length;
  const h = m.histogram[n - 1];
  if (!isNum(h) || !isNum(a) || a <= 0) return null;
  let score = clamp(h / (0.25 * a));
  let note = h >= 0 ? 'MACD über Signallinie' : 'MACD unter Signallinie';
  // Kreuzung in den letzten 3 Kerzen verstärkt das Signal.
  for (let i = n - 1; i >= Math.max(1, n - 3); i--) {
    const cur = m.histogram[i];
    const prev = m.histogram[i - 1];
    if (!isNum(cur) || !isNum(prev)) break;
    if (prev < 0 && cur >= 0) {
      note = 'Bullisches MACD-Kreuz (frisch)';
      score = clamp(score + 0.3);
      break;
    }
    if (prev >= 0 && cur < 0) {
      note = 'Bärisches MACD-Kreuz (frisch)';
      score = clamp(score - 0.3);
      break;
    }
  }
  return { score, note };
}

function bollingerFactor(price, upper, lower) {
  if (!isNum(upper) || !isNum(lower)) return null;
  const width = upper - lower;
  if (width <= 0) return { score: 0, note: 'Bänder ohne Breite', percentB: 0.5 };
  const pB = (price - lower) / width;
  let score;
  let note;
  if (pB < 0) {
    score = 1;
    note = 'Kurs unter unterem Bollinger-Band';
  } else if (pB > 1) {
    score = -1;
    note = 'Kurs über oberem Bollinger-Band';
  } else {
    score = clamp((0.5 - pB) * 2) * 0.6;
    note = `%B ${(pB * 100).toFixed(0)} %`;
  }
  return { score, note, percentB: pB };
}

function momentumFactor(r20) {
  if (!isNum(r20)) return null;
  return { score: clamp(r20 / 10), note: `${r20 >= 0 ? '+' : ''}${r20.toFixed(2)} % über 20 Perioden` };
}

function volumeFactor(volumes, closes) {
  const n = volumes.length;
  if (n < 21) return null;
  const window = volumes.slice(n - 21, n - 1);
  const avg = window.reduce((a, b) => a + b, 0) / window.length;
  if (!(avg > 0)) return null; // z. B. Indizes/Devisen ohne Volumen
  if (!(volumes[n - 1] > 0)) return null; // Volumen der letzten Kerze fehlt (Tag noch nicht verbucht)
  const ratio = volumes[n - 1] / avg;
  const dir = Math.sign(closes[n - 1] - closes[n - 2]);
  const score = dir * clamp(ratio - 1, 0, 1);
  const trend = dir > 0 ? 'steigendem' : dir < 0 ? 'fallendem' : 'unverändertem';
  return { score, note: `Volumen ${ratio.toFixed(2)}× Ø20 bei ${trend} Kurs` };
}

const WEIGHTS = {
  trend: 0.25,
  rsi: 0.2,
  macd: 0.2,
  bollinger: 0.1,
  momentum: 0.15,
  volume: 0.1,
};

const LABELS = {
  trend: 'Trend (SMA)',
  rsi: 'RSI (14)',
  macd: 'MACD (12/26/9)',
  bollinger: 'Bollinger (20/2)',
  momentum: 'Momentum (ROC 20)',
  volume: 'Volumen',
};

/**
 * @param {Array<{t:number,o:number,h:number,l:number,c:number,v:number}>} candles chronologisch aufsteigend
 * @param {{periodsPerYear?: number, prevSignal?: string}} [opts]
 */
function analyze(candles, opts = {}) {
  const periodsPerYear = opts.periodsPerYear || 252;
  if (!Array.isArray(candles) || candles.length < MIN_CANDLES) {
    return {
      ok: false,
      signal: 'N/A',
      reason: `Zu wenig Historie (${candles ? candles.length : 0}/${MIN_CANDLES} Kerzen)`,
    };
  }
  const closes = candles.map((c) => c.c);
  const highs = candles.map((c) => c.h);
  const lows = candles.map((c) => c.l);
  const volumes = candles.map((c) => c.v || 0);
  const n = closes.length;
  const price = closes[n - 1];
  const at = (arr) => arr[n - 1];

  const s20 = at(ind.sma(closes, 20));
  const s50 = n >= 50 ? at(ind.sma(closes, 50)) : null;
  const s200 = n >= 200 ? at(ind.sma(closes, 200)) : null;
  const rsi14 = at(ind.rsi(closes, 14));
  const m = ind.macd(closes, 12, 26, 9);
  const bb = ind.bollinger(closes, 20, 2);
  const atr14 = at(ind.atr(highs, lows, closes, 14));
  const roc20 = at(ind.roc(closes, 20));
  const vol = ind.annualizedVolatility(closes, periodsPerYear, 60);

  // Faktoren ohne ausreichende Historie liefern null und entfallen (Gewichte werden renormiert).
  const trend = trendFactor(price, s20, s50, s200);
  const raw = {
    trend,
    rsi: rsiFactor(rsi14),
    macd: macdFactor(m, atr14),
    bollinger: bollingerFactor(price, at(bb.upper), at(bb.lower)),
    momentum: momentumFactor(roc20),
    volume: volumeFactor(volumes, closes),
  };
  // Trendfilter: Mean-Reversion-Signale gegen einen klaren Trend werden abgeschwächt
  // (überverkauft im Abwärtstrend ist kein Kaufsignal, überkauft im Aufwärtstrend kein Verkaufssignal).
  if (trend) {
    for (const key of ['rsi', 'bollinger']) {
      const f = raw[key];
      if (f && f.score * trend.score < 0) {
        f.score *= 1 - 0.6 * Math.abs(trend.score);
        f.note += ' (gegen Trend, abgeschwächt)';
      }
    }
  }

  const factors = [];
  let weighted = 0;
  let weightSum = 0;
  let absWeighted = 0;
  for (const key of Object.keys(WEIGHTS)) {
    const f = raw[key];
    if (!f || !isNum(f.score)) continue;
    const w = WEIGHTS[key];
    weighted += w * f.score;
    absWeighted += w * Math.abs(f.score);
    weightSum += w;
    factors.push({ key, label: LABELS[key], weight: w, score: f.score, note: f.note });
  }

  if (weightSum === 0) {
    return { ok: false, signal: 'N/A', reason: 'Keine Indikatoren berechenbar' };
  }

  const score = Math.round((weighted / weightSum) * 100);
  const confidence = absWeighted > 0 ? Math.round((Math.abs(weighted) / absWeighted) * 100) : 0;
  const signal = classify(score, opts.prevSignal);
  const bullish = score >= 0;

  const recent = candles.slice(-20);
  const support = Math.min(...recent.map((c) => c.l));
  const resistance = Math.max(...recent.map((c) => c.h));
  const levels = isNum(atr14)
    ? {
        stop: bullish ? price - 2 * atr14 : price + 2 * atr14,
        target: bullish ? price + 3 * atr14 : price - 3 * atr14,
        support,
        resistance,
        bias: bullish ? 'long' : 'short',
      }
    : { stop: null, target: null, support, resistance, bias: bullish ? 'long' : 'short' };

  return {
    ok: true,
    signal,
    score,
    confidence,
    price,
    asOf: candles[n - 1].t,
    factors,
    levels,
    indicators: {
      sma20: s20,
      sma50: s50,
      sma200: s200,
      rsi14,
      macd: at(m.macd),
      macdSignal: at(m.signal),
      macdHist: at(m.histogram),
      bbUpper: at(bb.upper),
      bbLower: at(bb.lower),
      atr14,
      roc20,
      volatility: vol,
    },
  };
}

module.exports = { analyze, classify, SIGNALS, THRESHOLDS, HYSTERESIS, MIN_CANDLES, WEIGHTS };
