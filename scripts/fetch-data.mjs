// Lädt Bahndaten (OMM) von CelesTrak, cached sie und schreibt schlanke JSON-Dateien
// nach public/data/. Keine Abhängigkeiten, braucht Node 18+ (eingebautes fetch).
//
//   node scripts/fetch-data.mjs           lädt nur Gruppen, deren Cache älter als 2 h ist
//   node scripts/fetch-data.mjs --force   ignoriert den Cache (sparsam benutzen!)
//
// CelesTrak-Regeln (https://celestrak.org/usage-policy.php):
//  - GP-Daten ändern sich höchstens alle 2 Stunden -> nicht öfter laden.
//  - Bei jeder Antwort ungleich 200 sofort aufhören, sonst droht eine IP-Sperre.
//  - CSV statt JSON anfordern (ca. 3x kleiner).

import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const META_FILE = path.join(DATA_DIR, 'meta.json');

const BASE_URL = 'https://celestrak.org/NORAD/elements/gp.php';
const MIN_AGE_MS = 2 * 60 * 60 * 1000; // 2 Stunden
const PAUSE_MS = 2000; // Pause zwischen zwei Anfragen

// Datengruppen. "query" ist die CelesTrak-Abfrage (GROUP = fertige Liste, NAME = Namenssuche).
// NAME=DEB enthält auch die drei Trümmerwolken; doppelte Objekte filtert der Browser
// (das erste Vorkommen in dieser Reihenfolge gewinnt).
const GROUPS = [
  { id: 'active', query: 'GROUP=active', label: 'Aktive Satelliten', kind: 'satellite' },
  { id: 'iridium-33-debris', query: 'GROUP=iridium-33-debris', label: 'Trümmer Iridium 33', kind: 'debris' },
  { id: 'cosmos-2251-debris', query: 'GROUP=cosmos-2251-debris', label: 'Trümmer Cosmos 2251', kind: 'debris' },
  { id: 'fengyun-1c-debris', query: 'GROUP=fengyun-1c-debris', label: 'Trümmer Fengyun 1C (ASAT-Test 2007)', kind: 'debris' },
  { id: 'debris-other', query: 'NAME=DEB', label: 'Weitere Trümmer', kind: 'debris' },
  { id: 'rocket-bodies', query: 'NAME=R/B', label: 'Raketenstufen', kind: 'rocket' },
];

// Annäherungen: CelesTrak SOCRATES rechnet 3x täglich alle aktiven Satelliten gegen alle
// Objekte für 7 Tage voraus (Abstand < 5 km). Wir behalten die engsten, bei denen beide
// Objekte in unseren Daten sind, damit der Globus sie zeigen kann.
const SOCRATES_URL = 'https://celestrak.org/SOCRATES/sort-minRange.csv';
const CONJ_FILE = path.join(DATA_DIR, 'conjunctions.json');
const CONJ_MAX = 1000;

// Neu gestartete Objekte (CelesTrak-Gruppe "Last 30 Days' Launches"). Eigene Datei, nicht in
// groupOrder: Die Objekte stecken meist schon in den Gruppen oben und werden im Globus nur
// hervorgehoben. Neue Objekte, die in keiner Gruppe sind, zeigt der Globus zusätzlich.
const NEW_QUERY = 'GROUP=last-30-days';
const NEW_FILE = path.join(DATA_DIR, 'new-objects.json');

// Nur diese OMM-Felder braucht satellite.js (json2satrec) plus Name/ID für die Anzeige.
const TEXT_FIELDS = ['OBJECT_NAME', 'OBJECT_ID', 'EPOCH'];
const NUM_FIELDS = [
  'NORAD_CAT_ID', 'MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE',
  'ARG_OF_PERICENTER', 'MEAN_ANOMALY', 'BSTAR', 'MEAN_MOTION_DOT', 'MEAN_MOTION_DDOT',
];

const force = process.argv.includes('--force');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimaler CSV-Parser mit Unterstützung für "Felder, mit Komma" und "" als Escape.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

export function csvToObjects(text) {
  const rows = parseCsv(text.trim());
  const header = rows[0]?.map((h) => h.trim());
  if (!header || !header.includes('NORAD_CAT_ID') || !header.includes('EPOCH')) {
    throw new Error(`Unerwartete Antwort (kein OMM-CSV): "${text.slice(0, 120)}"`);
  }
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  return rows.slice(1).map((r) => {
    const o = {};
    for (const f of TEXT_FIELDS) o[f] = (r[idx[f]] ?? '').trim();
    for (const f of NUM_FIELDS) o[f] = Number(r[idx[f]]);
    // CelesTrak liefert UTC ohne "Z" und mit Mikrosekunden; normalisieren, damit jeder Browser es parst.
    o.EPOCH = new Date(o.EPOCH + 'Z').toISOString();
    return o;
  });
}

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

// Atomar schreiben: erst temporäre Datei, dann umbenennen.
async function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, file);
}

async function fetchText(url) {
  const res = await fetch(url, {
    // Node-fetch fordert gzip/br von selbst an und entpackt automatisch.
    headers: { 'User-Agent': 'orbit-hobby-visualization/0.1' },
    redirect: 'manual', // 301 soll auffallen, nicht still gefolgt werden
  });
  if (res.status !== 200) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`CelesTrak antwortet mit HTTP ${res.status} für ${url}\n${body}`);
  }
  return { text: await res.text(), lastModified: res.headers.get('last-modified') };
}

// SOCRATES-CSV -> engste Annäherungen in der Zukunft, beide Objekte in unseren Daten.
export function pickConjunctions(csv, knownIds, nowMs, max = CONJ_MAX) {
  const rows = parseCsv(csv.trim());
  const h = Object.fromEntries(rows[0].map((name, i) => [name.trim(), i]));
  for (const f of ['NORAD_CAT_ID_1', 'NORAD_CAT_ID_2', 'TCA', 'TCA_RANGE']) {
    if (!(f in h)) throw new Error(`SOCRATES-CSV ohne Spalte ${f}: "${csv.slice(0, 120)}"`);
  }
  const clean = (name) => name.replace(/\s*\[.\]\s*$/, '').trim(); // "[+]" = Status, abschneiden
  const out = [];
  for (const r of rows.slice(1)) {
    const a = Number(r[h.NORAD_CAT_ID_1]), b = Number(r[h.NORAD_CAT_ID_2]);
    const tca = new Date(r[h.TCA].trim().replace(' ', 'T') + 'Z');
    if (!(tca.getTime() > nowMs) || !knownIds.has(a) || !knownIds.has(b)) continue;
    out.push({
      a, b, nameA: clean(r[h.OBJECT_NAME_1]), nameB: clean(r[h.OBJECT_NAME_2]),
      tca: tca.toISOString(), rangeKm: Number(r[h.TCA_RANGE]),
      relSpeedKms: Number(r[h.TCA_RELATIVE_SPEED]), maxProb: Number(r[h.MAX_PROB]),
    });
    if (out.length >= max) break; // Datei ist schon nach Abstand sortiert
  }
  return out;
}

async function fetchGroup(group) {
  const [key, value] = group.query.split('=');
  const url = `${BASE_URL}?${key}=${encodeURIComponent(value)}&FORMAT=CSV`;
  console.log(`-> lade ${group.id} ...`);
  const objects = csvToObjects((await fetchText(url)).text);
  if (objects.length === 0) throw new Error(`Gruppe ${group.id} ist leer – GROUP-Name prüfen.`);
  return { url, objects };
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  const meta = await readJson(META_FILE, { groups: {} });
  meta.groups ??= {};
  const now = Date.now();
  let firstRequest = true;

  let failed = false;
  for (const group of GROUPS) {
    const prev = meta.groups[group.id];
    const age = prev ? now - Date.parse(prev.fetchedAt) : Infinity;
    if (!force && age < MIN_AGE_MS) {
      console.log(`   ${group.id}: Cache ist ${Math.round(age / 60000)} min alt, überspringe.`);
      continue;
    }
    if (!firstRequest) await sleep(PAUSE_MS);
    firstRequest = false;

    try {
      const { url, objects } = await fetchGroup(group);
      const epochs = objects.map((o) => Date.parse(o.EPOCH)).filter(Number.isFinite);
      await writeJson(path.join(DATA_DIR, `${group.id}.json`), objects);
      meta.groups[group.id] = {
        label: group.label,
        kind: group.kind,
        file: `${group.id}.json`,
        count: objects.length,
        fetchedAt: new Date().toISOString(),
        sourceUrl: url,
        oldestEpoch: new Date(Math.min(...epochs)).toISOString(),
        newestEpoch: new Date(Math.max(...epochs)).toISOString(),
      };
      console.log(`   ${group.id}: ${objects.length} Objekte gespeichert.`);
    } catch (err) {
      // Bei jedem Fehler (HTTP, Netzwerk, kaputte Daten) sofort aufhören (Usage Policy).
      console.error(`!! ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`);
      console.error('!! Abbruch: keine weiteren Anfragen an CelesTrak. Alter Cache bleibt erhalten.');
      process.exitCode = 1;
      failed = true;
      break;
    }
  }

  // Neu gestartete Objekte (gleiche 2-h-Regel, nur wenn bisher alles geklappt hat).
  const prevNew = meta.newObjects;
  const newAge = prevNew ? now - Date.parse(prevNew.fetchedAt) : Infinity;
  if (!failed && (force || newAge >= MIN_AGE_MS)) {
    try {
      if (!firstRequest) await sleep(PAUSE_MS);
      firstRequest = false;
      const { url, objects } = await fetchGroup({ id: 'last-30-days', query: NEW_QUERY });
      await writeJson(NEW_FILE, objects);
      meta.newObjects = {
        label: 'Neu gestartet (letzte 30 Tage)',
        file: 'new-objects.json',
        count: objects.length,
        fetchedAt: new Date().toISOString(),
        sourceUrl: url,
      };
      console.log(`   Neue Objekte: ${objects.length} gespeichert.`);
    } catch (err) {
      console.error(`!! ${err.message}`);
      console.error('!! Abbruch: keine weiteren Anfragen an CelesTrak. Alter Cache bleibt erhalten.');
      process.exitCode = 1;
      failed = true;
    }
  } else if (!failed) {
    console.log(`   Neue Objekte: Cache ist ${Math.round(newAge / 60000)} min alt, überspringe.`);
  }

  // Annäherungen (nur wenn bisher alles geklappt hat, gleiche 2-h-Regel).
  const prevConj = meta.conjunctions;
  const conjAge = prevConj ? now - Date.parse(prevConj.fetchedAt) : Infinity;
  if (failed) {
    // nichts mehr anfragen
  } else if (!force && conjAge < MIN_AGE_MS) {
    console.log(`   Annäherungen: Cache ist ${Math.round(conjAge / 60000)} min alt, überspringe.`);
  } else {
    try {
      if (!firstRequest) await sleep(PAUSE_MS);
      console.log('-> lade SOCRATES-Annäherungen ...');
      const { text, lastModified } = await fetchText(SOCRATES_URL);
      const knownIds = new Set();
      for (const g of GROUPS) {
        for (const o of await readJson(path.join(DATA_DIR, `${g.id}.json`), [])) knownIds.add(o.NORAD_CAT_ID);
      }
      const list = pickConjunctions(text, knownIds, Date.now());
      await writeJson(CONJ_FILE, list);
      meta.conjunctions = {
        file: 'conjunctions.json',
        count: list.length,
        fetchedAt: new Date().toISOString(),
        computedAt: lastModified ? new Date(lastModified).toISOString() : null,
        sourceUrl: SOCRATES_URL,
        source: 'CelesTrak SOCRATES Plus (aktive Satelliten gegen alle Objekte, 7 Tage, < 5 km)',
      };
      console.log(`   Annäherungen: ${list.length} gespeichert.`);
    } catch (err) {
      console.error(`!! ${err.message}`);
      console.error('!! Abbruch: keine weiteren Anfragen an CelesTrak. Alter Cache bleibt erhalten.');
      process.exitCode = 1;
    }
  }

  meta.source = 'CelesTrak (celestrak.org), GP-Daten im OMM-Format';
  meta.notes = [
    'Nur vom US Space Command verfolgte Objekte (ca. >10 cm im LEO), nicht die Millionen kleinerer Trümmer.',
    'Bahnelemente sind SGP4-Näherungen; Positionsfehler von etwa 1 km zur Epoche, wachsend mit jedem Tag Abstand.',
    'Trümmer und Raketenstufen per Namenssuche (DEB, R/B); ausgediente Satelliten ohne diese Kennung fehlen.',
  ];
  meta.generatedAt = new Date().toISOString();
  meta.groupOrder = GROUPS.map((g) => g.id).filter((id) => meta.groups[id]);
  await writeJson(META_FILE, meta);
  console.log(`meta.json aktualisiert (${meta.groupOrder.length} Gruppen).`);
}

// Nur ausführen, wenn direkt gestartet (nicht beim Import in Tests).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
