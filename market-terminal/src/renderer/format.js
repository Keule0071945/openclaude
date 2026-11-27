'use strict';

(function () {
  const nfCache = new Map();
  function nf(min, max) {
    const key = `${min}|${max}`;
    let f = nfCache.get(key);
    if (!f) {
      f = new Intl.NumberFormat('de-DE', { minimumFractionDigits: min, maximumFractionDigits: max });
      nfCache.set(key, f);
    }
    return f;
  }

  function priceDecimals(p) {
    const a = Math.abs(p);
    if (a >= 1000) return 2;
    if (a >= 10) return 2;
    if (a >= 1) return 4;
    if (a >= 0.01) return 5;
    return 8;
  }

  function price(p, decimals) {
    if (typeof p !== 'number' || !Number.isFinite(p)) return '–';
    const d = decimals === undefined ? priceDecimals(p) : decimals;
    return nf(d, d).format(p);
  }

  function signed(x, decimals = 2) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return '–';
    const s = nf(decimals, decimals).format(Math.abs(x));
    return (x > 0 ? '+' : x < 0 ? '−' : '±') + s;
  }

  function pct(x) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return '–';
    return `${signed(x, 2)} %`;
  }

  function volume(v) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return '–';
    if (v >= 1e12) return `${nf(2, 2).format(v / 1e12)} Bio.`;
    if (v >= 1e9) return `${nf(2, 2).format(v / 1e9)} Mrd.`;
    if (v >= 1e6) return `${nf(2, 2).format(v / 1e6)} Mio.`;
    if (v >= 1e3) return `${nf(1, 1).format(v / 1e3)} Tsd.`;
    return nf(0, 2).format(v);
  }

  const dtf = {
    time: new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }),
    timeSec: new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    date: new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }),
    dayMonth: new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit' }),
    monthYear: new Intl.DateTimeFormat('de-DE', { month: 'short', year: 'numeric' }),
    dayTime: new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
    dateTime: new Intl.DateTimeFormat('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }),
  };

  function time(ms, kind = 'time') {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '–';
    return dtf[kind].format(new Date(ms));
  }

  function signalClass(signal) {
    switch (signal) {
      case 'STRONG BUY':
        return 'sig-strong-buy';
      case 'BUY':
        return 'sig-buy';
      case 'HOLD':
        return 'sig-hold';
      case 'SELL':
        return 'sig-sell';
      case 'STRONG SELL':
        return 'sig-strong-sell';
      default:
        return 'sig-na';
    }
  }

  const SIGNAL_DE = {
    'STRONG BUY': 'STARK KAUFEN',
    BUY: 'KAUFEN',
    HOLD: 'HALTEN',
    SELL: 'VERKAUFEN',
    'STRONG SELL': 'STARK VERKAUFEN',
    'N/A': 'K. A.',
  };

  function signalLabel(signal) {
    return SIGNAL_DE[signal] || signal || '–';
  }

  /** Kleines DOM-Hilfsmittel; Text wird immer als textContent gesetzt (kein HTML). */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k === 'style') node.style.cssText = v; // CSSOM statt Attribut (CSP-konform)
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  window.MT = window.MT || {};
  window.MT.fmt = { price, priceDecimals, signed, pct, volume, time, signalClass, signalLabel, el };
})();
