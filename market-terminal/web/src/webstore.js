'use strict';

/**
 * Store-Variante für den Browser (gleiche Schnittstelle wie src/main/store.js),
 * gespeichert im localStorage des Geräts. Der Demo-Modus speichert nie.
 */

const KEY = 'meridian-web-state-v1';

const CRYPTO = ['BIN:BTCUSDT', 'BIN:ETHUSDT', 'BIN:SOLUSDT', 'BIN:BNBUSDT', 'BIN:XRPUSDT'];
const STOCKS = ['AAPL', 'MSFT', 'NVDA', 'SAP.DE', 'EURUSD=X'];
const DEMO = ['DEMO:ALPHA', 'DEMO:BETA', 'DEMO:GAMMA', 'DEMO:DELTA', 'DEMO:OMEGA'];

function defaults({ demo, hasKey, watchlist: preset }) {
  const watchlist = demo
    ? [...DEMO]
    : Array.isArray(preset) && preset.length
      ? [...preset]
      : hasKey
        ? [...STOCKS, ...CRYPTO]
        : [...CRYPTO];
  return {
    version: 1,
    watchlist,
    alerts: [],
    signalLog: [],
    settings: { pollSeconds: 60, notifySignals: true, timeframe: '6M', lastSymbol: watchlist[0] },
  };
}

class WebStore {
  /** @param {Storage|null} storage */
  constructor(storage, { demo = false, hasKey = false, watchlist } = {}) {
    this.storage = demo ? null : storage;
    this.timer = null;
    this.state = this.load(defaults({ demo, hasKey, watchlist }));
  }

  load(base) {
    if (!this.storage) return base;
    try {
      const raw = JSON.parse(this.storage.getItem(KEY) || 'null');
      if (!raw || typeof raw !== 'object') return base;
      return {
        ...base,
        watchlist: Array.isArray(raw.watchlist) ? raw.watchlist.filter((s) => typeof s === 'string') : base.watchlist,
        alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
        signalLog: Array.isArray(raw.signalLog) ? raw.signalLog.slice(-100) : [],
        settings: { ...base.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) },
      };
    } catch {
      return base;
    }
  }

  get() {
    return this.state;
  }

  update(mutator) {
    mutator(this.state);
    this.scheduleSave();
  }

  scheduleSave() {
    if (!this.storage) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.storage) return;
    try {
      this.storage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      /* Speicher voll oder gesperrt (privater Modus) – Terminal läuft trotzdem */
    }
  }
}

module.exports = { WebStore, KEY, defaults };
