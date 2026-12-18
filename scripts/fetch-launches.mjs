// Lädt Startpläne von Launch Library 2 (The Space Devs) und schreibt public/data/launches.json.
// Keine Abhängigkeiten, braucht Node 18+.
//
//   node scripts/fetch-launches.mjs           lädt nur, wenn der Cache älter als 1 h ist
//   node scripts/fetch-launches.mjs --force   ignoriert den Cache
//
// Limit (https://thespacedevs.com/llapi): ohne Key 15 Anfragen pro Stunde und IP.
// Wir brauchen 2 Anfragen pro Lauf (kommende Starts, Starts der letzten 30 Tage), höchstens
// einmal pro Stunde. Bei einer Antwort ungleich 200 wird sofort aufgehört, alter Stand bleibt.

import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const META_FILE = path.join(DATA_DIR, 'meta.json');
const OUT_FILE = path.join(DATA_DIR, 'launches.json');

const API = 'https://ll.thespacedevs.com/2.3.0';
const MIN_AGE_MS = 60 * 60 * 1000; // 1 Stunde
const UPCOMING_LIMIT = 30;
const RECENT_DAYS = 30;

const force = process.argv.includes('--force');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, file);
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'orbit-hobby-visualization/0.1' } });
  if (res.status !== 200) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`Launch Library antwortet mit HTTP ${res.status} für ${url}\n${body}`);
  }
  const data = await res.json();
  if (!Array.isArray(data.results)) throw new Error(`Unerwartete Antwort von ${url}`);
  return data.results;
}

const httpsOnly = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

// Nur die Felder, die der Globus anzeigt.
export function slimUpcoming(l) {
  const pad = l.pad ?? {};
  const lat = Number(pad.latitude), lon = Number(pad.longitude);
  const vids = l.mission?.vid_urls ?? l.vid_urls ?? [];
  return {
    id: l.id,
    name: l.name,
    net: l.net,
    netPrecision: l.net_precision?.name ?? null,
    windowStart: l.window_start,
    windowEnd: l.window_end,
    status: l.status?.abbrev ?? '?',
    statusName: l.status?.name ?? '',
    provider: l.launch_service_provider?.name ?? '',
    rocket: l.rocket?.configuration?.full_name ?? l.rocket?.configuration?.name ?? '',
    mission: l.mission?.name ?? '',
    missionType: l.mission?.type ?? '',
    orbit: l.mission?.orbit?.name ?? '',
    pad: pad.name ?? '',
    location: pad.location?.name ?? '',
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    webcastLive: !!l.webcast_live,
    video: httpsOnly(vids.find((v) => httpsOnly(v?.url))?.url),
  };
}

export function slimRecent(l) {
  return {
    designator: l.launch_designator ?? null, // COSPAR-Startnummer, z. B. "2026-287"
    name: l.name,
    net: l.net,
    status: l.status?.abbrev ?? '?',
  };
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  const meta = await readJson(META_FILE, null);
  if (!meta) throw new Error('meta.json fehlt, erst "node scripts/fetch-data.mjs" ausführen.');
  const prev = meta.launches;
  const age = prev ? Date.now() - Date.parse(prev.fetchedAt) : Infinity;
  if (!force && age < MIN_AGE_MS) {
    console.log(`   Startpläne: Cache ist ${Math.round(age / 60000)} min alt, überspringe.`);
    return;
  }

  console.log('-> lade kommende Starts ...');
  const upcomingUrl = `${API}/launches/upcoming/?limit=${UPCOMING_LIMIT}&mode=normal`;
  const upcoming = (await fetchJson(upcomingUrl)).map(slimUpcoming);
  await sleep(2000);
  console.log('-> lade Starts der letzten 30 Tage ...');
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 19) + 'Z';
  const recentUrl = `${API}/launches/previous/?limit=100&mode=list&net__gte=${since}`;
  const recent = (await fetchJson(recentUrl)).map(slimRecent);

  await writeJson(OUT_FILE, { upcoming, recent });
  // meta.json erneut lesen, falls ein anderes Skript sie inzwischen geändert hat.
  const fresh = await readJson(META_FILE, meta);
  fresh.launches = {
    file: 'launches.json',
    count: upcoming.length,
    recentCount: recent.length,
    fetchedAt: new Date().toISOString(),
    sourceUrl: upcomingUrl,
    source: 'Launch Library 2 von The Space Devs (thespacedevs.com)',
  };
  await writeJson(META_FILE, fresh);
  console.log(`   Startpläne: ${upcoming.length} kommende, ${recent.length} vergangene Starts gespeichert.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`!! ${err.message}`); process.exit(1); });
}
