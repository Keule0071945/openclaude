'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSymbol, newsSymbolFor, normalizeInput } = require('../src/core/symbols');
const yahoo = require('../src/main/providers/yahoo');
const binance = require('../src/main/providers/binance');
const demo = require('../src/main/providers/demo');
const http = require('../src/main/http');

// ------------------------------------------------------------ Symbole

test('parseSymbol: Anbieter-Erkennung', () => {
  assert.deepEqual(parseSymbol('aapl'), { id: 'AAPL', provider: 'yahoo', symbol: 'AAPL', display: 'AAPL' });
  assert.equal(parseSymbol('SAP.DE').provider, 'yahoo');
  assert.equal(parseSymbol('^GDAXI').id, '^GDAXI');
  assert.equal(parseSymbol('EURUSD=X').provider, 'yahoo');
  assert.equal(parseSymbol('GC=F').provider, 'yahoo');
  assert.equal(parseSymbol('BRK-B').provider, 'yahoo');
  assert.equal(parseSymbol('BTC-USD').provider, 'yahoo');
  assert.deepEqual(parseSymbol('btcusdt'), { id: 'BIN:BTCUSDT', provider: 'binance', symbol: 'BTCUSDT', display: 'BTCUSDT' });
  assert.equal(parseSymbol('BIN:ETHBTC').symbol, 'ETHBTC');
  assert.equal(parseSymbol('BIN:BTCUSDT').id, 'BIN:BTCUSDT'); // kanonische ID ist idempotent
  assert.equal(parseSymbol('demo:alpha').id, 'DEMO:ALPHA');
  assert.equal(parseSymbol('YF:USDT').provider, 'yahoo');
  assert.equal(parseSymbol('AAPL <GO>').id, 'AAPL');
  assert.equal(normalizeInput('  msft go '), 'MSFT');
});

test('parseSymbol: ungültige Eingaben', () => {
  for (const bad of ['', '   ', 'A B', 'AAPL;DROP', '<script>', 'DEMO:', 'BIN:', 'X'.repeat(30), null, 42]) {
    assert.equal(parseSymbol(bad), null, String(bad));
  }
});

test('newsSymbolFor', () => {
  assert.equal(newsSymbolFor(parseSymbol('AAPL')), 'AAPL');
  assert.equal(newsSymbolFor(parseSymbol('BTCUSDT')), 'BTC-USD');
  assert.equal(newsSymbolFor(parseSymbol('BIN:ETHBTC')), null);
  assert.equal(newsSymbolFor(parseSymbol('DEMO:X')), null);
});

// ------------------------------------------------------------ Yahoo

const YAHOO_FIXTURE = {
  chart: {
    result: [
      {
        meta: {
          currency: 'USD',
          symbol: 'AAPL',
          exchangeName: 'NMS',
          fullExchangeName: 'NasdaqGS',
          instrumentType: 'EQUITY',
          regularMarketTime: 1764273600,
          exchangeTimezoneName: 'America/New_York',
          regularMarketPrice: 231.5,
          regularMarketDayHigh: 233.1,
          regularMarketDayLow: 229.8,
          regularMarketVolume: 41234567,
          longName: 'Apple Inc.',
          chartPreviousClose: 229.0,
          previousClose: 228.5,
          currentTradingPeriod: {
            pre: { start: 1764234000, end: 1764253800 },
            regular: { start: 1764253800, end: 1764277200 },
            post: { start: 1764277200, end: 1764291600 },
          },
        },
        timestamp: [1764253800, 1764254100, 1764254400, 1764254700],
        indicators: {
          quote: [
            {
              open: [229.1, null, 230.2, 231.0],
              high: [230.0, null, 231.0, 231.9],
              low: [228.9, null, 230.0, 230.8],
              close: [229.9, null, 230.9, 231.5],
              volume: [1000, null, null, 1500],
            },
          ],
        },
      },
    ],
    error: null,
  },
};

test('yahoo.parseChart: filtert null-Kerzen, Sekunden → ms', () => {
  const { meta, candles } = yahoo.parseChart(YAHOO_FIXTURE, 'AAPL');
  assert.equal(meta.symbol, 'AAPL');
  assert.equal(candles.length, 3);
  assert.deepEqual(candles[0], { t: 1764253800000, o: 229.1, h: 230.0, l: 228.9, c: 229.9, v: 1000 });
  assert.equal(candles[1].v, 0); // Volumen null → 0
});

test('yahoo.parseChart: Fehlerantworten', () => {
  assert.throws(
    () => yahoo.parseChart({ chart: { result: null, error: { code: 'Not Found', description: 'No data found' } } }, 'XX'),
    (e) => e.code === 'NOT_FOUND',
  );
  assert.throws(() => yahoo.parseChart({ chart: { result: [], error: null } }, 'XX'), (e) => e.code === 'NOT_FOUND');
  assert.throws(() => yahoo.parseChart({}, 'XX'), /Unerwartete Antwort/);
});

test('yahoo.quoteFrom: previousClose bevorzugt, Marktstatus', () => {
  const { meta, candles } = yahoo.parseChart(YAHOO_FIXTURE, 'AAPL');
  const q = yahoo.quoteFrom(meta, candles, 1764260000 * 1000);
  assert.equal(q.price, 231.5);
  assert.equal(q.prevClose, 228.5);
  assert.ok(Math.abs(q.change - 3) < 1e-9);
  assert.ok(Math.abs(q.changePct - (3 / 228.5) * 100) < 1e-9);
  assert.equal(q.high, 233.1);
  assert.equal(q.name, 'Apple Inc.');
  assert.equal(q.exchange, 'NasdaqGS');
  assert.equal(q.marketState, 'OPEN');
  assert.equal(q.timezone, 'America/New_York');
  assert.equal(q.time, 1764273600000);
  assert.equal(yahoo.marketStateFrom(meta, 1764240000 * 1000), 'PRE');
  assert.equal(yahoo.marketStateFrom(meta, 1764280000 * 1000), 'POST');
  assert.equal(yahoo.marketStateFrom(meta, 1764300000 * 1000), 'CLOSED');
  assert.equal(yahoo.marketStateFrom({}, 0), 'UNKNOWN');
});

test('yahoo.quoteFrom: Fallbacks ohne Meta-Felder', () => {
  const candles = [
    { t: 1, o: 1, h: 5, l: 0.5, c: 2, v: 10 },
    { t: 2, o: 2, h: 3, l: 1, c: 2.5, v: 20 },
  ];
  const q = yahoo.quoteFrom({ symbol: 'X', chartPreviousClose: 2 }, candles, 0);
  assert.equal(q.price, 2.5);
  assert.equal(q.prevClose, 2);
  assert.equal(q.high, 5);
  assert.equal(q.low, 0.5);
  assert.equal(q.volume, 30);
  assert.equal(q.timezone, 'UTC');
  assert.throws(() => yahoo.quoteFrom({}, [], 0), /Kein Kurs/);
});

test('yahoo: HTTP über injizierbares fetch, 404 → NOT_FOUND, zweiter Host bei 5xx', async (t) => {
  const calls = [];
  http.setFetch(async (url) => {
    calls.push(url);
    if (url.includes('NOPE')) return { ok: false, status: 404 };
    if (url.startsWith('https://query1')) return { ok: false, status: 503 };
    return { ok: true, status: 200, json: async () => YAHOO_FIXTURE };
  });
  t.after(() => http.setFetch((...a) => globalThis.fetch(...a)));
  const q = await yahoo.fetchQuote('AAPL');
  assert.equal(q.price, 231.5);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].startsWith('https://query2.finance.yahoo.com/v8/finance/chart/AAPL?interval=5m&range=1d'));
  calls.length = 0;
  await assert.rejects(yahoo.fetchQuote('NOPE'), (e) => e.code === 'NOT_FOUND' && /nicht gefunden/.test(e.message));
  assert.equal(calls.length, 1, 'bei 404 kein zweiter Host');
  await assert.rejects(yahoo.fetchCandles('AAPL', '2W'), /Unbekannter Zeitraum/);
});

test('yahoo.parseRss: Titel, Links, Entities, CDATA', () => {
  const xml = `<?xml version="1.0"?><rss><channel><title>Feed</title>
    <item><title><![CDATA[Apple &amp; Co. steigen]]></title><link>https://example.com/a?x=1&amp;y=2</link>
      <pubDate>Thu, 27 Nov 2025 14:00:00 +0000</pubDate></item>
    <item><title>Böse</title><link>javascript:alert(1)</link></item>
    <item><title>Q&#39;s &quot;Bericht&quot;</title><link>http://example.com/b</link><pubDate>kaputt</pubDate></item>
  </channel></rss>`;
  const items = yahoo.parseRss(xml);
  assert.equal(items.length, 2, 'javascript:-Links werden verworfen');
  assert.equal(items[0].title, 'Apple & Co. steigen');
  assert.equal(items[0].link, 'https://example.com/a?x=1&y=2');
  assert.equal(items[0].time, Date.parse('Thu, 27 Nov 2025 14:00:00 +0000'));
  assert.equal(items[1].title, 'Q\'s "Bericht"');
  assert.equal(items[1].time, null);
});

// ------------------------------------------------------------ Binance

test('binance.parseKlines / parseTicker24h', () => {
  const k = binance.parseKlines([
    [1700000000000, '37000.10', '37500.00', '36900.00', '37450.55', '1234.5', 1700003599999, '0', 100, '0', '0', '0'],
  ]);
  assert.deepEqual(k, [{ t: 1700000000000, o: 37000.1, h: 37500, l: 36900, c: 37450.55, v: 1234.5 }]);
  assert.throws(() => binance.parseKlines({ code: -1121 }), /Unerwartete/);
  const q = binance.parseTicker24h({
    symbol: 'BTCUSDT',
    priceChange: '450.45',
    priceChangePercent: '1.218',
    lastPrice: '37450.55',
    openPrice: '37000.10',
    highPrice: '37500.00',
    lowPrice: '36900.00',
    volume: '1234.5',
    closeTime: 1700003599999,
  });
  assert.equal(q.price, 37450.55);
  assert.equal(q.changePct, 1.218);
  assert.equal(q.currency, 'USDT');
  assert.equal(q.timezone, 'UTC');
});

test('binance.parseStreamMessage: miniTicker und kline', () => {
  const mt = binance.parseStreamMessage(
    JSON.stringify({
      stream: 'btcusdt@miniTicker',
      data: { e: '24hrMiniTicker', E: 1700000001000, s: 'BTCUSDT', c: '110', o: '100', h: '111', l: '99', v: '5', q: '500' },
    }),
  );
  assert.equal(mt.type, 'quote');
  assert.equal(mt.symbol, 'BTCUSDT');
  assert.equal(mt.quote.price, 110);
  assert.ok(Math.abs(mt.quote.changePct - 10) < 1e-9);
  assert.equal(mt.quote.time, 1700000001000);

  const kl = binance.parseStreamMessage({
    stream: 'btcusdt@kline_5m',
    data: { e: 'kline', E: 1, s: 'BTCUSDT', k: { t: 1700000000000, T: 1700000299999, i: '5m', o: '1', c: '2', h: '3', l: '0.5', v: '9', x: false } },
  });
  assert.deepEqual(kl, {
    type: 'kline',
    symbol: 'BTCUSDT',
    interval: '5m',
    closed: false,
    candle: { t: 1700000000000, o: 1, h: 3, l: 0.5, c: 2, v: 9 },
  });
  assert.equal(binance.parseStreamMessage('kein json'), null);
  assert.equal(binance.parseStreamMessage({ result: null, id: 1 }), null);
});

test('binance: HTTP 400 → unbekanntes Symbol, 451 → Regionshinweis', async (t) => {
  let status = 400;
  http.setFetch(async () => ({ ok: false, status }));
  t.after(() => http.setFetch((...a) => globalThis.fetch(...a)));
  await assert.rejects(binance.fetchQuote('FOOUSDT'), (e) => e.code === 'NOT_FOUND');
  status = 451;
  await assert.rejects(binance.fetchCandles('BTCUSDT', '1D'), /Region/);
});

class FakeWS {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.closed = false;
    FakeWS.instances.push(this);
  }
  close() {
    this.closed = true;
  }
}

test('BinanceStream: Abos, Nachrichten, Reconnect mit Backoff', async () => {
  FakeWS.instances = [];
  const msgs = [];
  const states = [];
  const s = new binance.BinanceStream({
    onMessage: (m) => msgs.push(m),
    onStatus: (st) => states.push(st),
    WebSocketImpl: FakeWS,
  });
  s.setSubscriptions(['BTCUSDT', 'ETHUSDT', 'BTCUSDT'], { symbol: 'BTCUSDT', interval: '5m' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(FakeWS.instances.length, 1);
  const ws = FakeWS.instances[0];
  assert.equal(
    ws.url,
    'wss://stream.binance.com:9443/stream?streams=btcusdt@kline_5m/btcusdt@miniTicker/ethusdt@miniTicker',
  );
  ws.onopen();
  assert.equal(states.at(-1), 'live');
  ws.onmessage({ data: JSON.stringify({ data: { e: '24hrMiniTicker', s: 'ETHUSDT', c: '2', o: '1', h: '2', l: '1', v: '1', E: 5 } }) });
  assert.equal(msgs.length, 1);

  // gleiche Abos → keine neue Verbindung
  s.setSubscriptions(['ETHUSDT', 'BTCUSDT'], { symbol: 'BTCUSDT', interval: '5m' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(FakeWS.instances.length, 1);

  // Verbindungsabbruch → reconnecting, neue Verbindung nach Backoff (1 s beim 1. Versuch)
  ws.onclose();
  assert.equal(states.at(-1), 'reconnecting');
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(FakeWS.instances.length, 2);

  // Nachrichten alter Sockets werden ignoriert
  ws.onmessage({ data: JSON.stringify({ data: { e: '24hrMiniTicker', s: 'ETHUSDT', c: '3', o: '1', h: '3', l: '1', v: '1', E: 6 } }) });
  assert.equal(msgs.length, 1);

  s.close();
  assert.equal(FakeWS.instances[1].closed, true);
});

// ------------------------------------------------------------ Demo

test('demo: deterministische Historie, konsistente Kurse', async () => {
  const d1 = await demo.fetchDaily('TESTX');
  const d2 = await demo.fetchDaily('TESTX');
  assert.equal(d1.length, 400);
  assert.deepEqual(d1, d2);
  for (const c of d1) assert.ok(c.h >= Math.max(c.o, c.c) && c.l <= Math.min(c.o, c.c) && c.l > 0);
  const q = await demo.fetchQuote('TESTX');
  assert.equal(q.price, d1[d1.length - 1].c);
  for (const tf of ['1D', '5D', '1M', '6M', '1Y', '5Y']) {
    const c = await demo.fetchCandles('TESTX', tf);
    assert.ok(c.length > 50, tf);
    assert.ok(Math.abs(c[c.length - 1].c - q.price) < 1e-9, `${tf}: letzte Kerze = aktueller Kurs`);
    for (let i = 1; i < c.length; i++) assert.ok(c[i].t > c[i - 1].t, `${tf}: aufsteigende Zeit`);
  }
});
