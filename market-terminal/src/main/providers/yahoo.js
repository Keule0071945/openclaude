'use strict';

const http = require('../http');

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

const TIMEFRAMES = {
  '1D': { interval: '5m', range: '1d' },
  '5D': { interval: '15m', range: '5d' },
  '1M': { interval: '60m', range: '1mo' },
  '6M': { interval: '1d', range: '6mo' },
  '1Y': { interval: '1d', range: '1y' },
  '5Y': { interval: '1wk', range: '5y' },
};

async function fetchChart(symbol, interval, range) {
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}&includePrePost=false`;
  let lastErr;
  for (const host of HOSTS) {
    try {
      const json = await http.getJson(host + path);
      return parseChart(json, symbol);
    } catch (err) {
      // 404 = unbekanntes Symbol, ein zweiter Host hilft nicht.
      if (err.status === 404 || err.code === 'NOT_FOUND') {
        const notFound = new Error(`Symbol ${symbol} nicht gefunden`);
        notFound.code = 'NOT_FOUND';
        throw notFound;
      }
      lastErr = err;
    }
  }
  throw lastErr;
}

/** Wandelt die v8-Chart-Antwort in {meta, candles} um. Exportiert für Tests. */
function parseChart(json, symbol) {
  const chart = json && json.chart;
  if (!chart) throw new Error('Unerwartete Antwort von Yahoo');
  if (chart.error) {
    const err = new Error(chart.error.description || `Symbol ${symbol} nicht gefunden`);
    if (chart.error.code === 'Not Found') err.code = 'NOT_FOUND';
    throw err;
  }
  const result = chart.result && chart.result[0];
  if (!result || !result.meta) {
    const err = new Error(`Symbol ${symbol} nicht gefunden`);
    err.code = 'NOT_FOUND';
    throw err;
  }
  const ts = result.timestamp || [];
  const q = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  const candles = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open && q.open[i];
    const h = q.high && q.high[i];
    const l = q.low && q.low[i];
    const c = q.close && q.close[i];
    if (![o, h, l, c].every((x) => typeof x === 'number' && Number.isFinite(x))) continue;
    const v = q.volume && typeof q.volume[i] === 'number' ? q.volume[i] : 0;
    candles.push({ t: ts[i] * 1000, o, h, l, c, v });
  }
  return { meta: result.meta, candles };
}

function marketStateFrom(meta, nowMs = Date.now()) {
  const reg = meta.currentTradingPeriod && meta.currentTradingPeriod.regular;
  if (!reg || typeof reg.start !== 'number' || typeof reg.end !== 'number') return 'UNKNOWN';
  const now = nowMs / 1000;
  if (now >= reg.start && now < reg.end) return 'OPEN';
  const pre = meta.currentTradingPeriod.pre;
  if (pre && now >= pre.start && now < pre.end) return 'PRE';
  const post = meta.currentTradingPeriod.post;
  if (post && now >= post.start && now < post.end) return 'POST';
  return 'CLOSED';
}

/** Kurs aus Meta-Daten + Intraday-Kerzen. Exportiert für Tests. */
function quoteFrom(meta, candles, nowMs) {
  const lastCandle = candles[candles.length - 1];
  const price = typeof meta.regularMarketPrice === 'number' ? meta.regularMarketPrice : lastCandle && lastCandle.c;
  if (typeof price !== 'number') throw new Error('Kein Kurs verfügbar');
  const prevClose =
    typeof meta.previousClose === 'number'
      ? meta.previousClose
      : typeof meta.chartPreviousClose === 'number'
        ? meta.chartPreviousClose
        : null;
  const change = prevClose !== null ? price - prevClose : null;
  const changePct = prevClose ? (change / prevClose) * 100 : null;
  const high =
    typeof meta.regularMarketDayHigh === 'number'
      ? meta.regularMarketDayHigh
      : candles.length
        ? Math.max(...candles.map((c) => c.h))
        : null;
  const low =
    typeof meta.regularMarketDayLow === 'number'
      ? meta.regularMarketDayLow
      : candles.length
        ? Math.min(...candles.map((c) => c.l))
        : null;
  const volume =
    typeof meta.regularMarketVolume === 'number'
      ? meta.regularMarketVolume
      : candles.reduce((a, c) => a + (c.v || 0), 0);
  return {
    price,
    prevClose,
    change,
    changePct,
    high,
    low,
    volume,
    currency: meta.currency || '',
    name: meta.longName || meta.shortName || meta.symbol,
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    marketState: marketStateFrom(meta, nowMs),
    timezone: meta.exchangeTimezoneName || 'UTC',
    time: typeof meta.regularMarketTime === 'number' ? meta.regularMarketTime * 1000 : Date.now(),
  };
}

async function fetchQuote(symbol) {
  const { meta, candles } = await fetchChart(symbol, '5m', '1d');
  return quoteFrom(meta, candles);
}

async function fetchCandles(symbol, timeframe) {
  const tf = TIMEFRAMES[timeframe];
  if (!tf) throw new Error(`Unbekannter Zeitraum ${timeframe}`);
  const { candles } = await fetchChart(symbol, tf.interval, tf.range);
  return candles;
}

/** Tageskerzen für die Analyse (2 Jahre, damit SMA200 verfügbar ist). */
async function fetchDaily(symbol) {
  const { candles } = await fetchChart(symbol, '1d', '2y');
  return candles;
}

// ---------- Nachrichten (RSS) ----------

function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(block, name) {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? decodeEntities(m[1]) : '';
}

/** Exportiert für Tests. */
function parseRss(xml) {
  const items = [];
  const re = /<item[\s>][\s\S]*?<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) && items.length < 25) {
    const block = m[0];
    const title = tag(block, 'title');
    const link = tag(block, 'link');
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const date = Date.parse(tag(block, 'pubDate'));
    items.push({ title, link, time: Number.isFinite(date) ? date : null, source: tag(block, 'source') || 'Yahoo Finance' });
  }
  return items;
}

async function fetchNews(symbol) {
  const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
  const xml = await http.getText(url);
  return parseRss(xml);
}

module.exports = {
  name: 'yahoo',
  periodsPerYear: 252,
  fetchChart,
  streaming: false,
  TIMEFRAMES,
  fetchQuote,
  fetchCandles,
  fetchDaily,
  fetchNews,
  parseChart,
  parseRss,
  quoteFrom,
  marketStateFrom,
};
