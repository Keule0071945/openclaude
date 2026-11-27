'use strict';

(function () {
  const { fmt, Chart } = window.MT;
  const { el } = fmt;
  const api = window.terminal;
  const $ = (id) => document.getElementById(id);

  const TF_LABELS = { '1D': '1T', '5D': '5T', '1M': '1M', '6M': '6M', '1Y': '1J', '5Y': '5J' };
  const PROVIDER_LABEL = { yahoo: 'Yahoo', binance: 'Binance', demo: 'Demo', ...(window.MT.providerLabels || {}) };

  const NEWS_ENABLED = !(window.MT.features && window.MT.features.news === false);
  const FLOWS_ENABLED = Boolean(window.MT.features && window.MT.features.flows);
  if (FLOWS_ENABLED) {
    const tabs = document.getElementById('tabs');
    const b = document.createElement('button');
    b.className = 'tab';
    b.dataset.tab = 'flows';
    b.textContent = 'FLÜSSE';
    tabs.insertBefore(b, tabs.firstChild);
  }
  if (!NEWS_ENABLED) {
    const b = document.querySelector('.tab[data-tab="news"]');
    if (b) b.remove();
  }

  const state = {
    watch: [],
    entries: new Map(),
    alerts: [],
    signalLog: [],
    settings: {},
    streams: {},
    timeframes: [],
    activeId: null,
    timeframe: '6M',
    tab: NEWS_ENABLED ? 'news' : 'alerts',
    news: { id: null, items: [], loading: false, error: null },
    lastPrice: new Map(),
    demo: false,
    history: [],
    historyIdx: -1,
    loadingChart: false,
    chartError: null,
  };

  const chart = new Chart($('chart'));
  const chartStatus = el('div', { class: 'chart-status hidden' });
  $('chart').append(chartStatus);

  // ================================================================ Hilfen

  function toast(title, body, kind = '') {
    const t = el('div', { class: `toast ${kind}` }, el('div', { class: 'toast-title', text: title }), body ? el('div', { text: body }) : null);
    $('toasts').append(t);
    setTimeout(() => t.remove(), kind === 'error' ? 7000 : 5000);
    while ($('toasts').children.length > 5) $('toasts').firstChild.remove();
  }

  function status(text) {
    $('status-msg').textContent = text || '';
  }

  function entry(id) {
    return state.entries.get(id);
  }

  function upsertEntry(snap) {
    const prev = state.entries.get(snap.id) || {};
    state.entries.set(snap.id, { ...prev, ...snap });
  }

  function changeClass(x) {
    return typeof x === 'number' && x > 0 ? 'up' : typeof x === 'number' && x < 0 ? 'down' : '';
  }

  function parsePrice(raw) {
    let s = String(raw).trim();
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  // ================================================================ Uhren

  const CLOCKS = [
    ['NEW YORK', 'America/New_York'],
    ['FRANKFURT', 'Europe/Berlin'],
    ['LONDON', 'Europe/London'],
    ['TOKIO', 'Asia/Tokyo'],
  ];
  const clockFmts = CLOCKS.map(
    ([, tz]) => new Intl.DateTimeFormat('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  );
  const clockNodes = CLOCKS.map(([city]) => {
    const t = el('span', { class: 'clock-time' });
    $('clocks').append(el('div', { class: 'clock' }, el('span', { class: 'clock-city', text: city }), t));
    return t;
  });
  function tickClocks() {
    const now = new Date();
    clockNodes.forEach((n, i) => {
      n.textContent = clockFmts[i].format(now);
    });
  }
  tickClocks();
  setInterval(tickClocks, 1000);

  // ================================================================ Watchlist

  const rows = new Map();

  function renderWatchlist() {
    const list = $('watch-list');
    list.replaceChildren();
    rows.clear();
    for (const id of state.watch) {
      const e = entry(id);
      if (!e) continue;
      const ticker = el('div', { class: 'w-ticker', text: e.display });
      const name = el('div', { class: 'w-name' });
      const price = el('div', { class: 'w-price' });
      const chg = el('div', { class: 'num' });
      const sig = el('div', { class: 'num' });
      const actions = el(
        'div',
        { class: 'w-actions' },
        el('button', { title: 'Nach oben', text: '▲', onclick: (ev) => (ev.stopPropagation(), api.moveSymbol(id, -1)) }),
        el('button', { title: 'Nach unten', text: '▼', onclick: (ev) => (ev.stopPropagation(), api.moveSymbol(id, 1)) }),
        el('button', { title: 'Entfernen', text: '✕', onclick: (ev) => (ev.stopPropagation(), removeSymbol(id)) }),
      );
      const row = el(
        'div',
        { class: 'watch-row', dataset: { id }, onclick: () => selectSymbol(id) },
        el('div', { class: 'w-sym' }, ticker, name),
        price,
        chg,
        sig,
        actions,
      );
      rows.set(id, { row, name, price, chg, sig });
      list.append(row);
      updateRow(id, false);
    }
    $('watch-count').textContent = `${state.watch.length} Werte`;
    markActiveRow();
  }

  function updateRow(id, flash = true) {
    const r = rows.get(id);
    const e = entry(id);
    if (!r || !e) return;
    const q = e.quote;
    if (e.error && !q) {
      r.name.replaceChildren(el('span', { class: 'w-err', text: e.error }));
    } else {
      r.name.textContent = q ? q.name || PROVIDER_LABEL[e.provider] : PROVIDER_LABEL[e.provider];
      if (e.error) r.name.append(el('span', { class: 'w-err', text: ' ⚠' }));
    }
    if (q) {
      const prev = state.lastPrice.get(id);
      r.price.textContent = fmt.price(q.price);
      r.chg.textContent = fmt.pct(q.changePct);
      r.chg.className = `num ${changeClass(q.changePct)}`;
      if (flash && typeof prev === 'number' && prev !== q.price) {
        r.price.classList.remove('flash-up', 'flash-down');
        void r.price.offsetWidth; // Animation neu starten
        r.price.classList.add(q.price > prev ? 'flash-up' : 'flash-down');
      }
      state.lastPrice.set(id, q.price);
    } else {
      r.price.textContent = '…';
      r.chg.textContent = '';
    }
    const a = e.analysis;
    const signal = a ? a.signal : null;
    r.sig.replaceChildren(
      el('span', {
        class: `sig ${fmt.signalClass(signal)}`,
        text: signal ? (a.ok ? signal : 'N/A') : '…',
        title: a && a.ok ? `Score ${a.score}` : a ? a.reason : 'Analyse läuft',
      }),
    );
  }

  function markActiveRow() {
    for (const [id, r] of rows) r.row.classList.toggle('active', id === state.activeId);
    const active = rows.get(state.activeId);
    if (active) active.row.scrollIntoView({ block: 'nearest' });
  }

  async function removeSymbol(id) {
    try {
      await api.removeSymbol(id);
      toast('Entfernt', entry(id) ? entry(id).display : id);
    } catch (err) {
      toast('Fehler', err.message, 'error');
    }
  }

  // ================================================================ Kopf (Kurs)

  function renderQuoteHead() {
    const head = $('quote-head');
    const e = entry(state.activeId);
    if (!e) {
      const text = state.activeId ? `${state.activeId} – lade …` : 'Kein Symbol gewählt';
      head.replaceChildren(el('div', { class: 'muted', text }));
      return;
    }
    const q = e.quote;
    const streaming = (e.provider === 'binance' || e.provider === 'demo') && state.streams[e.provider] === 'live';
    const marketBadge = q
      ? el('span', {
          class: `badge ${q.marketState === 'OPEN' ? 'open' : ''}`,
          text:
            {
              OPEN: 'BÖRSE OFFEN',
              CLOSED: 'GESCHLOSSEN',
              PRE: 'VORBÖRSE',
              POST: 'NACHBÖRSE',
            }[q.marketState] || 'STATUS ?',
        })
      : null;
    head.replaceChildren(
      el(
        'div',
        { class: 'q-title' },
        el(
          'div',
          null,
          el('span', { class: 'q-sym', text: e.display }),
          marketBadge,
          el('span', { class: `badge ${streaming ? 'live' : ''}`, text: streaming ? 'LIVE' : PROVIDER_LABEL[e.provider].toUpperCase() }),
        ),
        el('div', { class: 'q-name', text: q ? `${q.name || ''}${q.exchange ? ` · ${q.exchange}` : ''}` : e.error || 'Lade …' }),
      ),
      el(
        'div',
        null,
        el('div', { class: 'q-price' }, q ? fmt.price(q.price) : '–', el('span', { class: 'q-ccy', text: q ? q.currency : '' })),
        el(
          'div',
          { class: `q-change ${q ? changeClass(q.change) : ''}` },
          q ? `${fmt.signed(q.change, fmt.priceDecimals(q.price))}  (${fmt.pct(q.changePct)})` : '',
        ),
      ),
      el(
        'div',
        { class: 'q-stats' },
        stat('Hoch', q ? fmt.price(q.high) : '–'),
        stat('Tief', q ? fmt.price(q.low) : '–'),
        stat('Volumen', q ? fmt.volume(q.volume) : '–'),
        stat('Vortag', q ? fmt.price(q.prevClose) : '–'),
        stat('Stand', q ? fmt.time(q.time, 'timeSec') : '–'),
        stat('Quelle', PROVIDER_LABEL[e.provider]),
      ),
    );
  }

  function stat(label, value) {
    return el('div', { class: 'q-stat' }, el('span', { text: label }), el('span', { class: 'num', text: value }));
  }

  // ================================================================ Zeitraum / Chart

  function renderTimeframes() {
    const g = $('tf-group');
    g.replaceChildren(
      ...state.timeframes.map((tf) =>
        el('button', {
          class: `tf ${tf === state.timeframe ? 'active' : ''}`,
          text: TF_LABELS[tf] || tf,
          title: tf,
          onclick: () => setTimeframe(tf),
        }),
      ),
    );
  }

  function setTimeframe(tf) {
    if (!state.timeframes.includes(tf)) return;
    state.timeframe = tf;
    renderTimeframes();
    if (state.activeId) loadChart(state.activeId);
  }

  function setChartStatus(text) {
    chartStatus.textContent = text || '';
    chartStatus.classList.toggle('hidden', !text);
  }

  let selectToken = 0;
  async function loadChart(id) {
    const token = ++selectToken;
    setChartStatus('Lade Chart …');
    try {
      const res = await api.select(id, state.timeframe);
      if (token !== selectToken || !res) return;
      upsertEntry(res.entry);
      chart.setData(res.chart);
      setChartStatus(res.chart.candles.length ? '' : 'Keine Daten');
      renderQuoteHead();
      renderRec();
      updateRow(id, false);
      if (state.tab === 'flows') renderTab();
    } catch (err) {
      if (token !== selectToken) return;
      chart.setData(null);
      setChartStatus(`Fehler: ${err.message}`);
      if (!entry(id)) {
        $('quote-head').replaceChildren(el('div', { class: 'w-err', text: `${id}: ${err.message}` }));
        renderRec();
      }
      toast('Chart konnte nicht geladen werden', err.message, 'error');
    }
  }

  function selectSymbol(id) {
    state.activeId = id;
    markActiveRow();
    renderQuoteHead();
    renderRec();
    loadChart(id);
    if (state.tab === 'news') loadNews(id);
    if (state.tab === 'alerts' || state.tab === 'flows') renderTab();
  }

  // ================================================================ Empfehlung

  function renderRec() {
    const box = $('rec');
    const e = entry(state.activeId);
    const head = el(
      'div',
      { class: 'panel-head' },
      el('span', { class: 'panel-title', text: 'EMPFEHLUNG' }),
      el('span', { class: 'panel-meta', text: e ? e.display : '' }),
    );
    const a = e && e.analysis;
    if (!a) {
      box.replaceChildren(head, el('div', { class: 'empty', text: e ? 'Analyse wird berechnet …' : '–' }));
      return;
    }
    if (!a.ok) {
      box.replaceChildren(head, el('div', { class: 'empty', text: a.reason || 'Keine Analyse möglich' }));
      return;
    }
    const markerPos = ((a.score + 100) / 200) * 100;
    const factorRows = (list) => list.map((f) => {
      const w = Math.abs(f.score) * 50;
      const fill = el('div', {
        class: 'bar-fill',
        style: `left:${f.score >= 0 ? 50 : 50 - w}%;width:${w}%;background:${f.score >= 0 ? 'var(--up)' : 'var(--down)'}`,
      });
      return el(
        'tr',
        null,
        el('td', { class: 'f-label' }, f.label, el('div', { class: 'f-note', text: `Gewicht ${Math.round(f.weight * 100)} %` })),
        el('td', null, el('div', { class: 'f-note', text: f.note })),
        el('td', { class: 'f-bar' }, el('div', { class: 'bar' }, fill), el('div', { class: 'f-note num', text: fmt.signed(f.score * 100, 0) })),
      );
    });
    const lv = a.levels;
    const ind = a.indicators;
    const biasLabel = lv.bias === 'long' ? 'Long' : 'Short';
    box.replaceChildren(
      head,
      el(
        'div',
        { class: 'rec-body' },
        el(
          'div',
          { class: 'rec-top' },
          el('span', { class: `sig rec-signal ${fmt.signalClass(a.signal)}`, text: fmt.signalLabel(a.signal) }),
          el(
            'div',
            { class: 'rec-score' },
            el('span', { class: `rec-score-val ${changeClass(a.score)}`, text: `${fmt.signed(a.score, 0)} / 100` }),
            el('span', { class: 'muted', text: `Übereinstimmung ${a.confidence} %` }),
          ),
        ),
        el(
          'div',
          null,
          el('div', { class: 'gauge' }, el('div', { class: 'gauge-marker', style: `left:${markerPos}%` })),
          el(
            'div',
            { class: 'gauge-scale' },
            el('span', { text: 'STARK VERK.' }),
            el('span', { text: 'VERK.' }),
            el('span', { text: 'HALTEN' }),
            el('span', { text: 'KAUFEN' }),
            el('span', { text: 'STARK KAUFEN' }),
          ),
        ),
        a.fundamental
          ? el(
              'div',
              { class: 'rec-split' },
              el('span', null, 'Technik ', el('b', { class: changeClass(a.techScore), text: fmt.signed(a.techScore, 0) })),
              el('span', null, 'Fundamental & Flüsse ', el('b', { class: changeClass(a.fundamental.score), text: fmt.signed(a.fundamental.score, 0) })),
              el('span', { class: 'muted', text: 'je 50 %' }),
            )
          : null,
        el('div', { class: 'section-title', text: a.fundamental ? 'TECHNIK' : 'FAKTOREN' }),
        el('table', { class: 'factors' }, el('tbody', null, factorRows(a.factors))),
        a.fundamental ? el('div', { class: 'section-title', text: 'FUNDAMENTAL & FLÜSSE' }) : null,
        a.fundamental ? el('table', { class: 'factors' }, el('tbody', null, factorRows(a.fundamental.factors))) : null,
        el('div', { class: 'section-title', text: `MARKEN (${biasLabel}, ATR-basiert)` }),
        el(
          'div',
          { class: 'levels' },
          level('Stop (2×ATR)', fmt.price(lv.stop)),
          level('Ziel (3×ATR)', fmt.price(lv.target)),
          level('Unterstützung 20T', fmt.price(lv.support)),
          level('Widerstand 20T', fmt.price(lv.resistance)),
          level('ATR 14', fmt.price(ind.atr14)),
          level('Volatilität p. a.', ind.volatility === null ? '–' : `${ind.volatility.toFixed(1)} %`),
          level('SMA 50', fmt.price(ind.sma50)),
          level('SMA 200', fmt.price(ind.sma200)),
        ),
        el(
          'div',
          { class: 'disclaimer' },
          `Basis: Tageskerzen${a.fundamental ? ', Finanzkennzahlen, Insider-, Auftrags- und Leerverkaufsdaten' : ''} · Stand ${fmt.time(Date.now(), 'timeSec')}. `,
          'Regelbasierte Analyse – keine Anlageberatung.',
        ),
      ),
    );
  }

  function level(label, value) {
    return el('div', { class: 'level' }, el('span', { text: label }), el('span', { class: 'num', text: value }));
  }

  // ================================================================ Tabs

  function setTab(tab) {
    if (tab === 'news' && !NEWS_ENABLED) tab = 'alerts';
    state.tab = tab;
    for (const b of $('tabs').querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
    if (tab === 'news' && state.activeId && state.news.id !== state.activeId) loadNews(state.activeId);
    else renderTab();
  }

  for (const b of $('tabs').querySelectorAll('.tab')) b.addEventListener('click', () => setTab(b.dataset.tab));

  function renderTab() {
    const body = $('tab-body');
    if (state.tab === 'news') body.replaceChildren(...renderNews());
    else if (state.tab === 'alerts') body.replaceChildren(...renderAlerts());
    else if (state.tab === 'flows') body.replaceChildren(...renderFlows());
    else body.replaceChildren(...renderSignalLog());
  }

  async function loadNews(id) {
    state.news = { id, items: [], loading: true, error: null };
    if (state.tab === 'news') renderTab();
    try {
      const items = await api.news(id);
      if (state.news.id !== id) return;
      state.news = { id, items, loading: false, error: null };
    } catch (err) {
      if (state.news.id !== id) return;
      state.news = { id, items: [], loading: false, error: err.message };
    }
    if (state.tab === 'news') renderTab();
  }

  function renderNews() {
    const n = state.news;
    if (n.loading) return [el('div', { class: 'empty', text: 'Lade Nachrichten …' })];
    if (n.error) return [el('div', { class: 'empty', text: `Nachrichten nicht verfügbar: ${n.error}` })];
    if (!n.items.length) return [el('div', { class: 'empty', text: 'Keine Nachrichten für dieses Symbol.' })];
    return n.items.map((it) =>
      el(
        'div',
        { class: 'list-item news-item', onclick: () => api.openExternal(it.link), title: it.link },
        el('div', { class: 'news-title', text: it.title }),
        el('div', { class: 'news-meta', text: `${it.source}${it.time ? ` · ${fmt.time(it.time, 'dateTime')}` : ''}` }),
      ),
    );
  }

  function renderAlerts() {
    const e = entry(state.activeId);
    const op = el('select', null, el('option', { value: '>=', text: '≥' }), el('option', { value: '<=', text: '≤' }));
    const price = el('input', { placeholder: e && e.quote ? fmt.price(e.quote.price) : 'Preis', inputmode: 'decimal' });
    const form = el(
      'form',
      {
        class: 'alert-form',
        onsubmit: async (ev) => {
          ev.preventDefault();
          if (!state.activeId) return;
          const p = parsePrice(price.value);
          if (p === null) return toast('Ungültiger Preis', price.value, 'error');
          await createAlert(state.activeId, op.value, p);
        },
      },
      el('span', { class: 'muted', text: e ? e.display : '–' }),
      op,
      price,
      el('button', { class: 'btn', type: 'submit', text: 'ALARM' }),
    );
    const items = [...state.alerts]
      .sort((a, b) => Boolean(a.triggeredAt) - Boolean(b.triggeredAt) || b.createdAt - a.createdAt)
      .map((a) => {
        const name = (entry(a.symbolId) && entry(a.symbolId).display) || a.symbolId;
        const cond = `${a.op === '>=' ? '≥' : '≤'} ${fmt.price(a.price)}`;
        const info = a.triggeredAt
          ? `ausgelöst ${fmt.time(a.triggeredAt, 'dateTime')} bei ${fmt.price(a.triggerPrice)}`
          : 'aktiv';
        return el(
          'div',
          { class: `list-item alert-item ${a.triggeredAt ? 'triggered' : ''}` },
          el('div', null, el('div', null, `${name} ${cond}`), el('div', { class: 'news-meta', text: info })),
          el('button', { class: 'x-btn', title: 'Löschen', text: '✕', onclick: () => api.removeAlert(a.id) }),
        );
      });
    const out = [form];
    if (!items.length) out.push(el('div', { class: 'empty', text: 'Keine Alarme. Beispiel: ALERT > 200' }));
    else out.push(...items);
    if (state.alerts.some((a) => a.triggeredAt)) {
      out.push(
        el(
          'div',
          { class: 'list-item' },
          el('button', { class: 'btn', text: 'Ausgelöste entfernen', onclick: () => api.clearTriggeredAlerts() }),
        ),
      );
    }
    return out;
  }

  // ================================================================ Flüsse (Fundamental, Insider, Aufträge, Deals)

  function kv(label, value, cls = '') {
    return el('div', { class: 'level' }, el('span', { text: label }), el('span', { class: `num ${cls}`, text: value }));
  }
  const isFin = (x) => typeof x === 'number' && Number.isFinite(x);
  const de = (x, d) => x.toFixed(d).replace('.', ',');
  const pctTxt = (x, d = 1) => (isFin(x) ? `${x >= 0 ? '+' : '−'}${de(Math.abs(x * 100), d)} %` : '–');
  const plainPct = (x, d = 1) => (isFin(x) ? `${de(x * 100, d)} %` : '–');
  const ratio = (x) => (isFin(x) ? de(x, 1) : '–');
  const tone = (x) => (isFin(x) && x > 0 ? 'up' : isFin(x) && x < 0 ? 'down' : '');
  function moneyTxt(v, ccy) {
    if (!isFin(v)) return '–';
    const s = v === 0 ? '0' : fmt.volume(Math.abs(v));
    return `${v < 0 ? '−' : ''}${s}${ccy ? ` ${ccy}` : ''}`;
  }
  function linkRow(main, meta, url) {
    return el(
      'div',
      { class: `list-item${url ? ' news-item' : ''}`, onclick: url ? () => api.openExternal(url) : undefined, title: url || undefined },
      el('div', { class: 'news-title', text: main }),
      meta ? el('div', { class: 'news-meta', text: meta }) : null,
    );
  }

  function renderFlows() {
    const e = entry(state.activeId);
    const f = e && e.fund;
    if (!f) {
      return [
        el('div', {
          class: 'empty',
          text: e
            ? 'Für diesen Wert gibt es keine Fundamental- und Flussdaten (Index, Devise, Rohstoff, Krypto oder nicht im Datensatz).'
            : '–',
        }),
      ];
    }
    const out = [];
    const sec = (title) => out.push(el('div', { class: 'list-item section-title', text: title }));
    const price = e.quote && e.quote.price;
    const ccy = (f.fin && f.fin.currency) || (e.quote && e.quote.currency) || '';

    if (f.profile) {
      const p = f.profile;
      sec('PROFIL');
      out.push(
        el(
          'div',
          { class: 'list-item' },
          el('div', { class: 'news-title', text: [p.sector, p.industry].filter(Boolean).join(' · ') }),
          el('div', {
            class: 'news-meta',
            text: [p.country, isFin(p.employees) ? `${p.employees.toLocaleString('de-DE')} Mitarbeiter` : null]
              .filter(Boolean)
              .join(' · '),
          }),
          p.summary ? el('div', { class: 'f-note flow-summary', text: p.summary }) : null,
        ),
      );
    }

    if (f.analyst) {
      const a = f.analyst;
      const up = isFin(a.target) && price ? a.target / price - 1 : null;
      sec('ANALYSTEN');
      out.push(
        el(
          'div',
          { class: 'list-item levels' },
          kv('Konsens (1 Kauf … 5 Verk.)', isFin(a.mean) ? `${de(a.mean, 2)} · ${a.count} Analysten` : '–'),
          kv('Kursziel Ø', isFin(a.target) ? `${fmt.price(a.target)} (${pctTxt(up)})` : '–', tone(up)),
          kv('Kursziel Tief', fmt.price(a.targetLow)),
          kv('Kursziel Hoch', fmt.price(a.targetHigh)),
        ),
      );
      const v = a.votes;
      const total = v ? v.strongBuy + v.buy + v.hold + v.sell + v.strongSell : 0;
      if (total) {
        const seg = (n, cls, label) =>
          n ? el('div', { class: `vote ${cls}`, style: `flex:${n}`, title: `${label}: ${n}`, text: String(n) }) : null;
        out.push(
          el(
            'div',
            { class: 'list-item' },
            el(
              'div',
              { class: 'votes' },
              seg(v.strongBuy, 'v-sb', 'Stark kaufen'),
              seg(v.buy, 'v-b', 'Kaufen'),
              seg(v.hold, 'v-h', 'Halten'),
              seg(v.sell, 'v-s', 'Verkaufen'),
              seg(v.strongSell, 'v-ss', 'Stark verkaufen'),
            ),
            el('div', { class: 'news-meta', text: 'Stark kaufen · Kaufen · Halten · Verkaufen · Stark verkaufen (aktueller Monat)' }),
          ),
        );
      }
    }

    if (f.fin || f.val) {
      const fi = f.fin || {};
      const va = f.val || {};
      sec(`FINANZEN & BEWERTUNG${ccy ? ` · ${ccy}` : ''}`);
      out.push(
        el(
          'div',
          { class: 'list-item levels' },
          kv('Umsatz (12 Mon.)', moneyTxt(fi.revenue)),
          kv('Umsatzwachstum', pctTxt(fi.revenueGrowth), tone(fi.revenueGrowth)),
          kv('Gewinnwachstum', pctTxt(fi.earningsGrowth), tone(fi.earningsGrowth)),
          kv('Bruttomarge', plainPct(fi.grossMargin)),
          kv('Operative Marge', plainPct(fi.opMargin)),
          kv('Nettomarge', plainPct(fi.profitMargin)),
          kv('Operativer Cashflow', moneyTxt(fi.ocf), tone(fi.ocf)),
          kv('Free Cashflow', moneyTxt(fi.fcf), tone(fi.fcf)),
          kv('Liquide Mittel', moneyTxt(fi.cash)),
          kv('Schulden', moneyTxt(fi.debt)),
          kv('Schulden / Eigenkapital', isFin(fi.dte) ? `${ratio(fi.dte / 100)}×` : '–'),
          kv('Eigenkapitalrendite', plainPct(fi.roe)),
          kv('Marktkapitalisierung', moneyTxt(va.marketCap)),
          kv('KGV erwartet', ratio(va.forwardPE)),
          kv('KGV aktuell', ratio(va.trailingPE)),
          kv('Dividendenrendite', plainPct(va.dividendYield, 2)),
        ),
      );
      if (isFin(f.earningsDate)) out.push(linkRow(`Nächste Quartalszahlen: ${fmt.time(f.earningsDate, 'date')}`, null, null));
    }

    if (f.short || f.holders) {
      sec('LEERVERKÄUFE & EIGENTÜMER');
      const s = f.short || {};
      const h = f.holders || {};
      out.push(
        el(
          'div',
          { class: 'list-item levels' },
          kv('Leerverkauft (Streubesitz)', plainPct(s.pctFloat), isFin(s.pctFloat) && s.pctFloat > 0.1 ? 'down' : ''),
          kv('Tage zum Eindecken', ratio(s.ratio)),
          kv('Institutionelle Anleger', plainPct(h.institutions)),
          kv('Insider-Anteil', plainPct(h.insiders, 2)),
        ),
      );
    }

    if (f.insider) {
      const ins = f.insider;
      sec(`INSIDER-GESCHÄFTE · 6 MONATE · ${ins.source}`);
      out.push(
        el(
          'div',
          { class: 'list-item levels' },
          kv('Käufe am Markt', `${ins.buys} · ${moneyTxt(ins.buyValue)}`, ins.buys ? 'up' : ''),
          kv('Verkäufe am Markt', `${ins.sells} · ${moneyTxt(ins.sellValue)}`, ins.sells ? 'down' : ''),
        ),
      );
      for (const t of ins.tx.slice(0, 12)) {
        out.push(
          linkRow(
            `${t.code === 'P' ? 'KAUF' : 'VERKAUF'} · ${t.name}${t.role ? ` (${t.role})` : ''}`,
            [
              fmt.time(t.date, 'date'),
              isFin(t.shares) ? `${t.shares.toLocaleString('de-DE')} Stück` : null,
              isFin(t.price) ? `à ${fmt.price(t.price)}` : null,
              isFin(t.value) ? moneyTxt(t.value) : null,
            ]
              .filter(Boolean)
              .join(' · '),
            null,
          ),
        );
      }
      if (!ins.tx.length) out.push(el('div', { class: 'empty', text: 'Keine Käufe oder Verkäufe am offenen Markt gemeldet.' }));
    }

    if (f.gov) {
      const g = f.gov;
      const growth = g.prior12m > 0 ? g.total12m / g.prior12m - 1 : null;
      sec('STAATSAUFTRÄGE USA · USAspending.gov');
      out.push(
        el(
          'div',
          { class: 'list-item levels' },
          kv('Letzte 12 Monate', moneyTxt(g.total12m, 'USD')),
          kv('12 Monate davor', moneyTxt(g.prior12m, 'USD')),
          kv('Veränderung', pctTxt(growth, 0), tone(growth)),
          kv('Empfänger-Suche', g.terms.join(', ')),
        ),
      );
      for (const aw of g.top) {
        out.push(
          linkRow(
            `${moneyTxt(aw.amount, 'USD')} · ${aw.agency}`,
            [aw.date ? fmt.time(aw.date, 'date') : null, aw.recipient, aw.desc].filter(Boolean).join(' · '),
            aw.url,
          ),
        );
      }
      if (!g.top.length) out.push(el('div', { class: 'empty', text: 'Keine Aufträge in den letzten 12 Monaten gefunden.' }));
    }

    if (Array.isArray(f.deals) && f.deals.length) {
      sec('VERTRÄGE, DEALS & ÜBERNAHMEN · SEC 8-K · 12 MONATE');
      for (const d of f.deals) out.push(linkRow(d.label, `${fmt.time(d.date, 'date')} · Meldung öffnen`, d.url));
    }

    out.push(
      el('div', {
        class: 'list-item disclaimer',
        text: `Quellen: ${f.sources.join(', ')} · Stand ${fmt.time(f.asOf, 'dateTime')}. Öffentliche Pflichtmeldungen und Marktdaten – keine Anlageberatung.`,
      }),
    );
    return out;
  }

  function renderSignalLog() {
    if (!state.signalLog.length) {
      return [el('div', { class: 'empty', text: 'Noch keine Signalwechsel. Hier erscheinen Änderungen der Empfehlungen in Echtzeit.' })];
    }
    return [...state.signalLog].reverse().map((s) =>
      el(
        'div',
        { class: 'list-item news-item', onclick: () => selectSymbol(s.id) },
        el(
          'div',
          null,
          el('b', { text: s.display }),
          ' ',
          el('span', { class: `sig ${fmt.signalClass(s.from)}`, text: s.from }),
          ' → ',
          el('span', { class: `sig ${fmt.signalClass(s.to)}`, text: s.to }),
        ),
        el('div', { class: 'news-meta', text: `${fmt.time(s.time, 'dateTime')} · Score ${s.score} · Kurs ${fmt.price(s.price)}` }),
      ),
    );
  }

  async function createAlert(symbolId, op, price) {
    try {
      await api.addAlert({ symbolId, op, price });
      const name = (entry(symbolId) && entry(symbolId).display) || symbolId;
      toast('Alarm gesetzt', `${name} ${op === '>=' ? '≥' : '≤'} ${fmt.price(price)}`, 'ok');
    } catch (err) {
      toast('Alarm fehlgeschlagen', err.message, 'error');
    }
  }

  // ================================================================ Statusleiste

  function renderFeeds() {
    const parts = [];
    const hasYahoo = [...state.entries.values()].some((e) => e.provider === 'yahoo');
    if (hasYahoo && !state.demo) {
      parts.push(feed(PROVIDER_LABEL.yahoo.toUpperCase(), 'live', `Abfrage alle ${state.settings.pollSeconds || 15}s`));
    }
    for (const [name, st] of Object.entries(state.streams)) {
      if (st === 'idle') continue;
      const cls = st === 'live' ? 'live' : st === 'connecting' || st === 'reconnecting' ? 'warn' : 'err';
      const text = { live: 'Stream live', connecting: 'verbinde …', reconnecting: 'neu verbinden (REST-Fallback)' }[st] || st;
      parts.push(feed(name.toUpperCase(), cls, text));
    }
    $('feeds').replaceChildren(...parts);
  }

  function feed(name, cls, text) {
    return el('span', { class: 'feed' }, el('span', { class: `dot ${cls}` }), `${name} `, el('span', { class: 'muted', text }));
  }

  // ================================================================ Befehle

  const COMMAND_HELP = 'Unbekannter Befehl. F1 oder HELP für alle Befehle.';

  async function runCommand(raw) {
    const input = raw.trim().toUpperCase().replace(/\s*<?GO>?$/, '').trim();
    if (!input) return;
    const [cmd, ...rest] = input.split(/\s+/);
    const arg = rest.join(' ');

    if (cmd === 'HELP' || cmd === '?' || cmd === 'H') return showHelp(true);
    if (state.timeframes.includes(cmd) && !rest.length) return setTimeframe(cmd);
    if (cmd === 'TF' && state.timeframes.includes(arg)) return setTimeframe(arg);
    if (cmd === 'NEWS' || cmd === 'N') return setTab('news');
    if (cmd === 'ALERTS') return setTab('alerts');
    if (cmd === 'SIG' || cmd === 'SIGNALS' || cmd === 'LOG') return setTab('signals');
    if ((cmd === 'FLOW' || cmd === 'FLOWS' || cmd === 'FLÜSSE' || cmd === 'FA') && FLOWS_ENABLED) return setTab('flows');

    if (cmd === 'ADD' || cmd === 'A') {
      const target = arg || state.activeId;
      if (!target) return toast('ADD', 'Symbol fehlt', 'error');
      status(`Prüfe ${target} …`);
      try {
        const snap = await api.addSymbol(target);
        upsertEntry(snap);
        toast('Zur Watchlist hinzugefügt', snap.display, 'ok');
        selectSymbol(snap.id);
      } catch (err) {
        toast(`${target} nicht hinzugefügt`, err.message, 'error');
      } finally {
        status('');
      }
      return;
    }

    if (cmd === 'DEL' || cmd === 'RM' || cmd === 'REMOVE') {
      const target = arg ? resolveId(arg) : state.activeId;
      if (!target || !state.watch.includes(target)) return toast('DEL', `${arg || 'Symbol'} ist nicht in der Watchlist`, 'error');
      return removeSymbol(target);
    }

    if (cmd === 'ALERT') {
      const m = /^(?:(\S+)\s+)?(>=|<=|>|<)\s*([\d.,]+)$/.exec(arg);
      if (!m) return toast('ALERT', 'Format: ALERT [SYMBOL] > 200', 'error');
      const target = m[1] ? resolveId(m[1]) : state.activeId;
      const price = parsePrice(m[3]);
      if (!target || price === null) return toast('ALERT', 'Symbol oder Preis ungültig', 'error');
      await createAlert(target, m[2].startsWith('>') ? '>=' : '<=', price);
      return setTab('alerts');
    }

    if (cmd === 'POLL') {
      const s = Number(arg);
      if (!Number.isFinite(s)) return toast('POLL', 'Sekunden angeben, z. B. POLL 15', 'error');
      state.settings = await api.updateSettings({ pollSeconds: s });
      renderFeeds();
      return toast('Abfrageintervall', `${state.settings.pollSeconds} Sekunden`, 'ok');
    }

    if (cmd === 'NOTIFY' && (arg === 'ON' || arg === 'OFF')) {
      state.settings = await api.updateSettings({ notifySignals: arg === 'ON' });
      return toast('Benachrichtigungen', arg === 'ON' ? 'Signalwechsel werden gemeldet' : 'aus', 'ok');
    }

    if (rest.length) return toast('Befehl', COMMAND_HELP, 'error');
    // Sonst: als Symbol laden
    const id = resolveId(cmd);
    if (!id) return toast('Ungültiges Symbol', cmd, 'error');
    selectSymbol(id);
  }

  /** Nutzereingabe → kanonische ID, wie sie auch der Hauptprozess verwendet. */
  function resolveId(sym) {
    const s = sym.toUpperCase();
    if (state.entries.has(s)) return s;
    if (state.entries.has(`BIN:${s}`)) return `BIN:${s}`;
    if (state.entries.has(`DEMO:${s}`)) return `DEMO:${s}`;
    if (/^[A-Z0-9]{2,12}(USDT|USDC|FDUSD)$/.test(s)) return `BIN:${s}`;
    if (s.startsWith('YF:')) return s.slice(3) || null;
    if (/^(BIN|DEMO):[A-Z0-9]+$/.test(s)) return s;
    if (/^\^?[A-Z0-9][A-Z0-9.\-=]{0,19}$/.test(s)) return s;
    return null;
  }

  // ================================================================ Eingabe

  const cmdInput = $('cmd');
  $('cmd-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const v = cmdInput.value;
    if (v.trim()) {
      state.history.push(v.trim());
      if (state.history.length > 50) state.history.shift();
    }
    state.historyIdx = -1;
    cmdInput.value = '';
    runCommand(v).catch((err) => toast('Fehler', err.message, 'error'));
  });

  cmdInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      if (!state.history.length) return;
      ev.preventDefault();
      if (state.historyIdx === -1) state.historyIdx = state.history.length;
      state.historyIdx += ev.key === 'ArrowUp' ? -1 : 1;
      state.historyIdx = Math.max(0, Math.min(state.history.length, state.historyIdx));
      cmdInput.value = state.history[state.historyIdx] || '';
    } else if (ev.key === 'Escape') {
      cmdInput.value = '';
      cmdInput.blur();
    }
  });

  function showHelp(show) {
    $('help').classList.toggle('hidden', !show);
  }
  $('help').addEventListener('click', () => showHelp(false));

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'F1') {
      ev.preventDefault();
      return showHelp($('help').classList.contains('hidden'));
    }
    if (ev.key === 'Escape') return showHelp(false);
    const inField = ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement;
    if (inField || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (!state.watch.length) return;
      const i = state.watch.indexOf(state.activeId);
      const j = i === -1 ? 0 : Math.max(0, Math.min(state.watch.length - 1, i + (ev.key === 'ArrowUp' ? -1 : 1)));
      if (state.watch[j] !== state.activeId) selectSymbol(state.watch[j]);
      return;
    }
    if (ev.key === '/') {
      ev.preventDefault();
      cmdInput.focus();
      return;
    }
    if (ev.key.length === 1 && /[a-z0-9^]/i.test(ev.key)) cmdInput.focus(); // Tippen startet Befehlseingabe
  });

  // ================================================================ Ereignisse aus dem Hauptprozess

  api.on('quote', ({ id, quote }) => {
    const e = entry(id);
    if (!e) return;
    e.quote = quote;
    e.error = null;
    updateRow(id);
    if (id === state.activeId) renderQuoteHead();
  });

  api.on('analysis', ({ id, analysis }) => {
    const e = entry(id);
    if (!e) return;
    e.analysis = analysis;
    updateRow(id, false);
    if (id === state.activeId) renderRec();
  });

  api.on('entry', (snap) => {
    if (!state.entries.has(snap.id)) return;
    upsertEntry(snap);
    updateRow(snap.id, false);
    if (snap.id === state.activeId) {
      renderQuoteHead();
      if (state.tab === 'flows') renderTab();
    }
  });

  api.on('chart', (payload) => {
    if (payload && payload.id === state.activeId && payload.timeframe === state.timeframe) chart.setData(payload);
  });

  api.on('watchlist', (list) => {
    for (const snap of list) upsertEntry(snap);
    state.watch = list.map((s) => s.id);
    renderWatchlist();
    renderFeeds();
  });

  api.on('alerts', (alerts) => {
    state.alerts = alerts;
    if (state.tab === 'alerts') renderTab();
  });

  api.on('alert', (a) => {
    toast(`🔔 Preisalarm: ${a.display}`, `Kurs ${fmt.price(a.triggerPrice)} ${a.op === '>=' ? '≥' : '≤'} ${fmt.price(a.price)}`);
  });

  api.on('signal', (s) => {
    state.signalLog.push(s);
    if (state.signalLog.length > 100) state.signalLog.shift();
    toast(`Signalwechsel: ${s.display}`, `${s.from} → ${s.to} (Score ${s.score})`, s.to.includes('BUY') ? 'ok' : s.to.includes('SELL') ? 'error' : '');
    if (state.tab === 'signals') renderTab();
  });

  api.on('status', ({ provider, state: st }) => {
    state.streams[provider] = st;
    renderFeeds();
    const e = entry(state.activeId);
    if (e && e.provider === provider) renderQuoteHead();
  });

  api.on('notice', (n) => status(n.text));

  // ================================================================ Start

  async function init() {
    const snap = await api.snapshot();
    state.demo = Boolean(snap.demo);
    state.timeframes = snap.timeframes;
    state.settings = snap.settings;
    state.alerts = snap.alerts;
    state.signalLog = snap.signalLog;
    state.streams = snap.streams;
    state.timeframe = state.timeframes.includes(snap.settings.timeframe) ? snap.settings.timeframe : '6M';
    for (const e of snap.watchlist) upsertEntry(e);
    state.watch = snap.watchlist.map((e) => e.id);
    if (state.demo) document.title = 'Meridian Terminal – DEMO';
    renderWatchlist();
    renderTimeframes();
    renderFeeds();
    setTab('news');
    const start = resolveId(snap.settings.lastSymbol || '') || state.watch[0];
    if (start) selectSymbol(start);
    else renderTab();
  }

  init().catch((err) => {
    toast('Start fehlgeschlagen', err.message, 'error');
  });
})();
