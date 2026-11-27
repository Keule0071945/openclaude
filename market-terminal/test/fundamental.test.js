'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreFundamentals, combine } = require('../src/core/fundamental');
const flows = require('../scripts/flows');

const DAY = 86400000;
const NOW = Date.UTC(2026, 10, 27);

const STRONG = {
  analyst: { mean: 1.6, count: 40, target: 130 },
  fin: { revenue: 100e9, revenueGrowth: 0.25, earningsGrowth: 0.4, fcf: 25e9, dte: 20 },
  insider: { buys: 3, sells: 0, buyValue: 4e6, sellValue: 0 },
  gov: { total12m: 3e9, prior12m: 1.5e9 }, // 3 % des Umsatzes → wesentlich
  short: { pctFloat: 0.01 },
};
const WEAK = {
  analyst: { mean: 4.2, count: 12, target: 70 },
  fin: { revenue: 10e9, revenueGrowth: -0.15, earningsGrowth: -0.5, fcf: -2e9, dte: 400 },
  insider: { buys: 0, sells: 25, buyValue: 0, sellValue: 3e8 },
  short: { pctFloat: 0.22 },
};

test('scoreFundamentals: starke Firma positiv, schwache negativ, alle Faktoren in [-1, 1]', () => {
  const s = scoreFundamentals(STRONG, 100);
  const w = scoreFundamentals(WEAK, 100);
  assert.ok(s.score > 50, `stark=${s.score}`);
  assert.ok(w.score < -50, `schwach=${w.score}`);
  for (const f of [...s.factors, ...w.factors]) assert.ok(f.score >= -1 && f.score <= 1, `${f.key}=${f.score}`);
  assert.equal(s.factors.length, 6);
  assert.ok(!w.factors.some((f) => f.key === 'gov'), 'ohne Staatsdaten entfällt der Faktor');
});

test('scoreFundamentals: dünne Daten → null; kleine Staatsaufträge zählen nicht', () => {
  assert.equal(scoreFundamentals(null, 1), null);
  assert.equal(scoreFundamentals({ short: { pctFloat: 0.05 } }, 1), null);
  assert.equal(scoreFundamentals({ analyst: { mean: 2, count: 2 }, short: { pctFloat: 0.05 } }, 1), null, '<3 Analysten zählen nicht');
  const r = scoreFundamentals({ gov: { total12m: 5e6, prior12m: 1e6 }, short: { pctFloat: 0.02 }, fin: { revenueGrowth: 0.1 } }, 1);
  assert.ok(!r.factors.some((f) => f.key === 'gov'));
  // unwesentlich im Verhältnis zum Umsatz (< 1 %) → entfällt
  const big = scoreFundamentals({ gov: { total12m: 500e6, prior12m: 100e6 }, fin: { revenue: 100e9, revenueGrowth: 0.1 }, short: { pctFloat: 0.01 } }, 1);
  assert.ok(!big.factors.some((f) => f.key === 'gov'));
});

test('scoreFundamentals: Finanzwerte ohne Cashflow-/Verschuldungsfaktor', () => {
  const r = scoreFundamentals(
    { profile: { sector: 'Financial Services' }, fin: { revenue: 1e9, revenueGrowth: 0.1, fcf: -5e9, dte: 900 }, analyst: { mean: 2, count: 10, target: 1 } },
    1,
  );
  assert.ok(!r.factors.some((f) => f.key === 'cash'));
});

test('scoreFundamentals: Insider-Käufe wiegen schwerer als Verkäufe', () => {
  const base = { fin: { revenueGrowth: 0 } };
  const buy = scoreFundamentals({ ...base, insider: { buys: 1, sells: 0, buyValue: 2e5, sellValue: 0 } }, 1);
  const sell = scoreFundamentals({ ...base, insider: { buys: 0, sells: 1, buyValue: 0, sellValue: 2e5 } }, 1);
  const fb = buy.factors.find((f) => f.key === 'insider').score;
  const fs = sell.factors.find((f) => f.key === 'insider').score;
  assert.ok(fb > 0.4 && fs < 0 && Math.abs(fs) < fb);
});

test('combine: 50/50, Signal neu klassifiziert, Teilscores erhalten', () => {
  const tech = { ok: true, score: -20, signal: 'SELL', factors: [] };
  const c = combine(tech, { score: 60, factors: [] });
  assert.equal(c.score, 20);
  assert.equal(c.signal, 'BUY');
  assert.equal(c.techScore, -20);
  assert.equal(c.techSignal, 'SELL');
  assert.equal(c.fundamental.score, 60);
  assert.equal(combine(tech, null), tech, 'ohne Fundamentaldaten bleibt die Technik');
  assert.equal(combine({ ok: false }, { score: 1 }).ok, false);
  // Hysterese gilt auch für das Gesamtvotum
  assert.equal(combine({ ok: true, score: 14, factors: [] }, { score: 20, factors: [] }, 'HOLD').signal, 'HOLD');
});

// ------------------------------------------------------------ Parser der Datenquellen

test('flows.parseSummary: Yahoo quoteSummary → Kennzahlen', () => {
  const s = flows.parseSummary(
    {
      financialData: {
        recommendationMean: { raw: 1.9, fmt: '1.90' },
        recommendationKey: 'buy',
        numberOfAnalystOpinions: { raw: 41 },
        targetMeanPrice: { raw: 250.5 },
        targetHighPrice: { raw: 300 },
        targetLowPrice: { raw: 180 },
        totalRevenue: { raw: 4e11 },
        revenueGrowth: { raw: 0.08 },
        earningsGrowth: { raw: 0.12 },
        freeCashflow: { raw: 9e10 },
        operatingCashflow: { raw: 1.1e11 },
        totalDebt: { raw: 1e11 },
        totalCash: { raw: 6e10 },
        debtToEquity: { raw: 150.2 },
        financialCurrency: 'USD',
      },
      defaultKeyStatistics: { shortPercentOfFloat: { raw: 0.008 }, sharesShort: { raw: 1.2e8 }, forwardPE: { raw: 28.1 } },
      summaryDetail: { marketCap: { raw: 3.5e12 }, trailingPE: { raw: 33 } },
      recommendationTrend: { trend: [{ period: '0m', strongBuy: 8, buy: 20, hold: 10, sell: 2, strongSell: 1 }] },
      majorHoldersBreakdown: { institutionsPercentHeld: { raw: 0.62 }, insidersPercentHeld: { raw: 0.02 } },
      calendarEvents: { earnings: { earningsDate: [{ raw: 1769731200 }] } },
      summaryProfile: { sector: 'Technology', industry: 'Consumer Electronics', fullTimeEmployees: 164000, website: 'https://www.apple.com' },
      insiderTransactions: {
        transactions: [
          { filerName: 'DOE JANE', filerRelation: 'Director', transactionText: 'Purchase at price 200.00 per share.', startDate: { raw: (NOW - 10 * DAY) / 1000 }, shares: { raw: 1000 }, value: { raw: 200000 } },
          { filerName: 'ROE RICH', filerRelation: 'CEO', transactionText: 'Sale at price 210.00 per share.', startDate: { raw: (NOW - 20 * DAY) / 1000 }, shares: { raw: 5000 }, value: { raw: 1050000 } },
          { filerName: 'OLD', filerRelation: 'CFO', transactionText: 'Sale', startDate: { raw: (NOW - 400 * DAY) / 1000 }, shares: { raw: 1 }, value: { raw: 1 } },
        ],
      },
    },
    NOW,
  );
  assert.deepEqual(s.analyst.votes, { strongBuy: 8, buy: 20, hold: 10, sell: 2, strongSell: 1 });
  assert.equal(s.analyst.mean, 1.9);
  assert.equal(s.analyst.count, 41);
  assert.equal(s.fin.revenueGrowth, 0.08);
  assert.equal(s.fin.dte, 150.2);
  assert.equal(s.val.forwardPE, 28.1);
  assert.equal(s.val.marketCap, 3.5e12);
  assert.equal(s.short.pctFloat, 0.008);
  assert.equal(s.holders.institutions, 0.62);
  assert.equal(s.earningsDate, 1769731200000);
  assert.equal(s.profile.employees, 164000);
  assert.equal(s.yahooInsider.length, 2, 'Transaktionen älter als 6 Monate fallen weg');
  assert.equal(s.yahooInsider[0].code, 'P');
  assert.equal(s.yahooInsider[1].code, 'S');
  const sum = flows.summarizeInsider(s.yahooInsider, 'Yahoo Finance');
  assert.equal(sum.buys, 1);
  assert.equal(sum.sellValue, 1050000);
  // leere Antwort
  const empty = flows.parseSummary({}, NOW);
  assert.equal(empty.fin, undefined);
  assert.equal(empty.analyst, undefined);
});

test('flows.parseSubmissions: Form 4 (6 Mon.) und 8-K-Deals (12 Mon.)', () => {
  const day = (d) => new Date(NOW - d * DAY).toISOString().slice(0, 10);
  const r = flows.parseSubmissions(
    {
      filings: {
        recent: {
          form: ['4', '8-K', '8-K', '4', '8-K', '10-Q'],
          filingDate: [day(5), day(30), day(40), day(300), day(500), day(10)],
          accessionNumber: ['0001-26-000001', '0002-26-000002', '0003-26-000003', '0004-25-000004', '0005-25-000005', '0006-26-000006'],
          primaryDocument: ['xslF345X05/wk-form4_1.xml', 'deal.htm', 'earn.htm', 'xslF345X05/old.xml', 'old8k.htm', 'q.htm'],
          items: ['', '1.01,9.01', '2.02,9.01', '', '1.01', ''],
        },
      },
    },
    320193,
    NOW,
  );
  assert.equal(r.form4.length, 1);
  assert.equal(r.form4[0].url, 'https://www.sec.gov/Archives/edgar/data/320193/0001260000 01/wk-form4_1.xml'.replace(' ', ''));
  assert.equal(r.deals.length, 1, 'nur Vertrags-/Deal-Items, nicht Quartalszahlen (2.02)');
  assert.equal(r.deals[0].label, 'Wesentlicher Vertrag abgeschlossen');
  assert.equal(r.deals[0].url, 'https://www.sec.gov/Archives/edgar/data/320193/000226000002/deal.htm');
});

test('flows.parseForm4: Aktien-Transaktionen mit Fußnoten', () => {
  const xml = `<?xml version="1.0"?><ownershipDocument>
    <issuer><issuerCik>0000320193</issuerCik><issuerName>Apple Inc.</issuerName><issuerTradingSymbol>AAPL</issuerTradingSymbol></issuer>
    <reportingOwner><reportingOwnerId><rptOwnerName>COOK TIMOTHY D</rptOwnerName></reportingOwnerId>
      <reportingOwnerRelationship><isDirector>1</isDirector><isOfficer>1</isOfficer><officerTitle>Chief Executive Officer</officerTitle></reportingOwnerRelationship></reportingOwner>
    <nonDerivativeTable>
      <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
        <transactionDate><value>2026-10-02</value></transactionDate>
        <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>S</transactionCode><equitySwapInvolved>0</equitySwapInvolved></transactionCoding>
        <transactionAmounts><transactionShares><value>100000</value></transactionShares>
          <transactionPricePerShare><value>255.5</value><footnoteId id="F1"/></transactionPricePerShare>
          <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode></transactionAmounts>
      </nonDerivativeTransaction>
      <nonDerivativeTransaction>
        <transactionDate><value>2026-10-01</value></transactionDate>
        <transactionCoding><transactionCode>M</transactionCode></transactionCoding>
        <transactionAmounts><transactionShares><value>5000</value></transactionShares><transactionPricePerShare><footnoteId id="F2"/></transactionPricePerShare></transactionAmounts>
      </nonDerivativeTransaction>
    </nonDerivativeTable>
    <derivativeTable><derivativeTransaction><transactionCoding><transactionCode>P</transactionCode></transactionCoding></derivativeTransaction></derivativeTable>
  </ownershipDocument>`;
  const tx = flows.parseForm4(xml);
  assert.equal(tx.length, 2, 'Derivate werden ignoriert');
  assert.deepEqual(tx[0], {
    date: Date.UTC(2026, 9, 2),
    issuerCik: 320193,
    name: 'COOK TIMOTHY D',
    role: 'Chief Executive Officer',
    code: 'S',
    shares: 100000,
    price: 255.5,
    value: 25550000,
  });
  assert.equal(tx[1].code, 'M');
  assert.equal(tx[1].price, null);
  const sum = flows.summarizeInsider(tx, 'SEC Form 4');
  assert.equal(sum.sells, 1);
  assert.equal(sum.tx.length, 1, 'Optionsausübungen (M) zählen nicht');
});

test('flows: USAspending-Antworten', () => {
  assert.equal(
    flows.sumRecipients(
      { results: [{ name: 'PALANTIR USG INC', amount: 300e6 }, { name: 'PALANTIR TECHNOLOGIES INC.', amount: 50e6 }, { name: 'OTHER', amount: 1e9 }] },
      ['PALANTIR'],
    ),
    350e6,
  );
  const a = flows.parseAwards({
    results: [
      { 'Award ID': 'W91', 'Recipient Name': 'PALANTIR USG INC', 'Award Amount': 618000000, 'Awarding Agency': 'Department of Defense', 'Start Date': '2026-05-01', Description: 'MAVEN SMART SYSTEM', generated_internal_id: 'CONT_AWD_W91_9700' },
      { 'Award ID': 'X', 'Award Amount': 0 },
    ],
  });
  assert.equal(a.length, 1);
  assert.equal(a[0].amount, 618000000);
  assert.equal(a[0].date, Date.UTC(2026, 4, 1));
  assert.equal(a[0].url, 'https://www.usaspending.gov/award/CONT_AWD_W91_9700');
  assert.deepEqual(flows.parseAwards(null), []);
});
