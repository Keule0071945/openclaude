'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { signalSeries, backtest, maxDrawdown, positionFor } = require('../src/core/backtest');
const risk = require('../src/core/risk');
const paper = require('../src/core/paper');

const DAY = 86400000;
function series(fn, n) {
  const out = [];
  let prev = fn(0);
  for (let i = 0; i < n; i++) {
    const c = fn(i);
    out.push({ t: i * DAY, o: prev, h: Math.max(prev, c) * 1.004, l: Math.min(prev, c) * 0.996, c, v: 1000 + (i % 7) * 50 });
    prev = c;
  }
  return out;
}

const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('backtest: kein Blick in die Zukunft – spätere Kerzen ändern frühere Ergebnisse nicht', () => {
  const base = series((i) => 100 + Math.sin(i / 9) * 12 + i * 0.05, 260);
  const changed = base.map((c, i) => (i >= 200 ? { ...c, c: c.c * (1 + ((i * 37) % 11) / 50), h: c.h * 1.3, l: c.l * 0.7 } : c));
  const s1 = signalSeries(base);
  const s2 = signalSeries(changed);
  for (let i = 0; i < 200; i++) assert.deepEqual(s1[i], s2[i], `Signal an Tag ${i} darf nur von der Vergangenheit abhängen`);
  const b1 = backtest(base, s1, { leverage: 2 });
  const b2 = backtest(changed, s2, { leverage: 2 });
  // Kapitalkurve bis einschließlich Tag 200 identisch (Rendite 199→200 nutzt nur Signal von Tag 199)
  const upTo = (b) => b.curve.filter((p) => p.t <= 200 * DAY).map((p) => p.eq);
  assert.deepEqual(upTo(b1), upTo(b2));
});

test('backtest: Rechnung von Hand nachvollziehbar (Signalreihe vorgegeben)', () => {
  const c = [100, 110, 99, 99, 108.9].map((x, i) => ({ t: i * DAY, c: x }));
  const sig = ['BUY', 'BUY', 'HOLD', 'SELL', 'SELL'].map((s, i) => ({ t: i * DAY, signal: s, score: 0 }));
  // long-only, Hebel 2, ohne Gebühren: Tag0→1 +10 %×2 = +20 %, Tag1→2 −10 %×2 = −20 %, danach flach
  const r = backtest(c, sig, { leverage: 2 });
  assert.ok(close(r.strategy.total, 1.2 * 0.8 - 1));
  assert.ok(close(r.buyHold.total, 108.9 / 100 - 1));
  assert.equal(r.strategy.trades, 1);
  // long/short: ab Tag 3 short: Tag3→4 +10 % → short −10 %×2
  const ls = backtest(c, sig, { leverage: 2, mode: 'longshort' });
  assert.ok(close(ls.strategy.total, 1.2 * 0.8 * 0.8 - 1));
  // Gebühren: Einstieg (1×2×0,001) und Ausstieg (1×2×0,001) mindern das Ergebnis
  const fee = backtest(c, sig, { leverage: 2, feeRate: 0.001 });
  assert.ok(close(fee.strategy.total, 0.998 * 1.2 * 0.8 * 0.998 - 1));
});

test('backtest: Knock-out bei −100 % Tagesverlust, danach kein Handel mehr', () => {
  const c = [100, 100, 85, 120, 150].map((x, i) => ({ t: i * DAY, c: x }));
  const sig = c.map((x, i) => ({ t: x.t, signal: 'BUY', score: 50 }));
  const r = backtest(c, sig, { leverage: 10 }); // −15 % × 10 = −150 % → Totalverlust
  assert.equal(r.strategy.knockedOut, true);
  assert.equal(r.strategy.total, -1);
  assert.equal(r.curve.at(-1).eq, 0);
  assert.equal(r.strategy.maxDD, -1);
});

test('backtest: Aufwärtstrend long profitabel, Grenzfälle', () => {
  const up = series((i) => 100 * 1.003 ** i * (1 + 0.01 * Math.sin(i)), 300);
  const r = backtest(up, signalSeries(up), { leverage: 1 });
  assert.equal(r.ok, true);
  assert.ok(r.strategy.total > 0, `Strategie ${r.strategy.total}`);
  assert.ok(r.strategy.exposure > 0.3);
  assert.equal(backtest(up.slice(0, 50), signalSeries(up.slice(0, 50))).ok, false);
  assert.equal(maxDrawdown([1, 2, 1, 3]), -0.5);
  assert.equal(positionFor('STRONG SELL', 'long'), 0);
  assert.equal(positionFor('STRONG SELL', 'longshort'), -1);
});

test('risk: Positionsgröße, Liquidation, Stop vor Liquidation', () => {
  const p = risk.positionPlan({ equity: 10000, riskPct: 0.01, entry: 100, stop: 95, target: 110, leverage: 5 });
  assert.equal(p.ok, true);
  assert.equal(p.side, 1);
  assert.ok(close(p.qty, 20)); // 100 € Risiko / 5 € je Stück
  assert.ok(close(p.notional, 2000));
  assert.ok(close(p.margin, 400));
  assert.ok(close(p.liquidation, 100 * (1 - (0.2 - 0.005))));
  assert.equal(p.stopBeforeLiq, true);
  assert.ok(close(p.lossAtStop, 100));
  assert.ok(close(p.rr, 2));
  // Hebel 20: Liquidation bei ~95,5 → liegt VOR dem Stop 95 → gefährlich
  const d = risk.positionPlan({ equity: 10000, riskPct: 0.01, entry: 100, stop: 95, leverage: 20 });
  assert.equal(d.stopBeforeLiq, false);
  // Short
  const s = risk.positionPlan({ equity: 10000, riskPct: 0.02, entry: 50, stop: 55, leverage: 2 });
  assert.equal(s.side, -1);
  assert.ok(s.liquidation > 50);
  // Kapitalgrenze
  const c = risk.positionPlan({ equity: 1000, riskPct: 0.05, entry: 100, stop: 99.9, leverage: 1 });
  assert.equal(c.capped, true);
  assert.ok(close(c.margin, 1000));
  assert.equal(risk.positionPlan({ equity: 1, riskPct: 0.01, entry: 100, stop: 100, leverage: 1 }).ok, false);
  assert.equal(risk.maxSafeLeverage(100, 95), Math.floor(1 / (0.05 * 1.5 + 0.005)));
});

test('paper: eröffnen, bewerten, schließen, Gebühren, Zwangsliquidation, Währung', () => {
  let s = paper.create(10000);
  const fx = { USD: 1.25 };
  let r = paper.open(s, { id: 'AAPL', side: 1, qty: 10, price: 200, currency: 'USD', leverage: 2, time: 1 }, fx);
  assert.equal(r.error, undefined);
  s = r.state;
  // Nominal 2000 USD = 1600 €, Margin 800 €, Gebühr 1,60 €
  assert.ok(close(s.cash, 10000 - 800 - 1.6));
  let m = paper.mark(s, () => 220, fx, 2);
  assert.ok(close(m.unrealized, (20 * 10) / 1.25)); // +200 USD = +160 €
  assert.ok(close(m.equity, 10000 - 1.6 + 160));
  // Schließen bei 220: Gebühr auf 2200 USD = 1760 € → 1,76 €
  s = paper.closePosition(s, 'p1', 220, fx, 3).state;
  assert.equal(s.positions.length, 0);
  assert.ok(close(s.cash, 10000 - 1.6 + 160 - 1.76));
  // Short mit Hebel 10 wird liquidiert, Verlust auf die Margin begrenzt
  s = paper.open(s, { id: 'DAX', side: -1, qty: 1, price: 1000, currency: 'EUR', leverage: 10, time: 4 }, fx).state;
  const before = s.cash;
  m = paper.mark(s, () => 1200, fx, 5);
  assert.equal(m.liquidated.length, 1);
  assert.equal(m.state.positions.length, 0);
  // Liquidation beim Liquidationspreis 1.095 (nicht beim Kurs 1.200): Verlust 95 €,
  // die Erhaltungsmarge von 5 € bleibt übrig – mehr als die Margin geht nie verloren.
  assert.ok(close(m.state.positions.length === 0 ? m.state.cash : NaN, before + 5));
  assert.ok(close(m.state.history.at(-1).price, 1095));
  // Fehlerfälle
  assert.match(paper.open(paper.create(100), { id: 'X', side: 1, qty: 10, price: 100, leverage: 1 }, fx).error, /Nicht genug Kapital/);
  assert.match(paper.open(s, { id: 'X', side: 1, qty: 1, price: 1, currency: 'GBP', leverage: 1 }, fx).error, /Wechselkurs/);
});
