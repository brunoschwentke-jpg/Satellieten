// Datenschicht im Browser: lädt die JSON-Dateien und berechnet Positionen mit SGP4.
// Kein DOM-Code hier, damit wir das später 1:1 im 3D-Globus wiederverwenden.
import { json2satrec, propagate, gstime, eciToGeodetic, radiansToDegrees } from './vendor/satellite.es.js';

export async function loadMeta(base = 'data/') {
  const res = await fetch(base + 'meta.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`meta.json fehlt (HTTP ${res.status}). Erst "npm run fetch" ausführen.`);
  return res.json();
}

// Lädt alle Gruppen und baut pro Objekt einen satrec (vorberechneter SGP4-Zustand).
// Gruppen können sich überschneiden (z. B. "Weitere Trümmer" enthält auch die Trümmerwolken):
// jedes Objekt kommt nur einmal vor, in der ersten Gruppe laut groupOrder.
export async function loadObjects(meta, base = 'data/') {
  const lists = await Promise.all(meta.groupOrder.map(async (id) => {
    const g = meta.groups[id];
    const res = await fetch(base + g.file);
    if (!res.ok) throw new Error(`${g.file}: HTTP ${res.status}`);
    return { id, kind: g.kind, omms: await res.json() };
  }));
  const seen = new Set();
  const out = [];
  for (const { id, kind, omms } of lists) {
    for (const omm of omms) {
      if (seen.has(omm.NORAD_CAT_ID)) continue;
      seen.add(omm.NORAD_CAT_ID);
      out.push(toObject(omm, id, kind));
    }
  }
  return out;
}

// Vorausberechnete Annäherungen (CelesTrak SOCRATES). Leere Liste, wenn (noch) keine Daten da sind.
export async function loadConjunctions(meta, base = 'data/') {
  if (!meta.conjunctions) return [];
  const res = await fetch(base + meta.conjunctions.file);
  if (!res.ok) return [];
  return (await res.json()).map((c) => ({ ...c, tca: new Date(c.tca) }));
}

export function toObject(omm, group, kind) {
  return {
    name: omm.OBJECT_NAME,
    norad: omm.NORAD_CAT_ID,
    intlDes: omm.OBJECT_ID,
    epoch: new Date(omm.EPOCH),
    group,
    kind,
    satrec: json2satrec(omm),
  };
}

// Position zu einem Zeitpunkt. Gibt null zurück, wenn SGP4 scheitert (z. B. verglühtes Objekt).
export function positionAt(obj, date, gmst = gstime(date)) {
  const pv = propagate(obj.satrec, date);
  if (!pv || !pv.position) return null;
  const geo = eciToGeodetic(pv.position, gmst);
  return {
    lat: radiansToDegrees(geo.latitude),
    lon: radiansToDegrees(geo.longitude),
    altKm: geo.height,
    eci: pv.position, // km, für den 3D-Globus später
  };
}

// Berechnet alle Positionen auf einmal (gmst nur einmal pro Zeitpunkt).
export function positionsAt(objects, date) {
  const gmst = gstime(date);
  return objects.map((o) => positionAt(o, date, gmst));
}
