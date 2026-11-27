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
  const { WebStore } = require('webstore');
  const { el } = window.MT.fmt;

  window.MT.providerLabels = { yahoo: 'Twelve Data' };
  window.MT.features = { news: false };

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

  const env = { demo: false, networkOk: false, reason: '' };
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
    env.networkOk = await probeNetwork();
    const wantDemo = readPref(MODE_KEY) === 'demo';
    env.demo = wantDemo || !env.networkOk;
    env.reason = !env.networkOk ? 'blocked' : wantDemo ? 'chosen' : '';
    twelve.setApiKey(readPref(PREF_KEY));
    const store = new WebStore(ls, { demo: env.demo, hasKey: twelve.hasApiKey() });
    hub = new DataHub({
      store,
      providers: { yahoo: twelve, binance, demo: demoProvider },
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
    window.addEventListener('pagehide', () => hub.store.flush());
    renderModeBanner();
  })();

  async function withHub(fn) {
    await ready;
    return fn(hub);
  }

  window.terminal = {
    snapshot: () => withHub((h) => ({ ...h.snapshot(), demo: env.demo })),
    addSymbol: (input) => withHub((h) => h.addSymbol(String(input))),
    removeSymbol: (id) => withHub((h) => h.removeSymbol(String(id))),
    moveSymbol: (id, delta) => withHub((h) => h.moveSymbol(String(id), delta === -1 ? -1 : 1)),
    select: (id, timeframe) => withHub((h) => h.select(String(id), String(timeframe))),
    news: () => Promise.resolve([]),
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

  function renderModeBanner() {
    const b = document.getElementById('mode-banner');
    if (!b) return;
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

  document.getElementById('settings-btn').addEventListener('click', openSettings);
  document.getElementById('help-btn').addEventListener('click', () => {
    document.getElementById('help').classList.remove('hidden');
  });
  document.getElementById('settings').addEventListener('click', (e) => {
    if (e.target.id === 'settings') e.currentTarget.hidden = true;
  });
})();
