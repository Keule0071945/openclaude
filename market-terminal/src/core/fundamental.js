'use strict';

/**
 * Fundamental- und Fluss-Bewertung: Analystenkonsens, Wachstum, Cashflow &
 * Bilanz, Insider-Aktivität, Staatsaufträge, Leerverkäufe. Jeder Faktor liefert
 * einen Teil-Score in [-1, 1]; fehlende Faktoren entfallen (Gewichte werden
 * renormiert). Das Gesamtvotum kombiniert Technik und Fundamental je zur Hälfte.
 *
 * Regelbasierte Heuristik – keine Anlageberatung.
 */

const { classify } = require('./recommend');

const clamp = (x, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, x));
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const deNum = (x, d) => x.toFixed(d).replace('.', ',');
const pct = (x, d = 1) => `${x >= 0 ? '+' : '−'}${deNum(Math.abs(x * 100), d)} %`;

function money(v, ccy = '') {
  if (!isNum(v)) return '–';
  const a = Math.abs(v);
  const s =
    a >= 1e12
      ? `${deNum(v / 1e12, 2)} Bio.`
      : a >= 1e9
        ? `${deNum(v / 1e9, 2)} Mrd.`
        : a >= 1e6
          ? `${deNum(v / 1e6, 1)} Mio.`
          : `${Math.round(v).toLocaleString('de-DE')}`;
  return ccy ? `${s} ${ccy}` : s;
}

const WEIGHTS = { analyst: 0.25, growth: 0.2, cash: 0.2, insider: 0.15, gov: 0.1, short: 0.1 };
const LABELS = {
  analyst: 'Analystenkonsens',
  growth: 'Wachstum',
  cash: 'Cashflow & Bilanz',
  insider: 'Insider (6 Mon.)',
  gov: 'Staatsaufträge (USA)',
  short: 'Leerverkäufe',
};

function analystFactor(a, price) {
  if (!a || !isNum(a.mean) || !(a.count >= 3)) return null;
  // 1 = Strong Buy … 5 = Sell. Analysten sind strukturell optimistisch (Ø um 2,2–2,5),
  // daher liegt der Neutralpunkt bei 2,4 statt 3 und beim Kursziel bei +8 %.
  const s1 = clamp((2.4 - a.mean) / 1.0);
  let s2 = null;
  let up = null;
  if (isNum(a.target) && isNum(price) && price > 0) {
    up = a.target / price - 1;
    s2 = clamp((up - 0.08) / 0.25);
  }
  const score = s2 === null ? s1 : (s1 + s2) / 2;
  const note = `Ø ${deNum(a.mean, 2)} (1 = Kaufen, 5 = Verkaufen) von ${a.count} Analysten${up === null ? '' : `, Kursziel ${pct(up)}`}`;
  return { score, note };
}

function growthFactor(f) {
  if (!f) return null;
  const parts = [];
  const notes = [];
  if (isNum(f.revenueGrowth)) {
    parts.push(clamp((f.revenueGrowth - 0.05) / 0.2)); // neutral bei +5 %
    notes.push(`Umsatz ${pct(f.revenueGrowth)} ggü. Vorjahr`);
  }
  if (isNum(f.earningsGrowth)) {
    parts.push(clamp((f.earningsGrowth - 0.05) / 0.3));
    notes.push(`Gewinn ${pct(f.earningsGrowth)}`);
  }
  if (!parts.length) return null;
  return { score: parts.reduce((a, b) => a + b, 0) / parts.length, note: notes.join(', ') };
}

function cashFactor(f, profile) {
  if (!f) return null;
  // Bei Banken/Versicherern sind Free Cashflow und Verschuldungsgrad nicht vergleichbar.
  if (profile && profile.sector === 'Financial Services') return null;
  const parts = [];
  const notes = [];
  if (isNum(f.fcf) && isNum(f.revenue) && f.revenue > 0) {
    const m = f.fcf / f.revenue;
    parts.push(clamp((m - 0.05) / 0.15)); // neutral bei 5 % FCF-Marge
    notes.push(`Free-Cashflow-Marge ${pct(m)}`);
  }
  if (isNum(f.dte)) {
    // Yahoo liefert Debt/Equity in Prozent (z. B. 150 = 1,5×)
    parts.push(clamp((100 - f.dte) / 150));
    notes.push(`Verschuldung ${deNum(f.dte / 100, 2)}× Eigenkapital`);
  } else if (isNum(f.cash) && isNum(f.debt)) {
    parts.push(f.cash >= f.debt ? 0.5 : -0.3);
    notes.push(f.cash >= f.debt ? 'Nettocash' : 'Nettoverschuldung');
  }
  if (!parts.length) return null;
  return { score: parts.reduce((a, b) => a + b, 0) / parts.length, note: notes.join(', ') };
}

/**
 * Käufe am offenen Markt sind ein starkes Signal; Verkäufe sind oft geplant
 * (10b5-1, Steuern) und zählen schwächer.
 */
function insiderFactor(ins) {
  if (!ins || !(ins.buys + ins.sells > 0)) return null;
  const buyPart = ins.buys > 0 ? clamp(0.4 + ins.buys * 0.15 + (ins.buyValue || 0) / 2e6, 0, 1) : 0;
  // Verkäufe sind bei Großkonzernen Routine (Vergütung, Steuern) – höchstens −0,3.
  const sellPart = ins.sells > 0 ? clamp(0.05 + ins.sells * 0.01 + (ins.sellValue || 0) / 5e8, 0, 0.3) : 0;
  const score = clamp(buyPart - sellPart);
  const note = `${ins.buys} Käufe (${money(ins.buyValue || 0)}), ${ins.sells} Verkäufe (${money(ins.sellValue || 0)})`;
  return { score, note };
}

function govFactor(g, fin) {
  if (!g || !isNum(g.total12m) || g.total12m < 10e6) return null;
  // Nur wesentlich, wenn die Staatsaufträge mindestens 1 % des Umsatzes ausmachen.
  if (fin && isNum(fin.revenue) && fin.revenue > 0 && g.total12m / fin.revenue < 0.01) return null;
  if (!isNum(g.prior12m) || g.prior12m <= 0) return { score: 0.3, note: `${money(g.total12m, 'USD')} in 12 Monaten (neu)` };
  const growth = g.total12m / g.prior12m - 1;
  return { score: clamp(growth / 1.0), note: `${money(g.total12m, 'USD')} in 12 Mon., ${pct(growth, 0)} ggü. Vorjahr` };
}

function shortFactor(s) {
  if (!s || !isNum(s.pctFloat)) return null;
  return { score: clamp((0.02 - s.pctFloat) / 0.06), note: `${deNum(s.pctFloat * 100, 1)} % des Streubesitzes leerverkauft` };
}

/**
 * @param {object} fund  Datensatz aus dem Snapshot (siehe scripts/flows.js)
 * @param {number} price aktueller Kurs (für das Kursziel-Potenzial)
 */
function scoreFundamentals(fund, price) {
  if (!fund) return null;
  const raw = {
    analyst: analystFactor(fund.analyst, price),
    growth: growthFactor(fund.fin),
    cash: cashFactor(fund.fin, fund.profile),
    insider: insiderFactor(fund.insider),
    gov: govFactor(fund.gov, fund.fin),
    short: shortFactor(fund.short),
  };
  const factors = [];
  let ws = 0;
  let acc = 0;
  for (const key of Object.keys(WEIGHTS)) {
    const f = raw[key];
    if (!f || !isNum(f.score)) continue;
    factors.push({ key, label: LABELS[key], weight: WEIGHTS[key], score: f.score, note: f.note });
    ws += WEIGHTS[key];
    acc += WEIGHTS[key] * f.score;
  }
  if (factors.length < 2) return null; // zu dünne Datenbasis
  return { score: Math.round((acc / ws) * 100), factors, coverage: ws };
}

/**
 * Gesamtvotum: 50 % Technik, 50 % Fundamental/Flüsse.
 * @param {object} tech  Ergebnis von analyze()
 * @param {object|null} fundScore Ergebnis von scoreFundamentals()
 */
function combine(tech, fundScore, prevSignal) {
  if (!tech || !tech.ok || !fundScore) return tech;
  const score = Math.round(0.5 * tech.score + 0.5 * fundScore.score);
  return {
    ...tech,
    score,
    signal: classify(score, prevSignal),
    techScore: tech.score,
    techSignal: tech.signal,
    fundamental: fundScore,
  };
}

module.exports = { scoreFundamentals, combine, WEIGHTS, money };
