'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ind = require('../src/core/indicators');

const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('sma: Werte und Aufwärmphase', () => {
  assert.deepEqual(ind.sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(ind.sma([5], 1), [5]);
  assert.deepEqual(ind.sma([1, 2], 3), [null, null]);
  assert.throws(() => ind.sma([1], 0), RangeError);
});

test('ema: SMA-Seed und Rekursion', () => {
  const v = [1, 2, 3, 4, 5, 6];
  const e = ind.ema(v, 3);
  assert.deepEqual(e.slice(0, 2), [null, null]);
  assert.equal(e[2], 2);
  // k = 0.5
  assert.equal(e[3], 3);
  assert.equal(e[4], 4);
  assert.equal(e[5], 5);
  assert.deepEqual(ind.ema([1, 2], 3), [null, null]);
});

// Referenzdaten aus der StockCharts-RSI-Anleitung (Wilder, 14 Perioden). Die publizierten
// RSI-Werte wurden mit ungerundeten Kursen berechnet; mit diesen 2-stelligen Kursen weichen
// sie um < 0,1 ab. Die ersten beiden Werte prüfen wir zusätzlich exakt per Handrechnung.
const RSI_CLOSES = [
  44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03,
  46.41, 46.22, 45.64, 46.21,
];
const RSI_EXPECTED = [70.53, 66.32, 66.55, 69.41, 66.36, 57.97, 62.93];

test('rsi: entspricht Wilder-Referenzwerten', () => {
  const r = ind.rsi(RSI_CLOSES, 14);
  for (let i = 0; i < 14; i++) assert.equal(r[i], null);
  RSI_EXPECTED.forEach((exp, k) => {
    const got = r[14 + k];
    assert.ok(Math.abs(got - exp) < 0.1, `RSI[${14 + k}] = ${got}, erwartet ${exp}`);
  });
  // Handrechnung: Gewinne 3,34, Verluste 1,40 über 14 Änderungen
  const g = 3.34 / 14;
  const l = 1.4 / 14;
  assert.ok(close(r[14], 100 - 100 / (1 + g / l), 1e-9));
  // Nächste Änderung: −0,28 → Wilder-Glättung
  const g2 = (g * 13) / 14;
  const l2 = (l * 13 + 0.28) / 14;
  assert.ok(close(r[15], 100 - 100 / (1 + g2 / l2), 1e-9));
});

test('rsi: Grenzfälle', () => {
  const up = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(ind.rsi(up, 14)[19], 100);
  const flat = new Array(20).fill(10);
  assert.equal(ind.rsi(flat, 14)[19], 50);
  const down = Array.from({ length: 20 }, (_, i) => 100 - i);
  assert.equal(ind.rsi(down, 14)[19], 0);
});

test('macd: konsistent mit EMA-Differenz und Signal-EMA', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 5) * 5 + i * 0.1);
  const m = ind.macd(closes);
  const e12 = ind.ema(closes, 12);
  const e26 = ind.ema(closes, 26);
  for (let i = 0; i < 25; i++) assert.equal(m.macd[i], null);
  for (let i = 25; i < 80; i++) assert.ok(close(m.macd[i], e12[i] - e26[i]));
  // Signal: EMA9 der MACD-Linie, Seed = Mittel der ersten 9 MACD-Werte
  for (let i = 0; i < 33; i++) assert.equal(m.signal[i], null);
  const seed = m.macd.slice(25, 34).reduce((a, b) => a + b, 0) / 9;
  assert.ok(close(m.signal[33], seed));
  const k = 2 / 10;
  assert.ok(close(m.signal[34], m.macd[34] * k + seed * (1 - k)));
  for (let i = 33; i < 80; i++) assert.ok(close(m.histogram[i], m.macd[i] - m.signal[i]));
  assert.throws(() => ind.macd(closes, 26, 12), RangeError);
});

test('bollinger: Populations-Standardabweichung', () => {
  const v = [2, 4, 4, 4, 5, 5, 7, 9];
  const b = ind.bollinger(v, 8, 2);
  // Mittel 5, Std.-Abw. 2
  assert.equal(b.middle[7], 5);
  assert.equal(b.upper[7], 9);
  assert.equal(b.lower[7], 1);
  assert.equal(b.upper[6], null);
});

test('atr: True Range mit Gaps und Wilder-Glättung', () => {
  const highs = [10, 11, 12, 15];
  const lows = [9, 10, 11, 13];
  const closes = [9.5, 10.5, 11.5, 14];
  const a = ind.atr(highs, lows, closes, 2);
  // TR: [1, 1.5 (11-9.5), 1.5 (12-10.5), 3.5 (15-11.5)]
  assert.equal(a[0], null);
  assert.equal(a[1], null);
  assert.equal(a[2], (1.5 + 1.5) / 2);
  assert.equal(a[3], (1.5 * 1 + 3.5) / 2);
});

test('roc und Volatilität', () => {
  const r1 = ind.roc([100, 110, 121], 1);
  assert.equal(r1[0], null);
  assert.ok(close(r1[1], 10) && close(r1[2], 10, 1e-9));
  assert.deepEqual(ind.roc([0, 5], 1), [null, null]);
  const r = ind.roc([100, 110, 121], 2);
  assert.ok(close(r[2], 21));
  const flat = new Array(30).fill(50);
  assert.equal(ind.annualizedVolatility(flat, 252), 0);
  assert.equal(ind.annualizedVolatility([1], 252), null);
  // Abwechselnd ±1 % Log-Rendite → σ ≈ 0.01, annualisiert ≈ 15,9 %
  const alt = [100];
  for (let i = 1; i < 61; i++) alt.push(alt[i - 1] * Math.exp(i % 2 ? 0.01 : -0.01));
  const vol = ind.annualizedVolatility(alt, 252, 60);
  assert.ok(vol > 15.5 && vol < 16.5, `vol=${vol}`);
});
