# Orbit – 3D-Globus mit Satelliten und Weltraumschrott (Monat 1)

Statische Seite + geplanter Job. Kein Server, keine Datenbank, keine npm-Abhängigkeiten.

```
orbit/
├─ .github/workflows/update-data.yml   GitHub Action: alle 6 h Daten holen + Seite veröffentlichen
├─ scripts/fetch-data.mjs              lädt CelesTrak-CSV, cached 2 h, schreibt public/data/*.json
├─ scripts/serve.mjs                   Mini-Webserver für lokal
├─ public/index.html, globe.js         3D-Globus (three.js), alle Objekte live
├─ public/test.html, test.js           Datentest-Seite (100 Objekte als Tabelle)
├─ public/orbit-data.js                Datenschicht im Browser (Laden + SGP4)
├─ public/vendor/satellite.es.js       satellite.js 6.0.2 (MIT), lokal statt CDN
├─ public/vendor/three.*.js            three.js r187 (MIT) + OrbitControls, lokal statt CDN
├─ public/vendor/world-110m.json       Küsten und Grenzen, Natural Earth 1:110m via world-atlas 2.0.2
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

## Wie der Globus rechnet

- Punkte liegen im raumfesten ECI-System (so rechnet SGP4), die Erde dreht sich darunter um den Winkel GMST.
- Alle ~19.600 Objekte auf einmal kosten ~50 ms. Deshalb rechnet jeder Frame nur 1/30 der Objekte exakt neu, dazwischen wird jede Position mit ihrer Geschwindigkeit fortgeschrieben. Abweichung dadurch unter 1 km.
- Klick auf einen Punkt zeigt Details und die Umlaufbahn.
- Zeitregler: Schieberegler ±24 h, Geschwindigkeiten bis ±1 h pro Sekunde, Grenze ±7 Tage. Je schneller, desto mehr Objekte pro Frame exakt gerechnet (ab ~300× alle), damit nichts mehr als 5 s fortgeschrieben wird.

## Datenquelle und Grenzen

- CelesTrak GP-Daten im OMM-Format (CSV), Gruppen: `active`, `iridium-33-debris`, `cosmos-2251-debris`, `fengyun-1c-debris`, dazu Namenssuche `NAME=DEB` (alle Trümmer) und `NAME=R/B` (Raketenstufen). Doppelte Objekte filtert der Browser.
- Annäherungen: CelesTrak SOCRATES Plus (`SOCRATES/sort-minRange.csv`, ca. 20 MB, 3x täglich neu). Das Skript behält die 1000 engsten zukünftigen Paare, bei denen beide Objekte in unseren Daten sind, und schreibt `public/data/conjunctions.json`.
- Ausgediente Satelliten ohne DEB oder R/B im Namen fehlen.
- Nur verfolgte Objekte, keine kleinen Trümmer. SGP4-Näherung, Fehler wächst mit dem Alter der Bahndaten.
- Seit Juli 2026 vergibt der Katalog 6-stellige Nummern, die im TLE-Format nicht darstellbar sind. Deshalb OMM statt TLE.
