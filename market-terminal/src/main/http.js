'use strict';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

let fetchImpl = (...args) => globalThis.fetch(...args);

/** Erlaubt Electron's net.fetch (nutzt System-Proxy) oder einen Test-Stub. */
function setFetch(fn) {
  fetchImpl = fn;
}

class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} für ${new URL(url).host}`);
    this.status = status;
  }
}

async function request(url, { timeoutMs = 12000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...headers },
      signal: controller.signal,
    });
    if (!res.ok) throw new HttpError(res.status, url);
    return res;
  } catch (err) {
    const host = new URL(url).host;
    if (err && err.name === 'AbortError') throw new Error(`Zeitüberschreitung bei ${host}`);
    if (err instanceof HttpError) throw err;
    // Netzwerkfehler (DNS, Proxy, offline) verständlich melden
    throw new Error(`Keine Verbindung zu ${host} (${(err && err.message) || err})`);
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url, opts) {
  const res = await request(url, { ...opts, headers: { Accept: 'application/json' } });
  return res.json();
}

async function getText(url, opts) {
  const res = await request(url, opts);
  return res.text();
}

module.exports = { getJson, getText, setFetch, HttpError };
