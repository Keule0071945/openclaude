'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const twelve = require('../web/src/twelvedata');
const { WebStore, KEY } = require('../web/src/webstore');
const shims = require('../web/src/shims');
const http = require('../src/main/http');
const { build } = require('../web/build');

test('twelvedata.toTwelve: Symbol-Übersetzung', () => {
  assert.deepEqual(twelve.toTwelve('AAPL'), { symbol: 'AAPL' });
  assert.deepEqual(twelve.toTwelve('SAP.DE'), { symbol: 'SAP', exchange: 'XETR' });
  assert.deepEqual(twelve.toTwelve('BRK-B'), { symbol: 'BRK-B' });
  assert.deepEqual(twelve.toTwelve('EURUSD=X'), { symbol: 'EUR/USD' });
  assert.deepEqual(twelve.toTwelve('GC=F'), { symbol: 'XAU/USD' });
  assert.deepEqual(twelve.toTwelve('BTC-USD'), { symbol: 'BTC/USD' });
  assert.throws(() => twelve.toTwelve('^GDAXI'), (e) => e.code === 'NOT_FOUND' && /ETF/.test(e.message));
});

test('twelvedata.parseSeries: neueste-zuerst → chronologisch, UTC, ungültige Zeilen raus', () => {
  const c = twelve.parseSeries({
    meta: { symbol: 'AAPL', interval: '1day' },
    values: [
      { datetime: '2025-11-27', open: '230', high: '232', low: '229', close: '231.5', volume: '1000' },
      { datetime: '2025-11-26', open: '228', high: '230.5', low: '227', close: '229.9', volume: '900' },
      { datetime: 'kaputt', open: '1', high: '1', low: '1', close: '1', volume: '1' },
      { datetime: '2025-11-25', open: null, high: '1', low: '1', close: '1' },
    ],
    status: 'ok',
  });
  assert.equal(c.length, 2);
  assert.equal(c[0].t, Date.UTC(2025, 10, 26, 12));
  assert.deepEqual(c[1], { t: Date.UTC(2025, 10, 27, 12), o: 230, h: 232, l: 229, c: 231.5, v: 1000 });
  const intra = twelve.parseSeries({ values: [{ datetime: '2025-11-27 14:35:00', open: '1', high: '2', low: '0.5', close: '1.5' }] });
  assert.equal(intra[0].t, Date.UTC(2025, 10, 27, 14, 35));
  assert.equal(intra[0].v, 0);
  assert.deepEqual(twelve.parseSeries({}), []);
});

test('twelvedata.parseQuote', () => {
  const q = twelve.parseQuote({
    symbol: 'AAPL',
    name: 'Apple Inc',
    exchange: 'NASDAQ',
    currency: 'USD',
    datetime: '2025-11-27',
    timestamp: 1764261000,
    open: '229',
    high: '232',
    low: '228.5',
    close: '231.5',
    volume: '41234567',
    previous_close: '228.5',
    change: '3',
    percent_change: '1.31291',
    is_market_open: true,
  });
  assert.equal(q.price, 231.5);
  assert.equal(q.prevClose, 228.5);
  assert.equal(q.change, 3);
  assert.equal(q.changePct, 1.31291);
  assert.equal(q.marketState, 'OPEN');
  assert.equal(q.time, 1764261000000);
  assert.equal(q.name, 'Apple Inc');
  const q2 = twelve.parseQuote({ close: '10', previous_close: '8' });
  assert.equal(q2.change, 2);
  assert.equal(q2.changePct, 25);
  assert.equal(q2.marketState, 'UNKNOWN');
  assert.throws(() => twelve.parseQuote({ close: null }), /Kein Kurs/);
});

test('twelvedata: Schlüsselpflicht, URL-Aufbau, Fehlercodes', async (t) => {
  t.after(() => {
    twelve.setApiKey('');
    http.setFetch((...a) => globalThis.fetch(...a));
  });
  twelve.setApiKey('');
  await assert.rejects(twelve.fetchQuote('AAPL'), (e) => e.code === 'NO_KEY');
  const urls = [];
  let reply = { status: 'ok', values: [] };
  http.setFetch(async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => reply };
  });
  twelve.setApiKey(' abc123 ');
  await twelve.fetchCandles('SAP.DE', '1D');
  assert.equal(
    urls[0],
    'https://api.twelvedata.com/time_series?symbol=SAP&exchange=XETR&interval=5min&outputsize=78&timezone=UTC&apikey=abc123',
  );
  reply = { code: 401, message: 'bad key', status: 'error' };
  await assert.rejects(twelve.fetchQuote('AAPL'), /Schlüssel ungültig/);
  reply = { code: 429, message: 'limit', status: 'error' };
  await assert.rejects(twelve.fetchDaily('AAPL'), (e) => e.status === 429);
  reply = { code: 404, message: 'not found', status: 'error' };
  await assert.rejects(twelve.fetchQuote('ZZZZ'), (e) => e.code === 'NOT_FOUND');
});

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    m,
  };
}

test('WebStore: Standardlisten, Speichern, Laden, Demo speichert nie', () => {
  const s = memoryStorage();
  const a = new WebStore(s, { hasKey: false });
  assert.ok(a.get().watchlist.every((x) => x.startsWith('BIN:')), 'ohne Schlüssel nur Krypto');
  assert.ok(new WebStore(memoryStorage(), { hasKey: true }).get().watchlist.includes('AAPL'));
  a.update((st) => st.watchlist.push('BIN:DOGEUSDT'));
  a.flush();
  const b = new WebStore(s, {});
  assert.ok(b.get().watchlist.includes('BIN:DOGEUSDT'));
  s.setItem(KEY, '{kaputt');
  assert.ok(new WebStore(s, {}).get().watchlist.length > 0);
  const before = s.getItem(KEY);
  const d = new WebStore(s, { demo: true });
  assert.ok(d.get().watchlist.every((x) => x.startsWith('DEMO:')));
  d.update((st) => st.watchlist.push('DEMO:Z'));
  d.flush();
  assert.equal(s.getItem(KEY), before);
  // gesperrter Speicher (privater Modus) wirft nicht
  const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  const w = new WebStore(broken, {});
  w.update(() => {});
  assert.doesNotThrow(() => w.flush());
});

test('shims: EventEmitter und randomUUID', () => {
  const e = new shims.events.EventEmitter();
  const got = [];
  e.on('x', (a, b) => got.push(a + b));
  assert.equal(e.emit('x', 1, 2), true);
  assert.equal(e.emit('y'), false);
  assert.deepEqual(got, [3]);
  assert.equal(typeof shims.crypto.randomUUID(), 'string');
});

test('Web-Bundle: aktuell, ohne externe Ressourcen, Module laufen im Browser-Kontext', async () => {
  const { document, fragment } = build();
  const file = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.equal(file, document, 'web/index.html ist veraltet – `npm run build:web` ausführen');
  assert.ok(!/<(html|head|body)[\s>]/i.test(fragment), 'Fragment ohne Dokument-Tags');
  assert.ok(fragment.startsWith('<title>'));
  assert.ok(!/<script[^>]+src=|<link[^>]+href=/i.test(document), 'keine externen Skripte/Styles');

  // Den Modul-Teil in einem Sandbox-Kontext ausführen und den DataHub mit Demo-Daten betreiben.
  const firstScript = /<script>\n([\s\S]*?)\n<\/script>/.exec(document)[1];
  const sandbox = { window: {}, setTimeout, clearTimeout, setInterval, clearInterval, Date, Intl, Math, console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(firstScript, sandbox);
  const req = sandbox.window.__mtRequire;
  const { DataHub } = req('datahub');
  const { WebStore: WS } = req('webstore');
  const hub = new DataHub({
    store: new WS(null, { demo: true }),
    providers: { yahoo: req('twelvedata'), binance: req('binance'), demo: req('demo') },
  });
  const res = await hub.select('DEMO:ALPHA', '6M');
  assert.equal(res.chart.candles.length, 183);
  assert.ok(res.entry.analysis && res.entry.analysis.ok, 'Analyse im Bundle berechnet');
  hub.stop();
});

test('snapshot-Anbieter: Kurse, Zeiträume, News, unbekannte Symbole', async () => {
  const snap = require('../web/src/snapshot');
  const DAY = 86400000;
  const end = Date.UTC(2026, 10, 27, 14, 30);
  const daily = Array.from({ length: 400 }, (_, i) => [end - (399 - i) * DAY, 1, 2, 0.5, 1.5, 10]);
  let loads = 0;
  snap.configure({
    url: 'x.json',
    loader: async () => {
      loads++;
      return {
        generatedAt: end,
        source: 'Yahoo Finance',
        groups: [{ name: 'US', symbols: ['AAPL', 'FEHLT'] }],
        symbols: {
          AAPL: {
            quote: { price: 1.5, prevClose: 1, changePct: 50, name: 'Apple Inc.', time: end, timezone: 'UTC', marketState: 'OPEN' },
            tradingPeriod: { regular: { start: 0, end: 1 } },
            daily,
            tf: { '1D': [[end, 1, 2, 0.5, 1.5, 3]] },
            news: [{ title: 'ok', link: 'https://e.com' }, { title: 'böse', link: 'javascript:x' }],
          },
        },
      };
    },
  });
  const q = await snap.fetchQuote('AAPL');
  assert.equal(q.price, 1.5);
  assert.equal(q.marketState, 'CLOSED', 'Marktstatus wird aktuell aus den Handelszeiten berechnet');
  assert.equal((await snap.fetchDaily('AAPL')).length, 400);
  assert.deepEqual((await snap.fetchCandles('AAPL', '1D'))[0], { t: end, o: 1, h: 2, l: 0.5, c: 1.5, v: 3 });
  const y = await snap.fetchCandles('AAPL', '1Y');
  assert.equal(y.length, 365);
  assert.equal((await snap.fetchCandles('AAPL', '6M')).length, 183);
  await assert.rejects(snap.fetchCandles('AAPL', '5D'), /nicht im Datensatz/);
  await assert.rejects(snap.fetchQuote('MSFT'), (e) => e.code === 'NOT_FOUND');
  assert.deepEqual((await snap.fetchNews('AAPL')).map((n) => n.title), ['ok']);
  const info = await snap.info();
  assert.deepEqual(info.groups, [{ name: 'US', symbols: ['AAPL'] }]);
  assert.equal(info.count, 1);
  assert.equal(loads, 1, 'Datei wird zwischengespeichert');
  assert.ok(snap.has('AAPL') && !snap.has('MSFT'));
});
