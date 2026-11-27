'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell, Notification, net, Menu } = require('electron');
const http = require('./http');
const { Store } = require('./store');
const { DataHub } = require('./datahub');
const yahoo = require('./providers/yahoo');
const binance = require('./providers/binance');
const demo = require('./providers/demo');

const DEMO = process.argv.includes('--demo') || process.env.MERIDIAN_DEMO === '1';

let win = null;
let hub = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('hub', { channel, payload });
}

function notify(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body, silent: false }).show();
  } catch {
    /* Benachrichtigungen sind optional */
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0d10',
    title: DEMO ? 'Meridian Terminal – DEMO' : 'Meridian Terminal',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Keine Navigation/Popups im App-Fenster; Links öffnen im System-Browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => {
    win = null;
  });
}

function openExternalSafe(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString());
  } catch {
    /* ungültige URL ignorieren */
  }
}

function wireHub() {
  const forward = ['quote', 'analysis', 'chart', 'entry', 'watchlist', 'alerts', 'status', 'notice'];
  for (const ch of forward) hub.on(ch, (p) => send(ch, p));
  hub.on('alert', (a) => {
    send('alert', a);
    const dir = a.op === '>=' ? '≥' : '≤';
    notify(`Preisalarm: ${a.display}`, `Kurs ${a.triggerPrice} ${dir} ${a.price}`);
  });
  hub.on('signal', (s) => {
    send('signal', s);
    if (hub.store.get().settings.notifySignals) {
      notify(`Signalwechsel: ${s.display}`, `${s.from} → ${s.to} (Score ${s.score})`);
    }
  });
}

/** Verpackt einen IPC-Handler: Ergebnis {ok:true,data} oder {ok:false,error}. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
}

const str = (x, max = 64) => {
  if (typeof x !== 'string' || x.length === 0 || x.length > max) throw new Error('Ungültige Eingabe');
  return x;
};

function registerIpc() {
  handle('snapshot', () => ({ ...hub.snapshot(), demo: DEMO }));
  handle('addSymbol', (input) => hub.addSymbol(str(input)));
  handle('removeSymbol', (id) => hub.removeSymbol(str(id)));
  handle('moveSymbol', (id, delta) => hub.moveSymbol(str(id), delta === -1 ? -1 : 1));
  handle('select', (id, timeframe) => hub.select(str(id), str(timeframe, 4)));
  handle('news', (id) => hub.getNews(str(id)));
  handle('addAlert', (a) => {
    if (!a || typeof a !== 'object') throw new Error('Ungültiger Alarm');
    return hub.addAlert({ symbolId: str(a.symbolId), op: str(a.op, 2), price: Number(a.price) });
  });
  handle('removeAlert', (id) => hub.removeAlert(str(id, 64)));
  handle('clearTriggeredAlerts', () => hub.clearTriggeredAlerts());
  handle('updateSettings', (patch) => hub.updateSettings(patch));
  handle('openExternal', (url) => openExternalSafe(str(url, 2048)));
}

app.whenReady().then(() => {
  // Electron-Netzwerkstack verwenden (respektiert System-Proxy & Zertifikate).
  if (net && typeof net.fetch === 'function') http.setFetch((url, opts) => net.fetch(url, opts));

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      {
        label: 'Ansicht',
        submenu: [
          { role: 'reload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );

  const store = new Store(path.join(app.getPath('userData'), 'terminal-state.json'), { demo: DEMO });
  hub = new DataHub({
    store,
    providers: { yahoo, binance, demo },
    streamFactories: {
      binance: (h) => new binance.BinanceStream(h),
      demo: (h) => new demo.DemoStream(h),
    },
  });
  wireHub();
  registerIpc();
  hub.start();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (hub) hub.stop();
  hub = null;
});
