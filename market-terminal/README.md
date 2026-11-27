# Meridian Terminal

Ein Desktop-Markt-Terminal im Stil professioneller Finanzterminals: Echtzeit-Kurse, Candlestick-Charts mit Indikatoren,
eine regelbasierte Empfehlungs-Engine (Kaufen/Halten/Verkaufen), Preisalarme, Signalwechsel-Protokoll und Nachrichten –
gesteuert über eine Befehlszeile.

> **Hinweis:** Die Signale sind regelbasierte technische Analyse und **keine Anlageberatung**.

## Schnellstart

Voraussetzung: [Node.js](https://nodejs.org) 20 oder neuer.

```bash
cd market-terminal
npm install
npm start          # Live-Daten (Yahoo Finance + Binance)
npm run demo       # Simulierter Markt, funktioniert ohne Internet
npm test           # 44 Tests (Indikatoren, Engine, Parser, Datenfluss)
```

Als installierbares Programm paketieren (Ergebnis in `dist/`):

```bash
npm run dist       # Windows: .exe-Installer · macOS: .dmg · Linux: AppImage
```

Pakete werden jeweils auf dem eigenen Betriebssystem gebaut (Windows-Installer unter Windows usw.).

## iPad / Browser

Die Web-Version ist ein Profi-Terminal mit bis zu **vier verknüpften Fenstern**, Funktionscodes mit
Autovervollständigung (`SAP FA`, `DAX GP 1J`, `HMAP`, `EQS` …), Laufband und Funktionstasten. Funktionen:
DES, GP, VOTUM, FA, ANR, INS, GOV, DEAL, RV, CN (je Wert) sowie WEI, MOV, HMAP, EQS, SIGS, ERN, FX, CMDTY,
ZINS, KRYPTO, TOP, MON, ALRT, HELP (Markt). `HELP` im Terminal erklärt alle.

**Trading-Werkzeuge:** `BT` (Backtest mit Hebel, Gebühren, Knock-out – ohne Blick in die Zukunft),
`BTX` (Backtest-Scan über alle Werte), `OPP` (Chancen mit Stop, Ziel, Maximalhebel, Quartalszahlen-Warnung),
`RISK` (Positionsgröße, Margin, Liquidation, Stop vor Liquidation für Hebel 1–20) und `PORT`
(Übungsdepot mit 10.000 € virtuell: `BUY SAP 10 X3`, `SHORT DAX 1 X5`, `BUY AAPL 2000€ X2`, `CLOSE ALL`).

> Ergebnis des Backtests (Stand 27.11.2026, ~2 Jahre Tageskerzen): Das technische Votum schlug Kaufen & Halten
> nur bei einer Minderheit der Werte; Hebel verschlechterte den Median deutlich. Strategien vor echtem Geld
> mit `BT`/`BTX` und im Übungsdepot prüfen.


`web/index.html` ist dieselbe App als einzelne Webseite (Touch-Bedienung, Quer- und Hochformat):

- **Echte Kurse ohne Schlüssel:** Der GitHub-Workflow `Market snapshot` ruft bei Yahoo Finance rund 60 Werte ab
  (Indizes, DAX- und US-Aktien, Devisen, Rohstoffe, Anleihen, Krypto): Kurs, Tagesverlauf, Historie und News.
  Er schreibt `web/data/snapshot.json`, das die Seite lädt. Neuer Abruf: `data-request.txt` ändern und pushen.
- **Krypto in Echtzeit** über Binance, wenn die Seite normal im Browser läuft.
- **Laufende Aktienkurse** optional mit eigenem kostenlosem Twelve-Data-Schlüssel (⚙).
- Ohne Netz und ohne Datensatz startet ein simulierter Demo-Markt.

Neu bauen nach Änderungen: `npm run build:web`.

## Funktionen

| Bereich | Was es kann |
| --- | --- |
| **Watchlist** | Live-Kurse, Veränderung zum Vortag, Signal je Wert; Kurse blinken grün/rot bei Ticks; Reihenfolge per ▲▼ |
| **Chart** | Kerzen + Volumen, SMA 20/50, Bollinger-Bänder, RSI- und MACD-Panel, Fadenkreuz mit OHLC-Werten, Zoom (Mausrad), Verschieben (Ziehen), Zeiträume 1T–5J |
| **Empfehlung** | Signal, Score (−100…+100), Übereinstimmung der Faktoren, Begründung je Faktor, Stop/Ziel (ATR-basiert), Unterstützung/Widerstand, Volatilität |
| **Echtzeit** | Krypto per WebSocket-Stream (Binance), Aktien/Indizes/Devisen per Abfrage (Standard alle 15 s); die Analyse wird mit jedem Kurs neu berechnet |
| **Alarme** | Preisalarme (≥/≤) mit Desktop-Benachrichtigung |
| **Signal-Log** | Jeder Wechsel einer Empfehlung wird protokolliert und gemeldet |
| **News** | Schlagzeilen zum gewählten Symbol (öffnen im Browser) |
| **Weltuhren** | New York, Frankfurt, London, Tokio; Börsenstatus des Symbols |

Watchlist, Alarme, Signal-Log und Einstellungen werden automatisch gespeichert (im Benutzerdatenordner der App).
Der Demo-Modus verändert diese gespeicherten Daten nie.

## Symbole

| Eingabe | Quelle | Beispiel |
| --- | --- | --- |
| Aktien, ETFs | Yahoo Finance | `AAPL`, `MSFT`, `SAP.DE` (XETRA), `SIE.DE`, `VOW3.DE` |
| Indizes | Yahoo Finance | `^GDAXI` (DAX), `^GSPC` (S&P 500), `^IXIC` (Nasdaq) |
| Devisen, Rohstoffe | Yahoo Finance | `EURUSD=X`, `GC=F` (Gold), `CL=F` (Öl) |
| Krypto (Echtzeit-Stream) | Binance | `BTCUSDT`, `ETHUSDC`, `BIN:ETHBTC` |
| Krypto über Yahoo | Yahoo Finance | `BTC-USD` |
| Simulation | Demo | `DEMO:ALPHA` |

## Befehle

Einfach lostippen – jede Taste springt in die Befehlszeile. `F1` zeigt die Hilfe.

| Befehl | Wirkung |
| --- | --- |
| `AAPL` | Symbol laden |
| `ADD SAP.DE` | Zur Watchlist hinzufügen (wird vorher auf Gültigkeit geprüft) |
| `DEL` / `DEL MSFT` | Aktuelles bzw. genanntes Symbol entfernen |
| `1D` `5D` `1M` `6M` `1Y` `5Y` | Chart-Zeitraum |
| `ALERT > 200` / `ALERT AAPL <= 180,5` | Preisalarm setzen |
| `NEWS` · `ALERTS` · `SIG` | Tab rechts wechseln |
| `POLL 10` | Abfrageintervall für Yahoo (5–300 s) |
| `NOTIFY ON` / `NOTIFY OFF` | Desktop-Meldung bei Signalwechsel |

Tastatur: `↑`/`↓` wechselt in der Watchlist, `↑`/`↓` in der Befehlszeile blättert durch den Verlauf, `Esc` schließt.

## So entsteht die Empfehlung

Grundlage sind Tageskerzen (2 Jahre), deren letzte Kerze live mit dem aktuellen Kurs fortgeschrieben wird.
Sechs Faktoren liefern je einen Teil-Score zwischen −1 und +1:

| Faktor | Gewicht | Logik |
| --- | --- | --- |
| Trend | 25 % | Kurs vs. SMA 50 und SMA 50 vs. SMA 200 (ersatzweise SMA 20 vs. 50) |
| RSI (14, Wilder) | 20 % | < 30 überverkauft (+), > 70 überkauft (−), dazwischen Momentum |
| MACD (12/26/9) | 20 % | Histogramm relativ zur ATR; frisches Kreuz verstärkt |
| Bollinger (20/2) | 10 % | Position im Band (%B), Ausbruch unter/über das Band |
| Momentum (ROC 20) | 15 % | Kursveränderung über 20 Perioden |
| Volumen | 10 % | Volumen vs. 20-Tage-Schnitt in Richtung der letzten Kerze |

- **Trendfilter:** Signale von RSI und Bollinger, die gegen einen klaren Trend laufen, werden abgeschwächt
  („überverkauft im Abwärtstrend“ ist kein Kaufsignal).
- Fehlt einem Faktor die Datengrundlage (z. B. kein Volumen bei Indizes), entfällt er und die Gewichte werden neu normiert.
- **Score** = gewichteter Mittelwert × 100. **Signal:** ≥ 50 STARK KAUFEN, ≥ 15 KAUFEN, ≤ −15 VERKAUFEN, ≤ −50 STARK VERKAUFEN, sonst HALTEN.
- **Hysterese:** Ein Signal wechselt erst, wenn der Score die Schwelle um 3 Punkte überschreitet – kein Flackern bei Live-Kursen.
- **Übereinstimmung:** Wie einig sich die Faktoren sind (100 % = alle zeigen in dieselbe Richtung).
- **Marken:** Stop = Kurs ∓ 2 × ATR, Ziel = Kurs ± 3 × ATR (Chance/Risiko 1,5), Unterstützung/Widerstand = Tief/Hoch der letzten 20 Tage.

## Datenquellen und Grenzen

- **Yahoo Finance** ist eine inoffizielle, kostenlose Schnittstelle. Kurse können je nach Börse **verzögert** sein
  (z. B. 15 Minuten); bei zu vielen Abfragen drosselt Yahoo – das Terminal verlängert dann automatisch das Intervall.
- **Binance** liefert echte Echtzeitdaten per WebSocket. Fällt der Stream aus, verbindet sich das Terminal mit wachsendem
  Abstand neu (1 s … 30 s) und fragt die Kurse solange per REST ab. Binance ist in manchen Ländern (z. B. USA) gesperrt –
  dann `BTC-USD` (Yahoo) verwenden.
- Ein lizenzierter Datenfeed (z. B. für Börsen-Echtzeitkurse) lässt sich als weiterer Anbieter in `src/main/providers/` ergänzen:
  Er muss nur `fetchQuote`, `fetchCandles` und `fetchDaily` bereitstellen.

## Aufbau

```
src/
  core/          reine Logik, vollständig getestet
    indicators.js   SMA, EMA, RSI, MACD, Bollinger, ATR, ROC, Volatilität
    recommend.js    Empfehlungs-Engine mit Hysterese und Trendfilter
    live.js         Live-Kurs in Kerzen übernehmen, Stream-Kerzen einfügen, Chart-Overlays
    symbols.js      Symbol → Datenquelle
  main/          Electron-Hauptprozess
    main.js         Fenster, IPC, Benachrichtigungen
    datahub.js      Kurse, Streams, Polling, Analysen, Alarme, Signal-Log
    providers/      yahoo.js, binance.js, demo.js
    store.js        atomares Speichern als JSON
    preload.js      schmale, geprüfte Brücke zur Oberfläche
  renderer/      Oberfläche (HTML/CSS/Canvas, ohne Frameworks)
test/            node:test-Suite
```

Sicherheit: `contextIsolation`, `sandbox`, keine Node-Rechte in der Oberfläche, strikte Content-Security-Policy,
alle IPC-Eingaben werden im Hauptprozess geprüft, Links öffnen nur als http(s) im System-Browser.
