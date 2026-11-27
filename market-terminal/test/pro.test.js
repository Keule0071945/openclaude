'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../web/src/pro/core');

const IDS = ['^GDAXI', '^GSPC', 'SAP.DE', 'AAPL', 'DBK.DE', 'EURUSD=X', 'EURGBP=X', 'GC=F', 'BTC-USD', 'V', 'BA', 'BIN:BTCUSDT'];
const NAMES = { 'DBK.DE': 'Deutsche Bank Aktiengesellschaft', AAPL: 'Apple Inc.', 'SAP.DE': 'SAP SE', V: 'Visa Inc.' };

test('parseCommand: Wert, Funktion, beide Reihenfolgen, Zeitraum', () => {
  assert.deepEqual(core.parseCommand('sap fa', IDS, NAMES), { type: 'go', fn: 'FA', sec: 'SAP.DE', tf: null });
  assert.deepEqual(core.parseCommand('FA SAP.DE', IDS, NAMES), { type: 'go', fn: 'FA', sec: 'SAP.DE', tf: null });
  assert.deepEqual(core.parseCommand('AAPL', IDS, NAMES), { type: 'go', fn: null, sec: 'AAPL', tf: null });
  assert.deepEqual(core.parseCommand('WEI', IDS, NAMES), { type: 'go', fn: 'WEI', sec: null, tf: null });
  assert.deepEqual(core.parseCommand('DAX GP 1J', IDS, NAMES), { type: 'go', fn: 'GP', sec: '^GDAXI', tf: '1Y' });
  assert.deepEqual(core.parseCommand('5D', IDS, NAMES), { type: 'go', fn: 'GP', sec: null, tf: '5D' });
  assert.deepEqual(core.parseCommand('gold <GO>', IDS, NAMES), { type: 'go', fn: null, sec: 'GC=F', tf: null });
  assert.deepEqual(core.parseCommand('deutsche bank des', IDS, NAMES), { type: 'go', fn: 'DES', sec: 'DBK.DE', tf: null });
  assert.deepEqual(core.parseCommand('V DES', IDS, NAMES), { type: 'go', fn: 'DES', sec: 'V', tf: null }, 'Ein-Buchstaben-Ticker');
  assert.deepEqual(core.parseCommand('BTCUSDT', IDS, NAMES), { type: 'go', fn: null, sec: 'BIN:BTCUSDT', tf: null });
  assert.equal(core.parseCommand('XYZXYZ', IDS, NAMES).type, 'error');
  assert.equal(core.parseCommand('', IDS, NAMES).type, 'none');
});

test('parseCommand: Verwaltungsbefehle', () => {
  assert.deepEqual(core.parseCommand('3', IDS), { type: 'focus', panel: 2 });
  assert.deepEqual(core.parseCommand('layout 2', IDS), { type: 'layout', n: 2 });
  assert.deepEqual(core.parseCommand('ADD MSFT', IDS), { type: 'add', target: 'MSFT' });
  assert.deepEqual(core.parseCommand('DEL', IDS), { type: 'del', target: null });
  assert.deepEqual(core.parseCommand('ALERT DAX > 26.000', IDS), { type: 'alert', target: '^GDAXI', op: '>=', price: 26 });
  assert.deepEqual(core.parseCommand('ALERT DAX > 26.000,5', IDS), { type: 'alert', target: '^GDAXI', op: '>=', price: 26000.5 });
  assert.deepEqual(core.parseCommand('ALERT < 180', IDS), { type: 'alert', target: null, op: '<=', price: 180 });
  assert.equal(core.parseCommand('ALERT foo', IDS).type, 'error');
  assert.deepEqual(core.parseCommand('POLL 30', IDS), { type: 'poll', seconds: 30 });
});

test('suggest: Funktionen und Werte, Aliasse', () => {
  const items = IDS.map((id) => ({ id, name: NAMES[id] || '', cls: core.assetClass(id) }));
  const s = core.suggest('GO', items);
  assert.ok(s.some((x) => x.kind === 'sec' && x.value === 'GC=F'), 'Alias GOLD → GC=F');
  assert.ok(core.suggest('F', items).some((x) => x.value === 'FA'));
  assert.equal(core.suggest('SAP', items)[0].value, 'SAP.DE');
  assert.ok(core.suggest('deut', items).some((x) => x.value === 'DBK.DE'));
  assert.deepEqual(core.suggest('', items), []);
});

test('assetClass und perfStats', () => {
  assert.equal(core.assetClass('SAP.DE', 'DAX-Werte'), 'AKTIE');
  assert.equal(core.assetClass('^GDAXI'), 'INDEX');
  assert.equal(core.assetClass('EURUSD=X'), 'DEVISE');
  assert.equal(core.assetClass('GC=F'), 'ROHSTOFF');
  assert.equal(core.assetClass('BIN:ETHUSDT'), 'KRYPTO');
  assert.equal(core.assetClass('^TNX', 'Anleihen'), 'ZINS');
  const DAY = 86400000;
  const start = Date.UTC(2025, 10, 1);
  const daily = Array.from({ length: 300 }, (_, i) => ({ t: start + i * DAY, c: 100 + i, h: 101 + i, l: 99 + i }));
  const now = daily[299].t;
  const p = core.perfStats(daily, 399, now);
  assert.ok(Math.abs(p.w1 - (399 / 394 - 1)) < 1e-12);
  assert.ok(Math.abs(p.m1 - (399 / 378 - 1)) < 1e-12);
  assert.equal(p.hi52, 400);
  assert.equal(p.lo52, 99 + 48);
  // YTD-Basis: letzter Schlusskurs vor dem 1.1. des aktuellen Jahres
  const firstThisYear = daily.findIndex((c) => c.t >= Date.UTC(2026, 0, 1));
  assert.ok(Math.abs(p.ytd - (399 / daily[firstThisYear - 1].c - 1)) < 1e-12);
  assert.deepEqual(core.perfStats([], 1), {});
});

test('squarify: Flächen proportional, lückenlos, innerhalb des Rechtecks', () => {
  const items = [6, 6, 4, 3, 2, 2, 1].map((v, i) => ({ id: `s${i}`, value: v }));
  const W = 600;
  const H = 400;
  const r = core.squarify(items, W, H);
  assert.equal(r.length, 7);
  const total = 24;
  let area = 0;
  for (const x of r) {
    const v = items.find((i) => i.id === x.id).value;
    assert.ok(Math.abs(x.w * x.h - (v / total) * W * H) < 1e-6, `${x.id} Fläche`);
    assert.ok(x.x >= -1e-9 && x.y >= -1e-9 && x.x + x.w <= W + 1e-6 && x.y + x.h <= H + 1e-6, `${x.id} im Rechteck`);
    area += x.w * x.h;
  }
  assert.ok(Math.abs(area - W * H) < 1e-6);
  // Seitenverhältnisse vernünftig (squarified)
  for (const x of r) assert.ok(Math.max(x.w / x.h, x.h / x.w) < 4, `${x.id} nicht zu schmal`);
  assert.deepEqual(core.squarify([], 10, 10), []);
  assert.deepEqual(core.squarify([{ id: 'a', value: 0 }], 10, 10), []);
});

test('fxMatrix und eurRates', () => {
  const rates = core.eurRates({
    'EURUSD=X': { price: 1.1 },
    'GBPUSD=X': { price: 1.25 },
    'EURCHF=X': { price: 0.95 },
    'USDJPY=X': { price: 150 },
  });
  assert.equal(rates.USD, 1.1);
  assert.ok(Math.abs(rates.GBP - 0.88) < 1e-12, 'GBP über USD abgeleitet');
  assert.ok(Math.abs(rates.JPY - 165) < 1e-9, 'JPY über USD abgeleitet');
  const { currencies, matrix } = core.fxMatrix(rates);
  assert.deepEqual(currencies, ['EUR', 'USD', 'GBP', 'CHF', 'JPY']);
  assert.equal(matrix.EUR.USD, 1.1);
  assert.ok(Math.abs(matrix.USD.EUR - 1 / 1.1) < 1e-12);
  assert.ok(Math.abs(matrix.GBP.USD - 1.25) < 1e-12);
  assert.ok(Math.abs(matrix.USD.JPY - 150) < 1e-9);
  for (const a of currencies) for (const b of currencies) assert.ok(Math.abs(matrix[a][b] * matrix[b][a] - 1) < 1e-12);
});

test('consensusLabel und daysUntil', () => {
  assert.equal(core.consensusLabel(1.2), 'Stark kaufen');
  assert.equal(core.consensusLabel(2.1), 'Kaufen');
  assert.equal(core.consensusLabel(3), 'Halten');
  assert.equal(core.consensusLabel(4), 'Verkaufen');
  assert.equal(core.consensusLabel(4.8), 'Stark verkaufen');
  assert.equal(core.consensusLabel(null), '–');
  assert.equal(core.daysUntil(Date.UTC(2026, 0, 3), Date.UTC(2026, 0, 1)), 2);
});

test('Funktionsverzeichnis: eindeutige Codes, jede mit Beschreibung', () => {
  const codes = core.FUNCTIONS.map((f) => f.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const f of core.FUNCTIONS) assert.ok(f.name && f.desc && (f.scope === 'sec' || f.scope === 'mkt'));
});

test('parseCommand: Handelsbefehle fürs Übungsdepot', () => {
  assert.deepEqual(core.parseCommand('BUY SAP 10 X3', IDS, NAMES), { type: 'trade', side: 1, sec: 'SAP.DE', qty: 10, amount: null, lev: 3 });
  assert.deepEqual(core.parseCommand('short dax 1 5x', IDS, NAMES), { type: 'trade', side: -1, sec: '^GDAXI', qty: 1, amount: null, lev: 5 });
  assert.deepEqual(core.parseCommand('BUY AAPL 2000€ HEBEL 2', IDS, NAMES), { type: 'trade', side: 1, sec: 'AAPL', qty: null, amount: 2000, lev: 2 });
  assert.deepEqual(core.parseCommand('BUY 2,5', IDS, NAMES), { type: 'trade', side: 1, sec: null, qty: 2.5, amount: null, lev: 1 });
  assert.equal(core.parseCommand('BUY SAP', IDS, NAMES).type, 'error');
  assert.equal(core.parseCommand('BUY SAP 1 X500', IDS, NAMES).type, 'error');
  assert.deepEqual(core.parseCommand('CLOSE SAP', IDS, NAMES), { type: 'close', sec: 'SAP.DE' });
  assert.deepEqual(core.parseCommand('CLOSE ALL', IDS, NAMES), { type: 'close', all: true });
  assert.deepEqual(core.parseCommand('CLOSE', IDS, NAMES), { type: 'close', sec: null });
  assert.deepEqual(core.parseCommand('DEPOTRESET', IDS, NAMES), { type: 'resetPaper' });
});
