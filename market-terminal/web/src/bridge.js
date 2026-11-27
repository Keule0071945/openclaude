'use strict';

/**
 * Browser-Brücke: stellt dieselbe `window.terminal`-Schnittstelle bereit wie der
 * Electron-Preload, betreibt den DataHub aber direkt im Browser (iPad/Safari).
 *
 * Datenquellen im Browser:
 *  - Binance (Krypto, Echtzeit per WebSocket)
 *  - Twelve Data (Aktien/Devisen, eigener Gratis-Schlüssel nötig)
 *  - Demo (simuliert, immer verfügbar)
 * Ist das Netz blockiert (z. B. in der Claude-Vorschau), startet automatisch der Demo-Modus.
 */
(function () {
  const require = window.__mtRequire;
  const { DataHub } = require('datahub');
  const http = require('http');
  const binance = require('binance');
  const demoProvider = require('demo');
  const twelve = require('twelvedata');
  const snapshot = require('snapshot');
  const { WebStore } = require('webstore');
  const { analyze } = require('recommend');
  const { scoreFundamentals, combine } = require('fundamental');
  const { chartOverlays } = require('live');
  const { parseSymbol } = require('symbols');
  const pro = require('procore');
  const { el } = window.MT.fmt;

  window.MT.providerLabels = { yahoo: 'Börse' };
  window.MT.features = { news: true, flows: true };

  const PREF_KEY = 'meridian-web-key';
  const MODE_KEY = 'meridian-web-mode';

  function storage() {
    try {
      const s = window.localStorage;
      const probe = '__mt_probe__';
      s.setItem(probe, '1');
      s.removeItem(probe);
      return s;
    } catch {
      return null;
    }
  }
  const ls = storage();
  const readPref = (k) => {
    try {
      return ls ? ls.getItem(k) || '' : '';
    } catch {
      return '';
    }
  };
  const writePref = (k, v) => {
    try {
      if (ls) {
        if (v) ls.setItem(k, v);
        else ls.removeItem(k);
      }
    } catch {
      /* ignorieren */
    }
  };

  // Browser: keine eigenen Header (vermeidet CORS-Preflight), Abbruch per Signal.
  http.setFetch((url, opts) => fetch(url, { signal: opts && opts.signal, cache: 'no-store' }));

  const listeners = new Map();
  function emit(channel, payload) {
    const set = listeners.get(channel);
    if (set) for (const fn of set) fn(payload);
  }

  const env = { demo: false, networkOk: false, snapshotOk: false, reason: '', info: null };

  /**
   * Aktien/Indizes/Devisen: echter Datensatz (Yahoo, via GitHub Actions); mit
   * Twelve-Data-Schlüssel zusätzlich laufende Kurse, Datensatz als Rückfall.
   */
  const stocks = {
    periodsPerYear: 252,
    streaming: false,
    async call(method, symbol, ...args) {
      if (twelve.hasApiKey()) {
        try {
          return await twelve[method](symbol, ...args);
        } catch (err) {
          if (!snapshot.has(symbol)) throw err;
        }
      }
      return snapshot[method](symbol, ...args);
    },
    fetchQuote(s) {
      return stocks.call('fetchQuote', s);
    },
    fetchDaily(s) {
      return stocks.call('fetchDaily', s);
    },
    fetchCandles(s, tf) {
      return stocks.call('fetchCandles', s, tf);
    },
    fetchNews(s) {
      return snapshot.fetchNews(s);
    },
    fetchFundamentals(s) {
      return snapshot.has(s) ? snapshot.fetchFundamentals(s) : null;
    },
  };

  const PRESET = [
    '^GDAXI', '^STOXX50E', '^GSPC', '^IXIC', 'SAP.DE', 'SIE.DE', 'RHM.DE', 'ALV.DE',
    'AAPL', 'NVDA', 'MSFT', 'TSLA', 'EURUSD=X', 'GC=F', 'BZ=F', '^TNX',
  ];
  let hub = null;

  async function probeNetwork() {
    try {
      await http.getJson('https://api.binance.com/api/v3/ping', { timeoutMs: 6000 });
      return true;
    } catch {
      return false;
    }
  }

  const ready = (async () => {
    const [netOk, info] = await Promise.all([
      probeNetwork(),
      snapshot.info().catch(() => null),
    ]);
    env.networkOk = netOk;
    env.info = info;
    env.snapshotOk = Boolean(info && info.count);
    const wantDemo = readPref(MODE_KEY) === 'demo';
    env.demo = wantDemo || (!env.networkOk && !env.snapshotOk);
    env.reason = wantDemo ? 'chosen' : env.demo ? 'blocked' : '';
    twelve.setApiKey(readPref(PREF_KEY));
    let preset;
    if (env.snapshotOk) {
      preset = PRESET.filter((s) => snapshot.has(s));
      preset.push(env.networkOk ? 'BIN:BTCUSDT' : 'BTC-USD');
      if (env.networkOk) preset.push('BIN:ETHUSDT');
    }
    const store = new WebStore(ls, { demo: env.demo, hasKey: twelve.hasApiKey(), watchlist: preset });
    hub = new DataHub({
      store,
      providers: { yahoo: stocks, binance, demo: demoProvider },
      streamFactories: {
        binance: (h) => new binance.BinanceStream(h),
        demo: (h) => new demoProvider.DemoStream(h),
      },
      // Schont das Gratis-Kontingent von Twelve Data (8 Abrufe/Minute).
      timing: { dailyRefreshMs: 30 * 60000, chartRefreshPollingMs: 5 * 60000 },
    });
    for (const ch of ['quote', 'analysis', 'chart', 'entry', 'watchlist', 'alerts', 'status', 'notice', 'alert', 'signal']) {
      hub.on(ch, (p) => emit(ch, p));
    }
    hub.start();
    if (env.snapshotOk) {
      // Universum regelmäßig neu laden; bei neuem Datenstand Oberfläche benachrichtigen.
      setInterval(async () => {
        try {
          const d = await snapshot.load();
          if (universeCache && d.generatedAt !== universeCache.generatedAt) {
            universeCache = null;
            emit('universe', await buildUniverse());
          }
        } catch {
          /* alter Stand bleibt */
        }
      }, 60000);
    }
    window.addEventListener('pagehide', () => hub.store.flush());
    renderModeBanner();
  })();

  async function withHub(fn) {
    await ready;
    return fn(hub);
  }

  // ------------------------------------------------------------ Universum (alle Werte des Datensatzes)

  let universeCache = null;

  async function buildUniverse() {
    if (universeCache) return universeCache;
    if (!env.snapshotOk) {
      universeCache = { generatedAt: null, source: null, groups: [], items: [] };
      return universeCache;
    }
    const d = await snapshot.load();
    const items = [];
    for (const g of d.groups || []) {
      for (const id of g.symbols) {
        const e = d.symbols[id];
        if (!e) continue;
        const daily = (e.daily || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
        const quote = await snapshot.fetchQuote(id);
        let analysis = null;
        try {
          const tech = analyze(daily, { periodsPerYear: pro.assetClass(id, g.name) === 'KRYPTO' ? 365 : 252 });
          analysis = combine(tech, e.fund && tech.ok ? scoreFundamentals(e.fund, tech.price) : null);
        } catch {
          analysis = null;
        }
        const intraday = ((e.tf && e.tf['1D']) || []).map((r) => r[4]);
        items.push({
          id,
          group: g.name,
          cls: pro.assetClass(id, g.name),
          region: pro.REGION[id] || null,
          name: quote.name || id,
          quote,
          fund: e.fund || null,
          analysis,
          perf: pro.perfStats(daily, quote.price),
          spark: intraday.length > 1 ? intraday : daily.slice(-30).map((c) => c.c),
          news: (e.news || []).map((n) => ({ ...n, symbol: id })),
        });
      }
    }
    universeCache = { generatedAt: d.generatedAt, source: d.source, groups: d.groups, items };
    return universeCache;
  }

  /** Kerzen + Overlays für ein Chartfenster, unabhängig vom aktiven Chart des DataHub. */
  async function candlesFor(id, timeframe) {
    const spec = parseSymbol(id);
    if (!spec) throw new Error(`Ungültiges Symbol: ${id}`);
    const provider = spec.provider === 'binance' ? binance : spec.provider === 'demo' ? demoProvider : stocks;
    const candles = await provider.fetchCandles(spec.symbol, timeframe);
    return { id: spec.id, timeframe, candles, overlays: chartOverlays(candles) };
  }

  window.terminal = {
    universe: () => ready.then(buildUniverse),
    candles: (id, tf) => ready.then(() => candlesFor(String(id), String(tf))),
    daily: (id) =>
      ready.then(async () => {
        const spec = parseSymbol(String(id));
        if (!spec) throw new Error(`Ungültiges Symbol: ${id}`);
        const provider = spec.provider === 'binance' ? binance : spec.provider === 'demo' ? demoProvider : stocks;
        return provider.fetchDaily(spec.symbol);
      }),
    env: () => ready.then(() => ({ ...env })),
    snapshot: () => withHub((h) => ({ ...h.snapshot(), demo: env.demo })),
    addSymbol: (input) => withHub((h) => h.addSymbol(String(input))),
    removeSymbol: (id) => withHub((h) => h.removeSymbol(String(id))),
    moveSymbol: (id, delta) => withHub((h) => h.moveSymbol(String(id), delta === -1 ? -1 : 1)),
    select: (id, timeframe) => withHub((h) => h.select(String(id), String(timeframe))),
    news: (id) => withHub((h) => h.getNews(String(id))),
    addAlert: (a) => withHub((h) => h.addAlert({ symbolId: String(a.symbolId), op: String(a.op), price: Number(a.price) })),
    removeAlert: (id) => withHub((h) => h.removeAlert(String(id))),
    clearTriggeredAlerts: () => withHub((h) => h.clearTriggeredAlerts()),
    updateSettings: (patch) => withHub((h) => h.updateSettings(patch)),
    openExternal: (url) => {
      try {
        const u = new URL(url);
        if (u.protocol === 'https:' || u.protocol === 'http:') window.open(u.toString(), '_blank', 'noopener');
      } catch {
        /* ignorieren */
      }
      return Promise.resolve();
    },
    on: (channel, fn) => {
      if (typeof fn !== 'function') return () => {};
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(fn);
      return () => listeners.get(channel).delete(fn);
    },
  };

  // ------------------------------------------------------------ Hinweisleiste & Einstellungen

  function standText() {
    if (!env.info) return '';
    return new Intl.DateTimeFormat('de-DE', {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(env.info.generatedAt));
  }

  function renderModeBanner() {
    const b = document.getElementById('mode-banner');
    if (!b) return;
    if (!env.demo && env.snapshotOk) {
      b.replaceChildren(
        el('b', { text: 'ECHTE KURSE' }),
        ` · ${env.info.count} Werte von ${env.info.source} · Datenstand ${standText()}. `,
        env.networkOk
          ? 'Neue Daten werden automatisch nachgeladen; Krypto (BTCUSDT …) läuft in Echtzeit. '
          : 'Schnappschuss ohne laufende Aktualisierung – Live-Version unter ⚙. ',
        document.getElementById('markets')
          ? el('button', { class: 'linkish', type: 'button', text: 'Alle Märkte ▸', onclick: openMarkets })
          : 'Befehl WEI, EQS oder HMAP zeigt alle Märkte.',
      );
      b.hidden = false;
      return;
    }
    if (env.reason === 'blocked') {
      b.replaceChildren(
        el('b', { text: 'DEMO-MODUS' }),
        ' – simulierte Kurse. Diese Umgebung lässt keine Verbindung zu Börsen-APIs zu. ',
        'Öffne die Live-Version im Safari, um echte Kurse zu sehen (Link unter ⚙).',
      );
      b.hidden = false;
    } else if (env.reason === 'chosen') {
      b.replaceChildren(el('b', { text: 'DEMO-MODUS' }), ' – simulierte Kurse. Umschalten unter ⚙ Einstellungen.');
      b.hidden = false;
    } else if (!twelve.hasApiKey()) {
      b.replaceChildren(
        el('b', { text: 'LIVE' }),
        ' – Krypto in Echtzeit. Für Aktien & Devisen einen kostenlosen Twelve-Data-Schlüssel unter ⚙ eintragen.',
      );
      b.hidden = false;
    } else {
      b.hidden = true;
    }
  }

  const LIVE_URL = window.MT.liveUrl || '';

  function openSettings() {
    const ov = document.getElementById('settings');
    const keyInput = el('input', {
      id: 'td-key',
      type: 'password',
      autocomplete: 'off',
      placeholder: 'API-Schlüssel',
      value: readPref(PREF_KEY),
    });
    const msg = el('div', { class: 'set-msg' });
    const live = !env.demo;
    const modeBtn = el('button', {
      class: 'btn',
      type: 'button',
      text: live ? 'Zu Demo wechseln' : 'Zu Live-Daten wechseln',
      disabled: !env.networkOk && !live ? true : undefined,
      onclick: () => {
        writePref(MODE_KEY, live ? 'demo' : '');
        location.reload();
      },
    });
    ov.querySelector('.set-body').replaceChildren(
      el('div', { class: 'help-title', text: 'EINSTELLUNGEN' }),
      el(
        'section',
        { class: 'set-sec' },
        el('div', { class: 'section-title', text: 'MODUS' }),
        el('p', {
          text: env.demo
            ? env.networkOk
              ? 'Demo (simulierte Kurse).'
              : 'Demo – Börsen-APIs sind in dieser Ansicht gesperrt.'
            : 'Live: Krypto per Binance-Stream, Aktien über Twelve Data.',
        }),
        modeBtn,
        !env.networkOk && LIVE_URL
          ? el(
              'p',
              null,
              'Live-Version: ',
              el('a', { href: LIVE_URL, target: '_blank', rel: 'noopener', text: 'im Browser öffnen' }),
              el('div', { class: 'f-note', text: LIVE_URL }),
            )
          : null,
      ),
      el(
        'section',
        { class: 'set-sec' },
        el('div', { class: 'section-title', text: 'AKTIEN & DEVISEN (TWELVE DATA)' }),
        el('p', {
          class: 'muted',
          text: 'Kostenlos unter twelvedata.com registrieren und den Schlüssel hier eintragen. Er bleibt nur auf diesem Gerät gespeichert. Gratis-Tarif: 8 Abrufe pro Minute, 800 pro Tag – das Abfrageintervall steht daher auf 60 Sekunden.',
        }),
        el(
          'form',
          {
            class: 'alert-form',
            onsubmit: (ev) => {
              ev.preventDefault();
              writePref(PREF_KEY, keyInput.value.trim());
              msg.textContent = 'Gespeichert – Terminal wird neu geladen …';
              setTimeout(() => location.reload(), 400);
            },
          },
          keyInput,
          el('button', { class: 'btn', type: 'submit', text: 'Speichern' }),
        ),
        msg,
      ),
      el('button', { class: 'btn', type: 'button', text: 'Schließen', onclick: () => (ov.hidden = true) }),
    );
    ov.hidden = false;
  }

  // ------------------------------------------------------------ Marktübersicht

  function runCommand(text) {
    const input = document.getElementById('cmd');
    input.value = text;
    document.getElementById('cmd-form').requestSubmit();
  }

  async function openMarkets() {
    const ov = document.getElementById('markets');
    const body = ov.querySelector('.set-body');
    body.replaceChildren(el('div', { class: 'help-title', text: 'MÄRKTE' }), el('div', { class: 'muted', text: 'Lade …' }));
    ov.hidden = false;
    let info;
    try {
      info = await snapshot.info();
    } catch (err) {
      body.replaceChildren(el('div', { class: 'help-title', text: 'MÄRKTE' }), el('p', { text: err.message }));
      return;
    }
    const { fmt } = window.MT;
    const groups = [];
    for (const g of info.groups) {
      const rows = [];
      for (const s of g.symbols) {
        let q;
        try {
          q = await snapshot.fetchQuote(s);
        } catch {
          continue;
        }
        const cls = q.changePct > 0 ? 'up' : q.changePct < 0 ? 'down' : '';
        rows.push(
          el(
            'div',
            { class: 'mkt-row' },
            el(
              'button',
              {
                class: 'mkt-main',
                type: 'button',
                onclick: () => {
                  ov.hidden = true;
                  runCommand(s);
                },
              },
              el('span', { class: 'mkt-sym', text: s }),
              el('span', { class: 'mkt-name', text: q.name || '' }),
              el('span', { class: 'num', text: fmt.price(q.price) }),
              el('span', { class: `num ${cls}`, text: fmt.pct(q.changePct) }),
            ),
            el('button', {
              class: 'icon-btn',
              type: 'button',
              title: 'Zur Watchlist',
              'aria-label': `${s} zur Watchlist`,
              text: '+',
              onclick: () => runCommand(`ADD ${s}`),
            }),
          ),
        );
      }
      if (rows.length) groups.push(el('section', { class: 'set-sec' }, el('div', { class: 'section-title', text: g.name.toUpperCase() }), ...rows));
    }
    body.replaceChildren(
      el('div', { class: 'help-title', text: 'MÄRKTE' }),
      el('div', { class: 'f-note', text: `Datenstand ${standText()} · ${info.source}` }),
      ...groups,
      el('button', { class: 'btn', type: 'button', text: 'Schließen', onclick: () => (ov.hidden = true) }),
    );
  }

  // Elemente der klassischen Oberfläche sind in der Profi-Oberfläche nicht vorhanden.
  const on = (id, ev, fn) => {
    const node = document.getElementById(id);
    if (node) node.addEventListener(ev, fn);
  };
  on('markets-btn', 'click', openMarkets);
  on('markets', 'click', (e) => {
    if (e.target.id === 'markets') e.currentTarget.hidden = true;
  });
  on('settings-btn', 'click', openSettings);
  on('help-btn', 'click', () => {
    document.getElementById('help').classList.remove('hidden');
  });
  on('settings', 'click', (e) => {
    if (e.target.id === 'settings') e.currentTarget.hidden = true;
  });
})();
