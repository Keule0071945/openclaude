'use strict';

/**
 * Symbol-Parser: entscheidet, welcher Datenanbieter ein Symbol bedient.
 *
 *  - Binance (Krypto, echtes Streaming): BTCUSDT, ETHUSDC, SOLFDUSD oder BIN:ETHBTC
 *  - Demo (simulierter Feed, ohne Internet): DEMO:ALPHA
 *  - Yahoo Finance (alles andere): AAPL, SAP.DE, ^GDAXI, EURUSD=X, GC=F, BTC-USD
 */

const BINANCE_QUOTES = /^[A-Z0-9]{2,12}(USDT|USDC|FDUSD)$/;
const BINANCE_EXPLICIT = /^[A-Z0-9]{4,20}$/;
const YAHOO_SYMBOL = /^\^?[A-Z0-9][A-Z0-9.\-=]{0,19}$/;
const DEMO_SYMBOL = /^[A-Z0-9]{1,12}$/;

function normalizeInput(input) {
  if (typeof input !== 'string') return '';
  return input
    .trim()
    .toUpperCase()
    .replace(/\s*<?GO>?$/, '') // "AAPL <GO>" / "AAPL GO" tolerieren
    .trim();
}

/**
 * @returns {{id:string, provider:'binance'|'yahoo'|'demo', symbol:string, display:string} | null}
 */
function parseSymbol(input) {
  const s = normalizeInput(input);
  if (!s || /\s/.test(s)) return null;

  if (s.startsWith('DEMO:')) {
    const sym = s.slice(5);
    if (!DEMO_SYMBOL.test(sym)) return null;
    return { id: `DEMO:${sym}`, provider: 'demo', symbol: sym, display: sym };
  }
  if (s.startsWith('BIN:')) {
    const sym = s.slice(4);
    if (!BINANCE_EXPLICIT.test(sym)) return null;
    return { id: `BIN:${sym}`, provider: 'binance', symbol: sym, display: sym };
  }
  if (s.startsWith('YF:')) {
    const sym = s.slice(3);
    if (!YAHOO_SYMBOL.test(sym)) return null;
    return { id: sym, provider: 'yahoo', symbol: sym, display: sym };
  }
  if (BINANCE_QUOTES.test(s)) {
    return { id: `BIN:${s}`, provider: 'binance', symbol: s, display: s };
  }
  if (YAHOO_SYMBOL.test(s)) {
    return { id: s, provider: 'yahoo', symbol: s, display: s };
  }
  return null;
}

/** Bildet ein Symbol auf ein Yahoo-Symbol ab (für Nachrichten). */
function newsSymbolFor(spec) {
  if (spec.provider === 'yahoo') return spec.symbol;
  if (spec.provider === 'binance') {
    const m = /^([A-Z0-9]+?)(USDT|USDC|FDUSD)$/.exec(spec.symbol);
    if (m) return `${m[1]}-USD`;
  }
  return null;
}

module.exports = { parseSymbol, normalizeInput, newsSymbolFor };
