// Schreibt die Wiedereintritts-Vorhersagen mit, damit wir sie später gegen echte Abstürze prüfen
// können. Läuft in der GitHub Action nach dem Datenabruf (und lokal: node scripts/reentry-log.mjs).
//
// public/data/reentry-log.json:
//   snapshots: { "JJJJ-MM-TT": [[NORAD, Name, Epoche, Vorhersage, frühestens, spätestens, Güte], ...] }
//              einmal pro UTC-Tag, nur Vorhersagen innerhalb von 120 Tagen, 120 Tage aufbewahrt
//   decays:    { NORAD: "JJJJ-MM-TT" } echtes Absturzdatum laut CelesTrak-Satellitenkatalog
//
// Der Satellitenkatalog (satcat.csv, ca. 7 MB) wird höchstens alle 20 Stunden geladen. CelesTrak
// aktualisiert ihn einmal am Tag. Bei einer Antwort ungleich 200 wird nicht weiter gefragt.
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from './fetch-data.mjs';
import { predictReentry, elementsFromOmm } from '../public/reentry-sim.js';
import { R_EARTH } from '../public/rocket-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const LOG_FILE = path.join(DATA_DIR, 'reentry-log.json');
const SATCAT_URL = 'https://celestrak.org/pub/satcat.csv';
const SATCAT_MIN_AGE_MS = 20 * 3600 * 1000;
const HORIZON_DAYS = 120;
const KEEP_DAYS = 120;
const MAX_PERIGEE = 500;

const readJson = async (f, fallback) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return fallback; } };
const day = (d) => d.toISOString().slice(0, 10);
const iso = (d) => (d ? d.toISOString() : null);

async function snapshot(log) {
  const today = day(new Date());
  if (log.snapshots[today]) { console.log(`Schnappschuss für ${today} gibt es schon.`); return; }
  const meta = await readJson(path.join(DATA_DIR, 'meta.json'), null);
  if (!meta?.groupOrder) throw new Error('meta.json fehlt, erst Daten laden');
  const seen = new Set(), rows = [];
  for (const id of meta.groupOrder) {
    if (meta.groups[id].kind === 'satellite') continue; // aktive Satelliten können gegensteuern
    for (const omm of await readJson(path.join(DATA_DIR, meta.groups[id].file), [])) {
      if (seen.has(omm.NORAD_CAT_ID)) continue;
      seen.add(omm.NORAD_CAT_ID);
      const { a, e } = elementsFromOmm(omm);
      if (a * (1 - e) - R_EARTH >= MAX_PERIGEE) continue;
      const p = predictReentry(omm, { maxDays: HORIZON_DAYS });
      if (!p.date) continue;
      rows.push([p.id, p.name, omm.EPOCH, iso(p.date), iso(p.earliest), iso(p.latest), p.quality]);
    }
  }
  log.snapshots[today] = rows;
  const cutoff = day(new Date(Date.now() - KEEP_DAYS * 864e5));
  for (const d of Object.keys(log.snapshots)) if (d < cutoff) delete log.snapshots[d];
  console.log(`Schnappschuss ${today}: ${rows.length} Vorhersagen.`);
}

async function updateDecays(log) {
  if (log.satcatFetchedAt && Date.now() - new Date(log.satcatFetchedAt) < SATCAT_MIN_AGE_MS) {
    console.log('Satellitenkatalog ist jünger als 20 h, kein neuer Abruf.');
    return;
  }
  const res = await fetch(SATCAT_URL, { headers: { 'User-Agent': 'orbit-hobby-visualization/0.1' }, redirect: 'manual' });
  if (res.status !== 200) throw new Error(`CelesTrak antwortet mit HTTP ${res.status} für ${SATCAT_URL}`);
  const rows = parseCsv((await res.text()).trim());
  const idx = Object.fromEntries(rows[0].map((h, i) => [h.trim(), i]));
  if (idx.NORAD_CAT_ID === undefined || idx.DECAY_DATE === undefined) throw new Error('satcat.csv: unerwartete Spalten');
  const wanted = new Set(Object.values(log.snapshots).flat().map((r) => r[0]));
  let n = 0;
  for (const r of rows.slice(1)) {
    const id = Number(r[idx.NORAD_CAT_ID]), decay = (r[idx.DECAY_DATE] || '').trim();
    if (decay && wanted.has(id)) { if (!log.decays[id]) n++; log.decays[id] = decay; }
  }
  for (const id of Object.keys(log.decays)) if (!wanted.has(Number(id))) delete log.decays[id];
  log.satcatFetchedAt = new Date().toISOString();
  console.log(`Satellitenkatalog: ${n} neue Abstürze erkannt, ${Object.keys(log.decays).length} insgesamt.`);
}

async function main() {
  const log = await readJson(LOG_FILE, null) ?? { snapshots: {}, decays: {} };
  log.source = 'Eigene Vorhersagen (reentry-sim.js) + CelesTrak SATCAT (DECAY_DATE)';
  await snapshot(log);
  try { await updateDecays(log); } catch (err) { console.error(`!! ${err.message}`); process.exitCode = 1; }
  log.updatedAt = new Date().toISOString();
  await writeFile(LOG_FILE + '.tmp', JSON.stringify(log));
  await rename(LOG_FILE + '.tmp', LOG_FILE);
}

main().catch((err) => { console.error(err); process.exit(1); });
