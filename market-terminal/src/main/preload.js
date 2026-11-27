'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();

ipcRenderer.on('hub', (_event, { channel, payload }) => {
  const set = listeners.get(channel);
  if (set) for (const fn of set) fn(payload);
});

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

contextBridge.exposeInMainWorld('terminal', {
  snapshot: () => call('snapshot'),
  addSymbol: (input) => call('addSymbol', input),
  removeSymbol: (id) => call('removeSymbol', id),
  moveSymbol: (id, delta) => call('moveSymbol', id, delta),
  select: (id, timeframe) => call('select', id, timeframe),
  news: (id) => call('news', id),
  addAlert: (alert) => call('addAlert', alert),
  removeAlert: (id) => call('removeAlert', id),
  clearTriggeredAlerts: () => call('clearTriggeredAlerts'),
  updateSettings: (patch) => call('updateSettings', patch),
  openExternal: (url) => call('openExternal', url),
  on: (channel, fn) => {
    if (typeof fn !== 'function') return () => {};
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(fn);
    return () => listeners.get(channel).delete(fn);
  },
});
