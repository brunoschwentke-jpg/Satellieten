# Orbit – 3D-Globus mit Satelliten und Weltraumschrott (Monat 1)

Statische Seite + geplanter Job. Kein Server, keine Datenbank, keine npm-Abhängigkeiten.

```
orbit/
├─ .github/workflows/update-data.yml   GitHub Action: alle 6 h Daten holen + Seite veröffentlichen
├─ scripts/fetch-data.mjs              lädt CelesTrak-CSV, cached 2 h, schreibt public/data/*.json
├─ scripts/serve.mjs                   Mini-Webserver für lokal
├─ public/index.html, globe.js         3D-Globus (three.js), alle Objekte live
├─ public/test.html, test.js           Datentest-Seite (100 Objekte als Tabelle)
├─ public/rocket.html, rocket.js       Raketensimulator (Monat 2), Oberfläche
├─ public/rocket-sim.js                Raketenphysik ohne DOM (km, km/s, ECI-Ebene)
├─ public/reentry.html, reentry.js     Wiedereintritts-Vorhersage (Monat 3), Oberfläche
├─ public/reentry-sim.js               Bahnzerfall durch Luftwiderstand, ohne DOM
├─ public/abwehr.html, abwehr.js       Ballistische Flugbahn und Abfangen, Oberfläche
├─ public/abwehr3d.js                  3D-Ansicht dazu (neutrale Kugel)
├─ public/ballistic-sim.js             Ballistischer Flug und Abfanggeometrie ohne DOM, nutzt rocket-sim.js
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

## Raketensimulator (Monat 2)

`http://localhost:8000/rocket.html` bzw. `…/Satellieten/rocket.html`.

- Schritt 1: Punktmasse in 2D, Schwerkraft nach Newton (μ = 398.600,4418 km³/s²), Schub mit Treibstoffverbrauch über den spezifischen Impuls, RK4 mit 0,05 s Zeitschritt.
- Schritt 2: Luftwiderstand (F = ½ ρ v² c_w A, Luftdichte nach US Standard Atmosphere 1976 als stückweise Exponentialfunktion nach Vallado, Luft dreht mit der Erde) und Erdrotation (ω = 7,2921159·10⁻⁵ rad/s, Start am Äquator gibt 0,465 km/s). Beides abschaltbar. Anzeige von Staudruck, Max-Q und Verlusten durch Luft und Schwerkraft.
- Schritt 3: Stufen (1 bis 3, je Leermasse, Treibstoff, Schub, Isp) plus Nutzlast. Leere Stufen werden automatisch abgeworfen (abschaltbar, sonst Taste S). Abgeworfene Stufen fliegen mit Schwerkraft und Luft weiter; was im Orbit bleibt, wird als Weltraumschrott gemeldet. Standardrakete: fiktiv, zweistufig, 19,5 t, Δv 9,8 km/s.
- Einheiten wie beim Globus: km, km/s, Erdradius 6371 km. Die 2D-Ebene ist die Äquatorebene des ECI-Systems, damit die Flugbahn später direkt in den Globus passt.
- Anzeige: Apoapsis, Periapsis und vorhergesagte Bahn aus den Kepler-Bahnelementen. "Orbit erreicht" heißt Periapsis über 100 km.
- Autopilot (Ziel 200 km) zeigt, dass die Standardrakete es schafft (mit Luft und Erdrotation Orbit ca. 195 × 201 km, Rest ca. 250 kg Treibstoff in Stufe 2).

## Wiedereintritts-Vorhersage (Monat 3)

`reentry.html`: Für alle Trümmer und Raketenstufen mit Periapsis unter 500 km (ca. 1.050) rechnet der Browser den Bahnzerfall voraus (ca. 5 s).

- Über einen Umlauf gemittelte Änderung von großer Halbachse und Exzentrizität durch Luftwiderstand (Gauß-Gleichungen, 36 Stützstellen), Luftdichte aus `rocket-sim.js`, Schrittweite adaptiv. Verglüht = Periapsis unter 120 km.
- Bremsung c_w·A/m pro Objekt: bevorzugt aus MEAN_MOTION_DOT (im OMM wie im TLE der halbe Wert n'/2), sonst aus B* (c_w·A/m = 2·B*/(2,461e-5 · 6378,135)).
- Spanne: Luftdichte ×0,7 bis ×1,4. Keine aktiven Satelliten (Triebwerke), kein Ort des Absturzes.
- Abgleich: `scripts/reentry-log.mjs` läuft in der Action nach dem Datenabruf. Einmal pro UTC-Tag speichert es alle Vorhersagen innerhalb von 120 Tagen in `public/data/reentry-log.json` (120 Tage aufbewahrt, von Lauf zu Lauf über die Live-Seite weitergereicht). Höchstens alle 20 h lädt es den CelesTrak-Satellitenkatalog (`satcat.csv`, ca. 7 MB) und übernimmt `DECAY_DATE` der mitgeschriebenen Objekte. Die Seite zeigt daraus den typischen Fehler je Vorlauf. Lokal: `node scripts/reentry-log.mjs`.

## Ballistische Flugbahn und Abwehr (Zusatz)

`abwehr.html`: Lehrbuchmodell, alle Werte fiktiv, keine echten Orte (Kreis-Erde im 2D-Schnitt).

- Schritt A: Ein Wiedereintrittskörper startet bei Brennschluss (Höhe, Geschwindigkeit, Bahnneigung einstellbar) und fliegt antriebslos mit Schwerkraft und Luftwiderstand aus `rocket-sim.js`. Keine Erdrotation.
- Anzeige: Gipfelhöhe, Reichweite, Flugzeit, Eintrittsgeschwindigkeit bei 120 km, Aufschlaggeschwindigkeit, maximale Bremsung und Staudruck. Zum Vergleich die Kepler-Lösung ohne Luft (stimmt mit der numerischen Rechnung ohne Luft auf ~1 km und ~1 s überein).
- Schritt B: Fiktiver Abfangkörper mit Standort (Entfernung vom Start), Startzeit, Geschwindigkeit und Bahnneigung. Ebenfalls ab Brennschluss und ohne Lenkung, fliegt dem Flugkörper entgegen. Gerechnet wird die engste Annäherung (linear innerhalb jedes Zeitschritts), Treffer unter 1 km (fiktiv). Anzeige: Abstand, Zeitpunkt, Höhe, Annäherungsgeschwindigkeit und ein Diagramm "geringster Abstand je Startzeit". Es zeigt, wie schmal das Zeitfenster ist (Standardfall: unter 1 km nur etwa 2 s lang).
- Schritt C: Umschalter 2D-Schnitt / 3D-Kugel (`abwehr3d.js`, three.js, wird erst bei Bedarf geladen). Die Kugel ist bewusst neutral (Gitter, keine Kontinente), weil die Bahnen fiktiv sind und keinem echten Ort zugeordnet werden sollen. Bahnebene = Äquatorebene wie im Raketensimulator.

## Datenquelle und Grenzen

- CelesTrak GP-Daten im OMM-Format (CSV), Gruppen: `active`, `iridium-33-debris`, `cosmos-2251-debris`, `fengyun-1c-debris`, dazu Namenssuche `NAME=DEB` (alle Trümmer) und `NAME=R/B` (Raketenstufen). Doppelte Objekte filtert der Browser.
- Annäherungen: CelesTrak SOCRATES Plus (`SOCRATES/sort-minRange.csv`, ca. 20 MB, 3x täglich neu). Das Skript behält die 1000 engsten zukünftigen Paare, bei denen beide Objekte in unseren Daten sind, und schreibt `public/data/conjunctions.json`.
- Ausgediente Satelliten ohne DEB oder R/B im Namen fehlen.
- Nur verfolgte Objekte, keine kleinen Trümmer. SGP4-Näherung, Fehler wächst mit dem Alter der Bahndaten.
- Seit Juli 2026 vergibt der Katalog 6-stellige Nummern, die im TLE-Format nicht darstellbar sind. Deshalb OMM statt TLE.
