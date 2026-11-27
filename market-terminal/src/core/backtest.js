'use strict';

const { analyze } = require('./recommend');

/**
 * Backtest der technischen Empfehlung (Fundamentaldaten gibt es nicht historisch,
 * daher wird nur die Technik-Hälfte des Votums geprüft).
 *
 * Ablauf ohne Blick in die Zukunft: Am Schluss von Tag i wird das Signal NUR aus
 * den Kerzen 0..i berechnet; die Position gilt für die Rendite von Tag i zu i+1.
 * Hebel wird täglich neu eingestellt (wie bei Faktor-Zertifikaten). Fällt der
 * gehebelte Tagesverlust auf −100 % oder schlechter, ist das Kapital weg (Knock-out).
 */

const LONG_SIGNALS = new Set(['BUY', 'STRONG BUY']);
const SHORT_SIGNALS = new Set(['SELL', 'STRONG SELL']);

/**
 * Signalreihe einmal berechnen (teuer), danach beliebig oft backtesten (billig).
 * @returns {Array<{t:number, signal:string|null, score:number|null}>}
 */
function signalSeries(candles, { periodsPerYear = 252, warmup = 60 } = {}) {
  const out = new Array(candles.length);
  let prev;
  for (let i = 0; i < candles.length; i++) {
    if (i < warmup) {
      out[i] = { t: candles[i].t, signal: null, score: null };
      continue;
    }
    const a = analyze(candles.slice(0, i + 1), { periodsPerYear, prevSignal: prev });
    if (a.ok) prev = a.signal;
    out[i] = { t: candles[i].t, signal: a.ok ? a.signal : null, score: a.ok ? a.score : null };
  }
  return out;
}

function positionFor(signal, mode) {
  if (LONG_SIGNALS.has(signal)) return 1;
  if (mode === 'longshort' && SHORT_SIGNALS.has(signal)) return -1;
  return 0;
}

function maxDrawdown(curve) {
  let peak = -Infinity;
  let mdd = 0;
  for (const v of curve) {
    if (v > peak) peak = v;
    if (peak > 0) mdd = Math.min(mdd, v / peak - 1);
  }
  return mdd;
}

function annualStats(rets, periodsPerYear) {
  if (rets.length < 2) return { sharpe: null, vol: null };
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  const sd = Math.sqrt(variance);
  return { sharpe: sd > 0 ? (mean / sd) * Math.sqrt(periodsPerYear) : null, vol: sd * Math.sqrt(periodsPerYear) };
}

/**
 * @param {Array<{t,c}>} candles   Tageskerzen, chronologisch
 * @param {Array} series           Ergebnis von signalSeries (gleiche Länge)
 * @param {{mode?:'long'|'longshort', leverage?:number, feeRate?:number, periodsPerYear?:number}} opts
 *   feeRate: Kosten je Umschlag des Nominalwerts (0,001 = 0,1 %)
 */
function backtest(candles, series, opts = {}) {
  const mode = opts.mode === 'longshort' ? 'longshort' : 'long';
  const lev = Math.max(1, Number(opts.leverage) || 1);
  const fee = Math.max(0, Number(opts.feeRate) || 0);
  const ppy = opts.periodsPerYear || 252;
  const n = candles.length;
  const start = series.findIndex((s) => s && s.signal);
  if (start === -1 || start >= n - 1) return { ok: false, reason: 'Zu wenig Historie für einen Backtest' };

  let eq = 1;
  let bh = 1;
  let pos = 0;
  let knockedOut = false;
  const curve = [{ t: candles[start].t, eq, bh }];
  const rets = [];
  const trades = [];
  let open = null;
  let daysIn = 0;

  for (let i = start; i < n - 1; i++) {
    const target = knockedOut ? 0 : positionFor(series[i].signal, mode);
    if (target !== pos) {
      // Umschichtung am Schluss von Tag i
      eq *= 1 - Math.abs(target - pos) * lev * fee;
      if (open) {
        open.exit = candles[i].c;
        open.exitT = candles[i].t;
        open.ret = open.side * (open.exit / open.entry - 1) * lev;
        trades.push(open);
        open = null;
      }
      if (target !== 0) open = { side: target, entry: candles[i].c, entryT: candles[i].t };
      pos = target;
    }
    const r = candles[i + 1].c / candles[i].c - 1;
    let dr = pos * lev * r;
    if (dr <= -1) {
      dr = -1;
      knockedOut = true;
    }
    eq *= 1 + dr;
    if (pos !== 0) daysIn++;
    bh *= 1 + r;
    rets.push(dr);
    curve.push({ t: candles[i + 1].t, eq, bh });
    if (knockedOut) {
      eq = 0;
      if (open) {
        open.exit = candles[i + 1].c;
        open.exitT = candles[i + 1].t;
        open.ret = -1;
        open.knockout = true;
        trades.push(open);
        open = null;
      }
      pos = 0;
    }
  }
  if (open) {
    open.exit = candles[n - 1].c;
    open.exitT = candles[n - 1].t;
    open.ret = open.side * (open.exit / open.entry - 1) * lev;
    open.open = true;
    trades.push(open);
  }

  const days = n - 1 - start;
  const years = days / ppy;
  const cagr = (x) => (years > 0 && x > 0 ? x ** (1 / years) - 1 : x <= 0 ? -1 : null);
  const closed = trades.filter((t) => !t.open);
  const wins = closed.filter((t) => t.ret > 0).length;
  const s = annualStats(rets, ppy);
  const bhRets = [];
  for (let i = start; i < n - 1; i++) bhRets.push(candles[i + 1].c / candles[i].c - 1);
  const sb = annualStats(bhRets, ppy);
  return {
    ok: true,
    mode,
    leverage: lev,
    feeRate: fee,
    from: candles[start].t,
    to: candles[n - 1].t,
    days,
    strategy: {
      total: eq - 1,
      cagr: cagr(eq),
      maxDD: maxDrawdown(curve.map((c) => c.eq)),
      sharpe: s.sharpe,
      vol: s.vol,
      exposure: days ? daysIn / days : 0,
      trades: trades.length,
      winRate: closed.length ? wins / closed.length : null,
      knockedOut,
    },
    buyHold: {
      total: bh - 1,
      cagr: cagr(bh),
      maxDD: maxDrawdown(curve.map((c) => c.bh)),
      sharpe: sb.sharpe,
      vol: sb.vol,
    },
    curve,
    trades,
  };
}

module.exports = { signalSeries, backtest, positionFor, maxDrawdown };
