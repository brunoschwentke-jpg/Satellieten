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

// ---------- Schritt B: Abfangen (einfache Abfanggeometrie) ----------
// Ein fiktiver Abfangkörper startet zu einer frei gewählten Zeit von einem Punkt in einer
// gewählten Entfernung vom Start (entlang der Kreis-Erde) und fliegt, ebenfalls ab Brennschluss,
// antriebslos auf einer Wurfbahn Richtung Westen (dem Flugkörper entgegen). Keine Lenkung:
// Es zählt nur, ob sich beide Bahnen zur gleichen Zeit nahe kommen.

export const DEFAULT_INTERCEPTOR = {
  siteRange: 3000,   // km vom Start-Bodenpunkt entfernt (in Flugrichtung)
  launchTime: 340,   // s nach dem Brennschluss des Flugkörpers
  burnoutAlt: 30,    // km
  speed: 3,          // km/s
  angle: 75,         // Grad gegen den lokalen Horizont
  mass: 300, diameter: 0.4, cd: 0.3,
  hitRadius: 1,      // km, ab diesem Abstand zählt es als Treffer (fiktiv)
};

export function createInterceptor(p = DEFAULT_INTERCEPTOR, { drag = true } = {}) {
  const b = createBallistic({ ...p }, { drag });
  const th = Math.PI / 2 + p.siteRange / R_EARTH, r0 = R_EARTH + p.burnoutAlt;
  const ux = Math.cos(th), uy = Math.sin(th);   // oben
  const wx = uy, wy = -ux;                       // Westen (im Uhrzeigersinn)
  const g = p.angle * Math.PI / 180;
  Object.assign(b, {
    x: r0 * ux, y: r0 * uy,
    vx: p.speed * (Math.cos(g) * wx + Math.sin(g) * ux),
    vy: p.speed * (Math.cos(g) * wy + Math.sin(g) * uy),
    maxAlt: p.burnoutAlt,
  });
  return b;
}

// Geringster Abstand zweier Punkte, die sich während eines Schritts geradlinig bewegen
function segmentMin(a0, a1, b0, b1) {
  const dx = b0[0] - a0[0], dy = b0[1] - a0[1];
  const ex = (b1[0] - a1[0]) - dx, ey = (b1[1] - a1[1]) - dy;
  const ee = ex * ex + ey * ey;
  const s = ee > 0 ? Math.max(0, Math.min(1, -(dx * ex + dy * ey) / ee)) : 0;
  return { d: Math.hypot(dx + s * ex, dy + s * ey), s };
}

// Beide Körper gemeinsam rechnen. Liefert die engste Annäherung und, falls innerhalb von
// hitRadius, den Treffer (danach fliegen beide nicht weiter).
export function createEngagement(threatP, interP, { drag = true } = {}) {
  return {
    threat: createBallistic(threatP, { drag }),
    inter: null, interP, drag,
    t: 0, best: { d: Infinity, t: null, alt: null, closing: null, x: null, y: null },
    hit: false, done: false,
  };
}

export function stepEngagement(E, dt) {
  if (E.done) return;
  const T = E.threat;
  const a0 = [T.x, T.y];
  // Abfangkörper startet, sobald seine Startzeit erreicht ist
  if (!E.inter && E.interP && E.t + dt >= E.interP.launchTime) E.inter = createInterceptor(E.interP, { drag: E.drag });
  const I = E.inter, b0 = I ? [I.x, I.y] : null;
  stepBallistic(T, dt);
  if (I) stepBallistic(I, dt);
  E.t += dt;
  if (I && I.state !== 'crashed' && T.state !== 'crashed') {
    const { d, s } = segmentMin(a0, [T.x, T.y], b0, [I.x, I.y]);
    if (d < E.best.d) {
      const x = a0[0] + s * (T.x - a0[0]), y = a0[1] + s * (T.y - a0[1]);
      E.best = {
        d, t: E.t - dt + s * dt, x, y, alt: Math.hypot(x, y) - R_EARTH,
        closing: Math.hypot(T.vx - I.vx, T.vy - I.vy),
      };
    }
    if (d <= E.interP.hitRadius) { E.hit = true; E.done = true; T.state = I.state = 'hit'; }
  }
  if (T.state === 'crashed' && (!E.inter || E.inter.state === 'crashed')) E.done = true;
}

export function runEngagement(threatP, interP, { drag = true, dt = 0.1, tMax = 4 * 3600 } = {}) {
  const E = createEngagement(threatP, interP, { drag });
  while (!E.done && E.t < tMax) stepEngagement(E, dt);
  return E;
}

// Geringster Abstand in Abhängigkeit von der Startzeit des Abfangkörpers (für das Diagramm).
// Zeigt, wie schmal das Zeitfenster ist.
export function scanLaunchTimes(threatP, interP, { drag = true, from = 0, to, n = 60, dt = 0.25 } = {}) {
  const tEnd = to ?? simulateToImpact(threatP, { drag, dt: 0.5 }).time;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const lt = from + (tEnd - from) * i / n;
    const E = runEngagement(threatP, { ...interP, launchTime: lt, hitRadius: 0 }, { drag, dt });
    out.push([lt, E.best.d]);
  }
  return out;
}
