'use strict';

/**
 * Bündelt die Web-/iPad-Version in EINE HTML-Datei ohne externe Abhängigkeiten.
 * Die Kernlogik (Indikatoren, Empfehlungs-Engine, DataHub, Binance, Demo) wird
 * unverändert aus src/ übernommen – dieselben getesteten Module wie im Desktop-Terminal.
 *
 *   node web/build.js                    → web/index.html (vollständiges Dokument)
 *   node web/build.js --fragment <datei> → Seiteninhalt ohne <html>/<head>/<body>
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const r = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const LIVE_URL =
  'https://raw.githack.com/Keule0071945/openclaude/claude/exciting-mendel-tzt4c8/market-terminal/web/index.html';

// Modulname → Quelle. `require()` löst über den Dateinamen ohne Endung auf.
const MODULES = {
  indicators: 'src/core/indicators.js',
  recommend: 'src/core/recommend.js',
  fundamental: 'src/core/fundamental.js',
  backtest: 'src/core/backtest.js',
  risk: 'src/core/risk.js',
  paper: 'src/core/paper.js',
  live: 'src/core/live.js',
  symbols: 'src/core/symbols.js',
  http: 'src/main/http.js',
  binance: 'src/main/providers/binance.js',
  demo: 'src/main/providers/demo.js',
  datahub: 'src/main/datahub.js',
  twelvedata: 'web/src/twelvedata.js',
  webstore: 'web/src/webstore.js',
  shims: 'web/src/shims.js',
  yahoo: 'src/main/providers/yahoo.js',
  snapshot: 'web/src/snapshot.js',
  procore: 'web/src/pro/core.js',
};

function safeScript(js) {
  return js.replace(/<\/script/gi, '<\\/script');
}

function bundleModules() {
  const defs = Object.entries(MODULES)
    .map(([name, file]) => `defs[${JSON.stringify(name)}] = function (module, exports, require) {\n${r(file)}\n};`)
    .join('\n');
  return `(function () {
  'use strict';
  var defs = {};
  var cache = {};
  function req(name) {
    var key = name.split('/').pop().replace(/\\.js$/, '');
    if (key === 'events' || key === 'crypto') return req('shims')[key];
    if (cache[key]) return cache[key].exports;
    if (!defs[key]) throw new Error('Modul nicht gebündelt: ' + name);
    var module = { exports: {} };
    cache[key] = module;
    defs[key](module, module.exports, req);
    return module.exports;
  }
${defs}
  window.__mtRequire = req;
})();`;
}

function build() {
  const css = r('web/src/pro/pro.css');
  const scripts = [
    bundleModules(),
    r('src/renderer/format.js'),
    `window.MT.liveUrl = ${JSON.stringify(LIVE_URL)};`,
    r('src/renderer/chart.js'),
    r('web/src/bridge.js'),
    r('web/src/pro/functions.js'),
    r('web/src/pro/app.js'),
  ]
    .map((js) => `<script>\n${safeScript(js)}\n</script>`)
    .join('\n');
  const head = [
    '<title>Meridian Terminal</title>',
    '<meta name="claude:viewport-fit-sides" content="cover">',
    '<meta name="theme-color" content="#0b0d10">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
    '<meta name="apple-mobile-web-app-title" content="Meridian">',
    `<style>\n${css}\n</style>`,
  ].join('\n');
  const body = r('web/pro-template.html');
  const fragment = `${head}\n${body}\n${scripts}\n`;
  const document = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${head}
<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}[hidden]{display:none!important}</style>
</head>
<body>
${body}
${scripts}
</body>
</html>
`;
  return { fragment, document };
}

module.exports = { build, MODULES, LIVE_URL };

if (require.main === module) {
  const out = build();
  const i = process.argv.indexOf('--fragment');
  if (i !== -1) {
    fs.writeFileSync(process.argv[i + 1], out.fragment);
    console.log(`Fragment geschrieben: ${process.argv[i + 1]}`);
  } else {
    fs.writeFileSync(path.join(__dirname, 'index.html'), out.document);
    console.log('web/index.html geschrieben');
  }
}
