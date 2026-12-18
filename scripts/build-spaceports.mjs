// Baut public/spaceports.json: Weltraumbahnhöfe mit Orbitalstarts seit START, die Raketen, die
// dort gestartet sind, und die Bahnneigungen der Nutzlasten, die sie in den Orbit gebracht haben.
//
//   node scripts/build-spaceports.mjs
//
// Läuft NICHT in der Action, sondern selten von Hand (die Daten ändern sich langsam). Das Ergebnis
// wird committet. Braucht vorher frische Bahndaten in public/data/ (node scripts/fetch-data.mjs).
//
// Quellen:
//  - Launch Library 2 (The Space Devs): alle Starts seit START, seitenweise je 100. Ohne Key sind
//    15 Anfragen pro Stunde erlaubt. Jede Seite wird in .cache/ll2/ gespeichert, ein zweiter Lauf
//    fragt nur fehlende Seiten an. Bei einer Antwort ungleich 200 wird sofort aufgehört.
//  - Bahnneigungen aus unseren CelesTrak-Daten: Objekte, deren internationale Kennung
//    (z. B. 2026-287A) zur Startnummer (2026-287) eines Starts passt.
//
// Nur Orbitalstarts zählen (Suborbitalflüge und Raketentests fallen weg), und Orte mit
// "Missile" oder "Ballistic" im Namen werden ausgelassen.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const CACHE_DIR = path.join(ROOT, '.cache', 'll2');
const OUT_FILE = path.join(ROOT, 'public', 'spaceports.json');
const START = '2025-01-01T00:00:00Z';
const API = 'https://ll.thespacedevs.com/2.3.0/launches/previous/';
const PAGE = 100;
const MAX_PAGES = 12; // Sicherheitsgrenze unter dem Stundenlimit
const EXCLUDE = /missile|ballistic|^air launch|^sea launch/i; // Raketentests und Starts ohne festen Startplatz

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = async (f, fb) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return fb; } };

async function page(offset) {
  const file = path.join(CACHE_DIR, `since-${START.slice(0, 10)}-${offset}.json`);
  const cached = await readJson(file, null);
  if (cached) return { data: cached, fetched: false };
  const url = `${API}?limit=${PAGE}&offset=${offset}&mode=normal&ordering=net&net__gte=${START}`;
  console.log(`-> lade Starts ab ${offset} ...`);
  const res = await fetch(url, { headers: { 'User-Agent': 'orbit-hobby-visualization/0.1' } });
  if (res.status !== 200) throw new Error(`Launch Library antwortet mit HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  await writeFile(file, JSON.stringify(data));
  return { data, fetched: true };
}

async function loadLaunches() {
  await mkdir(CACHE_DIR, { recursive: true });
  const all = [];
  for (let n = 0, offset = 0; n < MAX_PAGES; n++, offset += PAGE) {
    const { data, fetched } = await page(offset);
    all.push(...data.results);
    if (!data.next) return all;
    if (fetched) await sleep(4000);
  }
  throw new Error(`Mehr als ${MAX_PAGES} Seiten, START später setzen.`);
}

// Bahnneigung je Startnummer (Median aller Objekte dieses Starts, Trümmer ausgenommen).
async function inclinationsByLaunch() {
  const meta = await readJson(path.join(DATA_DIR, 'meta.json'), null);
  if (!meta) throw new Error('public/data/meta.json fehlt, erst Bahndaten laden.');
  const files = [...meta.groupOrder.map((id) => meta.groups[id].file), meta.newObjects?.file].filter(Boolean);
  const by = new Map(), seen = new Set();
  for (const f of files) {
    for (const o of await readJson(path.join(DATA_DIR, f), [])) {
      if (seen.has(o.NORAD_CAT_ID) || /\bDEB\b/.test(o.OBJECT_NAME)) continue;
      seen.add(o.NORAD_CAT_ID);
      const key = (o.OBJECT_ID || '').slice(0, 8);
      if (!/^\d{4}-\d{3}$/.test(key)) continue;
      if (!by.has(key)) by.set(key, []);
      by.get(key).push(o.INCLINATION);
    }
  }
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  return new Map([...by].map(([k, v]) => [k, median(v)]));
}

const round1 = (x) => Math.round(x * 10) / 10;

async function main() {
  const launches = await loadLaunches();
  const incl = await inclinationsByLaunch();
  const sites = new Map();
  for (const l of launches) {
    const orbit = l.mission?.orbit?.name ?? '';
    if (/suborbital/i.test(orbit)) continue;
    const loc = l.pad?.location;
    if (!loc || EXCLUDE.test(loc.name) || EXCLUDE.test(l.pad?.name ?? '')) continue;
    const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
    const lat = num(loc.latitude ?? l.pad.latitude), lon = num(loc.longitude ?? l.pad.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue; // Luft- und Seestarts ohne festen Ort
    if (!sites.has(loc.id)) {
      sites.set(loc.id, { id: loc.id, name: loc.name, country: l.pad.country?.name ?? '', lat, lon,
        launches: 0, success: 0, rockets: {}, providers: {}, inclinations: [] });
    }
    const s = sites.get(loc.id);
    s.launches++;
    if (l.status?.abbrev === 'Success') s.success++;
    const rocket = l.rocket?.configuration?.full_name || l.rocket?.configuration?.name || '?';
    s.rockets[rocket] = (s.rockets[rocket] ?? 0) + 1;
    const prov = l.launch_service_provider?.name;
    if (prov) s.providers[prov] = (s.providers[prov] ?? 0) + 1;
    const i = l.launch_designator && incl.get(l.launch_designator);
    if (Number.isFinite(i)) s.inclinations.push(round1(i));
  }

  const sortCounts = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
  const out = [...sites.values()].map((s) => {
    const inc = s.inclinations.sort((a, b) => a - b);
    // Häufige Neigungen: auf ganze Grad gerundet, die drei häufigsten.
    const hist = {};
    for (const i of inc) hist[Math.round(i)] = (hist[Math.round(i)] ?? 0) + 1;
    return {
      id: s.id, name: s.name, country: s.country, lat: s.lat, lon: s.lon,
      launches: s.launches, success: s.success,
      rockets: sortCounts(s.rockets), providers: sortCounts(s.providers),
      inclination: inc.length ? {
        n: inc.length, min: inc[0], max: inc[inc.length - 1],
        common: Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([deg, n]) => ({ deg: Number(deg), n })),
      } : null,
    };
  }).sort((a, b) => b.launches - a.launches);

  await writeFile(OUT_FILE, JSON.stringify({
    generatedAt: new Date().toISOString(),
    since: START,
    source: 'Launch Library 2 (The Space Devs); Bahnneigungen aus CelesTrak-GP-Daten',
    launchesTotal: launches.length,
    sites: out,
  }, null, 1));
  console.log(`spaceports.json: ${out.length} Standorte aus ${launches.length} Starts.`);
  for (const s of out) console.log(`  ${s.launches}\t${s.name}\t${s.rockets.slice(0, 3).map((r) => r.name).join(', ')}\t${s.inclination ? `${s.inclination.min}-${s.inclination.max}°` : '-'}`);
}

main().catch((err) => { console.error(`!! ${err.message}`); process.exit(1); });
