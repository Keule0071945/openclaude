'use strict';

/**
 * Anbieter für echte Marktdaten aus web/data/snapshot.json (von GitHub Actions
 * bei Yahoo Finance abgerufen). Liefert dieselbe Schnittstelle wie die anderen
 * Anbieter. Die Datei wird regelmäßig neu geladen, um Aktualisierungen zu erhalten.
 */

const { marketStateFrom } = require('../../src/main/providers/yahoo');

const DAY = 86400000;
const RELOAD_MS = 60000;
let url = 'data/snapshot.json';
let loader = (u) => fetch(u, { cache: 'no-store' }).then((r) => {
  if (!r.ok) throw new Error(`Marktdaten nicht ladbar (HTTP ${r.status})`);
  return r.json();
});
let data = null;
let loadedAt = 0;
let pending = null;

function configure(opts = {}) {
  if (opts.url) url = opts.url;
  if (opts.loader) loader = opts.loader;
  data = null;
  loadedAt = 0;
  pending = null;
}

function unpack(rows) {
  return (rows || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
}

async function load(force = false) {
  if (data && !force && Date.now() - loadedAt < RELOAD_MS) return data;
  if (!pending) {
    pending = loader(url)
      .then((json) => {
        if (!json || typeof json.symbols !== 'object') throw new Error('Marktdaten-Datei ungültig');
        data = json;
        loadedAt = Date.now();
        return data;
      })
      .catch((err) => {
        if (data) return data; // alte Daten weiter nutzen
        throw err;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

async function entry(symbol) {
  const d = await load();
  const e = d.symbols[symbol];
  if (!e) {
    const err = new Error(`${symbol} ist nicht im Marktdatensatz – verfügbare Werte siehe Watchlist/Hilfe`);
    err.code = 'NOT_FOUND';
    throw err;
  }
  return e;
}

async function fetchQuote(symbol) {
  const e = await entry(symbol);
  const state = e.tradingPeriod ? marketStateFrom({ currentTradingPeriod: e.tradingPeriod }) : e.quote.marketState;
  return { ...e.quote, marketState: state };
}

async function fetchDaily(symbol) {
  return unpack((await entry(symbol)).daily);
}

async function fetchCandles(symbol, timeframe) {
  const e = await entry(symbol);
  if (timeframe === '6M' || timeframe === '1Y') {
    const daily = unpack(e.daily);
    if (!daily.length) return daily;
    const end = daily[daily.length - 1].t;
    const span = timeframe === '6M' ? 183 * DAY : 365 * DAY;
    return daily.filter((c) => c.t > end - span);
  }
  if (!e.tf || !e.tf[timeframe]) throw new Error(`Zeitraum ${timeframe} für ${symbol} nicht im Datensatz`);
  return unpack(e.tf[timeframe]);
}

async function fetchNews(symbol) {
  const e = await entry(symbol);
  return (e.news || []).filter((n) => n && typeof n.link === 'string' && /^https?:\/\//.test(n.link));
}

async function fetchFundamentals(symbol) {
  const d = await load();
  const e = d.symbols[symbol];
  return (e && e.fund) || null;
}

/** Infos für die Oberfläche: Stand, Gruppen, verfügbare Symbole. */
async function info() {
  const d = await load();
  return {
    generatedAt: d.generatedAt,
    source: d.source,
    groups: (d.groups || []).map((g) => ({ name: g.name, symbols: g.symbols.filter((s) => d.symbols[s]) })),
    count: Object.keys(d.symbols).length,
  };
}

function has(symbol) {
  return Boolean(data && data.symbols[symbol]);
}

module.exports = {
  name: 'snapshot',
  periodsPerYear: 252,
  streaming: false,
  configure,
  load,
  info,
  has,
  fetchQuote,
  fetchDaily,
  fetchCandles,
  fetchNews,
  fetchFundamentals,
};
