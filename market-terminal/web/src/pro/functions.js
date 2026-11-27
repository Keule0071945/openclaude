'use strict';

/**
 * Fensterfunktionen der Profi-Oberfläche. Jede Funktion rendert in ein Fenster:
 *   render(ctx) mit ctx = { panel, item, state, go, setSec, body, tools, api, core }
 * Werte aus Daten werden ausschließlich als Text gesetzt (fmt.el → textContent).
 */
(function () {
  const { fmt } = window.MT;
  const { el } = fmt;
  const core = window.__mtRequire('procore');
  const SVG = 'http://www.w3.org/2000/svg';
  const DAY = 86400000;

  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const tone = (x) => (isNum(x) && x > 0 ? 'up' : isNum(x) && x < 0 ? 'down' : '');
  const de = (x, d) => x.toFixed(d).replace('.', ',');
  /** Bruchteil → Prozent mit Vorzeichen (0,05 → +5,00 %) */
  const pctF = (x, d = 2) => (isNum(x) ? `${x > 0 ? '+' : x < 0 ? '−' : '±'}${de(Math.abs(x * 100), d)} %` : '–');
  /** Prozentzahl → Prozent mit Vorzeichen (5 → +5,00 %) */
  const pctP = (x, d = 2) => (isNum(x) ? pctF(x / 100, d) : '–');
  const plain = (x, d = 1) => (isNum(x) ? `${de(x * 100, d)} %` : '–');
  const ratio = (x, d = 1) => (isNum(x) ? de(x, d) : '–');
  const money = (v, ccy) => {
    if (!isNum(v)) return '–';
    const s = Math.abs(v) < 1000 ? fmt.price(Math.abs(v), 2) : fmt.volume(Math.abs(v));
    return `${v < 0 ? '−' : ''}${s}${ccy ? ` ${ccy}` : ''}`;
  };
  const date = (ms) => (isNum(ms) ? fmt.time(ms, 'date') : '–');

  const SHORT = {
    '^GDAXI': 'DAX', '^MDAXI': 'MDAX', '^TECDAX': 'TecDAX', '^STOXX50E': 'Euro Stoxx 50', '^FTSE': 'FTSE 100',
    '^GSPC': 'S&P 500', '^DJI': 'Dow Jones', '^IXIC': 'Nasdaq Comp.', '^VIX': 'VIX', '^N225': 'Nikkei 225', '^HSI': 'Hang Seng',
    'GC=F': 'Gold', 'SI=F': 'Silber', 'CL=F': 'Öl WTI', 'BZ=F': 'Öl Brent', 'NG=F': 'Erdgas', 'HG=F': 'Kupfer',
    '^TNX': 'US 10 Jahre', '^TYX': 'US 30 Jahre', '^IRX': 'US 3 Monate',
    'EURUSD=X': 'EUR/USD', 'EURGBP=X': 'EUR/GBP', 'EURCHF=X': 'EUR/CHF', 'EURJPY=X': 'EUR/JPY', 'USDJPY=X': 'USD/JPY', 'GBPUSD=X': 'GBP/USD',
    'BTC-USD': 'Bitcoin', 'ETH-USD': 'Ether', 'SOL-USD': 'Solana', 'XRP-USD': 'XRP',
  };
  const shortName = (it) => SHORT[it.id] || it.name || it.id;

  function quoteOf(ctx, it) {
    return (it && ctx.state.live.get(it.id)) || (it && it.quote) || null;
  }

  function sigBadge(a, big) {
    const s = a && a.ok ? a.signal : null;
    return el('span', {
      class: `sig ${fmt.signalClass(s)}${big ? ' big' : ''}`,
      text: a ? (a.ok ? fmt.signalLabel(a.signal) : 'K. A.') : '…',
      title: a && a.ok ? `Score ${a.score}` : undefined,
    });
  }

  function spark(values, w = 90, h = 18) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('aria-hidden', 'true');
    const v = (values || []).filter(isNum);
    if (v.length < 2) return svg;
    const lo = Math.min(...v);
    const hi = Math.max(...v);
    const span = hi - lo || 1;
    const pts = v.map((x, i) => `${((i / (v.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 1 - ((x - lo) / span) * (h - 2)).toFixed(1)}`);
    const line = document.createElementNS(SVG, 'polyline');
    line.setAttribute('points', pts.join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', v[v.length - 1] >= v[0] ? '#2fd47c' : '#ff5f52');
    line.setAttribute('stroke-width', '1.3');
    svg.append(line);
    return svg;
  }

  function kv(pairs) {
    return el(
      'div',
      { class: 'kv' },
      pairs
        .filter(Boolean)
        .map(([k, v, cls]) => el('div', { class: 'r' }, el('span', { text: k }), el('span', { class: cls || '', text: v }))),
    );
  }

  const head = (text) => el('div', { class: 'h', text });
  const empty = (text) => el('div', { class: 'empty', text });

  /**
   * Sortierbare Tabelle. cols: [{k, label, num, sort:(r)=>v, cell:(r)=>string|Node, cls:(r)=>string}]
   * Sortierzustand je Fenster und Funktion in panel.ui.
   */
  function table(ctx, { id, cols, rows, onRow, selected, groupBy, median, defaultSort, defaultDir = -1 }) {
    const ui = (ctx.panel.ui[id] = ctx.panel.ui[id] || { sort: defaultSort || null, dir: defaultDir });
    let list = [...rows];
    const col = cols.find((c) => c.k === ui.sort);
    if (col && col.sort) {
      list.sort((a, b) => {
        const x = col.sort(a);
        const y = col.sort(b);
        const xa = x === null || x === undefined || (typeof x === 'number' && !Number.isFinite(x));
        const ya = y === null || y === undefined || (typeof y === 'number' && !Number.isFinite(y));
        if (xa && ya) return 0;
        if (xa) return 1; // Lücken immer ans Ende
        if (ya) return -1;
        return (typeof x === 'string' ? x.localeCompare(y) : x - y) * ui.dir;
      });
    }
    const thead = el(
      'tr',
      null,
      cols.map((c) =>
        el('th', {
          class: `${c.num ? 'num' : ''} ${c.sort ? 'sort' : ''} ${ui.sort === c.k ? `sorted ${ui.dir > 0 ? 'asc' : ''}` : ''}`,
          text: c.label,
          onclick: c.sort
            ? () => {
                if (ui.sort === c.k) ui.dir = -ui.dir;
                else {
                  ui.sort = c.k;
                  ui.dir = c.num ? -1 : 1;
                }
                ctx.rerender();
              }
            : undefined,
        }),
      ),
    );
    const body = [];
    let lastGroup = null;
    for (const r of list) {
      if (groupBy && !col) {
        const g = groupBy(r);
        if (g !== lastGroup) {
          body.push(el('tr', { class: 'grp' }, el('td', { colspan: String(cols.length), text: g.toUpperCase() })));
          lastGroup = g;
        }
      }
      body.push(
        el(
          'tr',
          {
            class: `row ${selected && selected === r.id ? 'sel' : ''}`,
            onclick: onRow ? () => onRow(r) : undefined,
          },
          cols.map((c) => {
            const v = c.cell(r);
            return el('td', { class: `${c.num ? 'num' : ''} ${c.cls ? c.cls(r) : ''}` }, v instanceof Node ? v : String(v));
          }),
        ),
      );
    }
    if (median) body.push(median);
    return el('table', { class: 't' }, el('thead', null, thead), el('tbody', null, body));
  }

  // Häufige Spalten
  const C = {
    sym: { k: 'sym', label: 'WERT', sort: (r) => r.id, cell: (r) => r.id.replace(/^BIN:/, ''), cls: () => 'sym' },
    name: (ctx) => ({ k: 'name', label: 'NAME', sort: (r) => shortName(r), cell: (r) => shortName(r), cls: () => 'name' }),
    price: (ctx) => ({ k: 'px', label: 'KURS', num: true, sort: (r) => (quoteOf(ctx, r) || {}).price, cell: (r) => fmt.price((quoteOf(ctx, r) || {}).price), cls: () => 'white' }),
    chg: (ctx) => ({ k: 'chg', label: 'Δ', num: true, sort: (r) => (quoteOf(ctx, r) || {}).change, cell: (r) => { const q = quoteOf(ctx, r) || {}; return isNum(q.change) ? fmt.signed(q.change, fmt.priceDecimals(q.price || 1)) : '–'; }, cls: (r) => tone((quoteOf(ctx, r) || {}).change) }),
    chgPct: (ctx) => ({ k: 'chgp', label: 'Δ %', num: true, sort: (r) => (quoteOf(ctx, r) || {}).changePct, cell: (r) => pctP((quoteOf(ctx, r) || {}).changePct), cls: (r) => tone((quoteOf(ctx, r) || {}).changePct) }),
    m1: { k: 'm1', label: '1M', num: true, sort: (r) => r.perf && r.perf.m1, cell: (r) => pctF(r.perf && r.perf.m1, 1), cls: (r) => tone(r.perf && r.perf.m1) },
    ytd: { k: 'ytd', label: 'YTD', num: true, sort: (r) => r.perf && r.perf.ytd, cell: (r) => pctF(r.perf && r.perf.ytd, 1), cls: (r) => tone(r.perf && r.perf.ytd) },
    votum: { k: 'vot', label: 'VOTUM', sort: (r) => (r.analysis && r.analysis.ok ? r.analysis.score : null), cell: (r) => sigBadge(r.analysis) },
    score: { k: 'score', label: 'SCORE', num: true, sort: (r) => (r.analysis && r.analysis.ok ? r.analysis.score : null), cell: (r) => (r.analysis && r.analysis.ok ? fmt.signed(r.analysis.score, 0) : '–'), cls: (r) => tone(r.analysis && r.analysis.score) },
    spark: { k: 'sp', label: 'VERLAUF', cell: (r) => spark(r.spark) },
  };

  const onRowSec = (ctx) => (r) => ctx.setSec(r.id);

  // ================================================================ Wert-Funktionen

  function secHeader(ctx, it) {
    const q = quoteOf(ctx, it) || {};
    const ms = q.marketState;
    return el(
      'div',
      { class: 'sec-head' },
      el(
        'div',
        { class: 'nm' },
        el(
          'div',
          null,
          el('span', { class: 'id', text: it.id.replace(/^BIN:/, '') }),
          el('span', { class: 'tag', text: it.cls }),
          ms ? el('span', { class: `tag ${ms === 'OPEN' ? 'open' : 'closed'}`, text: { OPEN: 'OFFEN', CLOSED: 'GESCHL.', PRE: 'VORBÖRSE', POST: 'NACHBÖRSE' }[ms] || ms }) : null,
        ),
        el('span', { class: 'full', text: `${it.name || ''}${q.exchange ? ` · ${q.exchange}` : ''}` }),
      ),
      el(
        'div',
        null,
        el('div', { class: 'px' }, fmt.price(q.price), el('span', { class: 'muted', text: ` ${q.currency || ''}` })),
        el('div', { class: tone(q.change), text: `${isNum(q.change) ? fmt.signed(q.change, fmt.priceDecimals(q.price || 1)) : '–'}  ${pctP(q.changePct)}` }),
      ),
      el('div', { style: 'margin-left:auto;text-align:right' }, sigBadge(it.analysis, true), el('div', { class: 'muted', text: q.time ? `Stand ${fmt.time(q.time, 'dateTime')}` : '' })),
    );
  }

  const F = {};

  F.DES = (ctx) => {
    const it = ctx.item;
    const q = quoteOf(ctx, it) || {};
    const f = it.fund || {};
    const p = it.perf || {};
    const out = [secHeader(ctx, it)];
    out.push(
      el(
        'div',
        { class: 'perf' },
        [
          ['TAG', isNum(q.changePct) ? q.changePct / 100 : null],
          ['1W', p.w1],
          ['1M', p.m1],
          ['3M', p.m3],
          ['YTD', p.ytd],
          ['1J', p.y1],
        ].map(([k, v]) => el('div', null, el('b', { text: k }), el('span', { class: tone(v), text: pctF(v, 1) }))),
      ),
    );
    if (isNum(p.lo52) && isNum(p.hi52) && p.hi52 > p.lo52 && isNum(q.price)) {
      const pos = (x) => `${Math.min(100, Math.max(0, ((x - p.lo52) / (p.hi52 - p.lo52)) * 100))}%`;
      const tgt = f.analyst && isNum(f.analyst.target) ? f.analyst.target : null;
      out.push(head('52-WOCHEN-SPANNE'));
      out.push(
        el(
          'div',
          { class: 'range' },
          el('i', { style: `left:${pos(q.price)}`, title: 'Aktueller Kurs' }),
          tgt ? el('i', { class: 'tgt', style: `left:${pos(tgt)}`, title: 'Analysten-Kursziel' }) : null,
        ),
      );
      out.push(
        el(
          'div',
          { class: 'range-l' },
          el('span', { text: `Tief ${fmt.price(p.lo52)}` }),
          el('span', { text: tgt ? `▮ Kurs · ▮ Kursziel ${fmt.price(tgt)}` : '▮ Kurs' }),
          el('span', { text: `Hoch ${fmt.price(p.hi52)}` }),
        ),
      );
    }
    out.push(head('KENNZAHLEN'));
    const v = f.val || {};
    const prof = f.profile || {};
    out.push(
      kv([
        ['Tageshoch', fmt.price(q.high)],
        ['Tagestief', fmt.price(q.low)],
        ['Vortag', fmt.price(q.prevClose)],
        ['Volumen', fmt.volume(q.volume)],
        isNum(v.marketCap) && ['Marktkap.', money(v.marketCap, (f.fin && f.fin.currency) || q.currency)],
        isNum(v.trailingPE) && ['KGV', ratio(v.trailingPE)],
        isNum(v.forwardPE) && ['KGV erwartet', ratio(v.forwardPE)],
        isNum(v.dividendYield) && ['Dividendenrendite', plain(v.dividendYield, 2)],
        isNum(v.beta) && ['Beta', ratio(v.beta, 2)],
        it.analysis && it.analysis.ok && ['Votum-Score', fmt.signed(it.analysis.score, 0), tone(it.analysis.score)],
        isNum(f.earningsDate) && ['Nächste Zahlen', date(f.earningsDate)],
        prof.sector && ['Sektor', prof.sector],
        prof.industry && ['Branche', prof.industry],
        prof.country && ['Land', prof.country],
        isNum(prof.employees) && ['Mitarbeiter', prof.employees.toLocaleString('de-DE')],
      ]),
    );
    if (prof.summary) {
      out.push(head('GESCHÄFTSMODELL'));
      out.push(el('div', { class: 'para', text: prof.summary }));
    }
    return out;
  };

  F.GP = (ctx) => {
    const it = ctx.item;
    const panel = ctx.panel;
    const tf = panel.tf || '6M';
    const key = `${it.id}|${tf}`;
    ctx.tools(
      core.TIMEFRAMES.map((t) =>
        el('button', {
          class: `chip ${t === tf ? 'on' : ''}`,
          text: { '1D': '1T', '5D': '5T', '1M': '1M', '6M': '6M', '1Y': '1J', '5Y': '5J' }[t],
          onclick: () => {
            panel.tf = t;
            ctx.rerender();
          },
        }),
      ),
      el('span', { class: 'muted', style: 'margin-left:auto', text: 'Wischen · 2 Finger Zoom · Doppeltipp Reset' }),
    );
    if (!panel.gpBox) {
      panel.gpBox = el('div', { class: 'cv' });
      panel.gpChart = null;
    }
    const wrap = el('div', { class: 'gp' }, panel.gpBox);
    if (!panel.gpChart) panel.gpChart = new window.MT.Chart(panel.gpBox);
    if (panel.gpKey !== key) {
      panel.gpKey = key;
      panel.gpChart.setData(null);
      ctx.api
        .candles(it.id, tf)
        .then((payload) => {
          if (panel.gpKey === key) panel.gpChart.setData(payload);
        })
        .catch((err) => {
          if (panel.gpKey === key) ctx.status(`Chart ${it.id}: ${err.message}`);
        });
    }
    // Größe nach dem Einhängen neu messen
    requestAnimationFrame(() => panel.gpChart && panel.gpChart.resize());
    return [wrap];
  };

  function factorRows(list) {
    return list.map((f) => {
      const w = Math.abs(f.score) * 50;
      return el(
        'div',
        { class: 'fx' },
        el('div', { class: 'l' }, f.label, el('small', { text: `Gewicht ${Math.round(f.weight * 100)} %` })),
        el('div', { class: 'n', text: f.note }),
        el(
          'div',
          null,
          el('div', { class: 'bar' }, el('i', { style: `left:${f.score >= 0 ? 50 : 50 - w}%;width:${w}%;background:${f.score >= 0 ? 'var(--up)' : 'var(--down)'}` })),
          el('div', { class: `num ${tone(f.score)}`, text: fmt.signed(f.score * 100, 0) }),
        ),
      );
    });
  }

  F.VOTUM = (ctx) => {
    const it = ctx.item;
    const a = it.analysis;
    if (!a) return [secHeader(ctx, it), empty('Für diesen Wert liegt keine Analyse vor.')];
    if (!a.ok) return [secHeader(ctx, it), empty(a.reason || 'Keine Analyse möglich')];
    const out = [
      el(
        'div',
        { class: 'vt' },
        sigBadge(a, true),
        el('span', { class: `sc ${tone(a.score)}`, text: `${fmt.signed(a.score, 0)} / 100` }),
        el('span', { class: 'muted', text: `Übereinstimmung ${a.confidence} %` }),
        a.fundamental
          ? el('span', { class: 'muted' }, 'Technik ', el('b', { class: tone(a.techScore), text: fmt.signed(a.techScore, 0) }), ' · Fundamental ', el('b', { class: tone(a.fundamental.score), text: fmt.signed(a.fundamental.score, 0) }))
          : null,
      ),
      el('div', { class: 'gauge' }, el('i', { style: `left:${(a.score + 100) / 2}%` })),
      el('div', { class: 'range-l' }, el('span', { text: 'STARK VERK.' }), el('span', { text: 'HALTEN' }), el('span', { text: 'STARK KAUFEN' })),
      head(a.fundamental ? 'TECHNIK (50 %)' : 'TECHNIK'),
      ...factorRows(a.factors),
    ];
    if (a.fundamental) out.push(head('FUNDAMENTAL & FLÜSSE (50 %)'), ...factorRows(a.fundamental.factors));
    const lv = a.levels;
    const ind = a.indicators;
    out.push(
      head(`MARKEN (${lv.bias === 'long' ? 'Long' : 'Short'}, ATR-basiert)`),
      kv([
        ['Stop (2×ATR)', fmt.price(lv.stop)],
        ['Ziel (3×ATR)', fmt.price(lv.target)],
        ['Unterstützung 20T', fmt.price(lv.support)],
        ['Widerstand 20T', fmt.price(lv.resistance)],
        ['RSI 14', isNum(ind.rsi14) ? de(ind.rsi14, 1) : '–'],
        ['Volatilität p. a.', isNum(ind.volatility) ? `${de(ind.volatility, 1)} %` : '–'],
        ['SMA 50', fmt.price(ind.sma50)],
        ['SMA 200', fmt.price(ind.sma200)],
      ]),
      el('div', { class: 'para muted', text: 'Regelbasierte Analyse aus Kursdaten und öffentlichen Unternehmensdaten – keine Anlageberatung.' }),
    );
    return out;
  };

  F.FA = (ctx) => {
    const it = ctx.item;
    const f = it.fund;
    if (!f || (!f.fin && !f.val)) return [secHeader(ctx, it), empty('Keine Finanzdaten – nur für Aktien verfügbar.')];
    const fi = f.fin || {};
    const v = f.val || {};
    const ccy = fi.currency || '';
    const fcfm = isNum(fi.fcf) && isNum(fi.revenue) && fi.revenue > 0 ? fi.fcf / fi.revenue : null;
    const net = isNum(fi.cash) && isNum(fi.debt) ? fi.cash - fi.debt : null;
    return [
      secHeader(ctx, it),
      head(`ERFOLG (letzte 12 Monate${ccy ? `, ${ccy}` : ''})`),
      kv([
        ['Umsatz', money(fi.revenue)],
        ['Umsatzwachstum', pctF(fi.revenueGrowth, 1), tone(fi.revenueGrowth)],
        ['Gewinnwachstum', pctF(fi.earningsGrowth, 1), tone(fi.earningsGrowth)],
        ['Bruttomarge', plain(fi.grossMargin)],
        ['Operative Marge', plain(fi.opMargin)],
        ['Nettomarge', plain(fi.profitMargin)],
        ['Eigenkapitalrendite', plain(fi.roe)],
      ]),
      head('CASHFLOW & BILANZ'),
      kv([
        ['Operativer Cashflow', money(fi.ocf), tone(fi.ocf)],
        ['Free Cashflow', money(fi.fcf), tone(fi.fcf)],
        ['FCF-Marge', plain(fcfm), tone(fcfm)],
        ['Liquide Mittel', money(fi.cash)],
        ['Schulden', money(fi.debt)],
        ['Nettoliquidität', money(net), tone(net)],
        ['Schulden/Eigenkapital', isNum(fi.dte) ? `${ratio(fi.dte / 100, 2)}×` : '–'],
      ]),
      head('BEWERTUNG'),
      kv([
        ['Marktkapitalisierung', money(v.marketCap)],
        ['KGV', ratio(v.trailingPE)],
        ['KGV erwartet', ratio(v.forwardPE)],
        ['PEG', ratio(v.peg, 2)],
        ['Kurs/Buchwert', ratio(v.priceToBook, 2)],
        ['Dividendenrendite', plain(v.dividendYield, 2)],
        ['Beta', ratio(v.beta, 2)],
      ]),
      el('div', { class: 'para muted', text: `Quelle: ${(f.sources || []).join(', ')} · Stand ${fmt.time(f.asOf, 'dateTime')}` }),
    ];
  };

  F.ANR = (ctx) => {
    const it = ctx.item;
    const a = it.fund && it.fund.analyst;
    if (!a) return [secHeader(ctx, it), empty('Keine Analystendaten für diesen Wert.')];
    const q = quoteOf(ctx, it) || {};
    const up = (t) => (isNum(t) && isNum(q.price) && q.price > 0 ? t / q.price - 1 : null);
    const out = [
      secHeader(ctx, it),
      el(
        'div',
        { class: 'vt' },
        el('span', { class: 'sc white', text: core.consensusLabel(a.mean).toUpperCase() }),
        el('span', { class: 'muted', text: `Ø ${ratio(a.mean, 2)} auf der Skala 1 (stark kaufen) bis 5 (verkaufen) · ${a.count} Analysten` }),
      ),
    ];
    const v = a.votes;
    if (v) {
      const seg = (n, cls, label) => (n ? el('div', { class: cls, style: `flex:${n}`, title: `${label}: ${n}`, text: String(n) }) : null);
      out.push(
        head('EMPFEHLUNGEN DIESEN MONAT'),
        el('div', { class: 'votes' }, seg(v.strongBuy, 'v-sb', 'Stark kaufen'), seg(v.buy, 'v-b', 'Kaufen'), seg(v.hold, 'v-h', 'Halten'), seg(v.sell, 'v-s', 'Verkaufen'), seg(v.strongSell, 'v-ss', 'Stark verkaufen')),
        el('div', { class: 'range-l', text: `Stark kaufen ${v.strongBuy} · Kaufen ${v.buy} · Halten ${v.hold} · Verkaufen ${v.sell} · Stark verkaufen ${v.strongSell}` }),
      );
    }
    if (isNum(a.targetLow) && isNum(a.targetHigh) && a.targetHigh > a.targetLow) {
      const lo = Math.min(a.targetLow, q.price || a.targetLow);
      const hi = Math.max(a.targetHigh, q.price || a.targetHigh);
      const pos = (x) => `${((x - lo) / (hi - lo)) * 100}%`;
      out.push(
        head('KURSZIELE'),
        el('div', { class: 'range' }, isNum(q.price) ? el('i', { style: `left:${pos(q.price)}`, title: 'Kurs' }) : null, isNum(a.target) ? el('i', { class: 'tgt', style: `left:${pos(a.target)}`, title: 'Kursziel Ø' }) : null),
        el('div', { class: 'range-l' }, el('span', { text: fmt.price(lo) }), el('span', { text: '▮ Kurs (weiß) · ▮ Kursziel Ø (blau)' }), el('span', { text: fmt.price(hi) })),
      );
    }
    out.push(
      kv([
        ['Kursziel Tief', `${fmt.price(a.targetLow)} (${pctF(up(a.targetLow), 1)})`, tone(up(a.targetLow))],
        ['Kursziel Ø', `${fmt.price(a.target)} (${pctF(up(a.target), 1)})`, tone(up(a.target))],
        ['Kursziel Hoch', `${fmt.price(a.targetHigh)} (${pctF(up(a.targetHigh), 1)})`, tone(up(a.targetHigh))],
        ['Aktueller Kurs', fmt.price(q.price)],
      ]),
    );
    return out;
  };

  F.INS = (ctx) => {
    const it = ctx.item;
    const ins = it.fund && it.fund.insider;
    if (!ins) return [secHeader(ctx, it), empty('Keine Insider-Meldungen verfügbar (für US-Werte über die SEC, sonst lückenhaft).')];
    return [
      secHeader(ctx, it),
      kv([
        ['Käufe am Markt', `${ins.buys} · ${money(ins.buyValue)}`, ins.buys ? 'up' : ''],
        ['Verkäufe am Markt', `${ins.sells} · ${money(ins.sellValue)}`, ins.sells ? 'down' : ''],
        ['Zeitraum', '6 Monate'],
        ['Quelle', ins.source],
      ]),
      ins.tx.length
        ? table(ctx, {
            id: 'INS',
            defaultSort: 'd',
            rows: ins.tx.map((t, i) => ({ ...t, id: `t${i}` })),
            cols: [
              { k: 'd', label: 'DATUM', sort: (r) => r.date, cell: (r) => date(r.date) },
              { k: 'n', label: 'NAME', sort: (r) => r.name, cell: (r) => r.name, cls: () => 'white' },
              { k: 'r', label: 'FUNKTION', cell: (r) => r.role || '', cls: () => 'name' },
              { k: 'a', label: 'ART', sort: (r) => r.code, cell: (r) => (r.code === 'P' ? 'KAUF' : 'VERKAUF'), cls: (r) => (r.code === 'P' ? 'up' : 'down') },
              { k: 's', label: 'STÜCK', num: true, sort: (r) => r.shares, cell: (r) => (isNum(r.shares) ? r.shares.toLocaleString('de-DE') : '–') },
              { k: 'p', label: 'KURS', num: true, sort: (r) => r.price, cell: (r) => fmt.price(r.price) },
              { k: 'v', label: 'WERT', num: true, sort: (r) => r.value, cell: (r) => money(r.value) },
            ],
          })
        : empty('Keine Käufe oder Verkäufe am offenen Markt gemeldet.'),
    ];
  };

  F.GOV = (ctx) => {
    const it = ctx.item;
    const g = it.fund && it.fund.gov;
    if (!g) return [secHeader(ctx, it), empty('Für diesen Wert werden keine US-Staatsaufträge erfasst.')];
    const growth = g.prior12m > 0 ? g.total12m / g.prior12m - 1 : null;
    const max = Math.max(g.total12m, g.prior12m, 1);
    const bar = (label, v, color) =>
      el(
        'div',
        { class: 'fx' },
        el('div', { class: 'l', text: label }),
        el('div', null, el('div', { style: `height:12px;width:${(v / max) * 100}%;background:${color}` })),
        el('div', { class: 'num white', text: money(v, 'USD') }),
      );
    const rev = it.fund.fin && it.fund.fin.revenue;
    return [
      secHeader(ctx, it),
      head('US-REGIERUNGSAUFTRÄGE (USAspending.gov)'),
      bar('Letzte 12 Monate', g.total12m, 'var(--amber)'),
      bar('12 Monate davor', g.prior12m, '#5a6470'),
      kv([
        ['Veränderung', pctF(growth, 0), tone(growth)],
        isNum(rev) && rev > 0 && ['Anteil am Umsatz (ca.)', plain(g.total12m / rev)],
        ['Empfänger-Suche', g.terms.join(', ')],
      ]),
      head('GRÖSSTE AUFTRÄGE MIT ZAHLUNGEN IN DEN LETZTEN 12 MONATEN · Betrag = Gesamtvolumen · antippen öffnet den Auftrag'),
      g.top.length
        ? table(ctx, {
            id: 'GOV',
            defaultSort: 'a',
            rows: g.top.map((t, i) => ({ ...t, id: `g${i}` })),
            onRow: (r) => r.url && ctx.api.openExternal(r.url),
            cols: [
              { k: 'a', label: 'BETRAG', num: true, sort: (r) => r.amount, cell: (r) => money(r.amount, 'USD'), cls: () => 'white' },
              { k: 'g', label: 'BEHÖRDE', sort: (r) => r.agency, cell: (r) => r.agency },
              { k: 'd', label: 'START', sort: (r) => r.date, cell: (r) => date(r.date) },
              { k: 'r', label: 'EMPFÄNGER', cell: (r) => r.recipient, cls: () => 'name' },
              { k: 'x', label: 'GEGENSTAND', cell: (r) => r.desc, cls: () => 'name' },
            ],
          })
        : empty('Keine Aufträge in den letzten 12 Monaten gefunden.'),
    ];
  };

  F.DEAL = (ctx) => {
    const it = ctx.item;
    const d = it.fund && it.fund.deals;
    if (!d) return [secHeader(ctx, it), empty('Pflichtmeldungen zu Verträgen gibt es nur für US-Firmen (SEC 8-K).')];
    if (!d.length) return [secHeader(ctx, it), empty('Keine Meldungen zu Verträgen, Übernahmen oder Finanzierungen in den letzten 12 Monaten.')];
    return [
      secHeader(ctx, it),
      head('WESENTLICHE VERTRÄGE, DEALS & ÜBERNAHMEN (SEC 8-K) · antippen öffnet die Meldung'),
      ...d.map((x) =>
        el('div', { class: 'li', onclick: () => ctx.api.openExternal(x.url) }, el('div', { class: 'ttl', text: x.label }), el('div', { class: 'meta', text: `${date(x.date)} · Form 8-K` })),
      ),
    ];
  };

  F.RV = (ctx) => {
    const it = ctx.item;
    if (it.cls !== 'AKTIE') return [secHeader(ctx, it), empty('Peer-Vergleich gibt es für Aktien.')];
    const all = ctx.state.u.items.filter((x) => x.cls === 'AKTIE');
    const sector = it.fund && it.fund.profile && it.fund.profile.sector;
    let peers = sector ? all.filter((x) => x.fund && x.fund.profile && x.fund.profile.sector === sector) : [];
    let basis = `Sektor ${sector}`;
    if (peers.length < 4) {
      peers = all.filter((x) => x.group === it.group);
      basis = `Gruppe ${it.group}`;
    }
    const val = (r, path) => path.split('.').reduce((o, k) => (o ? o[k] : undefined), r.fund || {});
    const fcfm = (r) => {
      const fi = (r.fund && r.fund.fin) || {};
      return isNum(fi.fcf) && isNum(fi.revenue) && fi.revenue > 0 ? fi.fcf / fi.revenue : null;
    };
    const upside = (r) => {
      const a = r.fund && r.fund.analyst;
      const q = quoteOf(ctx, r) || {};
      return a && isNum(a.target) && isNum(q.price) && q.price > 0 ? a.target / q.price - 1 : null;
    };
    const metrics = [
      { k: 'pe', label: 'KGV E', get: (r) => val(r, 'val.forwardPE'), show: (x) => ratio(x), num: true },
      { k: 'rg', label: 'UMSATZ Δ', get: (r) => val(r, 'fin.revenueGrowth'), show: (x) => pctF(x, 1), tone: true },
      { k: 'om', label: 'OP. MARGE', get: (r) => val(r, 'fin.opMargin'), show: (x) => plain(x) },
      { k: 'fc', label: 'FCF-MARGE', get: fcfm, show: (x) => plain(x) },
      { k: 'up', label: 'POTENZIAL', get: upside, show: (x) => pctF(x, 1), tone: true },
    ];
    const median = (vals) => {
      const v = vals.filter(isNum).sort((a, b) => a - b);
      if (!v.length) return null;
      const m = Math.floor(v.length / 2);
      return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
    };
    const cols = [
      C.sym,
      C.name(ctx),
      C.chgPct(ctx),
      C.ytd,
      C.votum,
      ...metrics.map((m) => ({ k: m.k, label: m.label, num: true, sort: m.get, cell: (r) => m.show(m.get(r)), cls: (r) => (m.tone ? tone(m.get(r)) : '') })),
    ];
    const medRow = el(
      'tr',
      { class: 'med' },
      el('td', { text: 'MEDIAN' }),
      el('td', { text: `${peers.length} Werte` }),
      el('td', { class: 'num', text: pctP(median(peers.map((r) => (quoteOf(ctx, r) || {}).changePct))) }),
      el('td', { class: 'num', text: pctF(median(peers.map((r) => r.perf && r.perf.ytd)), 1) }),
      el('td', { text: '' }),
      ...metrics.map((m) => el('td', { class: 'num', text: m.show(median(peers.map(m.get))) })),
    );
    return [
      secHeader(ctx, it),
      head(`VERGLEICH · ${basis}`),
      table(ctx, { id: 'RV', defaultSort: 'pe', defaultDir: 1, rows: peers, cols, selected: it.id, onRow: onRowSec(ctx), median: medRow }),
    ];
  };

  function newsList(ctx, items, showSym) {
    if (!items.length) return [empty('Keine Nachrichten.')];
    return items.map((n) =>
      el(
        'div',
        { class: 'li', onclick: () => ctx.api.openExternal(n.link) },
        el('div', { class: 'ttl', text: n.title }),
        el(
          'div',
          { class: 'meta' },
          showSym ? el('b', { text: `${n.symbol} ` }) : null,
          `${n.source || ''}${n.time ? ` · ${fmt.time(n.time, 'dateTime')}` : ''}`,
        ),
      ),
    );
  }

  F.CN = (ctx) => [secHeader(ctx, ctx.item), head('NACHRICHTEN · antippen öffnet den Artikel'), ...newsList(ctx, ctx.item.news || [], false)];

  // ================================================================ Markt-Funktionen

  const byCls = (ctx, cls) => ctx.state.u.items.filter((x) => x.cls === cls);

  F.WEI = (ctx) => {
    const rows = byCls(ctx, 'INDEX');
    const order = ['Europa', 'Amerika', 'Asien/Pazifik'];
    rows.sort((a, b) => order.indexOf(a.region) - order.indexOf(b.region));
    return [
      table(ctx, {
        id: 'WEI',
        rows,
        groupBy: (r) => r.region || 'Weitere',
        selected: ctx.state.sec,
        onRow: onRowSec(ctx),
        cols: [C.sym, C.name(ctx), C.price(ctx), C.chg(ctx), C.chgPct(ctx), C.m1, C.ytd, C.spark, C.votum],
      }),
    ];
  };

  F.MOV = (ctx) => {
    const st = byCls(ctx, 'AKTIE').filter((r) => isNum((quoteOf(ctx, r) || {}).changePct));
    st.sort((a, b) => quoteOf(ctx, b).changePct - quoteOf(ctx, a).changePct);
    const cols = [C.sym, C.name(ctx), C.price(ctx), C.chgPct(ctx), { k: 'vol', label: 'VOLUMEN', num: true, cell: (r) => fmt.volume((quoteOf(ctx, r) || {}).volume) }, C.votum];
    const n = Math.min(10, Math.floor(st.length / 2));
    return [
      head('GEWINNER (TAG)'),
      table(ctx, { id: 'MOVU', rows: st.slice(0, n), cols, selected: ctx.state.sec, onRow: onRowSec(ctx) }),
      head('VERLIERER (TAG)'),
      table(ctx, { id: 'MOVD', rows: st.slice(-n).reverse(), cols, selected: ctx.state.sec, onRow: onRowSec(ctx) }),
    ];
  };

  const HM_GROUPS = [
    ['Alle', null],
    ['DAX', 'DAX-Werte'],
    ['US', 'US-Werte'],
    ['Rüstung', 'Rüstung & Staatsaufträge'],
  ];

  function heatColor(v, scale) {
    if (!isNum(v)) return '#2a3038';
    const t = Math.max(-1, Math.min(1, v / scale));
    const mix = (a, b, k) => Math.round(a + (b - a) * k);
    const grey = [58, 64, 72];
    const end = t >= 0 ? [22, 150, 82] : [196, 44, 36];
    const k = Math.abs(t);
    return `rgb(${mix(grey[0], end[0], k)},${mix(grey[1], end[1], k)},${mix(grey[2], end[2], k)})`;
  }

  F.HMAP = (ctx) => {
    const panel = ctx.panel;
    const ui = (panel.ui.HMAP = panel.ui.HMAP || { group: null, metric: 'day' });
    ctx.tools(
      ...HM_GROUPS.map(([label, g]) => el('button', { class: `chip ${ui.group === g ? 'on' : ''}`, text: label, onclick: () => ((ui.group = g), ctx.rerender()) })),
      el('span', { class: 'muted', text: '·' }),
      ...[
        ['Tag', 'day'],
        ['1M', 'm1'],
        ['YTD', 'ytd'],
      ].map(([label, m]) => el('button', { class: `chip ${ui.metric === m ? 'on' : ''}`, text: label, onclick: () => ((ui.metric = m), ctx.rerender()) })),
      el('span', { class: 'muted', style: 'margin-left:auto', text: 'Fläche = Börsenwert' }),
    );
    const rows = byCls(ctx, 'AKTIE').filter((r) => !ui.group || r.group === ui.group);
    const metric = (r) => (ui.metric === 'day' ? ((quoteOf(ctx, r) || {}).changePct || 0) / 100 : r.perf && r.perf[ui.metric]);
    const scale = ui.metric === 'day' ? 0.03 : ui.metric === 'm1' ? 0.1 : 0.3;
    const box = el('div', { class: 'hmap' });
    const layout = () => {
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (!w || !h) return;
      const caps = rows.map((r) => ({ id: r.id, value: (r.fund && r.fund.val && r.fund.val.marketCap) || 1e10 }));
      const rects = core.squarify(caps, w, h);
      box.replaceChildren(
        ...rects.map((rc) => {
          const r = rows.find((x) => x.id === rc.id);
          const v = metric(r);
          const big = rc.w > 70 && rc.h > 34;
          return el(
            'div',
            {
              class: 'tile',
              style: `left:${rc.x}px;top:${rc.y}px;width:${rc.w}px;height:${rc.h}px;background:${heatColor(v, scale)}`,
              title: `${shortName(r)} ${pctF(v, 2)}`,
              onclick: () => ctx.setSec(r.id),
            },
            el('b', { text: rc.w > 40 ? r.id.replace(/\.DE$/, '') : '' }),
            big ? el('span', { text: pctF(v, 1) }) : null,
          );
        }),
      );
    };
    if (panel.hmObserver) panel.hmObserver.disconnect();
    panel.hmObserver = new ResizeObserver(layout);
    panel.hmObserver.observe(box);
    return [box];
  };

  const EQS_GROUPS = HM_GROUPS;
  const VOTUM_FILTER = [
    ['Alle', null],
    ['Kaufen', (s) => s === 'BUY' || s === 'STRONG BUY'],
    ['Halten', (s) => s === 'HOLD'],
    ['Verkaufen', (s) => s === 'SELL' || s === 'STRONG SELL'],
  ];

  F.EQS = (ctx) => {
    const panel = ctx.panel;
    const ui = (panel.ui.EQSF = panel.ui.EQSF || { group: null, vot: 0 });
    ctx.tools(
      ...EQS_GROUPS.map(([label, g]) => el('button', { class: `chip ${ui.group === g ? 'on' : ''}`, text: label, onclick: () => ((ui.group = g), ctx.rerender()) })),
      el('span', { class: 'muted', text: '·' }),
      ...VOTUM_FILTER.map(([label], i) => el('button', { class: `chip ${ui.vot === i ? 'on' : ''}`, text: label, onclick: () => ((ui.vot = i), ctx.rerender()) })),
    );
    const vf = VOTUM_FILTER[ui.vot][1];
    const rows = byCls(ctx, 'AKTIE').filter((r) => (!ui.group || r.group === ui.group) && (!vf || (r.analysis && r.analysis.ok && vf(r.analysis.signal))));
    const g = (r, path) => path.split('.').reduce((o, k) => (o ? o[k] : undefined), r.fund || {});
    const fcfm = (r) => {
      const fi = (r.fund && r.fund.fin) || {};
      return isNum(fi.fcf) && isNum(fi.revenue) && fi.revenue > 0 ? fi.fcf / fi.revenue : null;
    };
    const upside = (r) => {
      const a = r.fund && r.fund.analyst;
      const q = quoteOf(ctx, r) || {};
      return a && isNum(a.target) && isNum(q.price) && q.price > 0 ? a.target / q.price - 1 : null;
    };
    const tech = (r) => (r.analysis && r.analysis.ok ? (isNum(r.analysis.techScore) ? r.analysis.techScore : r.analysis.score) : null);
    const fund = (r) => (r.analysis && r.analysis.fundamental ? r.analysis.fundamental.score : null);
    return [
      el('div', { class: 'h', text: `${rows.length} TREFFER · Spaltenkopf antippen zum Sortieren` }),
      table(ctx, {
        id: 'EQS',
        defaultSort: 'score',
        rows,
        selected: ctx.state.sec,
        onRow: onRowSec(ctx),
        cols: [
          C.sym,
          C.name(ctx),
          C.price(ctx),
          C.chgPct(ctx),
          C.ytd,
          C.votum,
          C.score,
          { k: 'te', label: 'TECH', num: true, sort: tech, cell: (r) => (isNum(tech(r)) ? fmt.signed(tech(r), 0) : '–'), cls: (r) => tone(tech(r)) },
          { k: 'fu', label: 'FUND', num: true, sort: fund, cell: (r) => (isNum(fund(r)) ? fmt.signed(fund(r), 0) : '–'), cls: (r) => tone(fund(r)) },
          { k: 'pe', label: 'KGV E', num: true, sort: (r) => g(r, 'val.forwardPE'), cell: (r) => ratio(g(r, 'val.forwardPE')) },
          { k: 'rg', label: 'UMS. Δ', num: true, sort: (r) => g(r, 'fin.revenueGrowth'), cell: (r) => pctF(g(r, 'fin.revenueGrowth'), 1), cls: (r) => tone(g(r, 'fin.revenueGrowth')) },
          { k: 'fc', label: 'FCF-M.', num: true, sort: fcfm, cell: (r) => plain(fcfm(r)) },
          { k: 'an', label: 'ANALYST Ø', num: true, sort: (r) => g(r, 'analyst.mean'), cell: (r) => ratio(g(r, 'analyst.mean'), 2) },
          { k: 'up', label: 'POTENZ.', num: true, sort: upside, cell: (r) => pctF(upside(r), 1), cls: (r) => tone(upside(r)) },
          { k: 'sh', label: 'SHORT', num: true, sort: (r) => g(r, 'short.pctFloat'), cell: (r) => plain(g(r, 'short.pctFloat')) },
        ],
      }),
    ];
  };

  F.SIGS = (ctx) => [
    table(ctx, {
      id: 'SIGS',
      rows: ctx.state.u.items,
      groupBy: (r) => r.group,
      selected: ctx.state.sec,
      onRow: onRowSec(ctx),
      cols: [
        C.sym,
        C.name(ctx),
        C.price(ctx),
        C.chgPct(ctx),
        C.votum,
        C.score,
        { k: 'te', label: 'TECHNIK', num: true, sort: (r) => (r.analysis && r.analysis.ok ? r.analysis.techScore ?? r.analysis.score : null), cell: (r) => (r.analysis && r.analysis.ok ? fmt.signed(r.analysis.techScore ?? r.analysis.score, 0) : '–') },
        { k: 'fu', label: 'FUND.', num: true, sort: (r) => (r.analysis && r.analysis.fundamental ? r.analysis.fundamental.score : null), cell: (r) => (r.analysis && r.analysis.fundamental ? fmt.signed(r.analysis.fundamental.score, 0) : '–') },
      ],
    }),
  ];

  F.ERN = (ctx) => {
    const now = Date.now();
    const rows = byCls(ctx, 'AKTIE').filter((r) => r.fund && isNum(r.fund.earningsDate) && r.fund.earningsDate >= now - DAY);
    if (!rows.length) return [empty('Keine kommenden Termine im Datensatz.')];
    return [
      table(ctx, {
        id: 'ERN',
        defaultSort: 'd',
        defaultDir: 1,
        rows,
        selected: ctx.state.sec,
        onRow: onRowSec(ctx),
        cols: [
          { k: 'd', label: 'DATUM', sort: (r) => r.fund.earningsDate, cell: (r) => fmt.time(r.fund.earningsDate, 'date'), cls: () => 'white' },
          { k: 'in', label: 'IN TAGEN', num: true, sort: (r) => r.fund.earningsDate, cell: (r) => String(Math.max(0, core.daysUntil(r.fund.earningsDate, now))) },
          C.sym,
          C.name(ctx),
          C.votum,
          { k: 'an', label: 'ANALYST Ø', num: true, sort: (r) => r.fund.analyst && r.fund.analyst.mean, cell: (r) => ratio(r.fund.analyst && r.fund.analyst.mean, 2) },
        ],
      }),
    ];
  };

  F.FX = (ctx) => {
    const fx = byCls(ctx, 'DEVISE');
    const quotes = Object.fromEntries(fx.map((r) => [r.id, quoteOf(ctx, r)]));
    const { currencies, matrix } = core.fxMatrix(core.eurRates(quotes));
    const out = [table(ctx, { id: 'FX', rows: fx, selected: ctx.state.sec, onRow: onRowSec(ctx), cols: [C.sym, C.name(ctx), C.price(ctx), C.chg(ctx), C.chgPct(ctx), C.m1, C.ytd, C.spark] })];
    if (currencies.length > 2) {
      out.push(
        head('KREUZKURSE · 1 Einheit (Zeile) in Währung (Spalte)'),
        el(
          'table',
          { class: 't' },
          el('thead', null, el('tr', null, el('th', { text: '' }), currencies.map((c) => el('th', { class: 'num', text: c })))),
          el(
            'tbody',
            null,
            currencies.map((a) =>
              el(
                'tr',
                null,
                el('td', { class: 'sym', text: a }),
                currencies.map((b) => el('td', { class: `num ${a === b ? 'muted' : 'white'}`, text: a === b ? '—' : fmt.price(matrix[a][b], matrix[a][b] >= 100 ? 2 : 4) })),
              ),
            ),
          ),
        ),
      );
    }
    return out;
  };

  F.CMDTY = (ctx) => [
    table(ctx, {
      id: 'CMDTY',
      rows: byCls(ctx, 'ROHSTOFF'),
      selected: ctx.state.sec,
      onRow: onRowSec(ctx),
      cols: [C.sym, C.name(ctx), C.price(ctx), { k: 'ccy', label: 'WHG', cell: (r) => (quoteOf(ctx, r) || {}).currency || '' }, C.chg(ctx), C.chgPct(ctx), C.m1, C.ytd, C.spark, C.votum],
    }),
  ];

  F.ZINS = (ctx) => [
    table(ctx, {
      id: 'ZINS',
      rows: byCls(ctx, 'ZINS'),
      selected: ctx.state.sec,
      onRow: onRowSec(ctx),
      cols: [
        C.sym,
        C.name(ctx),
        { k: 'y', label: 'RENDITE', num: true, sort: (r) => (quoteOf(ctx, r) || {}).price, cell: (r) => { const p = (quoteOf(ctx, r) || {}).price; return isNum(p) ? `${de(p, 3)} %` : '–'; }, cls: () => 'white' },
        { k: 'bp', label: 'Δ BP', num: true, sort: (r) => (quoteOf(ctx, r) || {}).change, cell: (r) => { const c = (quoteOf(ctx, r) || {}).change; return isNum(c) ? fmt.signed(c * 100, 1) : '–'; }, cls: (r) => tone((quoteOf(ctx, r) || {}).change) },
        C.m1,
        C.spark,
      ],
    }),
    el('div', { class: 'para muted', text: 'Renditen von US-Staatsanleihen in Prozent; Δ in Basispunkten (1 BP = 0,01 Prozentpunkte).' }),
  ];

  F.KRYPTO = (ctx) => {
    const rows = [...byCls(ctx, 'KRYPTO')];
    for (const e of ctx.state.watchEntries()) if (e.id.startsWith('BIN:') && !rows.some((r) => r.id === e.id)) rows.push(e);
    return [table(ctx, { id: 'KRYPTO', rows, selected: ctx.state.sec, onRow: onRowSec(ctx), cols: [C.sym, C.name(ctx), C.price(ctx), C.chg(ctx), C.chgPct(ctx), C.m1, C.ytd, C.spark, C.votum] })];
  };

  F.TOP = (ctx) => {
    const all = ctx.state.u.items.flatMap((r) => r.news || []);
    const seen = new Set();
    const uniq = all.filter((n) => (seen.has(n.link) ? false : (seen.add(n.link), true)));
    uniq.sort((a, b) => (b.time || 0) - (a.time || 0));
    return [head('NEUESTE SCHLAGZEILEN ÜBER ALLE WERTE · antippen öffnet den Artikel'), ...newsList(ctx, uniq.slice(0, 80), true)];
  };

  F.MON = (ctx) => {
    const rows = ctx.state.watchEntries();
    if (!rows.length) return [empty('Watchlist leer. Mit ADD <WERT> hinzufügen, z. B. ADD SAP.DE')];
    return [
      table(ctx, {
        id: 'MON',
        rows,
        selected: ctx.state.sec,
        onRow: onRowSec(ctx),
        cols: [C.sym, C.name(ctx), C.price(ctx), C.chg(ctx), C.chgPct(ctx), C.votum, C.score, C.spark],
      }),
      el('div', { class: 'para muted', text: 'ADD <WERT> fügt hinzu, DEL <WERT> entfernt. Krypto wie BTCUSDT läuft in der Live-Version in Echtzeit.' }),
    ];
  };

  F.ALRT = (ctx) => {
    const alerts = ctx.state.alerts || [];
    const log = [...(ctx.state.signalLog || [])].reverse();
    return [
      head('PREISALARME · neu mit: ALERT [WERT] > 200'),
      alerts.length
        ? table(ctx, {
            id: 'ALRT',
            rows: alerts,
            cols: [
              { k: 's', label: 'WERT', cell: (r) => r.symbolId, cls: () => 'sym' },
              { k: 'c', label: 'BEDINGUNG', cell: (r) => `${r.op === '>=' ? '≥' : '≤'} ${fmt.price(r.price)}` },
              { k: 'st', label: 'STATUS', cell: (r) => (r.triggeredAt ? `ausgelöst ${fmt.time(r.triggeredAt, 'dateTime')} bei ${fmt.price(r.triggerPrice)}` : 'aktiv'), cls: (r) => (r.triggeredAt ? 'amber' : 'up') },
              { k: 'x', label: '', cell: (r) => el('button', { class: 'chip', text: 'LÖSCHEN', onclick: (ev) => (ev.stopPropagation(), ctx.api.removeAlert(r.id)) }) },
            ],
          })
        : empty('Keine Alarme.'),
      head('SIGNALWECHSEL'),
      log.length
        ? table(ctx, {
            id: 'LOG',
            rows: log.map((s, i) => ({ ...s, id: s.id, key: i })),
            onRow: onRowSec(ctx),
            cols: [
              { k: 't', label: 'ZEIT', cell: (r) => fmt.time(r.time, 'dateTime') },
              { k: 's', label: 'WERT', cell: (r) => r.display, cls: () => 'sym' },
              { k: 'f', label: 'VON', cell: (r) => sigBadge({ ok: true, signal: r.from }) },
              { k: 'to', label: 'NACH', cell: (r) => sigBadge({ ok: true, signal: r.to }) },
              { k: 'sc', label: 'SCORE', num: true, cell: (r) => fmt.signed(r.score, 0) },
            ],
          })
        : empty('Noch keine Signalwechsel in dieser Sitzung.'),
    ];
  };

  F.HELP = () => [
    head('FUNKTIONEN · Eingabe: WERT FUNKTION, z. B. „SAP FA“, „DAX GP 1J“, „HMAP“'),
    el(
      'div',
      { class: 'help-grid' },
      core.FUNCTIONS.flatMap((f) => [el('b', { text: f.code }), el('span', null, el('span', { class: 'white', text: f.name }), ` – ${f.desc}${f.scope === 'sec' ? ' (für den gewählten Wert)' : ''}`)]),
    ),
    head('BEFEHLE'),
    el(
      'div',
      { class: 'help-grid' },
      [
        ['1–4', 'Fenster wählen'],
        ['LAYOUT 1/2/4', 'Anzahl der Fenster'],
        ['ADD / DEL', 'Watchlist bearbeiten (ohne Wert: aktueller Wert)'],
        ['ALERT', 'Preisalarm, z. B. ALERT DAX > 26.000'],
        ['BUY / SHORT', 'Übungsdepot: BUY SAP 10 X3 (10 Stück, Hebel 3) · SHORT DAX 1 X5 · BUY AAPL 2000€ X2 (2.000 € Einsatz)'],
        ['CLOSE', 'Position schließen: CLOSE SAP · CLOSE ALL · DEPOTRESET'],
        ['1T…5J', 'Chart-Zeitraum, z. B. „AAPL 1J“'],
        ['Kürzel', 'DAX, SPX, DOW, NASDAQ, GOLD, BRENT, BTC, US10Y, EURUSD …'],
      ].flatMap(([k, d]) => [el('b', { text: k }), el('span', { text: d })]),
    ),
    el('div', { class: 'para muted', text: 'Tipp: Einen Wert in irgendeiner Tabelle antippen – alle Wert-Fenster (Chart, Beschreibung, Votum …) springen mit.' }),
  ];

  // ================================================================ Trading-Werkzeuge

  const BT = window.__mtRequire('backtest');
  const RISK = window.__mtRequire('risk');
  const IND = window.__mtRequire('indicators');

  const RULES = {
    votum: { label: 'Votum (Technik)', series: (c, ppy) => BT.signalSeries(c, { periodsPerYear: ppy }) },
    sma200: {
      label: 'Kurs > SMA 200',
      series: (c) => {
        const s = IND.sma(c.map((x) => x.c), 200);
        return c.map((x, i) => ({ t: x.t, signal: s[i] === null ? null : x.c > s[i] ? 'BUY' : 'SELL', score: null }));
      },
    },
    cross: {
      label: 'SMA 50 > SMA 200',
      series: (c) => {
        const cl = c.map((x) => x.c);
        const a = IND.sma(cl, 50);
        const b = IND.sma(cl, 200);
        return c.map((x, i) => ({ t: x.t, signal: b[i] === null ? null : a[i] > b[i] ? 'BUY' : 'SELL', score: null }));
      },
    },
  };
  const LEVS = [1, 2, 3, 5, 10];
  const NOT_TRADABLE = new Set(['^VIX', '^TNX', '^TYX', '^IRX']);

  const btCache = new Map(); // `${id}|${rule}` → Promise<{candles, series}>
  function btData(ctx, id, rule, ppy) {
    const key = `${id}|${rule}|${ctx.state.u.generatedAt || ''}`;
    if (!btCache.has(key)) {
      btCache.set(
        key,
        ctx.api.daily(id).then(
          (candles) =>
            new Promise((resolve) => {
              // Rechnen nach dem nächsten Frame, damit die Oberfläche nicht blockiert
              setTimeout(() => resolve({ candles, series: RULES[rule].series(candles, ppy) }), 0);
            }),
        ),
      );
    }
    return btCache.get(key);
  }

  function btTools(ctx, ui, withMode = true) {
    return [
      ...Object.entries(RULES).map(([k, r]) => el('button', { class: `chip ${ui.rule === k ? 'on' : ''}`, text: r.label, onclick: () => ((ui.rule = k), ctx.rerender()) })),
      el('span', { class: 'muted', text: '·' }),
      withMode ? el('button', { class: `chip ${ui.mode === 'long' ? 'on' : ''}`, text: 'Nur Long', onclick: () => ((ui.mode = 'long'), ctx.rerender()) }) : null,
      withMode ? el('button', { class: `chip ${ui.mode === 'longshort' ? 'on' : ''}`, text: 'Long + Short', onclick: () => ((ui.mode = 'longshort'), ctx.rerender()) }) : null,
      el('span', { class: 'muted', text: '· Hebel' }),
      ...LEVS.map((l) => el('button', { class: `chip ${ui.lev === l ? 'on' : ''}`, text: `${l}×`, onclick: () => ((ui.lev = l), ctx.rerender()) })),
    ].filter(Boolean);
  }

  function equityChart(curve) {
    const W = 640;
    const H = 170;
    const P = { l: 46, r: 8, t: 8, b: 18 };
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', String(H));
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Kapitalkurve: Strategie (orange) gegen Kaufen und Halten (grau)');
    const vals = curve.flatMap((p) => [p.eq, p.bh]).filter(isNum);
    const lo = Math.min(...vals, 1);
    const hi = Math.max(...vals, 1);
    const span = hi - lo || 1;
    const x = (i) => P.l + (i / Math.max(1, curve.length - 1)) * (W - P.l - P.r);
    const y = (v) => P.t + (1 - (v - lo) / span) * (H - P.t - P.b);
    const add = (tag, attrs, text) => {
      const n = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      if (text !== undefined) n.textContent = text;
      svg.append(n);
      return n;
    };
    for (const v of [lo, 1, hi]) {
      add('line', { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), stroke: v === 1 ? '#4a535e' : '#1c2229', 'stroke-dasharray': v === 1 ? '4 3' : '' });
      add('text', { x: P.l - 4, y: y(v) + 3, 'text-anchor': 'end', fill: '#7d8794', 'font-size': 10 }, `${v >= 1 ? '+' : '−'}${de(Math.abs((v - 1) * 100), 0)} %`);
    }
    const line = (key, color, w) =>
      add('polyline', { points: curve.map((p, i) => `${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' '), fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linejoin': 'round' });
    line('bh', '#6b7480', 1.2);
    line('eq', '#ffa82e', 1.8);
    add('text', { x: P.l, y: H - 4, fill: '#7d8794', 'font-size': 10 }, fmt.time(curve[0].t, 'date'));
    add('text', { x: W - P.r, y: H - 4, 'text-anchor': 'end', fill: '#7d8794', 'font-size': 10 }, fmt.time(curve[curve.length - 1].t, 'date'));
    return svg;
  }

  F.BT = (ctx) => {
    const it = ctx.item;
    const ui = (ctx.panel.ui.BT = ctx.panel.ui.BT || { rule: 'votum', mode: 'long', lev: 1 });
    ctx.tools(...btTools(ctx, ui));
    if (NOT_TRADABLE.has(it.id)) return [secHeader(ctx, it), empty('Dieser Wert ist nicht direkt handelbar (Volatilitäts- oder Zinsindex).')];
    const box = el('div', null, empty('Backtest wird berechnet …'));
    const ppy = it.cls === 'KRYPTO' ? 365 : 252;
    btData(ctx, it.id, ui.rule, ppy)
      .then(({ candles, series }) => {
        const r = BT.backtest(candles, series, { mode: ui.mode, leverage: ui.lev, feeRate: 0.001, periodsPerYear: ppy });
        if (!r.ok) return box.replaceChildren(empty(r.reason));
        const s = r.strategy;
        const b = r.buyHold;
        const better = s.total > b.total;
        const row = (label, sv, bv, f, goodHigh = true) => {
          const cls = isNum(sv) && isNum(bv) ? ((goodHigh ? sv > bv : sv < bv) ? 'up' : 'down') : '';
          return el('tr', null, el('td', { text: label }), el('td', { class: `num ${cls}`, text: f(sv) }), el('td', { class: 'num', text: f(bv) }));
        };
        const parts = [
          el(
            'div',
            { class: 'vt' },
            el('span', { class: `sc ${tone(s.total)}`, text: pctF(s.total, 1) }),
            el('span', { class: 'muted', text: `Strategie gegen ${pctF(b.total, 1)} bei Kaufen & Halten · ${fmt.time(r.from, 'date')} – ${fmt.time(r.to, 'date')}` }),
            el('span', { class: `sig ${better ? 'sig-buy' : 'sig-sell'}`, text: better ? 'BESSER ALS HALTEN' : 'SCHLECHTER ALS HALTEN' }),
          ),
          s.knockedOut ? el('div', { class: 'mode', text: `KNOCK-OUT: Mit Hebel ${ui.lev}× wäre das eingesetzte Kapital an einem einzigen Tag vollständig verloren gewesen.` }) : null,
          el('div', { style: 'padding:0 6px' }, equityChart(r.curve)),
          el('div', { class: 'range-l', text: 'Orange = Strategie · Grau = Kaufen & Halten · gestrichelt = Startkapital' }),
          el(
            'table',
            { class: 't' },
            el('thead', null, el('tr', null, el('th', { text: 'KENNZAHL' }), el('th', { class: 'num', text: `STRATEGIE ${ui.lev}×` }), el('th', { class: 'num', text: 'KAUFEN & HALTEN' }))),
            el(
              'tbody',
              null,
              row('Gesamtrendite', s.total, b.total, (v) => pctF(v, 1)),
              row('Rendite pro Jahr', s.cagr, b.cagr, (v) => pctF(v, 1)),
              row('Größter Einbruch', s.maxDD, b.maxDD, (v) => pctF(v, 1)),
              row('Sharpe (Rendite je Risiko)', s.sharpe, b.sharpe, (v) => ratio(v, 2)),
              row('Schwankung p. a.', s.vol, b.vol, (v) => plain(v), false),
              el('tr', null, el('td', { text: 'Trades · Trefferquote' }), el('td', { class: 'num', text: `${s.trades} · ${plain(s.winRate, 0)}` }), el('td', { class: 'num', text: '1 · –' })),
              el('tr', null, el('td', { text: 'Zeit im Markt' }), el('td', { class: 'num', text: plain(s.exposure, 0) }), el('td', { class: 'num', text: '100 %' })),
            ),
          ),
          head('LETZTE TRADES'),
          r.trades.length
            ? table(ctx, {
                id: 'BTT',
                defaultSort: 'in',
                rows: r.trades.map((t, i) => ({ ...t, id: `t${i}` })),
                cols: [
                  { k: 'in', label: 'EINSTIEG', sort: (t) => t.entryT, cell: (t) => fmt.time(t.entryT, 'date') },
                  { k: 'out', label: 'AUSSTIEG', cell: (t) => (t.open ? 'offen' : fmt.time(t.exitT, 'date')) },
                  { k: 'sd', label: 'RICHTUNG', cell: (t) => (t.side > 0 ? 'LONG' : 'SHORT'), cls: (t) => (t.side > 0 ? 'up' : 'down') },
                  { k: 'e', label: 'KURS EIN', num: true, cell: (t) => fmt.price(t.entry) },
                  { k: 'x', label: 'KURS AUS', num: true, cell: (t) => fmt.price(t.exit) },
                  { k: 'r', label: `ERGEBNIS ${ui.lev}×`, num: true, sort: (t) => t.ret, cell: (t) => (t.knockout ? 'KNOCK-OUT' : pctF(t.ret, 1)), cls: (t) => tone(t.ret) },
                ],
              })
            : empty('Keine Trades im Zeitraum.'),
          el('div', {
            class: 'para muted',
            text: `Gebühr 0,1 % je Umschichtung, Hebel täglich angepasst (wie Faktor-Zertifikate). Signal am Tagesschluss, Position ab dem nächsten Tag – ohne Blick in die Zukunft. Beim Votum wird nur die Technik-Hälfte geprüft (Fundamentaldaten gibt es nicht rückwirkend). Vergangene Ergebnisse sind keine Garantie.`,
          }),
        ];
        box.replaceChildren(...parts.filter(Boolean));
      })
      .catch((err) => box.replaceChildren(empty(`Backtest nicht möglich: ${err.message}`)));
    return [secHeader(ctx, it), box];
  };

  F.BTX = (ctx) => {
    const ui = (ctx.panel.ui.BTX = ctx.panel.ui.BTX || { rule: 'votum', mode: 'long', lev: 1 });
    ctx.tools(...btTools(ctx, ui));
    const items = ctx.state.u.items.filter((x) => !NOT_TRADABLE.has(x.id) && x.cls !== 'DEVISE');
    const box = el('div', null, empty(`Backtest läuft für ${items.length} Werte …`));
    const token = (ctx.panel.btxToken = (ctx.panel.btxToken || 0) + 1);
    (async () => {
      const rows = [];
      for (const it of items) {
        if (ctx.panel.btxToken !== token) return; // überholt
        try {
          const ppy = it.cls === 'KRYPTO' ? 365 : 252;
          const { candles, series } = await btData(ctx, it.id, ui.rule, ppy);
          const r = BT.backtest(candles, series, { mode: ui.mode, leverage: ui.lev, feeRate: 0.001, periodsPerYear: ppy });
          if (r.ok) rows.push({ id: it.id, name: it.name, cls: it.cls, group: it.group, r });
        } catch {
          /* Wert überspringen */
        }
        if (rows.length % 8 === 0) box.replaceChildren(empty(`Backtest läuft … ${rows.length}/${items.length}`));
      }
      if (ctx.panel.btxToken !== token) return;
      const med = (a) => {
        const v = a.filter(isNum).sort((x, y) => x - y);
        return v.length ? v[Math.floor(v.length / 2)] : null;
      };
      const beat = rows.filter((x) => x.r.strategy.total > x.r.buyHold.total).length;
      const ko = rows.filter((x) => x.r.strategy.knockedOut).length;
      box.replaceChildren(
        kv([
          ['Werte', String(rows.length)],
          ['Strategie schlägt Halten', `${beat} von ${rows.length}`, beat > rows.length / 2 ? 'up' : 'down'],
          ['Median Strategie', pctF(med(rows.map((x) => x.r.strategy.total)), 1), tone(med(rows.map((x) => x.r.strategy.total)))],
          ['Median Kaufen & Halten', pctF(med(rows.map((x) => x.r.buyHold.total)), 1), tone(med(rows.map((x) => x.r.buyHold.total)))],
          ['Median größter Einbruch', pctF(med(rows.map((x) => x.r.strategy.maxDD)), 1)],
          ['Knock-outs', String(ko), ko ? 'down' : ''],
        ]),
        table(ctx, {
          id: 'BTXT',
          defaultSort: 'diff',
          rows,
          onRow: (x) => ctx.setSec(x.id),
          selected: ctx.state.sec,
          cols: [
            C.sym,
            { k: 'nm', label: 'NAME', cell: (x) => shortName(x), cls: () => 'name' },
            { k: 'st', label: `STRATEGIE ${ui.lev}×`, num: true, sort: (x) => x.r.strategy.total, cell: (x) => (x.r.strategy.knockedOut ? 'KNOCK-OUT' : pctF(x.r.strategy.total, 1)), cls: (x) => tone(x.r.strategy.total) },
            { k: 'bh', label: 'HALTEN', num: true, sort: (x) => x.r.buyHold.total, cell: (x) => pctF(x.r.buyHold.total, 1), cls: (x) => tone(x.r.buyHold.total) },
            { k: 'diff', label: 'DIFFERENZ', num: true, sort: (x) => x.r.strategy.total - x.r.buyHold.total, cell: (x) => pctF(x.r.strategy.total - x.r.buyHold.total, 1), cls: (x) => tone(x.r.strategy.total - x.r.buyHold.total) },
            { k: 'dd', label: 'MAX. EINBRUCH', num: true, sort: (x) => x.r.strategy.maxDD, cell: (x) => pctF(x.r.strategy.maxDD, 1) },
            { k: 'sh', label: 'SHARPE', num: true, sort: (x) => x.r.strategy.sharpe, cell: (x) => ratio(x.r.strategy.sharpe, 2) },
            { k: 'tr', label: 'TRADES', num: true, sort: (x) => x.r.strategy.trades, cell: (x) => String(x.r.strategy.trades) },
            { k: 'wr', label: 'TREFFER', num: true, sort: (x) => x.r.strategy.winRate, cell: (x) => plain(x.r.strategy.winRate, 0) },
          ],
        }),
        el('div', { class: 'para muted', text: 'Gleiche Regeln für alle Werte, Gebühr 0,1 % je Umschichtung, ohne Blick in die Zukunft. Ein Wert, der in der Vergangenheit gut lief, muss das künftig nicht tun.' }),
      );
    })();
    return [box];
  };

  F.OPP = (ctx) => {
    const ui = (ctx.panel.ui.OPP = ctx.panel.ui.OPP || { side: 0 });
    ctx.tools(
      ...[
        ['Alle', 0],
        ['Long', 1],
        ['Short', -1],
      ].map(([label, v]) => el('button', { class: `chip ${ui.side === v ? 'on' : ''}`, text: label, onclick: () => ((ui.side = v), ctx.rerender()) })),
      el('span', { class: 'muted', style: 'margin-left:auto', text: 'Stop/Ziel = 2×/3× ATR · Max. Hebel: Liquidation erst hinter dem Stop' }),
    );
    const now = Date.now();
    const rows = [];
    for (const it of ctx.state.u.items) {
      const a = it.analysis;
      if (!a || !a.ok || NOT_TRADABLE.has(it.id) || Math.abs(a.score) < 15) continue;
      const side = a.score > 0 ? 1 : -1;
      if (ui.side && side !== ui.side) continue;
      const q = quoteOf(ctx, it) || {};
      const atr = a.indicators && a.indicators.atr14;
      if (!isNum(q.price) || !isNum(atr)) continue;
      const stop = q.price - side * 2 * atr;
      const target = q.price + side * 3 * atr;
      const ed = it.fund && it.fund.earningsDate;
      const days = isNum(ed) && ed >= now - DAY ? core.daysUntil(ed, now) : null;
      const strength = Math.abs(a.score) * (a.confidence / 100);
      rows.push({ ...it, side, stop, target, stopDist: Math.abs(q.price - stop) / q.price, maxLev: RISK.maxSafeLeverage(q.price, stop), days, strength });
    }
    return [
      el('div', {
        class: 'mode',
        text: 'Hinweis aus dem Backtest (BTX): Das technische Votum hat Kaufen & Halten in den letzten ~2 Jahren meist NICHT geschlagen, und Hebel hat die Ergebnisse verschlechtert. Diese Liste zeigt Kandidaten, keine Gewinngarantie – vor jedem Trade BT und RISK prüfen.',
      }),
      rows.length
        ? table(ctx, {
            id: 'OPPT',
            defaultSort: 'str',
            rows,
            selected: ctx.state.sec,
            onRow: onRowSec(ctx),
            cols: [
              C.sym,
              C.name(ctx),
              { k: 'sd', label: 'RICHTUNG', sort: (r) => r.side, cell: (r) => (r.side > 0 ? 'LONG' : 'SHORT'), cls: (r) => (r.side > 0 ? 'up' : 'down') },
              C.votum,
              { k: 'str', label: 'STÄRKE', num: true, sort: (r) => r.strength, cell: (r) => String(Math.round(r.strength)) },
              C.price(ctx),
              { k: 'st', label: 'STOP', num: true, cell: (r) => fmt.price(r.stop) },
              { k: 'tg', label: 'ZIEL', num: true, cell: (r) => fmt.price(r.target) },
              { k: 'sdst', label: 'STOP-ABST.', num: true, sort: (r) => r.stopDist, cell: (r) => plain(r.stopDist) },
              { k: 'ml', label: 'MAX. HEBEL', num: true, sort: (r) => r.maxLev, cell: (r) => (isNum(r.maxLev) ? `${r.maxLev}×` : '–') },
              { k: 'ern', label: 'ZAHLEN IN', num: true, sort: (r) => r.days, cell: (r) => (isNum(r.days) ? `${r.days} T.` : '–'), cls: (r) => (isNum(r.days) && r.days <= 14 ? 'down' : '') },
            ],
          })
        : empty('Aktuell keine Signale mit |Score| ≥ 15.'),
      el('div', { class: 'para muted', text: 'Rot markierte Quartalszahlen in ≤ 14 Tagen bedeuten Kurssprung-Risiko über den Stop hinweg (Gap).' }),
    ];
  };

  F.RISK = (ctx) => {
    const it = ctx.item;
    const q = quoteOf(ctx, it) || {};
    const a = it.analysis;
    const atr = a && a.ok && a.indicators ? a.indicators.atr14 : null;
    const fx = core.eurRates(Object.fromEntries(ctx.state.u.items.filter((x) => x.cls === 'DEVISE').map((x) => [x.id, quoteOf(ctx, x)])));
    const ccy = q.currency || 'EUR';
    const rate = ccy === 'EUR' ? 1 : fx[ccy];
    const ui = (ctx.panel.ui.RISK = ctx.panel.ui.RISK || { equity: 10000, riskPct: 1, side: a && a.ok && a.score < 0 ? -1 : 1 });
    const num = (id, value, label, onSet) =>
      el(
        'label',
        { class: 'muted' },
        `${label} `,
        el('input', {
          id: `${id}-${ctx.panel.ui.idx || 0}`,
          value: String(value),
          inputmode: 'decimal',
          style: 'width:90px',
          onchange: (ev) => {
            const v = Number(String(ev.target.value).replace(/\./g, '').replace(',', '.'));
            if (Number.isFinite(v) && v > 0) {
              onSet(v);
              ctx.rerender();
            }
          },
        }),
      );
    ctx.tools(
      num('eq', ui.equity, 'Konto €', (v) => (ui.equity = v)),
      num('rp', ui.riskPct, 'Risiko %', (v) => (ui.riskPct = Math.min(10, v))),
      el('button', { class: `chip ${ui.side === 1 ? 'on' : ''}`, text: 'LONG', onclick: () => ((ui.side = 1), ctx.rerender()) }),
      el('button', { class: `chip ${ui.side === -1 ? 'on' : ''}`, text: 'SHORT', onclick: () => ((ui.side = -1), ctx.rerender()) }),
    );
    if (!isNum(q.price) || !isNum(atr)) return [secHeader(ctx, it), empty('Für diesen Wert fehlen Kurs oder Volatilität (ATR).')];
    if (!isNum(rate)) return [secHeader(ctx, it), empty(`Kein Wechselkurs EUR/${ccy} verfügbar.`)];
    const stop = q.price - ui.side * 2 * atr;
    const target = q.price + ui.side * 3 * atr;
    const eqCcy = ui.equity * rate;
    const plans = [1, 2, 3, 5, 10, 20].map((lev) => ({ lev, p: RISK.positionPlan({ equity: eqCcy, riskPct: ui.riskPct / 100, entry: q.price, stop, target, leverage: lev, side: ui.side }) }));
    const safe = RISK.maxSafeLeverage(q.price, stop);
    const toE = (v) => (isNum(v) ? v / rate : null);
    return [
      secHeader(ctx, it),
      kv([
        ['Einstieg', fmt.price(q.price)],
        ['Stop (2× ATR)', fmt.price(stop)],
        ['Ziel (3× ATR)', fmt.price(target)],
        ['Stop-Abstand', plain(Math.abs(q.price - stop) / q.price)],
        ['Risiko je Trade', `${money(ui.equity * (ui.riskPct / 100), 'EUR')} (${de(ui.riskPct, 1)} %)`],
        ['Max. sinnvoller Hebel', isNum(safe) ? `${safe}×` : '–', 'amber'],
      ]),
      el(
        'table',
        { class: 't' },
        el(
          'thead',
          null,
          el('tr', null, ['HEBEL', 'STÜCK', 'NOMINAL €', 'MARGIN €', 'LIQUIDATION', 'STOP GREIFT VORHER?', 'VERLUST AM STOP €', 'GEWINN AM ZIEL €'].map((h, i) => el('th', { class: i ? 'num' : '', text: h }))),
        ),
        el(
          'tbody',
          null,
          plans.map(({ lev, p }) =>
            p.ok
              ? el(
                  'tr',
                  null,
                  el('td', { class: 'sym', text: `${lev}×` }),
                  el('td', { class: 'num', text: p.qty >= 10 ? Math.floor(p.qty).toLocaleString('de-DE') : de(p.qty, 3) }),
                  el('td', { class: 'num', text: money(toE(p.notional)) }),
                  el('td', { class: 'num', text: `${money(toE(p.margin))}${p.capped ? ' (max.)' : ''}` }),
                  el('td', { class: 'num', text: lev === 1 ? 'keine' : fmt.price(p.liquidation) }),
                  el('td', { class: `num ${lev === 1 || p.stopBeforeLiq ? 'up' : 'down'}`, text: lev === 1 || p.stopBeforeLiq ? 'JA' : 'NEIN – Liquidation zuerst' }),
                  el('td', { class: 'num down', text: money(toE(-p.lossAtStop)) }),
                  el('td', { class: 'num up', text: money(toE(p.gainAtTarget)) }),
                )
              : el('tr', null, el('td', { class: 'sym', text: `${lev}×` }), el('td', { colspan: '7', text: p.reason })),
          ),
        ),
      ),
      el('div', {
        class: 'para muted',
        text: 'Die Stückzahl richtet sich nach dem Risiko am Stop, nicht nach dem Hebel: Mehr Hebel bindet weniger Margin, erhöht aber nicht den geplanten Verlust – bis die Liquidation vor dem Stop liegt. Dann verliert man die Margin, bevor der Stop greift. Kurslücken (z. B. nach Quartalszahlen) können den Stop überspringen.',
      }),
    ];
  };

  F.PORT = (ctx) => {
    const pf = ctx.state.paperView();
    if (!pf) return [empty('Übungsdepot nicht verfügbar.')];
    const out = [
      kv([
        ['Depotwert', money(pf.equity, 'EUR'), tone(pf.total)],
        ['Seit Start', pctF(pf.total, 2), tone(pf.total)],
        ['Freies Kapital', money(pf.cash, 'EUR')],
        ['Gebundene Margin', money(pf.margin, 'EUR')],
        ['Offene G/V', money(pf.unrealized, 'EUR'), tone(pf.unrealized)],
        ['Startkapital', money(pf.state.start, 'EUR')],
      ]),
      head('OFFENE POSITIONEN'),
    ];
    out.push(
      pf.rows.length
        ? table(ctx, {
            id: 'PORTP',
            rows: pf.rows.map((r) => ({ ...r, id: r.id, key: r.key })),
            onRow: (r) => ctx.setSec(r.id),
            cols: [
              { k: 's', label: 'WERT', cell: (r) => r.id.replace(/^BIN:/, ''), cls: () => 'sym' },
              { k: 'sd', label: 'RICHTUNG', cell: (r) => `${r.side > 0 ? 'LONG' : 'SHORT'} ${r.leverage}×`, cls: (r) => (r.side > 0 ? 'up' : 'down') },
              { k: 'q', label: 'STÜCK', num: true, cell: (r) => (r.qty >= 10 ? r.qty.toLocaleString('de-DE') : de(r.qty, 4)) },
              { k: 'e', label: 'EINSTIEG', num: true, cell: (r) => fmt.price(r.entry) },
              { k: 'p', label: 'KURS', num: true, cell: (r) => fmt.price(r.price), cls: () => 'white' },
              { k: 'm', label: 'MARGIN €', num: true, cell: (r) => money(r.margin) },
              { k: 'pl', label: 'G/V €', num: true, sort: (r) => r.pnl, cell: (r) => money(r.pnl), cls: (r) => tone(r.pnl) },
              { k: 'pp', label: 'AUF MARGIN', num: true, sort: (r) => r.pnlPct, cell: (r) => pctF(r.pnlPct, 1), cls: (r) => tone(r.pnlPct) },
              { k: 'lq', label: 'LIQUIDATION', num: true, cell: (r) => fmt.price(r.liq), cls: () => 'down' },
              { k: 'x', label: '', cell: (r) => el('button', { class: 'chip', text: 'SCHLIESSEN', onclick: (ev) => (ev.stopPropagation(), ctx.state.paperClose(r.key)) }) },
            ],
          })
        : empty('Keine offenen Positionen. Beispiel: BUY SAP 10 X3 · SHORT DAX 1 X5 · BUY AAPL 2000€ X2'),
    );
    const hist = [...pf.state.history].reverse().slice(0, 30);
    out.push(head('VERLAUF'));
    out.push(
      hist.length
        ? table(ctx, {
            id: 'PORTH',
            rows: hist.map((h, i) => ({ ...h, sym: h.id, id: `h${i}` })),
            cols: [
              { k: 't', label: 'ZEIT', cell: (h) => fmt.time(h.time, 'dateTime') },
              { k: 'ty', label: 'AKTION', cell: (h) => ({ open: 'ERÖFFNET', close: 'GESCHLOSSEN', liquidation: 'LIQUIDIERT' })[h.type] || h.type, cls: (h) => (h.type === 'liquidation' ? 'down' : '') },
              { k: 's', label: 'WERT', cell: (h) => h.sym.replace(/^BIN:/, ''), cls: () => 'sym' },
              { k: 'sd', label: 'RICHTUNG', cell: (h) => `${h.side > 0 ? 'LONG' : 'SHORT'}${h.leverage ? ` ${h.leverage}×` : ''}` },
              { k: 'p', label: 'KURS', num: true, cell: (h) => fmt.price(h.price) },
              { k: 'pl', label: 'ERGEBNIS €', num: true, cell: (h) => (isNum(h.pnl) ? money(h.pnl) : `Gebühr ${money(h.fee)}`), cls: (h) => tone(h.pnl) },
            ],
          })
        : empty('Noch keine Trades.'),
    );
    out.push(
      el(
        'div',
        { class: 'para' },
        el('button', { class: 'chip', text: 'DEPOT ZURÜCKSETZEN', onclick: () => ctx.state.paperReset() }),
        el('span', { class: 'muted', text: '  Virtuelles Geld – zum Üben. Gebühr 0,1 % je Kauf/Verkauf, Liquidation bei aufgebrauchter Margin.' }),
      ),
    );
    return out;
  };

  window.MT.proFunctions = F;
  window.MT.proShortName = shortName;
  window.MT.proSpark = spark;
})();
