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

// Erste Datengruppen. "id" ist der GROUP-Name bei CelesTrak.
const GROUPS = [
  { id: 'active', label: 'Aktive Satelliten', kind: 'satellite' },
  { id: 'iridium-33-debris', label: 'Trümmer Iridium 33', kind: 'debris' },
  { id: 'cosmos-2251-debris', label: 'Trümmer Cosmos 2251', kind: 'debris' },
  { id: 'fengyun-1c-debris', label: 'Trümmer Fengyun 1C (ASAT-Test 2007)', kind: 'debris' },
];

// Nur diese OMM-Felder braucht satellite.js (json2satrec) plus Name/ID für die Anzeige.
const TEXT_FIELDS = ['OBJECT_NAME', 'OBJECT_ID', 'EPOCH'];
const NUM_FIELDS = [
  'NORAD_CAT_ID', 'MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE',
  'ARG_OF_PERICENTER', 'MEAN_ANOMALY', 'BSTAR', 'MEAN_MOTION_DOT', 'MEAN_MOTION_DDOT',
];

const force = process.argv.includes('--force');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimaler CSV-Parser mit Unterstützung für "Felder, mit Komma" und "" als Escape.
function parseCsv(text) {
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

async function fetchGroup(group) {
  const url = `${BASE_URL}?GROUP=${encodeURIComponent(group.id)}&FORMAT=CSV`;
  console.log(`-> lade ${group.id} ...`);
  const res = await fetch(url, {
    // Node-fetch fordert gzip/br von selbst an und entpackt automatisch.
    headers: { 'User-Agent': 'orbit-hobby-visualization/0.1' },
    redirect: 'manual', // 301 soll auffallen, nicht still gefolgt werden
  });
  if (res.status !== 200) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`CelesTrak antwortet mit HTTP ${res.status} für ${url}\n${body}`);
  }
  const objects = csvToObjects(await res.text());
  if (objects.length === 0) throw new Error(`Gruppe ${group.id} ist leer – GROUP-Name prüfen.`);
  return { url, objects };
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  const meta = await readJson(META_FILE, { groups: {} });
  meta.groups ??= {};
  const now = Date.now();
  let firstRequest = true;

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
      break;
    }
  }

  meta.source = 'CelesTrak (celestrak.org), GP-Daten im OMM-Format';
  meta.notes = [
    'Nur vom US Space Command verfolgte Objekte (ca. >10 cm im LEO), nicht die Millionen kleinerer Trümmer.',
    'Bahnelemente sind SGP4-Näherungen; Positionsfehler von etwa 1 km zur Epoche, wachsend mit jedem Tag Abstand.',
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
