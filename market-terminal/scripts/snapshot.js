'use strict';

/**
 * Holt einen Marktdaten-Schnappschuss von Yahoo Finance (echte Kurse) und
 * schreibt ihn nach web/data/snapshot.json. Läuft per GitHub Actions, weil
 * Browser (iPad) Yahoo nicht direkt abfragen dürfen (CORS).
 *
 *   node scripts/snapshot.js [ausgabe.json]
 */

const fs = require('fs');
const path = require('path');
const yahoo = require('../src/main/providers/yahoo');
const flows = require('./flows');

const GROUPS = [
  {
    name: 'Indizes',
    symbols: ['^GDAXI', '^MDAXI', '^TECDAX', '^STOXX50E', '^GSPC', '^DJI', '^IXIC', '^FTSE', '^N225', '^HSI', '^VIX'],
  },
  {
    name: 'DAX-Werte',
    symbols: [
      'SAP.DE', 'SIE.DE', 'ALV.DE', 'DTE.DE', 'AIR.DE', 'RHM.DE', 'MUV2.DE', 'MBG.DE', 'BMW.DE', 'VOW3.DE',
      'BAS.DE', 'BAYN.DE', 'DBK.DE', 'IFX.DE', 'ADS.DE', 'DHL.DE', 'EOAN.DE', 'CBK.DE',
    ],
  },
  {
    name: 'Rüstung & Staatsaufträge',
    symbols: ['LMT', 'RTX', 'NOC', 'GD', 'BA', 'HAG.DE', 'R3NK.DE'],
  },
  {
    name: 'US-Werte',
    symbols: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'BRK-B', 'JPM', 'V', 'NFLX', 'AMD', 'PLTR'],
  },
  { name: 'Devisen', symbols: ['EURUSD=X', 'EURGBP=X', 'EURCHF=X', 'EURJPY=X', 'USDJPY=X', 'GBPUSD=X'] },
  { name: 'Rohstoffe', symbols: ['GC=F', 'SI=F', 'CL=F', 'BZ=F', 'NG=F', 'HG=F'] },
  { name: 'Anleihen', symbols: ['^TNX', '^TYX', '^IRX'] },
  { name: 'Krypto', symbols: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD'] },
];

const INTRADAY = {
  '1D': ['5m', '1d'],
  '5D': ['15m', '5d'],
  '1M': ['60m', '1mo'],
  '5Y': ['1wk', '5y'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function round(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  const a = Math.abs(x);
  const d = a >= 1000 ? 2 : a >= 1 ? 4 : 6;
  return Number(x.toFixed(d));
}

/** Kompakt: [t, o, h, l, c, v] */
function pack(candles) {
  return candles.map((c) => [c.t, round(c.o), round(c.h), round(c.l), round(c.c), Math.round(c.v || 0)]);
}

async function withRetry(fn, label) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (err.code === 'NOT_FOUND') break;
      await sleep(err.status === 429 ? 5000 * (i + 1) : 1500);
    }
  }
  throw new Error(`${label}: ${last && last.message}`);
}

function isUsEquitySymbol(s) {
  return /^[A-Z]{1,5}(-[A-Z])?$/.test(s);
}

async function snapshotSymbol(symbol, session) {
  const day = await withRetry(() => yahoo.fetchChart(symbol, '5m', '1d'), `${symbol} 1D`);
  const quote = yahoo.quoteFrom(day.meta, day.candles);
  const daily = await withRetry(() => yahoo.fetchChart(symbol, '1d', '2y'), `${symbol} daily`);
  const tf = { '1D': pack(day.candles) };
  for (const [key, [interval, range]] of Object.entries(INTRADAY)) {
    if (key === '1D') continue;
    await sleep(150);
    try {
      const r = await withRetry(() => yahoo.fetchChart(symbol, interval, range), `${symbol} ${key}`);
      tf[key] = pack(r.candles);
    } catch (err) {
      console.warn(`  ${err.message}`);
    }
  }
  let fund = null;
  try {
    fund = await flows.collectFlows(symbol, {
      session,
      isUS: isUsEquitySymbol(symbol),
      instrumentType: day.meta.instrumentType,
    });
  } catch (err) {
    console.warn(`  ${symbol} Flüsse: ${err.message}`);
  }
  let news = [];
  try {
    news = (await yahoo.fetchNews(symbol)).slice(0, 12);
  } catch {
    /* Nachrichten optional */
  }
  return {
    quote: {
      ...quote,
      price: round(quote.price),
      prevClose: round(quote.prevClose),
      change: round(quote.change),
      changePct: quote.changePct === null ? null : Number(quote.changePct.toFixed(4)),
      high: round(quote.high),
      low: round(quote.low),
    },
    tradingPeriod: day.meta.currentTradingPeriod || null,
    daily: pack(daily.candles),
    tf,
    news,
    fund,
  };
}

async function main() {
  const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'web', 'data', 'snapshot.json'));
  const result = { generatedAt: Date.now(), source: 'Yahoo Finance', groups: GROUPS, symbols: {}, failed: {} };
  let session = null;
  for (let i = 0; i < 3 && !session; i++) {
    try {
      session = await flows.yahooSession();
    } catch (err) {
      console.warn(`Yahoo-Sitzung: ${err.message}`);
      await sleep(3000);
    }
  }
  for (const g of GROUPS) {
    for (const s of g.symbols) {
      try {
        result.symbols[s] = await snapshotSymbol(s, session);
        const { quote: q, fund } = result.symbols[s];
        const fl = fund
          ? `[${fund.sources.join(', ')}] analyst=${fund.analyst ? fund.analyst.mean : '-'} ins=${fund.insider ? `${fund.insider.buys}/${fund.insider.sells}` : '-'} gov=${fund.gov ? Math.round(fund.gov.total12m / 1e6) + 'M' : '-'} deals=${fund.deals ? fund.deals.length : '-'}`
          : '';
        console.log(`${s.padEnd(10)} ${String(q.price).padStart(12)} ${q.currency}  ${q.changePct}%  ${fl}`);
      } catch (err) {
        result.failed[s] = err.message;
        console.warn(`${s.padEnd(10)} FEHLER ${err.message}`);
      }
      await sleep(250);
    }
  }
  const ok = Object.keys(result.symbols).length;
  console.log(`\n${ok} Symbole ok, ${Object.keys(result.failed).length} fehlgeschlagen`);
  if (ok === 0) {
    console.error('Keine Daten erhalten – Datei wird nicht überschrieben.');
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result));
  console.log(`geschrieben: ${out} (${(fs.statSync(out).size / 1e6).toFixed(2)} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
