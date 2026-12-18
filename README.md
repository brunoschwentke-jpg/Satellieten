# Orbit – Datenpipeline (Monat 1, Schritt 1)

Statische Seite + geplanter Job. Kein Server, keine Datenbank, keine npm-Abhängigkeiten.

```
orbit/
├─ .github/workflows/update-data.yml   GitHub Action: alle 6 h Daten holen + Seite veröffentlichen
├─ scripts/fetch-data.mjs              lädt CelesTrak-CSV, cached 2 h, schreibt public/data/*.json
├─ scripts/serve.mjs                   Mini-Webserver für lokal
├─ public/index.html, app.js           Testseite (100 Objekte live)
├─ public/orbit-data.js                Datenschicht im Browser (Laden + SGP4), später für den Globus
├─ public/vendor/satellite.es.js       satellite.js 6.0.2 (MIT), lokal statt CDN
└─ public/data/                        erzeugt, nicht im Git
```

## Lokal starten (macOS, Node 18 oder neuer)

```bash
node -v                 # muss v18 oder höher zeigen, sonst: brew install node
cd orbit
npm run fetch           # lädt 4 Gruppen von CelesTrak nach public/data/
npm run serve           # startet http://localhost:8000
```

Dann http://localhost:8000 im Browser öffnen.

`npm run fetch` lädt nur neu, wenn der Cache älter als 2 Stunden ist. Mit `node scripts/fetch-data.mjs --force` geht es trotzdem, aber bitte selten (CelesTrak sperrt IPs bei zu vielen Abrufen).

## Veröffentlichen (GitHub Pages, kostenlos)

1. Öffentliches Repo auf GitHub anlegen und diesen Ordner pushen.
2. Im Repo: Settings → Pages → Source: **GitHub Actions**.
3. Actions-Tab → "Daten aktualisieren und veröffentlichen" → Run workflow.
4. Link: `https://<dein-github-name>.github.io/<repo-name>/`

Hinweis: GitHub deaktiviert geplante Workflows in öffentlichen Repos nach 60 Tagen ohne Aktivität im Repo. Ein Push reicht, um das zu verhindern.

## Datenquelle und Grenzen

- CelesTrak GP-Daten im OMM-Format (CSV), Gruppen: `active`, `iridium-33-debris`, `cosmos-2251-debris`, `fengyun-1c-debris`.
- Nur verfolgte Objekte, keine kleinen Trümmer. SGP4-Näherung, Fehler wächst mit dem Alter der Bahndaten.
- Seit Juli 2026 vergibt der Katalog 6-stellige Nummern, die im TLE-Format nicht darstellbar sind. Deshalb OMM statt TLE.
