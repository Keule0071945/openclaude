'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, classify, MIN_CANDLES } = require('../src/core/recommend');

const DAY = 86400000;

function series(fn, n, { volume = 1000 } = {}) {
  const out = [];
  let prev = fn(0);
  for (let i = 0; i < n; i++) {
    const c = fn(i);
    const o = prev;
    out.push({ t: i * DAY, o, h: Math.max(o, c) * 1.005, l: Math.min(o, c) * 0.995, c, v: typeof volume === 'function' ? volume(i) : volume });
    prev = c;
  }
  return out;
}

test('analyze: zu wenig Daten', () => {
  const r = analyze(series(() => 100, MIN_CANDLES - 1));
  assert.equal(r.ok, false);
  assert.equal(r.signal, 'N/A');
  assert.equal(analyze(null).ok, false);
});

test('analyze: stetiger Aufwärtstrend ist bullisch', () => {
  // leichtes Rauschen, damit RSI nicht 100 wird
  const r = analyze(series((i) => 100 * 1.004 ** i * (1 + 0.01 * Math.sin(i)), 260));
  assert.equal(r.ok, true);
  assert.ok(r.score > 15, `score=${r.score}`);
  assert.ok(['BUY', 'STRONG BUY'].includes(r.signal), r.signal);
  assert.equal(r.levels.bias, 'long');
  assert.ok(r.levels.stop < r.price && r.levels.target > r.price);
  assert.ok(r.indicators.sma200 !== null);
});

test('analyze: stetiger Abwärtstrend ist bärisch', () => {
  const r = analyze(series((i) => 300 * 0.996 ** i * (1 + 0.01 * Math.sin(i)), 260));
  assert.ok(r.score < -15, `score=${r.score}`);
  assert.ok(['SELL', 'STRONG SELL'].includes(r.signal), r.signal);
  assert.equal(r.levels.bias, 'short');
  assert.ok(r.levels.stop > r.price && r.levels.target < r.price);
});

test('analyze: Score-Bereich, Faktoren und Gewichtsnormierung ohne Volumen', () => {
  const r = analyze(series((i) => 50 + Math.sin(i / 7) * 3, 120, { volume: 0 }));
  assert.ok(r.score >= -100 && r.score <= 100);
  assert.ok(r.confidence >= 0 && r.confidence <= 100);
  assert.ok(!r.factors.some((f) => f.key === 'volume'), 'Volumenfaktor muss ohne Volumen entfallen');
  assert.ok(r.factors.some((f) => f.key === 'trend'));
  for (const f of r.factors) assert.ok(f.score >= -1 && f.score <= 1, `${f.key}=${f.score}`);
  // < 200 Kerzen: kein SMA200
  assert.equal(r.indicators.sma200, null);
});

test('analyze: fehlendes Volumen der letzten Kerze → Volumenfaktor entfällt', () => {
  const c = series((i) => 100 + Math.sin(i / 4) * 3, 120, { volume: 5000 });
  c[c.length - 1].v = 0;
  assert.ok(!analyze(c).factors.some((f) => f.key === 'volume'));
});

test('analyze: ohne 50 Kerzen entfällt der Trendfaktor', () => {
  const r = analyze(series((i) => 100 + i * 0.1 + Math.sin(i), 40));
  assert.equal(r.ok, true);
  assert.ok(!r.factors.some((f) => f.key === 'trend'));
});

test('analyze: Score ist der gewichtete Mittelwert der Faktoren', () => {
  const r = analyze(series((i) => 100 + Math.sin(i / 3) * 4 + i * 0.05, 220, { volume: (i) => 1000 + (i % 5) * 100 }));
  const wsum = r.factors.reduce((a, f) => a + f.weight, 0);
  const expected = Math.round((r.factors.reduce((a, f) => a + f.weight * f.score, 0) / wsum) * 100);
  assert.equal(r.score, expected);
});

test('classify: Schwellen ohne Vorsignal', () => {
  assert.equal(classify(100), 'STRONG BUY');
  assert.equal(classify(50), 'STRONG BUY');
  assert.equal(classify(49), 'BUY');
  assert.equal(classify(15), 'BUY');
  assert.equal(classify(14), 'HOLD');
  assert.equal(classify(-14), 'HOLD');
  assert.equal(classify(-15), 'SELL');
  assert.equal(classify(-49), 'SELL');
  assert.equal(classify(0), 'HOLD');
  assert.equal(classify(-50), 'STRONG SELL');
  assert.equal(classify(-100), 'STRONG SELL');
});

test('classify: Hysterese verhindert Flackern an Schwellen', () => {
  // HOLD → BUY erst ab 15 + 3
  assert.equal(classify(16, 'HOLD'), 'HOLD');
  assert.equal(classify(18, 'HOLD'), 'BUY');
  // BUY → HOLD erst unter 15 - 3
  assert.equal(classify(13, 'BUY'), 'BUY');
  assert.equal(classify(11, 'BUY'), 'HOLD');
  // Sprung über mehrere Stufen
  assert.equal(classify(60, 'HOLD'), 'STRONG BUY');
  assert.equal(classify(51, 'HOLD'), 'BUY'); // STRONG BUY braucht 53
  assert.equal(classify(-60, 'BUY'), 'STRONG SELL');
  assert.equal(classify(-48, 'STRONG SELL'), 'STRONG SELL'); // braucht ≥ -46 → noch nicht
  assert.equal(classify(-46, 'STRONG SELL'), 'SELL');
  // HOLD → SELL erst ab -18 (symmetrisch zu +18)
  assert.equal(classify(-17, 'HOLD'), 'HOLD');
  assert.equal(classify(-18, 'HOLD'), 'SELL');
  // Unbekanntes Vorsignal → ohne Hysterese
  assert.equal(classify(16, 'N/A'), 'BUY');
});
