'use strict';

/**
 * Übungsdepot (Paper Trading) mit Hebel, long/short, Gebühren und Zwangsliquidation.
 * Rein funktional: jede Aktion liefert einen neuen Zustand. Beträge in Depotwährung (EUR);
 * Kurse anderer Währungen werden über `fx` (Einheiten je 1 EUR) umgerechnet.
 */

const { liquidationPrice } = require('./risk');

const START_CASH = 10000;
const EUR = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FEE = 0.001; // 0,1 % vom Nominalwert je Kauf/Verkauf
const MAINTENANCE = 0.005;

function create(cash = START_CASH) {
  return { v: 1, cash, start: cash, positions: [], history: [], seq: 0 };
}

const toEur = (amount, ccy, fx) => {
  if (!ccy || ccy === 'EUR') return amount;
  const r = fx && fx[ccy];
  return r > 0 ? amount / r : null;
};

/**
 * Position eröffnen. Margin = Nominal / Hebel wird vom Bargeld reserviert.
 * @returns {{state, error?}}
 */
function open(state, { id, side, qty, price, currency, leverage = 1, time = Date.now() }, fx) {
  if (!(qty > 0) || !(price > 0)) return { state, error: 'Stückzahl und Kurs müssen positiv sein' };
  if (!(leverage >= 1 && leverage <= 100)) return { state, error: 'Hebel zwischen 1 und 100' };
  if (side !== 1 && side !== -1) return { state, error: 'Richtung fehlt' };
  const notionalEur = toEur(qty * price, currency, fx);
  if (notionalEur === null) return { state, error: `Kein Wechselkurs für ${currency}` };
  const margin = notionalEur / leverage;
  const fee = notionalEur * FEE;
  if (margin + fee > state.cash + 1e-9) {
    return { state, error: `Nicht genug Kapital: benötigt ${EUR.format(margin + fee)} €, frei ${EUR.format(state.cash)} €` };
  }
  const pos = {
    key: `p${state.seq + 1}`,
    id,
    side,
    qty,
    entry: price,
    currency: currency || 'EUR',
    leverage,
    margin,
    liq: liquidationPrice(price, leverage, side, MAINTENANCE),
    openedAt: time,
  };
  return {
    state: {
      ...state,
      seq: state.seq + 1,
      cash: state.cash - margin - fee,
      positions: [...state.positions, pos],
      history: [...state.history, { type: 'open', time, id, side, qty, price, leverage, fee }],
    },
  };
}

/** Gewinn/Verlust einer Position in EUR beim Kurs `price`. */
function pnl(pos, price, fx) {
  const raw = pos.side * (price - pos.entry) * pos.qty;
  return toEur(raw, pos.currency, fx);
}

function closePosition(state, key, price, fx, time = Date.now(), reason = 'close') {
  const pos = state.positions.find((p) => p.key === key);
  if (!pos) return { state, error: 'Position nicht gefunden' };
  if (!(price > 0)) return { state, error: 'Kein Kurs' };
  const pl = pnl(pos, price, fx);
  if (pl === null) return { state, error: `Kein Wechselkurs für ${pos.currency}` };
  const notionalEur = toEur(pos.qty * price, pos.currency, fx);
  const fee = reason === 'liquidation' ? 0 : notionalEur * FEE;
  // Mehr als die Margin kann nicht verloren gehen (Liquidation schützt den Rest des Kontos).
  const back = Math.max(0, pos.margin + pl) - fee;
  return {
    state: {
      ...state,
      cash: state.cash + back,
      positions: state.positions.filter((p) => p.key !== key),
      history: [...state.history, { type: reason, time, id: pos.id, side: pos.side, qty: pos.qty, price, pnl: Math.max(pl, -pos.margin) - fee }],
    },
  };
}

/**
 * Bewertung zu aktuellen Kursen; schließt Positionen, deren Liquidationspreis erreicht ist.
 * @param {(id:string)=>number|null} priceOf
 */
function mark(state, priceOf, fx, time = Date.now()) {
  let s = state;
  const liquidated = [];
  for (const pos of state.positions) {
    const px = priceOf(pos.id);
    if (!(px > 0)) continue;
    const hit = pos.side > 0 ? px <= pos.liq : px >= pos.liq;
    if (hit) {
      s = closePosition(s, pos.key, pos.liq, fx, time, 'liquidation').state;
      liquidated.push(pos);
    }
  }
  let unrealized = 0;
  let margin = 0;
  const rows = s.positions.map((pos) => {
    const px = priceOf(pos.id);
    const pl = px > 0 ? pnl(pos, px, fx) : null;
    if (pl !== null) unrealized += pl;
    margin += pos.margin;
    return { ...pos, price: px, pnl: pl, pnlPct: pl !== null ? pl / pos.margin : null };
  });
  const equity = s.cash + margin + unrealized;
  return { state: s, liquidated, rows, cash: s.cash, margin, unrealized, equity, total: equity / s.start - 1 };
}

module.exports = { create, open, closePosition, mark, pnl, START_CASH, FEE, MAINTENANCE };
