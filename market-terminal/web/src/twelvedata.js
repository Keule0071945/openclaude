'use strict';

/**
 * Twelve Data – Aktien, ETFs, Devisen, Metalle für die Web-/iPad-Version.
 * Anders als Yahoo erlaubt Twelve Data Abrufe direkt aus dem Browser (CORS).
 * Kostenloser Schlüssel: https://twelvedata.com (800 Abrufe/Tag, 8/Minute).
 *
 * Symbole werden im Yahoo-Stil eingegeben (wie im Desktop-Terminal) und hier
 * übersetzt: SAP.DE → SAP @ XETR, EURUSD=X → EUR/USD, GC=F → XAU/USD.
 */

const http = require('../../src/main/http');

const BASE = 'https://api.twelvedata.com';

const EXCHANGE_SUFFIX = {
  DE: 'XETR',
  F: 'FSX',
  L: 'LSE',
  PA: 'Euronext',
  AS: 'Euronext',
  MI: 'MTA',
  SW: 'SIX',
  VI: 'VSE',
  TO: 'TSX',
  MC: 'BME',
};

const FUTURES = { 'GC=F': 'XAU/USD', 'SI=F': 'XAG/USD' };

const TIMEFRAMES = {
  '1D': { interval: '5min', size: 78 },
  '5D': { interval: '15min', size: 130 },
  '1M': { interval: '1h', size: 160 },
  '6M': { interval: '1day', size: 126 },
  '1Y': { interval: '1day', size: 252 },
  '5Y': { interval: '1week', size: 260 },
};

let apiKey = '';
function setApiKey(key) {
  apiKey = typeof key === 'string' ? key.trim() : '';
}
function hasApiKey() {
  return apiKey.length > 0;
}

/** Yahoo-Stil → Twelve-Data-Parameter. Exportiert für Tests. */
function toTwelve(symbol) {
  if (FUTURES[symbol]) return { symbol: FUTURES[symbol] };
  let m = /^([A-Z]{3})([A-Z]{3})=X$/.exec(symbol);
  if (m) return { symbol: `${m[1]}/${m[2]}` };
  m = /^([A-Z0-9]+)-(USD|EUR)$/.exec(symbol);
  if (m) return { symbol: `${m[1]}/${m[2]}` };
  if (symbol.startsWith('^')) {
    const e = new Error(`Indizes (${symbol}) sind bei Twelve Data im Gratis-Tarif nicht verfügbar – nutze einen ETF, z. B. SPY oder EXS1.DE`);
    e.code = 'NOT_FOUND';
    throw e;
  }
  m = /^([A-Z0-9-]+)\.([A-Z]{1,2})$/.exec(symbol);
  if (m && EXCHANGE_SUFFIX[m[2]]) return { symbol: m[1], exchange: EXCHANGE_SUFFIX[m[2]] };
  return { symbol };
}

function query(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
}

function checkError(json, symbol) {
  if (json && json.status === 'error') {
    const e = new Error(
      json.code === 401
        ? 'Twelve-Data-Schlüssel ungültig – bitte in den Einstellungen prüfen'
        : json.code === 429
          ? 'Twelve-Data-Limit erreicht (8/Minute bzw. 800/Tag) – kurz warten'
          : json.code === 404 || json.code === 400
            ? `Symbol ${symbol} bei Twelve Data nicht gefunden oder nicht im Tarif`
            : json.message || 'Fehler bei Twelve Data',
    );
    if (json.code === 404 || json.code === 400) e.code = 'NOT_FOUND';
    if (json.code === 429) e.status = 429;
    throw e;
  }
}

async function call(path, symbol, params) {
  if (!hasApiKey()) {
    const e = new Error('Für Aktien & Devisen einen kostenlosen Twelve-Data-Schlüssel unter ⚙ Einstellungen eintragen');
    e.code = 'NO_KEY';
    throw e;
  }
  const json = await http.getJson(`${BASE}${path}?${query({ ...toTwelve(symbol), ...params, apikey: apiKey })}`);
  checkError(json, symbol);
  return json;
}

const num = (x) => (x === null || x === undefined || x === '' ? NaN : Number(x));

/** Exportiert für Tests. `values` kommt neueste-zuerst. */
function parseSeries(json) {
  const values = Array.isArray(json && json.values) ? json.values : [];
  const out = [];
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    const t = parseTime(v.datetime);
    const c = { t, o: num(v.open), h: num(v.high), l: num(v.low), c: num(v.close), v: num(v.volume) || 0 };
    if ([c.t, c.o, c.h, c.l, c.c].every(Number.isFinite)) out.push(c);
  }
  return out;
}

function parseTime(s) {
  if (typeof s !== 'string') return NaN;
  // "2025-11-27" oder "2025-11-27 15:30:00" (angefordert mit timezone=UTC).
  // Tageskerzen auf 12:00 UTC legen: so fällt der UTC-Tag des Live-Kurses (Handelszeiten
  // Europa/USA/Asien) auf dasselbe Datum, und der Kurs wird in die richtige Kerze geschrieben.
  return Date.parse(s.length <= 10 ? `${s}T12:00:00Z` : `${s.replace(' ', 'T')}Z`);
}

/** Exportiert für Tests. */
function parseQuote(q) {
  const price = num(q.close);
  if (!Number.isFinite(price)) throw new Error('Kein Kurs verfügbar');
  const prev = num(q.previous_close);
  const change = Number.isFinite(num(q.change)) ? num(q.change) : Number.isFinite(prev) ? price - prev : null;
  const changePct = Number.isFinite(num(q.percent_change))
    ? num(q.percent_change)
    : Number.isFinite(prev) && prev
      ? ((price - prev) / prev) * 100
      : null;
  const ts = num(q.timestamp);
  return {
    price,
    prevClose: Number.isFinite(prev) ? prev : null,
    change,
    changePct,
    high: Number.isFinite(num(q.high)) ? num(q.high) : null,
    low: Number.isFinite(num(q.low)) ? num(q.low) : null,
    volume: Number.isFinite(num(q.volume)) ? num(q.volume) : 0,
    currency: q.currency || '',
    name: q.name || q.symbol || '',
    exchange: q.exchange || '',
    marketState: q.is_market_open === true ? 'OPEN' : q.is_market_open === false ? 'CLOSED' : 'UNKNOWN',
    timezone: 'UTC',
    time: Number.isFinite(ts) ? ts * 1000 : Date.now(),
  };
}

async function fetchQuote(symbol) {
  return parseQuote(await call('/quote', symbol, {}));
}

async function fetchCandles(symbol, timeframe) {
  const tf = TIMEFRAMES[timeframe];
  if (!tf) throw new Error(`Unbekannter Zeitraum ${timeframe}`);
  // timezone=UTC: Intraday-Zeitstempel kommen sonst in Börsenzeit
  return parseSeries(
    await call('/time_series', symbol, { interval: tf.interval, outputsize: tf.size, timezone: 'UTC' }),
  );
}

async function fetchDaily(symbol) {
  return parseSeries(await call('/time_series', symbol, { interval: '1day', outputsize: 400, timezone: 'UTC' }));
}

module.exports = {
  name: 'twelvedata',
  periodsPerYear: 252,
  streaming: false,
  TIMEFRAMES,
  setApiKey,
  hasApiKey,
  toTwelve,
  parseSeries,
  parseQuote,
  fetchQuote,
  fetchCandles,
  fetchDaily,
};
