'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const live = require('../src/core/live');

const H = 3600000;

test('dayKey: Zeitzonen und ungültige Zone', () => {
  const t = Date.UTC(2025, 10, 27, 3, 0); // 27.11. 03:00 UTC = 26.11. 22:00 New York
  assert.equal(live.dayKey(t, 'UTC'), '2025-11-27');
  assert.equal(live.dayKey(t, 'America/New_York'), '2025-11-26');
  assert.equal(live.dayKey(t, 'Asia/Tokyo'), '2025-11-27');
  assert.equal(live.dayKey(t, 'Kein/Ort'), '2025-11-27');
  assert.equal(live.dayKey(t), '2025-11-27');
});

test('patchLastCandle: Tageskerze am selben Handelstag', () => {
  const t0 = Date.UTC(2025, 10, 26, 14, 30); // 09:30 New York
  const c = [{ t: t0, o: 100, h: 101, l: 99, c: 100.5, v: 1 }];
  assert.equal(live.patchLastCandle(c, 102, t0 + 3 * H, { daily: true, timezone: 'America/New_York' }), 'patched');
  assert.deepEqual(c[0], { t: t0, o: 100, h: 102, l: 99, c: 102, v: 1 });
  assert.equal(live.patchLastCandle(c, 98, t0 + 4 * H, { daily: true, timezone: 'America/New_York' }), 'patched');
  assert.equal(c[0].l, 98);
  assert.equal(c[0].h, 102);
  // nächster Handelstag → nicht raten, sondern 'stale'
  assert.equal(live.patchLastCandle(c, 103, t0 + 24 * H, { daily: true, timezone: 'America/New_York' }), 'stale');
  assert.equal(c[0].c, 98);
});

test('patchLastCandle: Intraday-Intervall und ungültige Eingaben', () => {
  const c = [{ t: 0, o: 1, h: 1, l: 1, c: 1, v: 0 }];
  const m = { intervalMs: 5 * 60000 };
  assert.equal(live.patchLastCandle(c, 2, 299999, m), 'patched');
  assert.equal(live.patchLastCandle(c, 2, 300000, m), 'stale');
  assert.equal(live.patchLastCandle(c, NaN, 1, m), 'ignored');
  assert.equal(live.patchLastCandle(c, -1, 1, m), 'ignored');
  assert.equal(live.patchLastCandle(c, 2, -5, m), 'ignored'); // älter als Kerze
  assert.equal(live.patchLastCandle([], 2, 1, m), 'stale');
});

test('mergeCandle: ersetzen, anhängen, verwerfen, Länge begrenzen', () => {
  const c = [
    { t: 1, o: 1, h: 1, l: 1, c: 1, v: 1 },
    { t: 2, o: 1, h: 1, l: 1, c: 1, v: 1 },
  ];
  assert.equal(live.mergeCandle(c, { t: 2, o: 1, h: 5, l: 1, c: 4, v: 3 }, 2), true);
  assert.equal(c[1].c, 4);
  assert.equal(live.mergeCandle(c, { t: 3, o: 4, h: 4, l: 4, c: 4, v: 0 }, 2), true);
  assert.deepEqual(
    c.map((x) => x.t),
    [2, 3],
  );
  assert.equal(live.mergeCandle(c, { t: 1, o: 0, h: 0, l: 0, c: 0, v: 0 }, 2), false);
});

test('chartOverlays: gleiche Länge wie Kerzen', () => {
  const candles = Array.from({ length: 60 }, (_, i) => ({ t: i, o: i, h: i + 1, l: i - 1, c: i + 0.5, v: 1 }));
  const o = live.chartOverlays(candles);
  for (const [k, arr] of Object.entries(o)) assert.equal(arr.length, 60, k);
  assert.equal(o.sma50[48], null);
  assert.ok(o.sma50[49] !== null);
});
