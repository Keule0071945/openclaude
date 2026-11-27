'use strict';

/**
 * Technische Indikatoren. Alle Funktionen sind rein (keine Seiteneffekte),
 * liefern Arrays in derselben Länge wie die Eingabe und füllen die
 * Aufwärmphase mit `null`.
 */

function assertPeriod(period) {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError(`period must be a positive integer, got ${period}`);
  }
}

function sma(values, period) {
  assertPeriod(period);
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** EMA, initialisiert mit dem SMA der ersten `period` Werte (Standardverfahren). */
function ema(values, period) {
  assertPeriod(period);
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** EMA über ein Array, das am Anfang `null`-Werte enthält (z. B. MACD-Linie). */
function emaSparse(values, period) {
  const out = new Array(values.length).fill(null);
  const first = values.findIndex((v) => v !== null && v !== undefined);
  if (first === -1) return out;
  const dense = ema(values.slice(first), period);
  for (let i = 0; i < dense.length; i++) out[first + i] = dense[i];
  return out;
}

/** RSI nach Wilder (geglättete Durchschnitte). */
function rsi(closes, period = 14) {
  assertPeriod(period);
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = rsiValue(avgGain, avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = rsiValue(avgGain, avgLoss);
  }
  return out;
}

function rsiValue(avgGain, avgLoss) {
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  if (fast >= slow) throw new RangeError('fast period must be smaller than slow period');
  const emaFast = ema(closes, fast);
  const emaSlow = ema(closes, slow);
  const line = closes.map((_, i) =>
    emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i] - emaSlow[i] : null,
  );
  const signal = emaSparse(line, signalPeriod);
  const histogram = line.map((v, i) => (v !== null && signal[i] !== null ? v - signal[i] : null));
  return { macd: line, signal, histogram };
}

/** Bollinger-Bänder mit Populations-Standardabweichung (wie bei den meisten Charting-Tools). */
function bollinger(closes, period = 20, mult = 2) {
  assertPeriod(period);
  const middle = sma(closes, period);
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const m = middle[i];
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (closes[j] - m) ** 2;
    const sd = Math.sqrt(sq / period);
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { middle, upper, lower };
}

/** Average True Range nach Wilder. */
function atr(highs, lows, closes, period = 14) {
  assertPeriod(period);
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  const tr = new Array(n);
  tr[0] = highs[0] - lows[0];
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  }
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < n; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** Rate of Change in Prozent. */
function roc(values, period) {
  assertPeriod(period);
  return values.map((v, i) => {
    if (i < period) return null;
    const base = values[i - period];
    return base === 0 ? null : ((v - base) / base) * 100;
  });
}

/** Annualisierte Volatilität (Std.-Abw. der Log-Renditen) in Prozent. */
function annualizedVolatility(closes, periodsPerYear, lookback = 60) {
  const start = Math.max(1, closes.length - lookback);
  const rets = [];
  for (let i = start; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(periodsPerYear) * 100;
}

function last(arr) {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i] !== null && arr[i] !== undefined) return arr[i];
  return null;
}

module.exports = { sma, ema, emaSparse, rsi, macd, bollinger, atr, roc, annualizedVolatility, last };
