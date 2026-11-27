'use strict';

const http = require('../http');

const REST = 'https://api.binance.com';
const WS = 'wss://stream.binance.com:9443/stream?streams=';

const TIMEFRAMES = {
  '1D': { interval: '5m', limit: 288 },
  '5D': { interval: '15m', limit: 480 },
  '1M': { interval: '1h', limit: 720 },
  '6M': { interval: '1d', limit: 183 },
  '1Y': { interval: '1d', limit: 365 },
  '5Y': { interval: '1w', limit: 261 },
};

/** Exportiert für Tests. */
function parseKlines(rows) {
  if (!Array.isArray(rows)) throw new Error('Unerwartete Antwort von Binance');
  return rows.map((r) => ({
    t: Number(r[0]),
    o: Number(r[1]),
    h: Number(r[2]),
    l: Number(r[3]),
    c: Number(r[4]),
    v: Number(r[5]),
  }));
}

function wrapError(err, symbol) {
  if (err && err.status === 400) {
    const e = new Error(`Symbol ${symbol} bei Binance unbekannt`);
    e.code = 'NOT_FOUND';
    return e;
  }
  if (err && err.status === 451) {
    return new Error('Binance ist aus deiner Region nicht erreichbar – nutze z. B. BTC-USD (Yahoo)');
  }
  return err;
}

async function fetchKlines(symbol, interval, limit) {
  try {
    const rows = await http.getJson(
      `${REST}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`,
    );
    return parseKlines(rows);
  } catch (err) {
    throw wrapError(err, symbol);
  }
}

/** Exportiert für Tests. */
function parseTicker24h(t) {
  const price = Number(t.lastPrice);
  const open = Number(t.openPrice);
  return {
    price,
    prevClose: open,
    change: Number(t.priceChange),
    changePct: Number(t.priceChangePercent),
    high: Number(t.highPrice),
    low: Number(t.lowPrice),
    volume: Number(t.volume),
    currency: quoteAsset(t.symbol),
    name: t.symbol,
    exchange: 'Binance',
    marketState: 'OPEN',
    timezone: 'UTC',
    time: Number(t.closeTime) || Date.now(),
  };
}

function quoteAsset(symbol) {
  const m = /(USDT|USDC|FDUSD|BTC|ETH|BNB|EUR|TRY)$/.exec(symbol || '');
  return m ? m[1] : '';
}

async function fetchQuote(symbol) {
  try {
    const t = await http.getJson(`${REST}/api/v3/ticker/24hr?symbol=${encodeURIComponent(symbol)}`);
    return parseTicker24h(t);
  } catch (err) {
    throw wrapError(err, symbol);
  }
}

async function fetchCandles(symbol, timeframe) {
  const tf = TIMEFRAMES[timeframe];
  if (!tf) throw new Error(`Unbekannter Zeitraum ${timeframe}`);
  return fetchKlines(symbol, tf.interval, tf.limit);
}

async function fetchDaily(symbol) {
  return fetchKlines(symbol, '1d', 400);
}

/**
 * Verarbeitet eine Nachricht des kombinierten Streams.
 * Exportiert für Tests.
 * @returns {{type:'quote', symbol, quote} | {type:'kline', symbol, interval, candle, closed} | null}
 */
function parseStreamMessage(raw) {
  let msg;
  try {
    msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  const d = msg && msg.data;
  if (!d || typeof d !== 'object') return null;
  if (d.e === '24hrMiniTicker') {
    const price = Number(d.c);
    const open = Number(d.o);
    return {
      type: 'quote',
      symbol: d.s,
      quote: {
        price,
        prevClose: open,
        change: price - open,
        changePct: open ? ((price - open) / open) * 100 : null,
        high: Number(d.h),
        low: Number(d.l),
        volume: Number(d.v),
        currency: quoteAsset(d.s),
        name: d.s,
        exchange: 'Binance',
        marketState: 'OPEN',
        timezone: 'UTC',
        time: Number(d.E) || Date.now(),
      },
    };
  }
  if (d.e === 'kline' && d.k) {
    const k = d.k;
    return {
      type: 'kline',
      symbol: d.s,
      interval: k.i,
      closed: Boolean(k.x),
      candle: { t: Number(k.t), o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v) },
    };
  }
  return null;
}

/**
 * Hält eine WebSocket-Verbindung für alle Krypto-Symbole offen und
 * verbindet sich bei Abbruch mit exponentiellem Backoff neu.
 */
class BinanceStream {
  constructor({ onMessage, onStatus, WebSocketImpl = globalThis.WebSocket }) {
    this.onMessage = onMessage;
    this.onStatus = onStatus || (() => {});
    this.WebSocketImpl = WebSocketImpl;
    this.streams = [];
    this.ws = null;
    this.retry = 0;
    this.timer = null;
    this.closed = false;
  }

  get available() {
    return typeof this.WebSocketImpl === 'function';
  }

  /** @param {string[]} symbols  @param {{symbol:string, interval:string}|null} kline */
  setSubscriptions(symbols, kline) {
    const streams = [...new Set(symbols.map((s) => `${s.toLowerCase()}@miniTicker`))];
    if (kline) streams.push(`${kline.symbol.toLowerCase()}@kline_${kline.interval}`);
    streams.sort();
    if (streams.join('/') === this.streams.join('/')) return;
    this.streams = streams;
    this.reconnect(true);
  }

  reconnect(immediate) {
    clearTimeout(this.timer);
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        /* ignorieren */
      }
    }
    if (this.closed || !this.streams.length || !this.available) {
      if (!this.streams.length) this.onStatus('idle');
      return;
    }
    const delay = immediate ? 0 : Math.min(30000, 1000 * 2 ** Math.max(0, this.retry - 1)); // 1s, 2s, 4s … 30s
    this.timer = setTimeout(() => this.connect(), delay);
  }

  connect() {
    const ws = new this.WebSocketImpl(WS + this.streams.join('/'));
    this.ws = ws;
    this.onStatus('connecting');
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.retry = 0;
      this.onStatus('live');
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const parsed = parseStreamMessage(typeof ev.data === 'string' ? ev.data : String(ev.data));
      if (parsed) this.onMessage(parsed);
    };
    ws.onerror = () => {
      /* onclose folgt */
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.retry++;
      this.onStatus('reconnecting');
      this.reconnect(false);
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {
        /* ignorieren */
      }
    }
  }
}

module.exports = {
  name: 'binance',
  periodsPerYear: 365,
  streaming: true,
  TIMEFRAMES,
  fetchQuote,
  fetchCandles,
  fetchDaily,
  parseKlines,
  parseTicker24h,
  parseStreamMessage,
  BinanceStream,
};
