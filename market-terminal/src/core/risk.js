'use strict';

/**
 * Hebel- und Positionsrechner.
 * Liquidationspreis vereinfacht: Die eingesetzte Margin (Nominal / Hebel) ist
 * aufgebraucht, wenn der Kurs um (1/Hebel − Erhaltungsmarge) gegen die Position läuft.
 */

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

function liquidationPrice(entry, leverage, side = 1, maintenance = 0.005) {
  if (!(entry > 0) || !(leverage >= 1)) return null;
  const move = 1 / leverage - maintenance;
  if (move <= 0) return entry;
  return side > 0 ? entry * (1 - move) : entry * (1 + move);
}

/**
 * @param {object} p
 * @param {number} p.equity     Kontogröße
 * @param {number} p.riskPct    Risiko je Trade als Anteil (0,01 = 1 %)
 * @param {number} p.entry      Einstiegskurs
 * @param {number} p.stop       Stop-Kurs
 * @param {number} [p.target]   Kursziel
 * @param {number} p.leverage
 * @param {number} [p.side]     1 = long, −1 = short (sonst aus Stop/Entry abgeleitet)
 * @param {number} [p.maintenance]
 */
function positionPlan(p) {
  const { equity, riskPct, entry, stop, target, leverage } = p;
  if (![equity, riskPct, entry, stop, leverage].every(isNum) || equity <= 0 || entry <= 0 || stop <= 0 || leverage < 1) {
    return { ok: false, reason: 'Eingaben unvollständig' };
  }
  const side = p.side === 1 || p.side === -1 ? p.side : stop < entry ? 1 : -1;
  const perUnitRisk = side > 0 ? entry - stop : stop - entry;
  if (!(perUnitRisk > 0)) return { ok: false, reason: side > 0 ? 'Stop muss unter dem Einstieg liegen (long)' : 'Stop muss über dem Einstieg liegen (short)' };
  const maintenance = isNum(p.maintenance) ? p.maintenance : 0.005;
  const riskBudget = equity * riskPct;
  let qty = riskBudget / perUnitRisk;
  let notional = qty * entry;
  let margin = notional / leverage;
  let capped = false;
  if (margin > equity) {
    // Nicht genug Kapital: Größe auf das verfügbare Kapital begrenzen.
    margin = equity;
    notional = margin * leverage;
    qty = notional / entry;
    capped = true;
  }
  const liq = liquidationPrice(entry, leverage, side, maintenance);
  const stopBeforeLiq = side > 0 ? stop > liq : stop < liq;
  const lossAtStop = qty * perUnitRisk;
  const gainAtTarget = isNum(target) ? qty * (side > 0 ? target - entry : entry - target) : null;
  return {
    ok: true,
    side,
    qty,
    notional,
    margin,
    marginPct: margin / equity,
    liquidation: liq,
    stopBeforeLiq,
    lossAtStop,
    lossPctEquity: lossAtStop / equity,
    gainAtTarget,
    rr: isNum(gainAtTarget) && lossAtStop > 0 ? gainAtTarget / lossAtStop : null,
    stopDistance: perUnitRisk / entry,
    capped,
  };
}

/** Höchster Hebel, bei dem die Liquidation noch hinter dem Stop liegt (mit Puffer). */
function maxSafeLeverage(entry, stop, maintenance = 0.005, buffer = 1.5) {
  if (!(entry > 0) || !(stop > 0) || entry === stop) return null;
  const dist = Math.abs(entry - stop) / entry;
  const lev = 1 / (dist * buffer + maintenance);
  return Math.max(1, Math.floor(lev));
}

module.exports = { liquidationPrice, positionPlan, maxSafeLeverage };
