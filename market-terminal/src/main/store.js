'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_STATE = {
  version: 1,
  watchlist: ['AAPL', 'MSFT', 'NVDA', 'SAP.DE', '^GDAXI', '^GSPC', 'EURUSD=X', 'GC=F', 'BIN:BTCUSDT', 'BIN:ETHUSDT'],
  alerts: [],
  signalLog: [],
  settings: { pollSeconds: 15, notifySignals: true, timeframe: '6M', lastSymbol: 'AAPL' },
};

const DEMO_WATCHLIST = ['DEMO:ALPHA', 'DEMO:BETA', 'DEMO:GAMMA', 'DEMO:DELTA', 'DEMO:OMEGA'];

function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

class Store {
  constructor(file, { demo = false } = {}) {
    this.file = demo ? null : file; // Demo-Modus verändert nie die echte Konfiguration
    this.timer = null;
    this.state = this.load(demo);
  }

  load(demo) {
    const defaults = clone(DEFAULT_STATE);
    if (demo) {
      defaults.watchlist = [...DEMO_WATCHLIST];
      defaults.settings.lastSymbol = DEMO_WATCHLIST[0];
    }
    if (!this.file || demo) return defaults;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return {
        ...defaults,
        watchlist: Array.isArray(raw.watchlist) ? raw.watchlist.filter((s) => typeof s === 'string') : defaults.watchlist,
        alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
        signalLog: Array.isArray(raw.signalLog) ? raw.signalLog.slice(-100) : [],
        settings: { ...defaults.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) },
      };
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Beschädigte Datei sichern statt stillschweigend zu überschreiben.
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch {
          /* ignorieren */
        }
      }
      return defaults;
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
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = `${this.file}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store, DEFAULT_STATE, DEMO_WATCHLIST };
