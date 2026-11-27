'use strict';

/**
 * Demo-Anbieter: deterministischer, simulierter Markt (geometrische Brownsche
 * Bewegung). Funktioniert ohne Internet – ideal zum Ausprobieren und Testen.
 */

const DAY = 86400000;
const INTERVAL_MS = {
  '1D': 5 * 60000,
  '5D': 15 * 60000,
  '1M': 3600000,
  '6M': DAY,
  '1Y': DAY,
  '5Y': 7 * DAY,
};
const COUNTS = { '1D': 288, '5D': 480, '1M': 720, '6M': 183, '1Y': 365, '5Y': 261 };
const KLINE_INTERVAL = { '1D': '5m', '5D': '15m', '1M': '1h', '6M': '1d', '1Y': '1d', '5Y': '1w' };

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed) {
  let a = seed || 1;
  return () => {
    // mulberry32
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Erzeugt `count` Kerzen im Abstand `stepMs`, letzte Kerze beginnt bei `endT`. */
function generate(symbol, count, stepMs, endT, salt) {
  const rand = rng(hash(`${symbol}|${salt}`));
  const base = 20 + (hash(symbol) % 480);
  const dailyVol = 0.012 + (hash(`${symbol}v`) % 25) / 1000;
  const vol = dailyVol * Math.sqrt(stepMs / DAY);
  const drift = ((hash(`${symbol}d`) % 7) - 3) / 10000;
  const candles = [];
  let price = base;
  for (let i = 0; i < count; i++) {
    const o = price;
    const c = o * Math.exp(drift * (stepMs / DAY) + vol * gauss(rand));
    const h = Math.max(o, c) * (1 + Math.abs(vol * gauss(rand)) * 0.5);
    const l = Math.min(o, c) * (1 - Math.abs(vol * gauss(rand)) * 0.5);
    const v = Math.round((1e5 + rand() * 9e5) * (1 + Math.abs(c - o) / o / vol));
    candles.push({ t: endT - (count - 1 - i) * stepMs, o, h, l, c, v });
    price = c;
  }
  return candles;
}

function rescale(candles, targetClose) {
  const f = targetClose / candles[candles.length - 1].c;
  return candles.map((k) => ({ ...k, o: k.o * f, h: k.h * f, l: k.l * f, c: k.c * f }));
}

class DemoMarket {
  constructor() {
    this.state = new Map(); // symbol -> {price, prevClose, dayHigh, dayLow, volume}
  }

  ensure(symbol) {
    let s = this.state.get(symbol);
    if (!s) {
      const today = Math.floor(Date.now() / DAY) * DAY;
      const daily = generate(symbol, 400, DAY, today, 'daily');
      const last = daily[daily.length - 1];
      s = {
        price: last.c,
        prevClose: daily[daily.length - 2].c,
        dayHigh: last.h,
        dayLow: last.l,
        volume: last.v,
        daily,
        rand: rng(hash(`${symbol}|live`)),
      };
      this.state.set(symbol, s);
    }
    return s;
  }

  quote(symbol) {
    const s = this.ensure(symbol);
    const change = s.price - s.prevClose;
    return {
      price: s.price,
      prevClose: s.prevClose,
      change,
      changePct: (change / s.prevClose) * 100,
      high: s.dayHigh,
      low: s.dayLow,
      volume: s.volume,
      currency: 'EUR',
      name: `${symbol} Demo AG`,
      exchange: 'Simulation',
      marketState: 'OPEN',
      timezone: 'UTC',
      time: Date.now(),
    };
  }

  /** Ein Simulationsschritt (≈ 1 Sekunde). */
  step(symbol) {
    const s = this.ensure(symbol);
    s.price *= Math.exp(0.0009 * gauss(s.rand));
    s.dayHigh = Math.max(s.dayHigh, s.price);
    s.dayLow = Math.min(s.dayLow, s.price);
    s.volume += Math.round(s.rand() * 2000);
    const last = s.daily[s.daily.length - 1];
    last.c = s.price;
    last.h = Math.max(last.h, s.price);
    last.l = Math.min(last.l, s.price);
    last.v = s.volume;
    return this.quote(symbol);
  }

  candles(symbol, timeframe) {
    const step = INTERVAL_MS[timeframe];
    if (!step) throw new Error(`Unbekannter Zeitraum ${timeframe}`);
    const s = this.ensure(symbol);
    if (step === DAY) return s.daily.slice(-COUNTS[timeframe]).map((k) => ({ ...k }));
    const end = Math.floor(Date.now() / step) * step;
    return rescale(generate(symbol, COUNTS[timeframe], step, end, timeframe), s.price);
  }

  daily(symbol) {
    return this.ensure(symbol).daily.map((k) => ({ ...k }));
  }
}

const market = new DemoMarket();

/** Simulierter Stream mit derselben Schnittstelle wie BinanceStream. */
class DemoStream {
  constructor({ onMessage, onStatus }) {
    this.onMessage = onMessage;
    this.onStatus = onStatus || (() => {});
    this.symbols = [];
    this.kline = null;
    this.klineCandle = null;
    this.timer = null;
  }

  get available() {
    return true;
  }

  setSubscriptions(symbols, kline) {
    this.symbols = [...new Set(symbols)];
    const changed = JSON.stringify(kline) !== JSON.stringify(this.kline);
    this.kline = kline;
    if (changed) this.klineCandle = null;
    if (this.symbols.length && !this.timer) {
      this.timer = setInterval(() => this.tick(), 1000);
      this.onStatus('live');
    } else if (!this.symbols.length && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.onStatus('idle');
    }
  }

  /** Setzt die Kerze, die live fortgeschrieben wird (letzte Kerze des Charts). */
  seedKline(candle) {
    this.klineCandle = candle ? { ...candle } : null;
  }

  tick() {
    for (const sym of this.symbols) {
      const quote = market.step(sym);
      this.onMessage({ type: 'quote', symbol: sym, quote });
      if (this.kline && this.kline.symbol === sym && this.klineCandle) {
        const step = INTERVAL_MS[this.kline.timeframe];
        const now = Date.now();
        const k = this.klineCandle;
        if (now >= k.t + step) {
          this.onMessage({ type: 'kline', symbol: sym, interval: this.kline.interval, closed: true, candle: { ...k } });
          const t = Math.floor(now / step) * step;
          this.klineCandle = { t, o: k.c, h: quote.price, l: quote.price, c: quote.price, v: 0 };
          this.klineCandle.h = Math.max(this.klineCandle.o, quote.price);
          this.klineCandle.l = Math.min(this.klineCandle.o, quote.price);
        } else {
          k.c = quote.price;
          k.h = Math.max(k.h, quote.price);
          k.l = Math.min(k.l, quote.price);
          k.v += Math.round(Math.random() * 500);
        }
        this.onMessage({
          type: 'kline',
          symbol: sym,
          interval: this.kline.interval,
          closed: false,
          candle: { ...this.klineCandle },
        });
      }
    }
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

module.exports = {
  name: 'demo',
  periodsPerYear: 365,
  streaming: true,
  KLINE_INTERVAL,
  INTERVAL_MS,
  fetchQuote: async (symbol) => market.quote(symbol),
  fetchCandles: async (symbol, timeframe) => market.candles(symbol, timeframe),
  fetchDaily: async (symbol) => market.daily(symbol),
  DemoStream,
  _market: market,
};
