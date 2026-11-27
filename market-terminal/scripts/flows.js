'use strict';

/**
 * Fundamental- und Flussdaten für den Snapshot (läuft in GitHub Actions):
 *  - Yahoo Finance quoteSummary: Finanzkennzahlen, Analysten, Leerverkäufe, Insider, Profil
 *  - SEC EDGAR: Form 4 (Insider-Geschäfte), 8-K (wesentliche Verträge, Übernahmen)
 *  - USAspending.gov: Zahlungen/Aufträge der US-Regierung an Unternehmen
 *
 * Alle Parser sind reine Funktionen und werden in test/flows.test.js geprüft.
 */

const DAY = 86400000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
// Die SEC verlangt eine Absenderkennung; per Repo-Variable SEC_USER_AGENT überschreibbar.
const SEC_UA = process.env.SEC_USER_AGENT || 'MeridianTerminal/1.0 research@example.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (x) => (x && typeof x === 'object' && 'raw' in x ? x.raw : x);
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const val = (x) => (isNum(num(x)) ? num(x) : null);

async function getJson(url, headers = {}, init = {}) {
  const res = await fetch(url, { ...init, headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json', ...headers } });
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status} ${new URL(url).host}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

// ------------------------------------------------------------------ Yahoo quoteSummary

const MODULES = [
  'financialData',
  'defaultKeyStatistics',
  'summaryDetail',
  'recommendationTrend',
  'insiderTransactions',
  'majorHoldersBreakdown',
  'calendarEvents',
  'summaryProfile',
];

/** Yahoo verlangt seit 2023 Cookie + Crumb für quoteSummary. */
async function yahooSession() {
  const res = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': BROWSER_UA }, redirect: 'manual' });
  const cookies = (typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')])
    .filter(Boolean)
    .map((c) => c.split(';')[0])
    .join('; ');
  if (!cookies) throw new Error('Yahoo: kein Cookie erhalten');
  const cr = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': BROWSER_UA, Cookie: cookies },
  });
  const crumb = (await cr.text()).trim();
  if (!cr.ok || !crumb || crumb.length > 40 || /[<{ ]/.test(crumb)) throw new Error(`Yahoo: kein Crumb (HTTP ${cr.status})`);
  return { cookies, crumb };
}

async function fetchSummary(session, symbol) {
  const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${MODULES.join(',')}&crumb=${encodeURIComponent(session.crumb)}`;
  const json = await getJson(url, { Cookie: session.cookies });
  const r = json && json.quoteSummary;
  if (!r || r.error || !r.result || !r.result[0]) throw new Error((r && r.error && r.error.description) || 'quoteSummary leer');
  return r.result[0];
}

/** quoteSummary → kompaktes Fundamental-Objekt. Exportiert für Tests. */
function parseSummary(s, nowMs = Date.now()) {
  const fd = s.financialData || {};
  const ks = s.defaultKeyStatistics || {};
  const sd = s.summaryDetail || {};
  const prof = s.summaryProfile || {};
  const out = {};

  const count = val(fd.numberOfAnalystOpinions);
  if (val(fd.recommendationMean) !== null) {
    out.analyst = {
      mean: val(fd.recommendationMean),
      key: fd.recommendationKey || null,
      count: count || 0,
      target: val(fd.targetMeanPrice),
      targetHigh: val(fd.targetHighPrice),
      targetLow: val(fd.targetLowPrice),
    };
    const trend = s.recommendationTrend && s.recommendationTrend.trend && s.recommendationTrend.trend.find((t) => t.period === '0m');
    if (trend) {
      out.analyst.votes = {
        strongBuy: trend.strongBuy || 0,
        buy: trend.buy || 0,
        hold: trend.hold || 0,
        sell: trend.sell || 0,
        strongSell: trend.strongSell || 0,
      };
    }
  }

  out.fin = {
    currency: fd.financialCurrency || null,
    revenue: val(fd.totalRevenue),
    revenueGrowth: val(fd.revenueGrowth),
    earningsGrowth: val(fd.earningsGrowth),
    grossMargin: val(fd.grossMargins),
    opMargin: val(fd.operatingMargins),
    profitMargin: val(fd.profitMargins),
    ocf: val(fd.operatingCashflow),
    fcf: val(fd.freeCashflow),
    cash: val(fd.totalCash),
    debt: val(fd.totalDebt),
    dte: val(fd.debtToEquity),
    roe: val(fd.returnOnEquity),
  };
  if (Object.entries(out.fin).every(([k, v]) => k === 'currency' || v === null)) delete out.fin;

  out.val = {
    marketCap: val(sd.marketCap),
    trailingPE: val(sd.trailingPE),
    forwardPE: val(ks.forwardPE) !== null ? val(ks.forwardPE) : val(sd.forwardPE),
    peg: val(ks.pegRatio),
    priceToBook: val(ks.priceToBook),
    dividendYield: val(sd.dividendYield),
    beta: val(sd.beta),
  };

  if (val(ks.shortPercentOfFloat) !== null) {
    out.short = {
      pctFloat: val(ks.shortPercentOfFloat),
      shares: val(ks.sharesShort),
      ratio: val(ks.shortRatio),
      date: isNum(val(ks.dateShortInterest)) ? val(ks.dateShortInterest) * 1000 : null,
    };
  }

  const mh = s.majorHoldersBreakdown || {};
  if (val(mh.institutionsPercentHeld) !== null || val(mh.insidersPercentHeld) !== null) {
    out.holders = { institutions: val(mh.institutionsPercentHeld), insiders: val(mh.insidersPercentHeld) };
  }

  const ed = s.calendarEvents && s.calendarEvents.earnings && s.calendarEvents.earnings.earningsDate;
  if (Array.isArray(ed) && ed.length && isNum(val(ed[0]))) out.earningsDate = val(ed[0]) * 1000;

  if (prof.sector || prof.industry) {
    out.profile = {
      sector: prof.sector || null,
      industry: prof.industry || null,
      country: prof.country || null,
      employees: isNum(prof.fullTimeEmployees) ? prof.fullTimeEmployees : null,
      website: typeof prof.website === 'string' && /^https?:\/\//.test(prof.website) ? prof.website : null,
      summary: typeof prof.longBusinessSummary === 'string' ? prof.longBusinessSummary.slice(0, 700) : null,
    };
  }

  // Yahoo-Insiderdaten (auch für Nicht-US-Werte, oft lückenhaft)
  const tx = (s.insiderTransactions && s.insiderTransactions.transactions) || [];
  const since = nowMs - 183 * DAY;
  const list = tx
    .map((t) => {
      const text = String(t.transactionText || '');
      const code = /^(Purchase|Buy)/i.test(text) ? 'P' : /^Sale/i.test(text) ? 'S' : null;
      return {
        date: isNum(val(t.startDate)) ? val(t.startDate) * 1000 : null,
        name: t.filerName || '',
        role: t.filerRelation || '',
        code,
        text: text.slice(0, 120),
        shares: val(t.shares),
        value: val(t.value),
      };
    })
    .filter((t) => t.date && t.date >= since);
  if (list.length) out.yahooInsider = list.slice(0, 25);

  return out;
}

// ------------------------------------------------------------------ SEC EDGAR

let tickerMap = null;
async function secTickerMap() {
  if (tickerMap) return tickerMap;
  const json = await getJson('https://www.sec.gov/files/company_tickers.json', { 'User-Agent': SEC_UA });
  tickerMap = new Map();
  for (const v of Object.values(json)) tickerMap.set(String(v.ticker).toUpperCase(), { cik: v.cik_str, title: v.title });
  return tickerMap;
}

async function secGet(url, type = 'json') {
  await sleep(130); // < 10 Abrufe/Sekunde (SEC-Vorgabe)
  const res = await fetch(url, { headers: { 'User-Agent': SEC_UA, Accept: type === 'json' ? 'application/json' : 'application/xml,text/xml,*/*' } });
  if (!res.ok) {
    const e = new Error(`SEC HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return type === 'json' ? res.json() : res.text();
}

const ITEM_LABELS = {
  '1.01': 'Wesentlicher Vertrag abgeschlossen',
  '1.02': 'Wesentlicher Vertrag beendet',
  '2.01': 'Übernahme/Verkauf abgeschlossen',
  '2.03': 'Neue Finanzierungsverpflichtung',
  '5.02': 'Vorstand/Aufsichtsrat-Wechsel',
  '8.01': 'Sonstige wichtige Ereignisse',
};

/** submissions.json → Form-4-Liste und Vertrags-/Deal-Meldungen. Exportiert für Tests. */
function parseSubmissions(sub, cik, nowMs = Date.now()) {
  const r = (sub && sub.filings && sub.filings.recent) || {};
  const n = (r.form || []).length;
  const since4 = nowMs - 183 * DAY;
  const since8 = nowMs - 365 * DAY;
  const form4 = [];
  const deals = [];
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}`;
  for (let i = 0; i < n; i++) {
    const date = Date.parse(`${r.filingDate[i]}T00:00:00Z`);
    const acc = String(r.accessionNumber[i] || '').replace(/-/g, '');
    const doc = String(r.primaryDocument[i] || '');
    if (r.form[i] === '4' && date >= since4) {
      form4.push({ date, url: `${base}/${acc}/${doc.replace(/^xsl[^/]+\//, '')}` });
    } else if (r.form[i] === '8-K' && date >= since8) {
      const items = String((r.items && r.items[i]) || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => ITEM_LABELS[s] && s !== '8.01');
      if (items.some((s) => ['1.01', '1.02', '2.01', '2.03'].includes(s))) {
        deals.push({ date, items, label: items.map((s) => ITEM_LABELS[s]).join(' · '), url: `${base}/${acc}/${doc}` });
      }
    }
  }
  return { form4, deals: deals.slice(0, 15) };
}

function tagVal(block, tag) {
  const m = new RegExp(`<${tag}>\\s*(?:<value>)?\\s*([^<]*?)\\s*(?:</value>)?\\s*(?:<footnoteId[^>]*/>\\s*)*</${tag}>`, 'i').exec(block);
  return m ? m[1].trim() : '';
}

/** Form-4-XML → Transaktionen (nur Aktien, nicht Derivate). Exportiert für Tests. */
function parseForm4(xml) {
  const name = tagVal(xml, 'rptOwnerName');
  // Emittent der Aktie: Eine CIK kann auch als *Käufer* fremder Aktien melden (z. B. Berkshire
  // als Großaktionär anderer Firmen). Der Aufrufer filtert daher auf die eigene Emittenten-CIK.
  const issuerCik = Number(tagVal(xml, 'issuerCik')) || null;
  const title = tagVal(xml, 'officerTitle');
  const isDir = tagVal(xml, 'isDirector') === '1' || tagVal(xml, 'isDirector').toLowerCase() === 'true';
  const role = title || (isDir ? 'Director' : tagVal(xml, 'isTenPercentOwner') === '1' ? '10%-Aktionär' : 'Insider');
  const out = [];
  const re = /<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const code = tagVal(b, 'transactionCode');
    const shares = Number(tagVal(b, 'transactionShares'));
    const priceRaw = tagVal(b, 'transactionPricePerShare');
    const price = priceRaw === '' ? null : Number(priceRaw);
    const date = Date.parse(`${tagVal(b, 'transactionDate')}T00:00:00Z`);
    if (!code || !Number.isFinite(shares) || !Number.isFinite(date)) continue;
    out.push({
      date,
      issuerCik,
      name,
      role,
      code,
      shares,
      price: Number.isFinite(price) ? price : null,
      value: Number.isFinite(price) ? Math.round(price * shares) : null,
    });
  }
  return out;
}

/** Fasst Transaktionen zusammen; nur P (Kauf am Markt) und S (Verkauf am Markt) zählen. */
function summarizeInsider(tx, source) {
  const buys = tx.filter((t) => t.code === 'P');
  const sells = tx.filter((t) => t.code === 'S');
  const sum = (a) => a.reduce((s, t) => s + (t.value || 0), 0);
  return {
    source,
    buys: buys.length,
    sells: sells.length,
    buyValue: sum(buys),
    sellValue: sum(sells),
    tx: tx
      .filter((t) => t.code === 'P' || t.code === 'S')
      .sort((a, b) => b.date - a.date)
      .slice(0, 25),
  };
}

async function fetchSec(ticker, nowMs = Date.now()) {
  const map = await secTickerMap();
  const hit = map.get(ticker.toUpperCase());
  if (!hit) return null;
  const cik = String(hit.cik).padStart(10, '0');
  const sub = await secGet(`https://data.sec.gov/submissions/CIK${cik}.json`);
  const { form4, deals } = parseSubmissions(sub, hit.cik, nowMs);
  const tx = [];
  for (const f of form4.slice(0, 40)) {
    try {
      const own = parseForm4(await secGet(f.url, 'xml')).filter((t) => t.issuerCik === Number(hit.cik));
      tx.push(...own);
    } catch {
      /* einzelne Meldung überspringen */
    }
  }
  return { cik: hit.cik, insider: summarizeInsider(tx, 'SEC Form 4'), deals };
}

// ------------------------------------------------------------------ USAspending

/** Empfänger-Suchbegriffe je Symbol (inkl. US-Töchter deutscher Konzerne). */
const GOV_RECIPIENTS = {
  MSFT: ['MICROSOFT CORPORATION'],
  AMZN: ['AMAZON WEB SERVICES'],
  GOOGL: ['GOOGLE PUBLIC SECTOR', 'GOOGLE LLC'],
  PLTR: ['PALANTIR'],
  NVDA: ['NVIDIA'],
  AAPL: ['APPLE INC'],
  META: ['META PLATFORMS'],
  TSLA: ['TESLA'],
  LMT: ['LOCKHEED MARTIN'],
  RTX: ['RAYTHEON', 'RTX CORPORATION', 'PRATT & WHITNEY'],
  NOC: ['NORTHROP GRUMMAN'],
  GD: ['GENERAL DYNAMICS', 'ELECTRIC BOAT'],
  BA: ['BOEING'],
  'RHM.DE': ['AMERICAN RHEINMETALL', 'RHEINMETALL'],
  'SAP.DE': ['SAP NATIONAL SECURITY', 'SAP PUBLIC SERVICES'],
  'SIE.DE': ['SIEMENS GOVERNMENT TECHNOLOGIES', 'SIEMENS INDUSTRY'],
  'AIR.DE': ['AIRBUS'],
  'DHL.DE': ['DHL'],
  'BAYN.DE': ['BAYER'],
  'HAG.DE': ['HENSOLDT'],
  'R3NK.DE': ['RENK AMERICA'],
};

const CONTRACT_TYPES = ['A', 'B', 'C', 'D'];

function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

async function usaPost(path, body) {
  await sleep(200);
  return getJson(`https://api.usaspending.gov${path}`, { 'Content-Type': 'application/json' }, { method: 'POST', body: JSON.stringify(body) });
}

/** Summe der Verpflichtungen je Empfänger (spending_by_category/recipient). Exportiert für Tests. */
function sumRecipients(json, terms) {
  const rows = (json && json.results) || [];
  return rows
    .filter((r) => terms.some((t) => String(r.name || '').toUpperCase().includes(t)))
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
}

/** spending_by_award → Auftragsliste. Exportiert für Tests. */
function parseAwards(json) {
  return ((json && json.results) || [])
    .map((r) => ({
      id: r['Award ID'] || '',
      recipient: r['Recipient Name'] || '',
      amount: Number(r['Award Amount']) || 0,
      agency: r['Awarding Agency'] || '',
      date: r['Start Date'] ? Date.parse(`${r['Start Date']}T00:00:00Z`) : null,
      desc: String(r.Description || '').slice(0, 160),
      url: r.generated_internal_id ? `https://www.usaspending.gov/award/${encodeURIComponent(r.generated_internal_id)}` : null,
    }))
    .filter((a) => a.amount > 0);
}

async function fetchGov(symbol, nowMs = Date.now()) {
  const terms = GOV_RECIPIENTS[symbol];
  if (!terms) return null;
  const end = nowMs;
  const mid = nowMs - 365 * DAY;
  const start = nowMs - 730 * DAY;
  const filters = (a, b) => ({
    recipient_search_text: terms,
    award_type_codes: CONTRACT_TYPES,
    time_period: [{ start_date: isoDate(a), end_date: isoDate(b) }],
  });
  const cur = await usaPost('/api/v2/search/spending_by_category/recipient/', { filters: filters(mid, end), limit: 50, page: 1 });
  const prev = await usaPost('/api/v2/search/spending_by_category/recipient/', { filters: filters(start, mid), limit: 50, page: 1 });
  const awards = await usaPost('/api/v2/search/spending_by_award/', {
    filters: filters(mid, end),
    fields: ['Award ID', 'Recipient Name', 'Award Amount', 'Awarding Agency', 'Start Date', 'Description', 'generated_internal_id'],
    sort: 'Award Amount',
    order: 'desc',
    limit: 10,
    page: 1,
  });
  return {
    terms,
    total12m: sumRecipients(cur, terms),
    prior12m: sumRecipients(prev, terms),
    top: parseAwards(awards),
  };
}

// ------------------------------------------------------------------ Zusammenführen

async function collectFlows(symbol, { session, isUS, instrumentType }, log = console) {
  if (instrumentType && instrumentType !== 'EQUITY') return null;
  const fund = { asOf: Date.now(), sources: [] };
  if (session) {
    try {
      Object.assign(fund, parseSummary(await fetchSummary(session, symbol)));
      fund.sources.push('Yahoo Finance');
    } catch (err) {
      log.warn(`  ${symbol} Fundamentaldaten: ${err.message}`);
    }
  }
  if (isUS) {
    try {
      const sec = await fetchSec(symbol);
      if (sec) {
        fund.insider = sec.insider;
        fund.deals = sec.deals;
        fund.sources.push('SEC EDGAR');
      }
    } catch (err) {
      log.warn(`  ${symbol} SEC: ${err.message}`);
    }
  }
  if (!fund.insider && fund.yahooInsider) fund.insider = summarizeInsider(fund.yahooInsider, 'Yahoo Finance');
  delete fund.yahooInsider;
  if (GOV_RECIPIENTS[symbol]) {
    try {
      fund.gov = await fetchGov(symbol);
      fund.sources.push('USAspending.gov');
    } catch (err) {
      log.warn(`  ${symbol} USAspending: ${err.message}`);
    }
  }
  return fund.sources.length ? fund : null;
}

module.exports = {
  yahooSession,
  collectFlows,
  parseSummary,
  parseSubmissions,
  parseForm4,
  summarizeInsider,
  parseAwards,
  sumRecipients,
  GOV_RECIPIENTS,
};
