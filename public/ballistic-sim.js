// Ballistische Flugbahn (Lehrbuchmodell), ohne DOM. Nutzt die Physik aus rocket-sim.js:
// gleiche Einheiten (km, km/s, s, kg), gleiche 2D-Ebene, Schwerkraft 1/r², Luftwiderstand.
//
// Idealisierung wie im Lehrbuch: Die Antriebsphase wird übersprungen. Der Flugkörper startet
// am "Brennschluss" in fester Höhe mit Geschwindigkeit v und Bahnneigungswinkel γ und fliegt
// danach antriebslos (nur Schwerkraft und Luft). Alle Werte sind fiktiv, es gibt keine Orte.

import { MU, R_EARTH, createRocket, step, orbitOf, altitude, airVelocity } from './rocket-sim.js';

export const DEFAULT_BALLISTIC = {
  burnoutAlt: 100, // km, Höhe bei Brennschluss (über der dichten Luft)
  speed: 5,        // km/s bei Brennschluss
  angle: 35,       // Grad gegen den lokalen Horizont
  mass: 500,       // kg, fiktiver Wiedereintrittskörper
  diameter: 0.6,   // m
  cd: 0.3,         // Widerstandsbeiwert
};

// Startpunkt liegt über (0, R) – wie die Rampe im Raketensimulator. Flug nach "Osten" = gegen den Uhrzeigersinn.
export function createBallistic(p = DEFAULT_BALLISTIC, { drag = true } = {}) {
  const b = createRocket(
    { payload: p.mass, diameter: p.diameter, cd: p.cd, stages: [{ dryMass: 0, fuelMass: 0, thrust: 0, isp: 1 }] },
    { drag, rotation: false, autoStage: false },
  );
  const g = p.angle * Math.PI / 180, r0 = R_EARTH + p.burnoutAlt;
  Object.assign(b, {
    x: 0, y: r0, vx: -p.speed * Math.cos(g), vy: p.speed * Math.sin(g),
    state: 'flying', maxAlt: p.burnoutAlt, maxSpeedReentry: 0, maxDecel: 0, decel: 0, impactSpeed: 0,
  });
  return b;
}

// Bodenstrecke ab dem Punkt unter dem Brennschluss, in km entlang der Erdoberfläche
export function groundRange(b) {
  let ang = Math.atan2(b.y, b.x) - Math.PI / 2;
  if (ang < -1e-9) ang += 2 * Math.PI;
  return ang * R_EARTH;
}

// Ein Schritt plus Statistik für den Wiedereintritt (absteigender Ast)
export function stepBallistic(b, dt) {
  if (b.state === 'crashed') return;
  const v0x = b.vx, v0y = b.vy;
  step(b, dt);
  if (b.state === 'crashed') { b.impactSpeed = Math.hypot(...airVelocity({ ...b, vx: v0x, vy: v0y })); return; }
  b.decel = b.dragAccel;                 // km/s², nur Luft (Schwerkraft spürt der Körper nicht)
  if (b.decel > b.maxDecel) b.maxDecel = b.decel;
  const descending = b.x * b.vx + b.y * b.vy < 0;
  if (descending && altitude(b) < 120) {
    const v = Math.hypot(...airVelocity(b));
    if (v > b.maxSpeedReentry) b.maxSpeedReentry = v;
  }
}

// Kepler-Vorhersage ohne Luft: Gipfelhöhe, Reichweite und Flugzeit bis zum Boden.
// Für den Vergleich "mit Luft" gegen "ohne Luft". Die Bahn ist ein Ellipsenstück, dessen
// Periapsis unter dem Boden liegt; wahre Anomalie ν = 0 an der Periapsis, π am Gipfel.
export function vacuumPrediction(p) {
  const b = createBallistic(p, { drag: false });
  const o = orbitOf(b);
  if (o.e >= 1 || o.periAlt > 0) return { apoAlt: o.apoAlt, range: Infinity, time: Infinity, orbit: true };
  const TAU = 2 * Math.PI;
  const nuAt = (rr) => Math.acos(Math.max(-1, Math.min(1, (o.p / rr - 1) / o.e)));
  const r0 = R_EARTH + p.burnoutAlt;
  const nu0 = o.vRadial >= 0 ? nuAt(r0) : TAU - nuAt(r0); // steigend: 0..π, fallend: π..2π
  const nu1 = TAU - nuAt(R_EARTH);                         // Aufschlag auf dem fallenden Ast
  const ecc = (nu) => {
    const E = 2 * Math.atan(Math.sqrt((1 - o.e) / (1 + o.e)) * Math.tan(nu / 2));
    return E < 0 ? E + TAU : E;
  };
  const meanAnom = (nu) => { const E = ecc(nu); return E - o.e * Math.sin(E); };
  const n = Math.sqrt(MU / o.a ** 3);
  return {
    apoAlt: o.apoAlt, orbit: false,
    range: (nu1 - nu0) * R_EARTH,
    time: (meanAnom(nu1) - meanAnom(nu0)) / n,
  };
}

// Zeit bis zum Aufschlag durchrechnen (für Tests und die Ergebnis-Anzeige vorab)
export function simulateToImpact(p, { drag = true, dt = 0.1, tMax = 4 * 3600 } = {}) {
  const b = createBallistic(p, { drag });
  while (b.state !== 'crashed' && b.t < tMax) stepBallistic(b, dt);
  return { body: b, range: groundRange(b), time: b.t, apoAlt: b.maxAlt, impactSpeed: b.impactSpeed };
}
