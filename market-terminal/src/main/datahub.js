'use strict';

const { EventEmitter } = require('events');
const crypto = require('crypto');
const { parseSymbol, newsSymbolFor } = require('../core/symbols');
const { analyze, SIGNALS } = require('../core/recommend');
const { scoreFundamentals, combine } = require('../core/fundamental');
const live = require('../core/live');

const DAY = 86400000;
const TIMEFRAMES = ['1D', '5D', '1M', '6M', '1Y', '5Y'];
const INTERVAL_MS = {
  '1D': 5 * 60000,
  '5D': 15 * 60000,
  '1M': 3600000,
  '6M': DAY,
  '1Y': DAY,
  '5Y': 7 * DAY,
};

const DAILY_REFRESH_MS = 15 * 60000;
const STALE_REFETCH_MIN_MS = 2 * 60000;
const CHART_REFRESH_POLLING_MS = 60000;
const CHART_REFRESH_STREAMING_MS = 5 * 60000;
const ANALYSIS_THROTTLE_MS = 5000;
const CHART_EMIT_THROTTLE_MS = 400;
const NEWS_TTL_MS = 5 * 60000;
const MAX_SIGNAL_LOG = 100;

async function pool(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

function errMessage(err) {
  return (err && err.message) || String(err);
}

class DataHub extends EventEmitter {
  /**
   * @param {object} deps
   * @param {import('./store').Store} deps.store
   * @param {{yahoo:object, binance:object, demo:object}} deps.providers
   * @param {{binance?: Function, demo?: Function}} deps.streamFactories  (handlers) => Stream
   */
  constructor({ store, providers, streamFactories = {}, now = () => Date.now(), timing = {} }) {
    super();
    this.timing = {
      dailyRefreshMs: DAILY_REFRESH_MS,
      chartRefreshPollingMs: CHART_REFRESH_POLLING_MS,
      chartRefreshStreamingMs: CHART_REFRESH_STREAMING_MS,
      ...timing,
    };
    this.store = store;
    this.providers = providers;
    this.now = now;
    this.entries = new Map();
    this.active = null;
    this.selectSeq = 0;
    this.timers = new Set();
    this.pollTimer = null;
    this.maintTimer = null;
    this.chartEmitTimer = null;
    this.pollBackoff = 1;
    this.newsCache = new Map();
    this.streamState = {};
    this.streams = {};
    for (const [name, factory] of Object.entries(streamFactories)) {
      this.streamState[name] = 'idle';
      this.streams[name] = factory({
        onMessage: (msg) => this.handleStreamMessage(name, msg),
        onStatus: (state) => {
          this.streamState[name] = state;
          this.emit('status', { provider: name, state });
        },
      });
    }
    this.stopped = false;
  }

  // ---------------------------------------------------------------- Lebenszyklus

  start() {
    for (const id of this.trackedIds()) this.ensureEntryById(id);
    this.refreshSubscriptions();
    pool([...this.entries.values()], 4, (e) => this.loadEntry(e));
    this.schedulePoll(1500);
    this.maintTimer = setInterval(() => this.maintenance(), 30000);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.pollTimer);
    clearInterval(this.maintTimer);
    clearTimeout(this.chartEmitTimer);
    for (const e of this.entries.values()) clearTimeout(e.analysisTimer);
    for (const s of Object.values(this.streams)) s.close();
    this.store.flush();
  }

  // ---------------------------------------------------------------- Einträge

  trackedIds() {
    const st = this.store.get();
    const ids = new Set(st.watchlist);
    if (this.active) ids.add(this.active.id);
    for (const a of st.alerts) if (!a.triggeredAt) ids.add(a.symbolId);
    return ids;
  }

  ensureEntryById(id) {
    const spec = parseSymbol(id);
    if (!spec) return null;
    return this.ensureEntry(spec);
  }

  ensureEntry(spec) {
    let e = this.entries.get(spec.id);
    if (!e) {
      e = {
        spec,
        quote: null,
        daily: null,
        analysis: null,
        error: null,
        dailyFetchedAt: 0,
        fund: null,
        dailyPromise: null,
        quotePromise: null,
        analysisTimer: null,
        lastAnalysisAt: 0,
      };
      this.entries.set(spec.id, e);
    }
    return e;
  }

  provider(entry) {
    return this.providers[entry.spec.provider];
  }

  isStreamingLive(entry) {
    const name = entry.spec.provider;
    return Boolean(this.streams[name]) && this.streamState[name] === 'live';
  }

  entrySnapshot(e) {
    return {
      id: e.spec.id,
      display: e.spec.display,
      provider: e.spec.provider,
      quote: e.quote,
      analysis: e.analysis,
      fund: e.fund,
      error: e.error,
    };
  }

  snapshot() {
    const st = this.store.get();
    return {
      watchlist: st.watchlist
        .map((id) => this.entries.get(id) || this.ensureEntryById(id))
        .filter(Boolean)
        .map((e) => this.entrySnapshot(e)),
      alerts: st.alerts,
      signalLog: st.signalLog,
      settings: st.settings,
      streams: { ...this.streamState },
      timeframes: TIMEFRAMES,
    };
  }

  async loadEntry(entry) {
    await Promise.allSettled([this.refreshQuote(entry), this.refreshDaily(entry)]);
  }

  refreshQuote(entry) {
    if (entry.quotePromise) return entry.quotePromise;
    entry.quotePromise = (async () => {
      try {
        const quote = await this.provider(entry).fetchQuote(entry.spec.symbol);
        if (!this.stopped) this.handleQuote(entry, quote);
      } catch (err) {
        this.setError(entry, err);
        throw err;
      } finally {
        entry.quotePromise = null;
      }
    })();
    return entry.quotePromise;
  }

  refreshDaily(entry) {
    if (entry.dailyPromise) return entry.dailyPromise;
    entry.dailyPromise = (async () => {
      try {
        const provider = this.provider(entry);
        const candles = await provider.fetchDaily(entry.spec.symbol);
        if (this.stopped) return;
        entry.daily = candles;
        if (typeof provider.fetchFundamentals === 'function') {
          try {
            entry.fund = (await provider.fetchFundamentals(entry.spec.symbol)) || null;
          } catch {
            entry.fund = null; // Fundamentaldaten sind optional
          }
        }
        entry.dailyFetchedAt = this.now();
        if (entry.quote) {
          live.patchLastCandle(entry.daily, entry.quote.price, entry.quote.time, {
            daily: true,
            timezone: entry.quote.timezone,
          });
        }
        this.runAnalysis(entry);
      } catch (err) {
        // Fehlschlag nicht sofort wiederholen; die Wartung versucht es in ~2 Minuten erneut.
        entry.dailyFetchedAt = this.now() - this.timing.dailyRefreshMs + STALE_REFETCH_MIN_MS;
        this.setError(entry, err);
        throw err;
      } finally {
        entry.dailyPromise = null;
      }
    })();
    return entry.dailyPromise;
  }

  setError(entry, err) {
    entry.error = errMessage(err);
    this.emit('entry', this.entrySnapshot(entry));
  }

  handleQuote(entry, quote) {
    if (!quote || !(quote.price > 0)) return;
    const hadError = entry.error;
    entry.quote = quote;
    entry.error = null;
    this.emit('quote', { id: entry.spec.id, quote });
    if (hadError) this.emit('entry', this.entrySnapshot(entry));

    if (entry.daily) {
      const r = live.patchLastCandle(entry.daily, quote.price, quote.time, { daily: true, timezone: quote.timezone });
      if (r === 'patched') this.scheduleAnalysis(entry);
      else if (r === 'stale' && this.now() - entry.dailyFetchedAt > STALE_REFETCH_MIN_MS) {
        this.refreshDaily(entry).catch(() => {});
      }
    }

    // Charts von Anbietern ohne Kerzen-Stream mit dem Live-Kurs fortschreiben.
    const a = this.active;
    if (a && a.id === entry.spec.id && !this.isStreamingLive(entry)) {
      const r = live.patchLastCandle(a.candles, quote.price, quote.time, {
        daily: INTERVAL_MS[a.timeframe] === DAY,
        intervalMs: INTERVAL_MS[a.timeframe],
        timezone: quote.timezone,
      });
      if (r === 'patched') this.emitChartSoon();
    }

    this.checkAlerts(entry, quote);
  }

  // ---------------------------------------------------------------- Analyse

  scheduleAnalysis(entry) {
    if (entry.analysisTimer) return;
    const wait = Math.max(0, entry.lastAnalysisAt + ANALYSIS_THROTTLE_MS - this.now());
    entry.analysisTimer = setTimeout(() => {
      entry.analysisTimer = null;
      if (!this.stopped) this.runAnalysis(entry);
    }, wait);
  }

  runAnalysis(entry) {
    if (!entry.daily) return;
    const prev = entry.analysis && entry.analysis.ok ? entry.analysis.signal : undefined;
    const tech = analyze(entry.daily, {
      periodsPerYear: this.provider(entry).periodsPerYear,
      prevSignal: prev,
    });
    const fundScore = entry.fund && tech.ok ? scoreFundamentals(entry.fund, tech.price) : null;
    const result = combine(tech, fundScore, prev);
    entry.analysis = result;
    entry.lastAnalysisAt = this.now();
    this.emit('analysis', { id: entry.spec.id, analysis: result });
    if (prev && result.ok && result.signal !== prev && SIGNALS.includes(prev)) {
      this.logSignal(entry, prev, result);
    }
  }

  logSignal(entry, from, result) {
    const item = {
      id: entry.spec.id,
      display: entry.spec.display,
      from,
      to: result.signal,
      score: result.score,
      price: result.price,
      time: this.now(),
    };
    this.store.update((st) => {
      st.signalLog.push(item);
      if (st.signalLog.length > MAX_SIGNAL_LOG) st.signalLog.splice(0, st.signalLog.length - MAX_SIGNAL_LOG);
    });
    this.emit('signal', item);
  }

  // ---------------------------------------------------------------- Alarme

  checkAlerts(entry, quote) {
    const due = this.store
      .get()
      .alerts.filter(
        (a) =>
          a.symbolId === entry.spec.id &&
          !a.triggeredAt &&
          (a.op === '>=' ? quote.price >= a.price : quote.price <= a.price),
      );
    if (!due.length) return; // kein Schreibzugriff bei jedem Tick
    const at = this.now();
    this.store.update(() => {
      for (const a of due) {
        a.triggeredAt = at;
        a.triggerPrice = quote.price;
      }
    });
    for (const a of due) this.emit('alert', { ...a, display: entry.spec.display });
    this.emit('alerts', this.store.get().alerts);
    this.refreshSubscriptions();
  }

  async addAlert({ symbolId, op, price }) {
    const spec = parseSymbol(symbolId);
    if (!spec) throw new Error('Ungültiges Symbol');
    if (op !== '>=' && op !== '<=') throw new Error('Operator muss >= oder <= sein');
    const level = Number(price);
    if (!Number.isFinite(level) || level <= 0) throw new Error('Ungültiger Preis');
    const alert = { id: crypto.randomUUID(), symbolId: spec.id, op, price: level, createdAt: this.now(), triggeredAt: null };
    this.store.update((st) => st.alerts.push(alert));
    const entry = this.ensureEntry(spec);
    this.refreshSubscriptions();
    this.emit('alerts', this.store.get().alerts);
    if (entry.quote) this.checkAlerts(entry, entry.quote);
    else this.loadEntry(entry);
    return alert;
  }

  removeAlert(id) {
    this.store.update((st) => {
      st.alerts = st.alerts.filter((a) => a.id !== id);
    });
    this.refreshSubscriptions();
    this.emit('alerts', this.store.get().alerts);
  }

  clearTriggeredAlerts() {
    this.store.update((st) => {
      st.alerts = st.alerts.filter((a) => !a.triggeredAt);
    });
    this.emit('alerts', this.store.get().alerts);
  }

  // ---------------------------------------------------------------- Watchlist

  async addSymbol(input) {
    const spec = parseSymbol(input);
    if (!spec) throw new Error(`Ungültiges Symbol: ${input}`);
    const st = this.store.get();
    if (st.watchlist.includes(spec.id)) return this.entrySnapshot(this.ensureEntry(spec));
    const entry = this.ensureEntry(spec);
    // Symbol erst nach erfolgreichem Kursabruf aufnehmen (Validierung).
    try {
      await this.refreshQuote(entry);
    } catch (err) {
      if (!this.trackedIds().has(spec.id)) this.entries.delete(spec.id);
      throw err;
    }
    this.store.update((s) => {
      if (!s.watchlist.includes(spec.id)) s.watchlist.push(spec.id);
    });
    this.entries.set(spec.id, entry); // falls zwischenzeitlich als „ungenutzt“ entfernt
    this.refreshSubscriptions();
    if (!entry.daily) this.refreshDaily(entry).catch(() => {});
    this.emit('watchlist', this.snapshot().watchlist);
    return this.entrySnapshot(entry);
  }

  removeSymbol(id) {
    this.store.update((st) => {
      st.watchlist = st.watchlist.filter((x) => x !== id);
    });
    this.refreshSubscriptions();
    this.emit('watchlist', this.snapshot().watchlist);
  }

  moveSymbol(id, delta) {
    this.store.update((st) => {
      const i = st.watchlist.indexOf(id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= st.watchlist.length) return;
      [st.watchlist[i], st.watchlist[j]] = [st.watchlist[j], st.watchlist[i]];
    });
    this.emit('watchlist', this.snapshot().watchlist);
  }

  // ---------------------------------------------------------------- Chart

  async select(id, timeframe) {
    const spec = parseSymbol(id);
    if (!spec) throw new Error(`Ungültiges Symbol: ${id}`);
    if (!TIMEFRAMES.includes(timeframe)) throw new Error(`Ungültiger Zeitraum: ${timeframe}`);
    const seq = ++this.selectSeq;
    const entry = this.ensureEntry(spec);
    const provider = this.provider(entry);
    const loading = !entry.quote || !entry.daily ? this.loadEntry(entry) : Promise.resolve();
    let candles;
    try {
      candles = await provider.fetchCandles(spec.symbol, timeframe);
    } catch (err) {
      if (!this.trackedIds().has(spec.id)) this.entries.delete(spec.id);
      throw err;
    }
    await loading;
    if (seq !== this.selectSeq || this.stopped) return null; // überholt durch neuere Auswahl
    if (!candles.length) throw new Error(`Keine Kursdaten für ${spec.display} (${timeframe})`);
    this.entries.set(spec.id, entry); // falls zwischenzeitlich als „ungenutzt“ entfernt
    this.active = {
      id: spec.id,
      timeframe,
      candles,
      maxLength: Math.max(candles.length, 50),
      fetchedAt: this.now(),
    };
    this.store.update((st) => {
      st.settings.lastSymbol = spec.id;
      st.settings.timeframe = timeframe;
    });
    this.refreshSubscriptions();
    if (spec.provider === 'demo' && this.streams.demo && this.streams.demo.seedKline) {
      this.streams.demo.seedKline(candles[candles.length - 1]);
    }
    return { chart: this.chartPayload(), entry: this.entrySnapshot(entry) };
  }

  chartPayload() {
    const a = this.active;
    if (!a) return null;
    return { id: a.id, timeframe: a.timeframe, candles: a.candles, overlays: live.chartOverlays(a.candles) };
  }

  emitChartSoon() {
    if (this.chartEmitTimer) return;
    this.chartEmitTimer = setTimeout(() => {
      this.chartEmitTimer = null;
      if (!this.stopped && this.active) this.emit('chart', this.chartPayload());
    }, CHART_EMIT_THROTTLE_MS);
  }

  async refreshActiveChart() {
    const a = this.active;
    if (!a) return;
    const entry = this.entries.get(a.id);
    if (!entry) return;
    const seq = this.selectSeq;
    try {
      const candles = await this.provider(entry).fetchCandles(entry.spec.symbol, a.timeframe);
      if (seq !== this.selectSeq || this.active !== a || !candles.length) return;
      a.candles = candles;
      a.maxLength = Math.max(candles.length, 50);
      a.fetchedAt = this.now();
      if (entry.quote && !this.isStreamingLive(entry)) {
        live.patchLastCandle(a.candles, entry.quote.price, entry.quote.time, {
          daily: INTERVAL_MS[a.timeframe] === DAY,
          intervalMs: INTERVAL_MS[a.timeframe],
          timezone: entry.quote.timezone,
        });
      }
      if (entry.spec.provider === 'demo' && this.streams.demo) this.streams.demo.seedKline(candles[candles.length - 1]);
      this.emit('chart', this.chartPayload());
    } catch (err) {
      a.fetchedAt = this.now();
      this.emit('notice', { level: 'warn', text: `Chart-Aktualisierung fehlgeschlagen: ${errMessage(err)}` });
    }
  }

  // ---------------------------------------------------------------- Streams

  klineIntervalFor(providerName, timeframe) {
    const p = this.providers[providerName];
    if (p.TIMEFRAMES && p.TIMEFRAMES[timeframe]) return p.TIMEFRAMES[timeframe].interval;
    if (p.KLINE_INTERVAL) return p.KLINE_INTERVAL[timeframe];
    return null;
  }

  refreshSubscriptions() {
    const tracked = this.trackedIds();
    // Nicht mehr benötigte Einträge freigeben.
    for (const [id, e] of this.entries) {
      if (!tracked.has(id)) {
        clearTimeout(e.analysisTimer);
        this.entries.delete(id);
      }
    }
    for (const [name, stream] of Object.entries(this.streams)) {
      const symbols = [...tracked]
        .map((id) => this.entries.get(id) || this.ensureEntryById(id))
        .filter((e) => e && e.spec.provider === name)
        .map((e) => e.spec.symbol);
      let kline = null;
      if (this.active) {
        const spec = parseSymbol(this.active.id);
        if (spec && spec.provider === name) {
          kline = {
            symbol: spec.symbol,
            interval: this.klineIntervalFor(name, this.active.timeframe),
            timeframe: this.active.timeframe,
          };
        }
      }
      stream.setSubscriptions(symbols, kline);
    }
  }

  handleStreamMessage(providerName, msg) {
    if (this.stopped || !msg) return;
    const prefix = providerName === 'binance' ? 'BIN:' : providerName === 'demo' ? 'DEMO:' : '';
    const entry = this.entries.get(prefix + msg.symbol);
    if (!entry) return;
    if (msg.type === 'quote') {
      this.handleQuote(entry, msg.quote);
    } else if (msg.type === 'kline') {
      const a = this.active;
      if (!a || a.id !== entry.spec.id) return;
      if (msg.interval !== this.klineIntervalFor(providerName, a.timeframe)) return;
      if (live.mergeCandle(a.candles, msg.candle, a.maxLength)) this.emitChartSoon();
    }
  }

  // ---------------------------------------------------------------- Polling

  schedulePoll(delay) {
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => this.poll(), delay);
  }

  async poll() {
    if (this.stopped) return;
    const due = [...this.trackedIds()]
      .map((id) => this.entries.get(id))
      .filter((e) => e && !this.isStreamingLive(e));
    let rateLimited = false;
    await pool(due, 3, async (e) => {
      try {
        await this.refreshQuote(e);
      } catch (err) {
        if (err && err.status === 429) rateLimited = true;
      }
    });
    this.pollBackoff = rateLimited ? Math.min(this.pollBackoff * 2, 8) : 1;
    const base = Math.max(5, Number(this.store.get().settings.pollSeconds) || 15) * 1000;
    if (!this.stopped) this.schedulePoll(base * this.pollBackoff);
  }

  maintenance() {
    if (this.stopped) return;
    const now = this.now();
    for (const id of this.trackedIds()) {
      const e = this.entries.get(id);
      if (e && now - e.dailyFetchedAt > this.timing.dailyRefreshMs) this.refreshDaily(e).catch(() => {});
    }
    const a = this.active;
    if (a) {
      const e = this.entries.get(a.id);
      const every =
        e && this.isStreamingLive(e) ? this.timing.chartRefreshStreamingMs : this.timing.chartRefreshPollingMs;
      if (now - a.fetchedAt >= every) this.refreshActiveChart();
    }
  }

  // ---------------------------------------------------------------- Nachrichten

  async getNews(id) {
    const spec = parseSymbol(id);
    if (!spec) throw new Error('Ungültiges Symbol');
    const newsSymbol = newsSymbolFor(spec);
    if (!newsSymbol || !this.providers.yahoo.fetchNews) return [];
    const cached = this.newsCache.get(newsSymbol);
    if (cached && this.now() - cached.at < NEWS_TTL_MS) return cached.items;
    const items = await this.providers.yahoo.fetchNews(newsSymbol);
    this.newsCache.set(newsSymbol, { at: this.now(), items });
    return items;
  }

  updateSettings(patch) {
    const allowed = {};
    if (patch && Number.isFinite(Number(patch.pollSeconds))) {
      allowed.pollSeconds = Math.min(300, Math.max(5, Math.round(Number(patch.pollSeconds))));
    }
    if (patch && typeof patch.notifySignals === 'boolean') allowed.notifySignals = patch.notifySignals;
    this.store.update((st) => Object.assign(st.settings, allowed));
    return this.store.get().settings;
  }
}

module.exports = { DataHub, TIMEFRAMES, INTERVAL_MS };
