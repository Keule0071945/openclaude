'use strict';

(function () {
  const { fmt } = window.MT;

  const C = {
    bg: '#0b0d10',
    grid: '#1a1f26',
    axis: '#6b7480',
    text: '#a7b0bc',
    up: '#22c55e',
    down: '#ef4444',
    sma20: '#f5a524',
    sma50: '#38bdf8',
    bb: '#7c6cf2',
    rsi: '#f5a524',
    macd: '#38bdf8',
    signal: '#f5a524',
    cross: '#8b95a3',
    last: '#f5a524',
  };

  const AXIS_W = 74;
  const TIME_H = 22;
  const GAP = 8;
  const MIN_VISIBLE = 20;
  const LEGEND_H = 36;

  function niceStep(range, target) {
    if (!(range > 0)) return 1;
    const raw = range / target;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const n = raw / mag;
    const nice = n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10;
    return nice * mag;
  }

  class Chart {
    constructor(container) {
      this.container = container;
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'chart-canvas';
      container.append(this.canvas);
      this.ctx = this.canvas.getContext('2d');
      this.data = null;
      this.key = null;
      this.view = { end: 0, count: 0, follow: true };
      this.mouse = null;
      this.drag = null;
      this.raf = 0;

      this.pointers = new Map();
      this.pinch = null;
      this.lastTap = 0;

      new ResizeObserver(() => this.resize()).observe(container);
      // Pointer-Events: Maus, Stift und Touch (Ziehen = Verschieben, zwei Finger = Zoom).
      const c = this.canvas;
      c.addEventListener('pointerdown', (e) => this.onDown(e));
      c.addEventListener('pointermove', (e) => this.onMove(e));
      c.addEventListener('pointerup', (e) => this.onUp(e));
      c.addEventListener('pointercancel', (e) => this.onUp(e));
      c.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') {
          this.mouse = null;
          this.requestDraw();
        }
      });
      c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      c.addEventListener('dblclick', () => this.resetView());
      this.resize();
    }

    pos(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    onDown(e) {
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* nicht kritisch */
      }
      const p = this.pos(e);
      this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 1) {
        this.drag = { x: p.x, end: this.view.end, moved: false };
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.drag = null;
        this.pinch = { dist: Math.max(10, Math.abs(a.x - b.x)), count: this.view.count };
      }
      this.mouse = p;
      this.requestDraw();
    }

    onUp(e) {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (this.pointers.size === 0) {
        const tap = this.drag && !this.drag.moved;
        this.drag = null;
        if (tap && e.pointerType !== 'mouse') {
          const now = Date.now();
          if (now - this.lastTap < 320) this.resetView(); // Doppeltipp = Reset
          this.lastTap = now;
        }
      }
    }

    setCount(count) {
      const n = this.data.candles.length;
      const c = Math.round(Math.min(n, Math.max(Math.min(MIN_VISIBLE, n), count)));
      this.view.count = c;
      this.view.end = Math.min(n, Math.max(c, this.view.end));
      this.requestDraw();
    }

    resize() {
      const r = this.container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = Math.max(100, Math.floor(r.width));
      this.h = Math.max(100, Math.floor(r.height));
      this.canvas.width = Math.round(this.w * dpr);
      this.canvas.height = Math.round(this.h * dpr);
      this.canvas.style.width = `${this.w}px`;
      this.canvas.style.height = `${this.h}px`;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.requestDraw();
    }

    /** @param {{id, timeframe, candles, overlays}} payload */
    setData(payload) {
      const key = payload ? `${payload.id}|${payload.timeframe}` : null;
      const n = payload ? payload.candles.length : 0;
      if (key !== this.key) {
        this.key = key;
        this.data = payload;
        this.resetView(false);
      } else {
        const prevN = this.data ? this.data.candles.length : 0;
        this.data = payload;
        const showedAll = this.view.count >= prevN;
        if (this.view.follow) this.view.end = n;
        else this.view.end = Math.min(n, this.view.end + Math.max(0, n - prevN));
        this.view.count = showedAll ? n : Math.min(this.view.count, n);
        this.view.end = Math.max(this.view.end, this.view.count);
      }
      this.requestDraw();
    }

    resetView(draw = true) {
      const n = this.data ? this.data.candles.length : 0;
      this.view = { end: n, count: n, follow: true };
      if (draw) this.requestDraw();
    }

    onWheel(e) {
      e.preventDefault();
      if (!this.data) return;
      const n = this.data.candles.length;
      if (!n) return;
      this.setCount(this.view.count * (e.deltaY > 0 ? 1.15 : 1 / 1.15));
    }

    onMove(e) {
      const p = this.pos(e);
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
      this.mouse = p;
      if (this.pinch && this.pointers.size === 2 && this.data) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.max(10, Math.abs(a.x - b.x));
        this.setCount((this.pinch.count * this.pinch.dist) / dist);
        return;
      }
      if (this.drag && this.data && this.pointers.size === 1) {
        if (Math.abs(p.x - this.drag.x) > 4) this.drag.moved = true;
        const n = this.data.candles.length;
        const cw = (this.w - AXIS_W) / Math.max(1, this.view.count);
        const shift = Math.round((p.x - this.drag.x) / cw);
        this.view.end = Math.min(n, Math.max(this.view.count, this.drag.end - shift));
        this.view.follow = this.view.end === n;
      }
      this.requestDraw();
    }

    requestDraw() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.draw();
      });
    }

    layout() {
      const plotH = this.h - TIME_H;
      const priceH = Math.round(plotH * 0.62);
      const rsiH = Math.round(plotH * 0.17);
      const macdH = plotH - priceH - rsiH - 2 * GAP;
      return {
        plotW: this.w - AXIS_W,
        price: { top: LEGEND_H, h: priceH - LEGEND_H },
        rsi: { top: priceH + GAP, h: rsiH },
        macd: { top: priceH + rsiH + 2 * GAP, h: macdH },
        timeTop: plotH,
      };
    }

    draw() {
      const ctx = this.ctx;
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, this.w, this.h);
      const d = this.data;
      if (!d || !d.candles.length) {
        ctx.fillStyle = C.axis;
        ctx.font = '13px var(--mono, monospace)';
        ctx.fillText('Keine Daten', 16, 24);
        return;
      }
      const L = this.layout();
      const n = d.candles.length;
      const end = Math.min(n, this.view.end || n);
      const count = Math.max(1, Math.min(end, this.view.count || n));
      const start = end - count;
      const cw = L.plotW / count;
      const xOf = (i) => (i - start + 0.5) * cw;
      const vis = d.candles.slice(start, end);

      // --- Preisbereich
      let lo = Infinity;
      let hi = -Infinity;
      for (const c of vis) {
        if (c.l < lo) lo = c.l;
        if (c.h > hi) hi = c.h;
      }
      if (lo === hi) {
        lo *= 0.99;
        hi *= 1.01;
      }
      const pad = (hi - lo) * 0.06;
      lo -= pad;
      hi += pad;
      const yP = (v) => L.price.top + ((hi - v) / (hi - lo)) * L.price.h;

      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textBaseline = 'middle';

      // Gitter + Preisachse
      const step = niceStep(hi - lo, 6);
      const decimals = Math.max(0, Math.min(8, -Math.floor(Math.log10(step)) + (step < 1 ? 1 : 0)));
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.fillStyle = C.axis;
      for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
        const y = Math.round(yP(v)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(L.plotW, y);
        ctx.stroke();
        ctx.fillText(fmt.price(v, decimals), L.plotW + 6, y);
      }

      // Volumen
      let vmax = 0;
      for (const c of vis) if (c.v > vmax) vmax = c.v;
      if (vmax > 0) {
        const vh = L.price.h * 0.18;
        for (let i = start; i < end; i++) {
          const c = d.candles[i];
          const h = (c.v / vmax) * vh;
          ctx.fillStyle = c.c >= c.o ? 'rgba(34,197,94,0.22)' : 'rgba(239,68,68,0.22)';
          ctx.fillRect(xOf(i) - Math.max(1, cw * 0.35), L.price.top + L.price.h - h, Math.max(1, cw * 0.7), h);
        }
      }

      // Overlays (auf Preis-Pane begrenzt)
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, L.price.top, L.plotW, L.price.h);
      ctx.clip();
      const o = d.overlays;
      this.line(o.bbUpper, start, end, xOf, yP, C.bb, [4, 3]);
      this.line(o.bbLower, start, end, xOf, yP, C.bb, [4, 3]);
      this.line(o.sma20, start, end, xOf, yP, C.sma20);
      this.line(o.sma50, start, end, xOf, yP, C.sma50);

      // Kerzen
      const bw = Math.max(1, Math.min(18, cw * 0.7));
      for (let i = start; i < end; i++) {
        const c = d.candles[i];
        const x = Math.round(xOf(i));
        const up = c.c >= c.o;
        ctx.strokeStyle = ctx.fillStyle = up ? C.up : C.down;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, yP(c.h));
        ctx.lineTo(x + 0.5, yP(c.l));
        ctx.stroke();
        const y1 = yP(Math.max(c.o, c.c));
        const y2 = yP(Math.min(c.o, c.c));
        ctx.fillRect(x + 0.5 - bw / 2, y1, bw, Math.max(1, y2 - y1));
      }
      ctx.restore();

      // Letzter Kurs
      const lastC = d.candles[n - 1].c;
      const ly = yP(lastC);
      if (ly >= L.price.top && ly <= L.price.top + L.price.h) {
        ctx.strokeStyle = C.last;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(ly) + 0.5);
        ctx.lineTo(L.plotW, Math.round(ly) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        this.axisTag(L.plotW, ly, fmt.price(lastC), C.last, '#000');
      }

      // --- RSI
      const yR = (v) => L.rsi.top + ((100 - v) / 100) * L.rsi.h;
      this.paneFrame(L.rsi, L.plotW, 'RSI 14');
      ctx.strokeStyle = C.grid;
      for (const lvl of [30, 70]) {
        const y = Math.round(yR(lvl)) + 0.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(L.plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = C.axis;
        ctx.fillText(String(lvl), L.plotW + 6, y);
      }
      this.line(o.rsi, start, end, xOf, yR, C.rsi);

      // --- MACD
      let mmax = 0;
      for (let i = start; i < end; i++) {
        for (const arr of [o.macd, o.macdSignal, o.macdHist]) {
          const v = arr[i];
          if (v !== null && Math.abs(v) > mmax) mmax = Math.abs(v);
        }
      }
      mmax = mmax || 1;
      const yM = (v) => L.macd.top + L.macd.h / 2 - (v / mmax) * (L.macd.h / 2 - 4);
      this.paneFrame(L.macd, L.plotW, 'MACD 12/26/9');
      ctx.strokeStyle = C.grid;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yM(0)) + 0.5);
      ctx.lineTo(L.plotW, Math.round(yM(0)) + 0.5);
      ctx.stroke();
      for (let i = start; i < end; i++) {
        const v = o.macdHist[i];
        if (v === null) continue;
        ctx.fillStyle = v >= 0 ? 'rgba(34,197,94,0.55)' : 'rgba(239,68,68,0.55)';
        const y0 = yM(0);
        const y1 = yM(v);
        ctx.fillRect(xOf(i) - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
      }
      this.line(o.macd, start, end, xOf, yM, C.macd);
      this.line(o.macdSignal, start, end, xOf, yM, C.signal);

      // --- Zeitachse
      ctx.fillStyle = C.axis;
      ctx.textBaseline = 'top';
      const kind = this.timeKind(d.timeframe);
      const sampleW = ctx.measureText(fmt.time(d.candles[start].t, kind)).width;
      const every = Math.max(1, Math.ceil((sampleW + 28) / cw));
      let lastRight = -Infinity;
      for (let i = start; i < end; i += every) {
        const label = fmt.time(d.candles[i].t, kind);
        const lw = ctx.measureText(label).width;
        const left = Math.max(2, xOf(i) - lw / 2);
        if (left + lw > L.plotW - 4) break;
        if (left < lastRight + 12) continue; // keine Überlappung
        ctx.fillText(label, left, L.timeTop + 5);
        lastRight = left + lw;
      }
      ctx.textBaseline = 'middle';

      // Legende
      this.legend(d, end - 1);

      // --- Fadenkreuz
      if (this.mouse && this.mouse.x < L.plotW && this.mouse.y < L.timeTop) {
        const i = Math.min(end - 1, Math.max(start, start + Math.floor(this.mouse.x / cw)));
        const x = Math.round(xOf(i)) + 0.5;
        ctx.strokeStyle = C.cross;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, L.timeTop);
        ctx.moveTo(0, Math.round(this.mouse.y) + 0.5);
        ctx.lineTo(L.plotW, Math.round(this.mouse.y) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        const my = this.mouse.y;
        if (my >= L.price.top && my <= L.price.top + L.price.h) {
          const v = hi - ((my - L.price.top) / L.price.h) * (hi - lo);
          this.axisTag(L.plotW, my, fmt.price(v), '#2a313b', '#e6e9ee');
        }
        this.legend(d, i);
        const tl = fmt.time(d.candles[i].t, kind === 'time' || kind === 'dayTime' ? 'dateTime' : kind === 'dayMonth' ? 'date' : kind);
        const tw = ctx.measureText(tl).width + 10;
        ctx.fillStyle = '#2a313b';
        ctx.fillRect(Math.min(L.plotW - tw, Math.max(0, x - tw / 2)), L.timeTop + 1, tw, TIME_H - 2);
        ctx.fillStyle = '#e6e9ee';
        ctx.fillText(tl, Math.min(L.plotW - tw, Math.max(0, x - tw / 2)) + 5, L.timeTop + TIME_H / 2);
      }
    }

    timeKind(tf) {
      if (tf === '1D') return 'time';
      if (tf === '5D' || tf === '1M') return 'dayTime';
      if (tf === '5Y') return 'monthYear';
      return 'dayMonth';
    }

    line(arr, start, end, xOf, yOf, color, dash) {
      const ctx = this.ctx;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      let pen = false;
      for (let i = start; i < end; i++) {
        const v = arr[i];
        if (v === null || v === undefined) {
          pen = false;
          continue;
        }
        const x = xOf(i);
        const y = yOf(v);
        if (pen) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
    }

    paneFrame(p, plotW, title) {
      const ctx = this.ctx;
      ctx.strokeStyle = C.grid;
      ctx.beginPath();
      ctx.moveTo(0, p.top - GAP / 2 + 0.5);
      ctx.lineTo(this.w, p.top - GAP / 2 + 0.5);
      ctx.stroke();
      ctx.fillStyle = C.axis;
      ctx.fillText(title, 6, p.top + 8);
    }

    axisTag(x, y, text, bg, fg) {
      const ctx = this.ctx;
      ctx.fillStyle = bg;
      ctx.fillRect(x + 1, y - 8, AXIS_W - 2, 16);
      ctx.fillStyle = fg;
      ctx.fillText(text, x + 6, y);
    }

    legend(d, i) {
      const ctx = this.ctx;
      const c = d.candles[i];
      if (!c) return;
      const o = d.overlays;
      const L = this.layout();
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, L.plotW, LEGEND_H - 2);
      const parts = [
        ['O', fmt.price(c.o), C.text],
        ['H', fmt.price(c.h), C.text],
        ['L', fmt.price(c.l), C.text],
        ['C', fmt.price(c.c), c.c >= c.o ? C.up : C.down],
        ['V', fmt.volume(c.v), C.text],
      ];
      let x = 8;
      ctx.textBaseline = 'middle';
      for (const [k, v, col] of parts) {
        ctx.fillStyle = C.axis;
        ctx.fillText(k, x, 10);
        x += ctx.measureText(k).width + 4;
        ctx.fillStyle = col;
        ctx.fillText(v, x, 10);
        x += ctx.measureText(v).width + 12;
      }
      x = 8;
      const series = [
        ['SMA20', o.sma20[i], C.sma20],
        ['SMA50', o.sma50[i], C.sma50],
        ['BB', o.bbUpper[i] !== null ? `${fmt.price(o.bbLower[i])} / ${fmt.price(o.bbUpper[i])}` : null, C.bb],
        ['RSI', o.rsi[i] !== null ? o.rsi[i].toFixed(1) : null, C.rsi],
        ['MACD', o.macdHist[i] !== null ? fmt.signed(o.macdHist[i], 3) : null, C.macd],
      ];
      for (const [k, v, col] of series) {
        const txt = `${k} ${v === null || v === undefined ? '–' : typeof v === 'number' ? fmt.price(v) : v}`;
        ctx.fillStyle = col;
        ctx.fillText(txt, x, 26);
        x += ctx.measureText(txt).width + 14;
      }
      ctx.fillStyle = C.axis;
      ctx.fillText(fmt.time(c.t, 'dateTime'), Math.max(x, L.plotW - 110), 26);
    }
  }

  window.MT.Chart = Chart;
})();
