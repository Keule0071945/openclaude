'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DataHub } = require('../src/main/datahub');
const { Store } = require('../src/main/store');

const DAY = 86400000;

function dailySeries(n, base = 100, slope = 0.3) {
  const now = Date.now();
  const start = Math.floor(now / DAY) * DAY - (n - 1) * DAY;
  return Array.from({ length: n }, (_, i) => {
    const c = base + i * slope + Math.sin(i) * 2;
    return { t: start + i * DAY, o: c - 0.5, h: c + 1, l: c - 1, c, v: 1000 };
  });
}

/** Fake-Anbieter mit steuerbaren Kursen. */
function fakeProvider({ streaming = false, known = ['AAPL', 'MSFT'] } = {}) {
  const prices = new Map(known.map((s) => [s, 100]));
  const calls = { quote: [], candles: [], daily: [] };
  const p = {
    periodsPerYear: 252,
    streaming,
    TIMEFRAMES: { '1D': { interval: '5m' }, '6M': { interval: '1d' } },
    calls,
    prices,
    candleDelay: 0,
    async fetchQuote(sym) {
      calls.quote.push(sym);
      if (!prices.has(sym)) {
        const e = new Error(`Symbol ${sym} nicht gefunden`);
        e.code = 'NOT_FOUND';
        throw e;
      }
      return { price: prices.get(sym), prevClose: 99, change: 1, changePct: 1, time: Date.now(), timezone: 'UTC', name: sym };
    },
    async fetchCandles(sym, tf) {
      calls.candles.push([sym, tf]);
      if (p.candleDelay) await new Promise((r) => setTimeout(r, p.candleDelay));
      if (!prices.has(sym)) throw new Error('nicht gefunden');
      return dailySeries(120);
    },
    async fetchDaily(sym) {
      calls.daily.push(sym);
      return dailySeries(260);
    },
    async fetchNews() {
      return [{ title: 'x', link: 'https://e.com', time: 1, source: 's' }];
    },
  };
  return p;
}

class FakeStream {
  constructor(h) {
    this.h = h;
    this.subs = null;
    this.closed = false;
  }
  setSubscriptions(symbols, kline) {
    this.subs = { symbols: [...symbols].sort(), kline };
  }
  close() {
    this.closed = true;
  }
}

function makeHub({ watchlist = ['AAPL'], alerts = [] } = {}) {
  const store = new Store(null);
  store.state.watchlist = watchlist;
  store.state.alerts = alerts;
  const yahoo = fakeProvider();
  const binance = fakeProvider({ streaming: true, known: ['BTCUSDT', 'ETHUSDT'] });
  let stream;
  const hub = new DataHub({
    store,
    providers: { yahoo, binance, demo: fakeProvider() },
    streamFactories: {
      binance: (h) => {
        stream = new FakeStream(h);
        return stream;
      },
    },
  });
  const events = [];
  for (const ch of ['quote', 'analysis', 'alert', 'alerts', 'signal', 'chart', 'watchlist', 'entry']) {
    hub.on(ch, (p) => events.push([ch, p]));
  }
  return { hub, store, yahoo, binance, stream: () => stream, events };
}

test('addSymbol: validiert per Kursabruf, nimmt nur gültige Symbole auf', async (t) => {
  const { hub, store } = makeHub();
  t.after(() => hub.stop());
  await assert.rejects(hub.addSymbol('ZZZZ'), /nicht gefunden/);
  assert.deepEqual(store.get().watchlist, ['AAPL']);
  assert.equal(hub.entries.has('ZZZZ'), false, 'ungültiger Eintrag wird verworfen');
  await assert.rejects(hub.addSymbol('A B'), /Ungültiges Symbol/);
  const snap = await hub.addSymbol('msft');
  assert.equal(snap.id, 'MSFT');
  assert.equal(snap.quote.price, 100);
  assert.deepEqual(store.get().watchlist, ['AAPL', 'MSFT']);
  // doppelt hinzufügen ist idempotent
  await hub.addSymbol('MSFT');
  assert.deepEqual(store.get().watchlist, ['AAPL', 'MSFT']);
  hub.removeSymbol('MSFT');
  assert.deepEqual(store.get().watchlist, ['AAPL']);
});

test('loadEntry: Kurs + Tageskerzen → Analyse', async (t) => {
  const { hub, events } = makeHub();
  t.after(() => hub.stop());
  const e = hub.ensureEntryById('AAPL');
  await hub.loadEntry(e);
  assert.ok(e.quote);
  assert.equal(e.daily.length, 260);
  assert.ok(e.analysis.ok);
  // Live-Kurs wurde in die heutige Tageskerze geschrieben
  assert.equal(e.daily.at(-1).c, 100);
  assert.ok(events.some(([ch]) => ch === 'analysis'));
});

test('Alarme: Auslösung genau einmal, kein Speichern bei jedem Tick', async (t) => {
  const { hub, store, events } = makeHub();
  t.after(() => hub.stop());
  const e = hub.ensureEntryById('AAPL');
  await hub.loadEntry(e);
  let saves = 0;
  const orig = store.scheduleSave.bind(store);
  store.scheduleSave = () => {
    saves++;
    orig();
  };
  const a = await hub.addAlert({ symbolId: 'AAPL', op: '>=', price: 105 });
  saves = 0;
  const q = (price) => ({ price, prevClose: 99, change: 0, changePct: 0, time: Date.now(), timezone: 'UTC' });
  hub.handleQuote(e, q(104));
  hub.handleQuote(e, q(104.5));
  assert.equal(saves, 0, 'ohne Treffer kein Schreibzugriff');
  hub.handleQuote(e, q(106));
  hub.handleQuote(e, q(107));
  const hits = events.filter(([ch]) => ch === 'alert');
  assert.equal(hits.length, 1);
  assert.equal(hits[0][1].id, a.id);
  assert.equal(hits[0][1].triggerPrice, 106);
  assert.ok(store.get().alerts[0].triggeredAt);
  hub.clearTriggeredAlerts();
  assert.equal(store.get().alerts.length, 0);

  await assert.rejects(hub.addAlert({ symbolId: 'AAPL', op: '>', price: 1 }), /Operator/);
  await assert.rejects(hub.addAlert({ symbolId: 'AAPL', op: '<=', price: -1 }), /Preis/);
  await assert.rejects(hub.addAlert({ symbolId: '<x>', op: '<=', price: 1 }), /Symbol/);
});

test('Signalwechsel werden protokolliert', async (t) => {
  const { hub, store, events } = makeHub();
  t.after(() => hub.stop());
  const e = hub.ensureEntryById('AAPL');
  await hub.loadEntry(e);
  const first = e.analysis.signal;
  // Crash simulieren: Kurs fällt stark → Signal muss sich ändern
  for (const c of e.daily.slice(-30)) {
    c.c *= 0.6;
    c.o *= 0.6;
    c.h *= 0.6;
    c.l *= 0.6;
  }
  for (let i = 1; i <= 30; i++) e.daily[e.daily.length - i].c *= 1 - i * 0.004;
  hub.runAnalysis(e);
  assert.notEqual(e.analysis.signal, first);
  const sig = events.filter(([ch]) => ch === 'signal');
  assert.equal(sig.length, 1);
  assert.equal(sig[0][1].from, first);
  assert.equal(store.get().signalLog.length, 1);
});

test('select: lädt Chart, aktualisiert Abos, überholte Auswahl wird verworfen', async (t) => {
  const { hub, yahoo, stream } = makeHub({ watchlist: ['AAPL', 'BIN:BTCUSDT'] });
  t.after(() => hub.stop());
  hub.refreshSubscriptions();
  assert.deepEqual(stream().subs, { symbols: ['BTCUSDT'], kline: null });

  const res = await hub.select('BIN:BTCUSDT', '1D');
  assert.equal(res.chart.id, 'BIN:BTCUSDT');
  assert.equal(res.chart.candles.length, 120);
  assert.equal(res.chart.overlays.sma20.length, 120);
  assert.deepEqual(stream().subs.kline, { symbol: 'BTCUSDT', interval: '5m', timeframe: '1D' });

  yahoo.candleDelay = 30;
  const slow = hub.select('AAPL', '6M');
  yahoo.candleDelay = 0;
  const fast = hub.select('MSFT', '6M');
  const [r1, r2] = await Promise.all([slow, fast]);
  assert.equal(r1, null, 'ältere Anfrage wird verworfen');
  assert.equal(r2.chart.id, 'MSFT');
  assert.equal(hub.active.id, 'MSFT');
  assert.equal(stream().subs.kline, null, 'kein Kline-Stream für Yahoo-Symbol');

  await assert.rejects(hub.select('AAPL', '3W'), /Zeitraum/);
  await assert.rejects(hub.select('NOPE', '6M'), /nicht gefunden/);
  assert.equal(hub.entries.has('NOPE'), false);
});

test('Stream-Klines werden in den aktiven Chart übernommen', async (t) => {
  const { hub, events } = makeHub({ watchlist: ['BIN:BTCUSDT'] });
  t.after(() => hub.stop());
  await hub.select('BIN:BTCUSDT', '1D');
  const last = hub.active.candles.at(-1);
  hub.handleStreamMessage('binance', {
    type: 'kline',
    symbol: 'BTCUSDT',
    interval: '5m',
    candle: { ...last, c: 999, h: 999 },
  });
  hub.handleStreamMessage('binance', { type: 'kline', symbol: 'BTCUSDT', interval: '1h', candle: { ...last, c: 1 } });
  assert.equal(hub.active.candles.at(-1).c, 999, 'falsches Intervall wird ignoriert');
  await new Promise((r) => setTimeout(r, 450));
  assert.ok(events.some(([ch, p]) => ch === 'chart' && p.candles.at(-1).c === 999));
});

test('poll: Stream-Symbole nur per REST, wenn der Stream nicht live ist', async (t) => {
  const { hub, yahoo, binance } = makeHub({ watchlist: ['AAPL', 'BIN:BTCUSDT'] });
  t.after(() => hub.stop());
  for (const id of hub.trackedIds()) hub.ensureEntryById(id);
  hub.streamState.binance = 'live';
  await hub.poll();
  assert.deepEqual(yahoo.calls.quote, ['AAPL']);
  assert.deepEqual(binance.calls.quote, []);
  hub.streamState.binance = 'reconnecting';
  await hub.poll();
  assert.deepEqual(binance.calls.quote, ['BTCUSDT']);
});

test('Nachrichten werden zwischengespeichert; Einstellungen begrenzt', async (t) => {
  const { hub } = makeHub();
  t.after(() => hub.stop());
  let n = 0;
  hub.providers.yahoo.fetchNews = async () => {
    n++;
    return [];
  };
  await hub.getNews('AAPL');
  await hub.getNews('AAPL');
  assert.equal(n, 1);
  assert.deepEqual(await hub.getNews('DEMO:X'), []);
  assert.equal(hub.updateSettings({ pollSeconds: 1 }).pollSeconds, 5);
  assert.equal(hub.updateSettings({ pollSeconds: 9999 }).pollSeconds, 300);
  assert.equal(hub.updateSettings({ notifySignals: false, evil: 1 }).notifySignals, false);
  assert.equal(hub.store.get().settings.evil, undefined);
});

test('Store: atomar speichern, laden, beschädigte Datei sichern, Demo schreibt nie', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-'));
  const file = path.join(dir, 'state.json');
  const s = new Store(file);
  s.update((st) => st.watchlist.push('TEST'));
  s.flush();
  const s2 = new Store(file);
  assert.ok(s2.get().watchlist.includes('TEST'));
  fs.writeFileSync(file, '{kaputt');
  const s3 = new Store(file);
  assert.ok(s3.get().watchlist.includes('AAPL'), 'Fallback auf Standard');
  assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt-')));
  const before = fs.readFileSync(file, 'utf8');
  const d = new Store(file, { demo: true });
  assert.ok(d.get().watchlist.every((x) => x.startsWith('DEMO:')));
  d.update((st) => st.watchlist.push('DEMO:Z'));
  d.flush();
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  fs.rmSync(dir, { recursive: true, force: true });
});
