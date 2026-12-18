// Wiedereintritts-Vorhersage: Bahnzerfall durch Luftwiderstand, ohne DOM (läuft auch in Node).
//
// Idee: Luftwiderstand verkleinert die große Halbachse a und die Exzentrizität e. Wir rechnen
// a und e über die Zeit fort (über einen Umlauf gemittelt, damit große Zeitschritte gehen) und
// stoppen, wenn die Periapsis unter 120 km fällt. Darunter dauert es nur noch Minuten bis Stunden.
//
// Wie stark ein Objekt gebremst wird (Ballistikkoeffizient c_w·A/m), kommt aus den Bahndaten:
// 1. MEAN_MOTION_DOT: die gemessene Änderung der Umlaufzahl. Im OMM steht wie im TLE der halbe
//    Wert (n'/2, Umläufe/Tag²). Wir kalibrieren damit, damit unser Modell heute genauso schnell
//    sinkt wie beobachtet. Das fängt auch ab, dass die echte Luft dichter oder dünner ist als das
//    Standardmodell (Sonnenaktivität).
// 2. Wenn das nicht geht (Wert ≤ 0): BSTAR. B* = c_w·ρ0·A/(2m) mit ρ0 = 2,461e-5 kg/m²/Erdradius,
//    in der SGP4-Konvention heißt das c_w·A/m = 2·B* / (2,461e-5 · 6378,135) ≈ 12,74 · B*.
//
// Grenzen: statische Atmosphäre (US Standard 1976), kein Sonnenzyklus in der Zukunft, Luft
// dreht nicht mit, keine Triebwerke (aktive Satelliten weichen davon ab).
import { MU, R_EARTH, airDensity } from './rocket-sim.js';

export const REENTRY_ALT = 120;          // km Periapsis: ab hier gilt das Objekt als verglüht
export const BSTAR_RHO0 = 2.461e-5 * 6378.135; // Referenzdichte von SGP4 in der Einheit, die zu B* [1/ER] passt
export const DENSITY_BAND = [0.7, 1.4];  // grobe Unsicherheit der künftigen Luftdichte
const DAY = 86400;
const SAMPLES = 36;                      // Stützstellen pro Umlauf für den Mittelwert

// Über einen Umlauf gemittelte Änderung von a (km/s) und e (1/s) für c_w·A/m = bc (m²/kg).
export function decayRates(a, e, bc) {
  let da = 0, de = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const M = (2 * Math.PI * (i + 0.5)) / SAMPLES;
    let E = M; // Kepler-Gleichung M = E - e sin E, Newton-Verfahren
    for (let k = 0; k < 6; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    const r = a * (1 - e * Math.cos(E));
    const alt = r - R_EARTH;
    if (alt > 1000) continue;
    const v = Math.sqrt(MU * (2 / r - 1 / a));                         // km/s
    const cosNu = (Math.cos(E) - e) / (1 - e * Math.cos(E));
    const at = -0.5 * airDensity(alt) * (v * 1000) ** 2 * bc / 1000;    // km/s², entgegen v
    da += (2 * a * a * v / MU) * at;
    de += (2 * (e + cosNu) / v) * at;
  }
  return [da / SAMPLES, de / SAMPLES];
}

// Änderung der mittleren Bewegung n in rad/s² für gegebenes da/dt
const ndotFromDa = (a, da) => -1.5 * Math.sqrt(MU / a ** 3) / a * da;

export function elementsFromOmm(omm) {
  const n = (omm.MEAN_MOTION * 2 * Math.PI) / DAY;  // rad/s
  const a = Math.cbrt(MU / (n * n));
  return { a, e: omm.ECCENTRICITY, n };
}

// Ballistikkoeffizient c_w·A/m in m²/kg. Liefert auch, woher er kommt.
export function ballisticCoefficient(omm) {
  const { a, e } = elementsFromOmm(omm);
  const fromBstar = omm.BSTAR > 0 ? (2 * omm.BSTAR) / BSTAR_RHO0 : null;
  // gemessen: n' = 2 · MEAN_MOTION_DOT (Umläufe/Tag²) -> rad/s²
  const ndotObs = (2 * omm.MEAN_MOTION_DOT * 2 * Math.PI) / (DAY * DAY);
  const ndotUnit = ndotFromDa(a, decayRates(a, e, 1)[0]); // Modell mit c_w·A/m = 1
  const fromNdot = ndotObs > 0 && ndotUnit > 0 ? ndotObs / ndotUnit : null;
  const ok = (x) => x !== null && x > 0 && x < 2; // m²/kg; Werte darüber sind Messfehler
  const n = ok(fromNdot) ? fromNdot : null, b = ok(fromBstar) ? fromBstar : null;
  // Beide Quellen da und stimmig (Faktor 0,3 bis 30, Luft ist oft dichter als das Modell): Messung
  if (n && b && n / b > 0.3 && n / b < 30) return { bc: n, source: 'ndot', quality: 'gut', fromBstar, fromNdot };
  if (n && !b) return { bc: n, source: 'ndot', quality: 'mittel', fromBstar, fromNdot };
  if (b) return { bc: b, source: 'bstar', quality: n ? 'unsicher' : 'mittel', fromBstar, fromNdot };
  return { bc: null, source: 'none', quality: 'keine', fromBstar, fromNdot };
}

// Rechnet a und e fort bis zum Wiedereintritt oder bis maxDays.
// Liefert Tage bis zum Wiedereintritt (Infinity, wenn später) und optional den Verlauf.
export function lifetime(a, e, bc, { maxDays = 730, densityFactor = 1, history = false } = {}) {
  const k = bc * densityFactor;
  let t = 0, steps = 0;
  const hist = history ? [[0, a * (1 - e) - R_EARTH, a * (1 + e) - R_EARTH]] : null;
  for (let i = 0; i < 200000; i++) {
    const peri = a * (1 - e) - R_EARTH;
    if (peri < REENTRY_ALT) {
      if (hist) hist.push([t / DAY, peri, a * (1 + e) - R_EARTH]);
      return { days: t / DAY, hist, steps };
    }
    if (t > maxDays * DAY) return { days: Infinity, hist, steps };
    const [da1, de1] = decayRates(a, e, k);
    if (da1 === 0) return { days: Infinity, hist, steps };
    // Schrittweite: Periapsis ändert sich um höchstens 2 % der Resthöhe, a um höchstens 1 %
    const room = Math.max(1, peri - REENTRY_ALT);
    const dPeri = Math.abs(da1 * (1 - e) - a * de1) || 1e-12;
    const dt = Math.min(5 * DAY, Math.max(30, Math.min(0.02 * room / dPeri, 0.01 * a / Math.abs(da1))));
    steps++;
    // Mittelpunktsregel (RK2)
    const am = a + da1 * dt / 2, em = Math.max(0, e + de1 * dt / 2);
    const [da2, de2] = decayRates(am, em, k);
    a += da2 * dt; e = Math.max(0, e + de2 * dt); t += dt;
    if (hist && (hist.length < 2 || t - hist[hist.length - 1][0] * DAY > DAY / 4)) {
      hist.push([t / DAY, a * (1 - e) - R_EARTH, a * (1 + e) - R_EARTH]);
    }
  }
  return { days: Infinity, hist, steps };
}

// Komplette Vorhersage für einen OMM-Datensatz
export function predictReentry(omm, opts = {}) {
  const { a, e } = elementsFromOmm(omm);
  const coef = ballisticCoefficient(omm);
  const epoch = new Date(omm.EPOCH);
  const base = {
    id: omm.NORAD_CAT_ID, name: omm.OBJECT_NAME, epoch,
    periAlt: a * (1 - e) - R_EARTH, apoAlt: a * (1 + e) - R_EARTH, ...coef,
  };
  if (!coef.bc) return { ...base, days: null };
  const mid = lifetime(a, e, coef.bc, opts);
  // dichtere Luft = früher, dünnere = später
  const early = lifetime(a, e, coef.bc, { ...opts, history: false, densityFactor: DENSITY_BAND[1] });
  const late = lifetime(a, e, coef.bc, { ...opts, history: false, densityFactor: DENSITY_BAND[0] });
  const at = (d) => (Number.isFinite(d) ? new Date(epoch.getTime() + d * DAY * 1000) : null);
  return {
    ...base, days: mid.days, hist: mid.hist,
    date: at(mid.days), earliest: at(early.days), latest: at(late.days),
  };
}
