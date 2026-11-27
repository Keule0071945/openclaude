'use strict';

const ind = require('./indicators');

const formatters = new Map();

/** Kalendertag (YYYY-MM-DD) eines Zeitpunkts in einer Zeitzone. */
function dayKey(ms, timezone) {
  const tz = timezone || 'UTC';
  let fmt = formatters.get(tz);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
    }
    formatters.set(tz, fmt);
  }
  return fmt.format(new Date(ms));
}

/**
 * Schreibt einen Live-Kurs in die letzte Kerze, wenn er sicher in deren
 * Zeitraum fällt. Sonst wird nichts verändert und 'stale' gemeldet, damit
 * der Aufrufer echte Daten nachlädt (keine geratenen Kerzen).
 *
 * @param {Array} candles  wird in-place verändert
 * @param {{daily?: boolean, intervalMs?: number, timezone?: string}} mode
 * @returns {'patched'|'stale'|'ignored'}
 */
function patchLastCandle(candles, price, time, mode) {
  const last = candles && candles[candles.length - 1];
  if (!last) return 'stale';
  if (!(typeof price === 'number' && Number.isFinite(price) && price > 0)) return 'ignored';
  if (typeof time !== 'number' || time < last.t) return 'ignored';
  const same = mode.daily
    ? dayKey(time, mode.timezone) === dayKey(last.t, mode.timezone)
    : time < last.t + mode.intervalMs;
  if (!same) return 'stale';
  last.c = price;
  if (price > last.h) last.h = price;
  if (price < last.l) last.l = price;
  return 'patched';
}

/**
 * Führt eine Stream-Kerze in eine Serie ein: gleiche Startzeit → ersetzen,
 * neuere → anhängen, ältere → verwerfen.
 * @returns {boolean} ob sich die Serie geändert hat
 */
function mergeCandle(candles, candle, maxLength) {
  const last = candles[candles.length - 1];
  if (!last || candle.t > last.t) {
    candles.push({ ...candle });
    if (maxLength && candles.length > maxLength) candles.splice(0, candles.length - maxLength);
    return true;
  }
  if (candle.t === last.t) {
    candles[candles.length - 1] = { ...candle };
    return true;
  }
  return false;
}

/** Overlays für den Chart. */
function chartOverlays(candles) {
  const closes = candles.map((c) => c.c);
  const bb = ind.bollinger(closes, 20, 2);
  const m = ind.macd(closes, 12, 26, 9);
  return {
    sma20: ind.sma(closes, 20),
    sma50: ind.sma(closes, 50),
    bbUpper: bb.upper,
    bbLower: bb.lower,
    rsi: ind.rsi(closes, 14),
    macd: m.macd,
    macdSignal: m.signal,
    macdHist: m.histogram,
  };
}

module.exports = { dayKey, patchLastCandle, mergeCandle, chartOverlays };
