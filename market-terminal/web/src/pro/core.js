'use strict';

/**
 * Reine Logik der Profi-Oberfläche (ohne DOM): Funktionsverzeichnis,
 * Befehlsparser, Symbolauflösung, Kennzahlen, Heatmap-Layout, Devisenmatrix.
 * Wird in Node getestet und im Browser gebündelt.
 */

const DAY = 86400000;

/** Funktionsverzeichnis. scope: 'sec' = braucht einen Wert, 'mkt' = Marktübersicht. */
const FUNCTIONS = [
  { code: 'DES', scope: 'sec', name: 'Beschreibung', desc: 'Profil, Kennzahlen, 52-Wochen-Spanne, Performance' },
  { code: 'GP', scope: 'sec', name: 'Kursgrafik', desc: 'Chart mit Indikatoren, 1 Tag bis 5 Jahre' },
  { code: 'VOTUM', scope: 'sec', name: 'Empfehlung', desc: 'Gesamtvotum mit allen Faktoren und Marken' },
  { code: 'FA', scope: 'sec', name: 'Finanzanalyse', desc: 'Umsatz, Margen, Cashflow, Bilanz, Bewertung' },
  { code: 'ANR', scope: 'sec', name: 'Analysten', desc: 'Konsens, Stimmen, Kursziele' },
  { code: 'INS', scope: 'sec', name: 'Insider', desc: 'Käufe und Verkäufe von Vorständen (6 Monate)' },
  { code: 'GOV', scope: 'sec', name: 'Staatsaufträge', desc: 'US-Regierungsaufträge, Volumen und Einzelaufträge' },
  { code: 'DEAL', scope: 'sec', name: 'Verträge & Deals', desc: 'Wesentliche Verträge, Übernahmen (SEC 8-K)' },
  { code: 'RV', scope: 'sec', name: 'Peer-Vergleich', desc: 'Bewertung und Wachstum gegenüber der Branche' },
  { code: 'CN', scope: 'sec', name: 'Nachrichten', desc: 'Schlagzeilen zum Wert' },
  { code: 'BT', scope: 'sec', name: 'Backtest', desc: 'Hätte die Strategie Geld verdient? Mit Hebel, Gebühren, Knock-out' },
  { code: 'RISK', scope: 'sec', name: 'Hebelrechner', desc: 'Positionsgröße, Margin, Liquidation, Stop vor Liquidation' },
  { code: 'OPP', scope: 'mkt', name: 'Chancen', desc: 'Stärkste Long- und Short-Setups mit Stop, Ziel, Maximalhebel' },
  { code: 'BTX', scope: 'mkt', name: 'Backtest-Scan', desc: 'Strategie gegen Kaufen & Halten für alle Werte' },
  { code: 'PORT', scope: 'mkt', name: 'Übungsdepot', desc: 'Virtuell handeln mit Hebel: BUY SAP 10 X3, SHORT DAX 1 X5' },
  { code: 'WEI', scope: 'mkt', name: 'Weltindizes', desc: 'Aktienindizes nach Region' },
  { code: 'MOV', scope: 'mkt', name: 'Bewegungen', desc: 'Größte Gewinner und Verlierer' },
  { code: 'HMAP', scope: 'mkt', name: 'Heatmap', desc: 'Aktien nach Börsenwert und Tagesveränderung' },
  { code: 'EQS', scope: 'mkt', name: 'Screener', desc: 'Alle Aktien filtern und sortieren' },
  { code: 'SIGS', scope: 'mkt', name: 'Signalmonitor', desc: 'Alle Voten auf einen Blick' },
  { code: 'ERN', scope: 'mkt', name: 'Gewinntermine', desc: 'Kommende Quartalszahlen' },
  { code: 'FX', scope: 'mkt', name: 'Devisen', desc: 'Kurse und Kreuzkurs-Matrix' },
  { code: 'CMDTY', scope: 'mkt', name: 'Rohstoffe', desc: 'Gold, Silber, Öl, Gas, Kupfer' },
  { code: 'ZINS', scope: 'mkt', name: 'Zinsen', desc: 'US-Staatsanleihen-Renditen' },
  { code: 'KRYPTO', scope: 'mkt', name: 'Krypto', desc: 'Kryptowährungen' },
  { code: 'TOP', scope: 'mkt', name: 'Top-News', desc: 'Neueste Schlagzeilen über alle Werte' },
  { code: 'MON', scope: 'mkt', name: 'Watchlist', desc: 'Deine Werte mit Kurs und Votum' },
  { code: 'ALRT', scope: 'mkt', name: 'Alarme', desc: 'Preisalarme und Signalwechsel' },
  { code: 'HELP', scope: 'mkt', name: 'Hilfe', desc: 'Alle Funktionen und Befehle' },
];
const FN = Object.fromEntries(FUNCTIONS.map((f) => [f.code, f]));
const FN_ALIAS = { HP: 'GP', CHART: 'GP', GIP: 'GP', NEWS: 'CN', N: 'CN', WL: 'MON', W: 'MON', SCREEN: 'EQS', HEAT: 'HMAP', IMAP: 'HMAP', SIG: 'VOTUM', REC: 'VOTUM', '?': 'HELP', HILFE: 'HELP', GLCO: 'CMDTY', CRYPTO: 'KRYPTO', FXC: 'FX', ALERTS: 'ALRT' };

const SEC_ALIAS = {
  DAX: '^GDAXI', MDAX: '^MDAXI', TECDAX: '^TECDAX', SX5E: '^STOXX50E', ESTX50: '^STOXX50E', STOXX: '^STOXX50E', EUROSTOXX: '^STOXX50E',
  SPX: '^GSPC', SP500: '^GSPC', 'S&P': '^GSPC', DOW: '^DJI', INDU: '^DJI', DJIA: '^DJI', NASDAQ: '^IXIC', CCMP: '^IXIC', NDX: '^IXIC',
  FTSE: '^FTSE', UKX: '^FTSE', NIKKEI: '^N225', NKY: '^N225', HSI: '^HSI', HANGSENG: '^HSI', VIX: '^VIX',
  GOLD: 'GC=F', SILBER: 'SI=F', SILVER: 'SI=F', OEL: 'CL=F', ÖL: 'CL=F', WTI: 'CL=F', BRENT: 'BZ=F', GAS: 'NG=F', ERDGAS: 'NG=F', KUPFER: 'HG=F', COPPER: 'HG=F',
  EURUSD: 'EURUSD=X', EURGBP: 'EURGBP=X', EURCHF: 'EURCHF=X', EURJPY: 'EURJPY=X', USDJPY: 'USDJPY=X', GBPUSD: 'GBPUSD=X',
  BTC: 'BTC-USD', BITCOIN: 'BTC-USD', ETH: 'ETH-USD', ETHEREUM: 'ETH-USD', SOL: 'SOL-USD', XRP: 'XRP-USD',
  US10Y: '^TNX', US30Y: '^TYX', US3M: '^IRX', USGG10YR: '^TNX',
};

const GROUP_CLASS = {
  Indizes: 'INDEX',
  'DAX-Werte': 'AKTIE',
  'US-Werte': 'AKTIE',
  'Rüstung & Staatsaufträge': 'AKTIE',
  Devisen: 'DEVISE',
  Rohstoffe: 'ROHSTOFF',
  Anleihen: 'ZINS',
  Krypto: 'KRYPTO',
};

const REGION = {
  '^GDAXI': 'Europa', '^MDAXI': 'Europa', '^TECDAX': 'Europa', '^STOXX50E': 'Europa', '^FTSE': 'Europa',
  '^GSPC': 'Amerika', '^DJI': 'Amerika', '^IXIC': 'Amerika', '^VIX': 'Amerika',
  '^N225': 'Asien/Pazifik', '^HSI': 'Asien/Pazifik',
};

function assetClass(id, group) {
  if (GROUP_CLASS[group]) return GROUP_CLASS[group];
  if (id.startsWith('BIN:') || /-USD$/.test(id)) return 'KRYPTO';
  if (id.startsWith('^')) return 'INDEX';
  if (/=X$/.test(id)) return 'DEVISE';
  if (/=F$/.test(id)) return 'ROHSTOFF';
  return 'AKTIE';
}

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** Performance & 52-Wochen-Spanne aus Tageskerzen [{t,c,h,l}] (chronologisch). */
function perfStats(daily, price, nowMs = Date.now()) {
  if (!Array.isArray(daily) || daily.length < 2) return {};
  const n = daily.length;
  const p = isNum(price) ? price : daily[n - 1].c;
  const back = (k) => (n > k ? daily[n - 1 - k].c : null);
  const rel = (base) => (isNum(base) && base > 0 ? p / base - 1 : null);
  const yearStart = Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1);
  let ytdBase = null;
  for (let i = n - 1; i >= 0; i--) {
    if (daily[i].t < yearStart) {
      ytdBase = daily[i].c;
      break;
    }
  }
  const lastYear = daily.slice(-252);
  return {
    w1: rel(back(5)),
    m1: rel(back(21)),
    m3: rel(back(63)),
    ytd: rel(ytdBase),
    y1: rel(back(Math.min(252, n - 1))),
    hi52: Math.max(...lastYear.map((c) => c.h)),
    lo52: Math.min(...lastYear.map((c) => c.l)),
  };
}

/** Auflösung einer Eingabe zu einer Universum-ID (oder null). */
function resolveSecurity(token, ids, names = {}) {
  if (!token) return null;
  const t = token.toUpperCase();
  const set = ids instanceof Set ? ids : new Set(ids);
  if (set.has(t)) return t;
  if (SEC_ALIAS[t] && set.has(SEC_ALIAS[t])) return SEC_ALIAS[t];
  if (set.has(`BIN:${t}`)) return `BIN:${t}`;
  if (set.has(`^${t}`)) return `^${t}`;
  for (const suffix of ['.DE', '-USD', '=X', '=F']) if (set.has(t + suffix)) return t + suffix;
  // Name enthält Suchbegriff (mindestens 3 Zeichen)
  if (t.length >= 3) {
    const hit = [...set].find((id) => String(names[id] || '').toUpperCase().includes(t));
    if (hit) return hit;
  }
  return null;
}

function resolveFunction(token) {
  if (!token) return null;
  const t = token.toUpperCase();
  if (FN[t]) return t;
  if (FN_ALIAS[t]) return FN_ALIAS[t];
  return null;
}

const TIMEFRAMES = ['1D', '5D', '1M', '6M', '1Y', '5Y'];
const TF_ALIAS = { '1T': '1D', '5T': '5D', '1J': '1Y', '5J': '5Y' };

/**
 * Befehlszeile → Aktion.
 *   "SAP.DE FA", "FA SAP.DE", "SAP", "WEI", "GP 1Y", "ADD MSFT", "DEL", "ALERT > 200",
 *   "LAYOUT 4", "1".."4" (Fenster wählen)
 * @returns {{type:string, ...}}
 */
function parseCommand(input, ids, names) {
  const raw = String(input || '')
    .trim()
    .toUpperCase()
    .replace(/\s*<?GO>?$/, '')
    .trim();
  if (!raw) return { type: 'none' };
  const toks = raw.split(/\s+/);
  const [a, ...rest] = toks;

  if (/^[1-4]$/.test(raw)) return { type: 'focus', panel: Number(raw) - 1 };
  if (a === 'LAYOUT' && /^[124]$/.test(rest[0] || '')) return { type: 'layout', n: Number(rest[0]) };
  if (a === 'ADD' || a === 'A') return { type: 'add', target: rest.join(' ') || null };
  if (a === 'DEL' || a === 'RM') return { type: 'del', target: rest.join(' ') || null };
  if (a === 'ALERT') {
    const m = /^(?:(\S+)\s+)?(>=|<=|>|<)\s*([\d.,]+)$/.exec(rest.join(' '));
    if (!m) return { type: 'error', message: 'Format: ALERT [SYMBOL] > 200' };
    let s = m[3];
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const price = Number(s);
    if (!(price > 0)) return { type: 'error', message: 'Ungültiger Preis' };
    const target = m[1] ? resolveSecurity(m[1], ids, names) || m[1] : null;
    return { type: 'alert', target, op: m[2].startsWith('>') ? '>=' : '<=', price };
  }
  if (a === 'POLL' && /^\d+$/.test(rest[0] || '')) return { type: 'poll', seconds: Number(rest[0]) };
  if (a === 'BUY' || a === 'KAUF' || a === 'LONG' || a === 'SHORT') return parseTrade(a === 'SHORT' ? -1 : 1, rest, ids, names);
  if (a === 'CLOSE' || a === 'SCHLIESSEN') {
    if (rest[0] === 'ALL' || rest[0] === 'ALLE') return { type: 'close', all: true };
    const sec = rest.length ? resolveSecurity(rest.join(' '), ids, names) : null;
    if (rest.length && !sec) return { type: 'error', message: `Unbekannt: ${rest.join(' ')}` };
    return { type: 'close', sec };
  }
  if (a === 'DEPOTRESET') return { type: 'resetPaper' };

  let fn = null;
  let tf = null;
  const words = [];
  for (const tok of toks) {
    const tfv = TIMEFRAMES.includes(tok) ? tok : TF_ALIAS[tok];
    if (tfv && !tf) {
      tf = tfv;
      continue;
    }
    const f = resolveFunction(tok);
    if (f && !fn) {
      fn = f;
      continue;
    }
    words.push(tok);
  }
  let sec = null;
  if (words.length === 1) {
    sec = resolveSecurity(words[0], ids, names);
  } else if (words.length > 1) {
    // Mehrwortname ("DEUTSCHE BANK") als Ganzes, sonst als einzelner Wert ohne Rest
    sec = resolveSecurity(words.join(' '), ids, names);
  }
  if (words.length && !sec) return { type: 'error', message: `Unbekannt: ${words.join(' ')}` };
  if (tf && !fn) fn = 'GP';
  return { type: 'go', fn, sec, tf };
}

/**
 * Handelsbefehl fürs Übungsdepot: BUY SAP 10 X3 · SHORT DAX 1 X5 · BUY AAPL 2000€ X2 · BUY 5 (aktueller Wert)
 */
function parseTrade(side, toks, ids, names) {
  let qty = null;
  let amount = null;
  let lev = 1;
  const words = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    let m;
    if ((m = /^X(\d+(?:[.,]\d+)?)$/.exec(t)) || (m = /^(\d+(?:[.,]\d+)?)X$/.exec(t))) {
      lev = Number(m[1].replace(',', '.'));
    } else if (t === 'HEBEL' && /^\d+$/.test(toks[i + 1] || '')) {
      lev = Number(toks[++i]);
    } else if ((m = /^(\d+(?:[.,]\d+)?)(€|EUR)$/.exec(t))) {
      amount = Number(m[1].replace(',', '.'));
    } else if (/^\d+(?:[.,]\d+)?$/.test(t)) {
      qty = Number(t.replace(',', '.'));
    } else {
      words.push(t);
    }
  }
  const sec = words.length ? resolveSecurity(words.join(' '), ids, names) : null;
  if (words.length && !sec) return { type: 'error', message: `Unbekannt: ${words.join(' ')}` };
  if (!(lev >= 1 && lev <= 100)) return { type: 'error', message: 'Hebel zwischen 1 und 100' };
  if (!(qty > 0) && !(amount > 0)) return { type: 'error', message: 'Stückzahl oder Betrag fehlt, z. B. BUY SAP 10 X3 oder BUY SAP 2000€' };
  return { type: 'trade', side, sec, qty, amount, lev };
}

/** Vorschläge für die Autovervollständigung. */
function suggest(input, items, max = 9) {
  const raw = String(input || '').trim().toUpperCase();
  if (!raw) return [];
  const last = raw.split(/\s+/).pop();
  const out = [];
  for (const f of FUNCTIONS) {
    if (f.code.startsWith(last) || f.name.toUpperCase().startsWith(last)) {
      out.push({ kind: 'fn', value: f.code, label: f.code, detail: `${f.name} – ${f.desc}` });
    }
  }
  const secs = [];
  for (const it of items) {
    const id = it.id.toUpperCase();
    const name = String(it.name || '').toUpperCase();
    let rank = -1;
    if (id === last || id.replace(/^\^|\.DE$|=X$|=F$|-USD$|^BIN:/g, '') === last) rank = 0;
    else if (id.startsWith(last) || id.replace(/^\^|^BIN:/, '').startsWith(last)) rank = 1;
    else if (name.startsWith(last)) rank = 2;
    else if (last.length >= 3 && name.includes(last)) rank = 3;
    if (rank >= 0) secs.push({ rank, it });
  }
  for (const [alias, id] of Object.entries(SEC_ALIAS)) {
    if (alias.startsWith(last) && last.length >= 2) {
      const it = items.find((x) => x.id === id);
      if (it && !secs.some((s) => s.it.id === id)) secs.push({ rank: 1, it });
    }
  }
  secs.sort((x, y) => x.rank - y.rank || x.it.id.localeCompare(y.it.id));
  for (const { it } of secs) out.push({ kind: 'sec', value: it.id, label: it.id, detail: `${it.name || ''} · ${it.cls}` });
  return out.slice(0, max);
}

/**
 * Squarified Treemap (Bruls, Huizing, van Wijk). Eingabe: [{id, value}] (value > 0).
 * Ausgabe: [{id, x, y, w, h}] im Rechteck (0,0,W,H).
 */
function squarify(items, W, H) {
  const data = items.filter((d) => d.value > 0).sort((a, b) => b.value - a.value);
  const total = data.reduce((s, d) => s + d.value, 0);
  if (!data.length || !(W > 0) || !(H > 0)) return [];
  const scale = (W * H) / total;
  const nodes = data.map((d) => ({ id: d.id, area: d.value * scale }));
  const out = [];
  let x = 0;
  let y = 0;
  let w = W;
  let h = H;
  const worst = (row, side) => {
    const s = row.reduce((a, r) => a + r.area, 0);
    let mx = 0;
    for (const r of row) {
      const q = Math.max((side * side * r.area) / (s * s), (s * s) / (side * side * r.area));
      if (q > mx) mx = q;
    }
    return mx;
  };
  const layout = (row) => {
    const s = row.reduce((a, r) => a + r.area, 0);
    if (w >= h) {
      const cw = s / h;
      let cy = y;
      for (const r of row) {
        const rh = r.area / cw;
        out.push({ id: r.id, x, y: cy, w: cw, h: rh });
        cy += rh;
      }
      x += cw;
      w -= cw;
    } else {
      const ch = s / w;
      let cx = x;
      for (const r of row) {
        const rw = r.area / ch;
        out.push({ id: r.id, x: cx, y, w: rw, h: ch });
        cx += rw;
      }
      y += ch;
      h -= ch;
    }
  };
  let row = [];
  let i = 0;
  while (i < nodes.length) {
    const side = Math.min(w, h);
    const next = [...row, nodes[i]];
    if (!row.length || worst(next, side) <= worst(row, side)) {
      row = next;
      i++;
    } else {
      layout(row);
      row = [];
    }
  }
  if (row.length) layout(row);
  return out;
}

/**
 * Devisen-Kreuzkurse aus EUR-Paaren. rates: {USD, GBP, CHF, JPY} = Einheiten je 1 EUR.
 * matrix[a][b] = Preis von 1 a in b.
 */
function fxMatrix(rates) {
  const cur = ['EUR', ...Object.keys(rates).filter((k) => isNum(rates[k]) && rates[k] > 0)];
  const perEur = { EUR: 1, ...rates };
  const m = {};
  for (const a of cur) {
    m[a] = {};
    for (const b of cur) m[a][b] = a === b ? 1 : perEur[b] / perEur[a];
  }
  return { currencies: cur, matrix: m };
}

/** EUR-Raten aus Devisenkursen (EURUSD=X usw., ersatzweise über USD-Paare). */
function eurRates(quotes) {
  const q = (id) => (quotes[id] && isNum(quotes[id].price) ? quotes[id].price : null);
  const rates = {};
  if (q('EURUSD=X')) rates.USD = q('EURUSD=X');
  if (q('EURGBP=X')) rates.GBP = q('EURGBP=X');
  else if (rates.USD && q('GBPUSD=X')) rates.GBP = rates.USD / q('GBPUSD=X');
  if (q('EURCHF=X')) rates.CHF = q('EURCHF=X');
  if (q('EURJPY=X')) rates.JPY = q('EURJPY=X');
  else if (rates.USD && q('USDJPY=X')) rates.JPY = rates.USD * q('USDJPY=X');
  return rates;
}

/** Konsens-Text zu Yahoo-recommendationMean. */
function consensusLabel(mean) {
  if (!isNum(mean)) return '–';
  if (mean <= 1.5) return 'Stark kaufen';
  if (mean <= 2.5) return 'Kaufen';
  if (mean <= 3.5) return 'Halten';
  if (mean <= 4.5) return 'Verkaufen';
  return 'Stark verkaufen';
}

function daysUntil(ms, nowMs = Date.now()) {
  return Math.ceil((ms - nowMs) / DAY);
}

module.exports = {
  FUNCTIONS,
  FN,
  SEC_ALIAS,
  REGION,
  TIMEFRAMES,
  assetClass,
  perfStats,
  resolveSecurity,
  resolveFunction,
  parseCommand,
  suggest,
  squarify,
  fxMatrix,
  eurRates,
  consensusLabel,
  daysUntil,
};
