'use strict';

/**
 * Meridian Terminal – Profi-Oberfläche: bis zu vier verknüpfte Fenster,
 * Funktionscodes mit Autovervollständigung, Laufband, Funktionstasten.
 */
(function () {
  const { fmt } = window.MT;
  const { el } = fmt;
  const api = window.terminal;
  const core = window.__mtRequire('procore');
  const F = window.MT.proFunctions;
  const shortName = window.MT.proShortName;
  const $ = (id) => document.getElementById(id);

  const UI_KEY = 'meridian-pro-ui-v1';
  const PAPER_KEY = 'meridian-paper-v1';
  const PAPER = window.__mtRequire('paper');
  const DEFAULT_PANELS = [
    { fn: 'MON', tf: '6M' },
    { fn: 'GP', tf: '6M' },
    { fn: 'VOTUM', tf: '6M' },
    { fn: 'WEI', tf: '6M' },
  ];

  const state = {
    u: { items: [], groups: [] },
    byId: new Map(),
    live: new Map(), // id → neuester Kurs aus dem DataHub (Watchlist, Krypto-Stream)
    hub: new Map(), // id → Watchlist-Eintrag des DataHub
    watch: [],
    alerts: [],
    signalLog: [],
    env: {},
    sec: null,
    focus: 1,
    layout: 4,
    maxFrom: null,
    panels: DEFAULT_PANELS.map((p) => ({ ...p, ui: {} })),
    watchEntries() {
      return state.watch
        .map((id) => {
          const it = state.byId.get(id);
          if (it) return it;
          const h = state.hub.get(id);
          if (!h) return null;
          return { id, cls: core.assetClass(id), name: (h.quote && h.quote.name) || h.display, quote: h.quote, analysis: h.analysis, fund: h.fund, perf: {}, spark: [], news: [] };
        })
        .filter(Boolean);
    },
  };

  // ================================================================ Übungsdepot

  function loadPaper() {
    try {
      const raw = JSON.parse(localStorage.getItem(PAPER_KEY) || 'null');
      if (raw && raw.v === 1 && Array.isArray(raw.positions) && Array.isArray(raw.history) && typeof raw.cash === 'number') return raw;
    } catch {
      /* neu anlegen */
    }
    return PAPER.create();
  }
  function savePaper() {
    try {
      localStorage.setItem(PAPER_KEY, JSON.stringify(state.paper));
    } catch {
      /* privat/gesperrt: Depot gilt nur für diese Sitzung */
    }
  }
  function quoteFor(id) {
    return state.live.get(id) || (state.byId.get(id) || {}).quote || (state.hub.get(id) || {}).quote || null;
  }
  function fxRates() {
    const quotes = {};
    for (const it of state.u.items) if (it.cls === 'DEVISE') quotes[it.id] = quoteFor(it.id);
    const r = core.eurRates(quotes);
    if (r.USD) {
      r.USDT = r.USD; // Stablecoins ≈ US-Dollar
      r.USDC = r.USD;
      r.FDUSD = r.USD;
    }
    return r;
  }
  state.paper = loadPaper();
  state.paperView = () => {
    const priceOf = (id) => {
      const q = quoteFor(id);
      return q && q.price > 0 ? q.price : null;
    };
    const m = PAPER.mark(state.paper, priceOf, fxRates());
    if (m.liquidated.length) {
      state.paper = m.state;
      savePaper();
      for (const p of m.liquidated) toast(`LIQUIDIERT: ${p.id} ${p.side > 0 ? 'LONG' : 'SHORT'} ${p.leverage}× bei ${fmt.price(p.liq)}`, 'err');
    }
    return m;
  };
  state.paperClose = (key) => {
    const pos = state.paper.positions.find((p) => p.key === key);
    if (!pos) return;
    const q = quoteFor(pos.id);
    const r = PAPER.closePosition(state.paper, key, q && q.price, fxRates());
    if (r.error) return toast(r.error, 'err');
    state.paper = r.state;
    savePaper();
    const last = state.paper.history[state.paper.history.length - 1];
    toast(`${pos.id} geschlossen: ${last.pnl >= 0 ? '+' : ''}${fmt.price(last.pnl, 2)} €`, last.pnl >= 0 ? 'ok' : 'err');
    renderFn('PORT');
  };
  state.paperReset = () => {
    state.paper = PAPER.create();
    savePaper();
    toast('Übungsdepot zurückgesetzt (10.000 €)', 'ok');
    renderFn('PORT');
  };
  function renderFn(code) {
    state.panels.forEach((p, i) => {
      if (p.fn === code && !panelEls[i].root.hidden) renderPanel(i);
    });
  }

  function loadUi() {
    try {
      const raw = JSON.parse(localStorage.getItem(UI_KEY) || 'null');
      if (!raw) return;
      if ([1, 2, 4].includes(raw.layout)) state.layout = raw.layout;
      if (Number.isInteger(raw.focus) && raw.focus >= 0 && raw.focus < 4) state.focus = raw.focus;
      if (Array.isArray(raw.panels) && raw.panels.length === 4) {
        state.panels = raw.panels.map((p, i) => ({
          fn: core.FN[p.fn] ? p.fn : DEFAULT_PANELS[i].fn,
          tf: core.TIMEFRAMES.includes(p.tf) ? p.tf : '6M',
          ui: {},
        }));
      }
      if (typeof raw.sec === 'string') state.sec = raw.sec;
    } catch {
      /* Standard-Aufbau */
    }
  }

  function saveUi() {
    try {
      localStorage.setItem(
        UI_KEY,
        JSON.stringify({ layout: state.layout, focus: state.focus, sec: state.sec, panels: state.panels.map((p) => ({ fn: p.fn, tf: p.tf })) }),
      );
    } catch {
      /* privat/gesperrt */
    }
  }

  // ================================================================ Meldungen

  function toast(text, kind = '') {
    const t = el('div', { class: `toast ${kind}`, text });
    $('toasts').append(t);
    setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3500);
    while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
  }

  let statusMsg = '';
  function status(text) {
    statusMsg = text || '';
    renderStatus();
  }

  // ================================================================ Fenster

  const work = $('work');
  const panelEls = state.panels.map((_, i) => {
    const title = el('div', { class: 'ptitle' });
    const tools = el('div', { class: 'ptools', hidden: true });
    const body = el('div', { class: 'pbody' });
    const root = el('section', { class: 'panel', 'aria-label': `Fenster ${i + 1}` }, title, tools, body);
    root.addEventListener('pointerdown', () => {
      if (state.focus !== i) setFocus(i);
    });
    work.append(root);
    return { root, title, tools, body };
  });

  function itemFor(id) {
    if (!id) return null;
    const it = state.byId.get(id);
    if (it) return it;
    const w = state.watchEntries().find((x) => x.id === id);
    return w || null;
  }

  function renderPanel(i) {
    const p = state.panels[i];
    const pe = panelEls[i];
    const fnDef = core.FN[p.fn];
    const item = fnDef.scope === 'sec' ? itemFor(state.sec) : null;
    const scroll = pe.body.scrollTop;

    // Titelzeile
    const secLabel = item ? `${item.id.replace(/^BIN:/, '')} · ${shortName(item)}` : '';
    pe.title.replaceChildren(
      el('span', { class: 'pn', text: String(i + 1) }),
      el('span', { class: 'pt' }, `${p.fn} ${fnDef.name}`, secLabel ? el('span', { class: 'pc', text: `  ${secLabel}` }) : null),
      el('button', {
        class: 'pbtn',
        title: state.layout === 1 ? 'Alle Fenster' : 'Vergrößern',
        'aria-label': state.layout === 1 ? 'Alle Fenster zeigen' : 'Fenster vergrößern',
        text: state.layout === 1 ? '⊞' : '⛶',
        onclick: (ev) => {
          ev.stopPropagation();
          toggleMax(i);
        },
      }),
    );

    // Werkzeugleiste (von der Funktion gefüllt)
    let toolsUsed = false;
    const ctx = {
      panel: p,
      item,
      state,
      api,
      core,
      setSec,
      status,
      rerender: () => renderPanel(i),
      tools: (...nodes) => {
        toolsUsed = true;
        pe.tools.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined && n !== false));
      },
    };

    let nodes;
    if (fnDef.scope === 'sec' && !item) {
      nodes = [el('div', { class: 'empty', text: 'Kein Wert gewählt. Wert eintippen (z. B. SAP) oder in einer Tabelle antippen.' })];
    } else {
      try {
        nodes = F[p.fn](ctx);
      } catch (err) {
        nodes = [el('div', { class: 'empty', text: `Fehler in ${p.fn}: ${err.message}` })];
      }
    }
    pe.tools.hidden = !toolsUsed;
    if (!toolsUsed) pe.tools.replaceChildren();
    pe.body.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined && n !== false));
    pe.body.scrollTop = scroll;
    pe.root.classList.toggle('focus', state.focus === i);
  }

  function renderAll() {
    for (let i = 0; i < 4; i++) {
      const visible = state.layout === 4 || (state.layout === 2 ? isVisible2(i) : i === state.focus);
      panelEls[i].root.hidden = !visible;
      if (visible) renderPanel(i);
    }
    work.className = `work l${state.layout}`;
    renderKeys();
    renderCmdSec();
    renderStatus();
    renderLayoutButtons();
  }

  // Bei 2 Fenstern: das fokussierte und sein Partner (1+2 oder 3+4)
  function isVisible2(i) {
    const pair = state.focus < 2 ? [0, 1] : [2, 3];
    return pair.includes(i);
  }

  function renderSecPanels() {
    state.panels.forEach((p, i) => {
      if (core.FN[p.fn].scope === 'sec' && !panelEls[i].root.hidden) renderPanel(i);
      else if (!panelEls[i].root.hidden) {
        // Markt-Tabellen: Markierung der Auswahl aktualisieren
        renderPanel(i);
      }
    });
    renderCmdSec();
  }

  function setFocus(i) {
    state.focus = i;
    panelEls.forEach((pe, k) => pe.root.classList.toggle('focus', k === i));
    renderKeys();
    saveUi();
  }

  function setSec(id) {
    if (!id || id === state.sec) {
      if (id && state.layout === 1 && core.FN[state.panels[state.focus].fn].scope === 'mkt') setFn('DES');
      return;
    }
    state.sec = id;
    saveUi();
    // In der Einzelansicht wechselt eine Markt-Tabelle auf die Beschreibung des Wertes.
    if (state.layout === 1 && core.FN[state.panels[state.focus].fn].scope === 'mkt') {
      state.panels[state.focus].fn = 'DES';
    }
    renderSecPanels();
  }

  function setFn(fn, tf) {
    const p = state.panels[state.focus];
    if (p.fn !== fn) p.ui = {};
    p.fn = fn;
    if (tf) p.tf = tf;
    saveUi();
    renderPanel(state.focus);
    renderKeys();
  }

  function setLayout(n) {
    state.layout = n;
    state.maxFrom = null;
    saveUi();
    renderAll();
  }

  function toggleMax(i) {
    if (state.layout === 1) {
      state.layout = state.maxFrom || 4;
      state.maxFrom = null;
    } else {
      state.maxFrom = state.layout;
      state.layout = 1;
    }
    state.focus = i;
    saveUi();
    renderAll();
  }

  // ================================================================ Kopf: Uhren, Layout, Befehlszeile

  const CLOCKS = [
    ['NEW YORK', 'America/New_York'],
    ['FRANKFURT', 'Europe/Berlin'],
    ['LONDON', 'Europe/London'],
    ['TOKIO', 'Asia/Tokyo'],
  ];
  const clockNodes = CLOCKS.map(([city, tz]) => {
    const f = new Intl.DateTimeFormat('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const span = el('span');
    $('clocks').append(el('div', { class: 'clock' }, el('b', { text: city }), span));
    return { f, span };
  });
  const tick = () => {
    const now = new Date();
    for (const c of clockNodes) c.span.textContent = c.f.format(now);
  };
  tick();
  setInterval(tick, 1000);

  function renderLayoutButtons() {
    for (const n of [1, 2, 4]) $(`lay-${n}`).classList.toggle('on', state.layout === n);
  }
  for (const n of [1, 2, 4]) $(`lay-${n}`).addEventListener('click', () => setLayout(n));

  function renderCmdSec() {
    const it = itemFor(state.sec);
    $('cmd-sec').textContent = it ? `${it.id.replace(/^BIN:/, '')} ${it.cls}` : 'KEIN WERT';
  }

  const input = $('cmd');
  const sugBox = $('suggest');
  let sugList = [];
  let sugIdx = -1;

  function renderSuggest() {
    sugList = core.suggest(input.value, [...state.byId.values(), ...state.watchEntries().filter((w) => !state.byId.has(w.id))]);
    sugIdx = sugList.length ? 0 : -1;
    if (!sugList.length) {
      sugBox.hidden = true;
      return;
    }
    sugBox.replaceChildren(
      ...sugList.map((s, i) =>
        el(
          'button',
          {
            class: `sg ${i === sugIdx ? 'on' : ''}`,
            type: 'button',
            onpointerdown: (ev) => ev.preventDefault(),
            onclick: () => applySuggestion(i),
          },
          el('span', { class: `k ${s.kind === 'sec' ? 'sec' : ''}`, text: s.kind === 'sec' ? 'WERT' : 'FKT' }),
          el('span', { class: 'v', text: s.label.replace(/^BIN:/, '') }),
          el('span', { class: 'd', text: s.detail }),
        ),
      ),
    );
    sugBox.hidden = false;
  }

  function markSuggest() {
    [...sugBox.children].forEach((c, i) => c.classList.toggle('on', i === sugIdx));
  }

  function applySuggestion(i) {
    const s = sugList[i];
    if (!s) return;
    const parts = input.value.trim().split(/\s+/);
    parts[parts.length - 1] = s.value;
    input.value = `${parts.join(' ')} `;
    sugBox.hidden = true;
    // Ein vollständiger Befehl wird sofort ausgeführt
    submit();
  }

  input.addEventListener('input', renderSuggest);
  input.addEventListener('blur', () => setTimeout(() => (sugBox.hidden = true), 150));
  input.addEventListener('keydown', (ev) => {
    if (!sugBox.hidden && sugList.length) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        sugIdx = (sugIdx + (ev.key === 'ArrowDown' ? 1 : -1) + sugList.length) % sugList.length;
        markSuggest();
        return;
      }
      if (ev.key === 'Tab') {
        ev.preventDefault();
        applySuggestion(Math.max(0, sugIdx));
        return;
      }
    }
    if (ev.key === 'Escape') {
      input.value = '';
      sugBox.hidden = true;
      input.blur();
    }
  });

  $('cmd-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    submit();
  });

  function submit() {
    const text = input.value;
    input.value = '';
    sugBox.hidden = true;
    run(text).catch((err) => toast(err.message, 'err'));
  }

  async function run(text) {
    const ids = new Set([...state.byId.keys(), ...state.watch]);
    const names = Object.fromEntries([...state.byId.values()].map((x) => [x.id, x.name]));
    const c = core.parseCommand(text, ids, names);
    switch (c.type) {
      case 'none':
        return;
      case 'error':
        return toast(c.message, 'err');
      case 'focus':
        if (state.layout !== 4 && !(state.layout === 2 && isVisible2(c.panel))) state.layout = 4;
        setFocus(c.panel);
        return renderAll();
      case 'layout':
        return setLayout(c.n);
      case 'add': {
        const target = c.target || state.sec;
        if (!target) return toast('ADD: Wert angeben', 'err');
        const id = core.resolveSecurity(target, ids, names) || target;
        const snap = await api.addSymbol(id);
        toast(`${snap.display} zur Watchlist hinzugefügt`, 'ok');
        return;
      }
      case 'del': {
        const id = c.target ? core.resolveSecurity(c.target, ids, names) || c.target : state.sec;
        if (!id || !state.watch.includes(id)) return toast(`${id || 'Wert'} ist nicht in der Watchlist`, 'err');
        await api.removeSymbol(id);
        return toast(`${id} entfernt`, 'ok');
      }
      case 'alert': {
        const id = c.target || state.sec;
        if (!id) return toast('ALERT: Wert angeben', 'err');
        await api.addAlert({ symbolId: id, op: c.op, price: c.price });
        toast(`Alarm: ${id} ${c.op === '>=' ? '≥' : '≤'} ${fmt.price(c.price)}`, 'ok');
        return;
      }
      case 'trade': {
        const id = c.sec || state.sec;
        if (!id) return toast('Wert angeben, z. B. BUY SAP 10 X3', 'err');
        const q = quoteFor(id);
        if (!q || !(q.price > 0)) return toast(`Kein Kurs für ${id}`, 'err');
        const fx = fxRates();
        const ccy = q.currency || 'EUR';
        const rate = ccy === 'EUR' ? 1 : fx[ccy];
        // Betrag in € = Einsatz (Margin); Nominal = Einsatz × Hebel
        const qty = c.qty || (rate ? (c.amount * c.lev * rate) / q.price : null);
        if (!(qty > 0)) return toast(`Kein Wechselkurs für ${ccy}`, 'err');
        const r = PAPER.open(state.paper, { id, side: c.side, qty, price: q.price, currency: ccy, leverage: c.lev }, fx);
        if (r.error) return toast(r.error, 'err');
        state.paper = r.state;
        savePaper();
        const pos = state.paper.positions[state.paper.positions.length - 1];
        toast(`${c.side > 0 ? 'LONG' : 'SHORT'} ${id} ${c.lev}× · ${qty >= 10 ? Math.round(qty) : qty.toFixed(4)} Stück zu ${fmt.price(q.price)} · Liquidation ${fmt.price(pos.liq)}`, 'ok');
        if (!state.panels.some((p, i) => p.fn === 'PORT' && !panelEls[i].root.hidden)) setFn('PORT');
        else renderFn('PORT');
        return;
      }
      case 'close': {
        const targets = c.all ? state.paper.positions : state.paper.positions.filter((p) => p.id === (c.sec || state.sec));
        if (!targets.length) return toast('Keine passende offene Position', 'err');
        for (const p of [...targets]) state.paperClose(p.key);
        return;
      }
      case 'resetPaper':
        return state.paperReset();
      case 'poll': {
        const s = await api.updateSettings({ pollSeconds: c.seconds });
        return toast(`Abfrageintervall ${s.pollSeconds} s`, 'ok');
      }
      case 'go': {
        if (c.fn && core.FN[c.fn].scope === 'sec' && !c.sec && !state.sec) return toast('Erst einen Wert wählen, z. B. SAP', 'err');
        if (c.sec) {
          state.sec = c.sec;
          if (!itemFor(c.sec)) {
            // Wert außerhalb des Datensatzes (z. B. Krypto-Stream): in die Watchlist holen
            try {
              await api.addSymbol(c.sec);
            } catch (err) {
              return toast(err.message, 'err');
            }
          }
        }
        if (c.fn) {
          const p = state.panels[state.focus];
          if (p.fn !== c.fn) p.ui = {};
          p.fn = c.fn;
          if (c.tf) p.tf = c.tf;
        } else if (c.sec && state.layout === 1 && core.FN[state.panels[state.focus].fn].scope === 'mkt') {
          state.panels[state.focus].fn = 'DES';
        }
        saveUi();
        renderAll();
        return;
      }
      default:
        return;
    }
  }

  // Tippen außerhalb von Eingabefeldern startet die Befehlszeile
  document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (/^[1-4]$/.test(ev.key)) {
      ev.preventDefault();
      setFocus(Number(ev.key) - 1);
      if (state.layout !== 4) renderAll();
      return;
    }
    if (ev.key === '/' || (ev.key.length === 1 && /[a-z^]/i.test(ev.key))) input.focus();
  });

  // ================================================================ Funktionstasten

  const SEC_KEYS = ['DES', 'GP', 'VOTUM', 'BT', 'RISK', 'FA', 'ANR', 'INS', 'GOV', 'DEAL', 'RV', 'CN'];
  const MKT_KEYS = ['OPP', 'BTX', 'PORT', 'WEI', 'MOV', 'HMAP', 'EQS', 'SIGS', 'ERN', 'FX', 'CMDTY', 'ZINS', 'KRYPTO', 'TOP', 'MON', 'ALRT', 'HELP'];

  function renderKeys() {
    const cur = state.panels[state.focus].fn;
    const mk = (code, cls) =>
      el('button', {
        class: `key ${cls} ${code === cur ? 'on' : ''}`,
        text: code,
        title: `${core.FN[code].name} – ${core.FN[code].desc}`,
        onclick: () => {
          if (core.FN[code].scope === 'sec' && !state.sec) return toast('Erst einen Wert wählen, z. B. SAP', 'err');
          setFn(code);
        },
      });
    $('keys').replaceChildren(...SEC_KEYS.map((c) => mk(c, 'fn')), el('span', { class: 'key-sep' }), ...MKT_KEYS.map((c) => mk(c, 'mkt')));
  }

  // ================================================================ Laufband

  const TAPE = ['^GDAXI', '^STOXX50E', '^GSPC', '^DJI', '^IXIC', '^VIX', '^FTSE', '^N225', '^HSI', 'EURUSD=X', 'GBPUSD=X', 'USDJPY=X', 'GC=F', 'CL=F', 'BZ=F', '^TNX', 'BTC-USD', 'ETH-USD'];

  function renderTape() {
    const items = TAPE.map((id) => state.byId.get(id)).filter(Boolean);
    const mk = () =>
      items.map((it) => {
        const q = state.live.get(it.id) || it.quote || {};
        const up = (q.changePct || 0) >= 0;
        return el(
          'span',
          { class: 'tape-item', onclick: () => setSec(it.id) },
          el('b', { text: shortName(it).toUpperCase() }),
          el('span', { class: 'p', text: it.cls === 'ZINS' ? `${fmt.price(q.price, 3)} %` : fmt.price(q.price) }),
          el('span', { class: up ? 'up' : 'down', text: `${up ? '▲' : '▼'} ${fmt.pct(q.changePct)}` }),
        );
      });
    // Doppelt für die nahtlose Endlosschleife
    $('tape').replaceChildren(...mk(), ...mk());
  }

  // ================================================================ Statuszeile

  function renderStatus() {
    const u = state.u;
    const env = state.env;
    const mode = env.demo ? 'DEMO' : env.snapshotOk ? 'ECHTE DATEN' : 'LIVE';
    $('status').replaceChildren(
      el('span', null, el('span', { class: 'dot' }), mode),
      u.generatedAt ? el('span', { text: `Datenstand ${fmt.time(u.generatedAt, 'dateTime')} · ${u.items.length} Werte · ${u.source || ''}` }) : null,
      el('span', { text: `Fenster ${state.focus + 1} aktiv` }),
      el('span', { class: 'msg', text: statusMsg }),
      el('span', { text: 'Tippen = Befehl · 1–4 Fenster · HELP' }),
    );
  }

  // ================================================================ Daten

  function applyUniverse(u) {
    state.u = u;
    state.byId = new Map(u.items.map((x) => [x.id, x]));
    if (!state.sec || !itemFor(state.sec)) state.sec = state.byId.has('SAP.DE') ? 'SAP.DE' : (u.items[0] && u.items[0].id) || state.watch[0] || null;
    renderTape();
  }

  let quoteTimer = null;
  function scheduleQuoteRender() {
    if (quoteTimer) return;
    quoteTimer = setTimeout(() => {
      quoteTimer = null;
      renderTape();
      state.panels.forEach((p, i) => {
        if (panelEls[i].root.hidden) return;
        // Chart-Fenster nicht bei jedem Tick neu aufbauen
        if (p.fn === 'GP') return;
        if (p.fn === 'MON' || p.fn === 'KRYPTO' || p.fn === 'PORT' || (core.FN[p.fn].scope === 'sec' && state.live.has(state.sec))) renderPanel(i);
      });
    }, 1500);
  }

  api.on('quote', ({ id, quote }) => {
    state.live.set(id, quote);
    const h = state.hub.get(id);
    if (h) h.quote = quote;
    scheduleQuoteRender();
  });
  api.on('analysis', ({ id, analysis }) => {
    const h = state.hub.get(id);
    if (h) h.analysis = analysis;
    // Live-Analyse (Watchlist) übernimmt das Universum nicht – dessen Votum basiert auf dem Datensatz.
    if (!state.byId.has(id)) scheduleQuoteRender();
  });
  api.on('entry', (snap) => {
    if (state.hub.has(snap.id)) Object.assign(state.hub.get(snap.id), snap);
  });
  api.on('watchlist', (list) => {
    for (const s of list) state.hub.set(s.id, { ...(state.hub.get(s.id) || {}), ...s });
    state.watch = list.map((s) => s.id);
    state.panels.forEach((p, i) => {
      if (p.fn === 'MON' && !panelEls[i].root.hidden) renderPanel(i);
    });
  });
  api.on('alerts', (alerts) => {
    state.alerts = alerts;
    state.panels.forEach((p, i) => {
      if (p.fn === 'ALRT' && !panelEls[i].root.hidden) renderPanel(i);
    });
  });
  api.on('alert', (a) => toast(`🔔 ${a.display}: ${fmt.price(a.triggerPrice)} ${a.op === '>=' ? '≥' : '≤'} ${fmt.price(a.price)}`, 'ok'));
  api.on('signal', (s) => {
    state.signalLog.push(s);
    toast(`Signalwechsel ${s.display}: ${s.from} → ${s.to}`);
  });
  api.on('universe', (u) => {
    applyUniverse(u);
    renderAll();
    status('Neuer Datenstand geladen');
  });
  api.on('notice', (n) => status(n.text));

  async function init() {
    loadUi();
    renderAll(); // Gerüst sofort
    const [snap, u, env] = await Promise.all([api.snapshot(), api.universe(), api.env()]);
    state.env = env;
    state.alerts = snap.alerts;
    state.signalLog = snap.signalLog;
    for (const s of snap.watchlist) state.hub.set(s.id, s);
    state.watch = snap.watchlist.map((s) => s.id);
    applyUniverse(u);
    if (!u.items.length) {
      // Demo oder ohne Datensatz: Watchlist ist das Universum
      if (!state.sec || !itemFor(state.sec)) state.sec = state.watch[0] || null;
      state.panels.forEach((p, i) => {
        if (['WEI', 'HMAP', 'EQS', 'FX', 'CMDTY', 'ZINS', 'ERN', 'TOP', 'MOV', 'SIGS'].includes(p.fn)) p.fn = i === 3 ? 'HELP' : 'MON';
      });
    }
    renderAll();
  }

  init().catch((err) => toast(`Start fehlgeschlagen: ${err.message}`, 'err'));
})();
