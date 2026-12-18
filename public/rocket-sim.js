// Raketenphysik in 2D, ohne DOM, damit sie später auch im Globus läuft.
//
// Einheiten wie beim Globus und bei SGP4: km, km/s, Sekunden. Masse in kg, Schub in kN.
// Koordinaten: Erdmittelpunkt im Ursprung, x/y liegen in der Äquatorebene des ECI-Systems
// (raumfest). Der Startplatz liegt am Äquator bei (0, R). "Osten" = gegen den Uhrzeigersinn,
// also in Drehrichtung der Erde, so wie fast alle Satelliten fliegen.
//
// Stand Schritt 2: Punktmasse, Schwerkraft (1/r²), Schub mit Treibstoffverbrauch über den
// spezifischen Impuls, Luftwiderstand (Atmosphäre dreht mit der Erde mit), Erdrotation.
// Stand Schritt 3: Stufen. Leere Stufen werden abgeworfen und fliegen als eigene Körper
// (Schwerkraft + Luft) weiter, bis sie aufschlagen oder als Schrott im Orbit bleiben.

export const MU = 398600.4418;  // Gravitationsparameter der Erde, km³/s²
export const R_EARTH = 6371;    // km, gleicher Wert wie im Globus
export const G0 = 9.80665;      // m/s², nur für Isp und g-Anzeige
export const ORBIT_MIN_ALT = 100; // km: Periapsis darüber gilt als "Orbit erreicht"
export const REENTRY_ALT = 120;  // km: darunter beginnt der eigentliche Wiedereintritt
// Startplatz am Äquator. 154° W ist die Position, von der Sea Launch tatsächlich gestartet ist.
export const PAD_LON = -154;
export const OMEGA_EARTH = 7.2921159e-5; // rad/s, Erddrehung (siderisch) -> 0,465 km/s am Äquator

// Luftdichte: stückweise exponentielles Modell nach Vallado (aus US Standard Atmosphere 1976).
// [Basishöhe km, Dichte kg/m³, Skalenhöhe km]
const ATMOSPHERE = [
  [0, 1.225, 7.249], [25, 3.899e-2, 6.349], [30, 1.774e-2, 6.682], [40, 3.972e-3, 7.554],
  [50, 1.057e-3, 8.382], [60, 3.206e-4, 7.714], [70, 8.770e-5, 6.549], [80, 1.905e-5, 5.799],
  [90, 3.396e-6, 5.382], [100, 5.297e-7, 5.877], [110, 9.661e-8, 7.263], [120, 2.438e-8, 9.473],
  [130, 8.484e-9, 12.636], [140, 3.845e-9, 16.149], [150, 2.070e-9, 22.523], [180, 5.464e-10, 29.740],
  [200, 2.784e-10, 37.105], [250, 7.248e-11, 45.546], [300, 2.418e-11, 53.628], [350, 9.518e-12, 53.298],
  [400, 3.725e-12, 58.515], [450, 1.585e-12, 60.828], [500, 6.967e-13, 63.822], [600, 1.454e-13, 71.835],
  [700, 3.614e-14, 88.667], [800, 1.170e-14, 124.64], [900, 5.245e-15, 181.05], [1000, 3.019e-15, 268.00],
];
export function airDensity(altKm) {
  if (altKm < 0) altKm = 0;
  let i = ATMOSPHERE.length - 1;
  while (i > 0 && ATMOSPHERE[i][0] > altKm) i--;
  const [h0, rho0, H] = ATMOSPHERE[i];
  return rho0 * Math.exp(-(altKm - h0) / H);
}

// Stufen von unten nach oben. Fiktive kleine Trägerrakete, grob in der Klasse von Electron.
export const DEFAULT_ROCKET = {
  payload: 300,     // kg, Nutzlast (der Satellit)
  diameter: 1.2,    // m, Querschnitt für den Luftwiderstand
  cd: 0.4,          // Widerstandsbeiwert (schlanke Rakete, grob)
  stages: [
    // Isp vereinfacht: ein Wert pro Stufe, unabhängig vom Luftdruck
    { dryMass: 1400, fuelMass: 15000, thrust: 330, isp: 300 },
    { dryMass: 300, fuelMass: 2500, thrust: 35, isp: 340 },
  ],
};
export const DEFAULT_OPTIONS = { drag: true, rotation: true, autoStage: true };

export function createRocket(params = DEFAULT_ROCKET, options = DEFAULT_OPTIONS) {
  const w = options.rotation ? OMEGA_EARTH : 0;
  return {
    ...DEFAULT_ROCKET, ...params,
    stages: (params.stages || DEFAULT_ROCKET.stages).map((st) => ({ ...st, fuel: st.fuelMass })),
    stage: 0,           // Index der aktiven Stufe; = stages.length heißt: nur noch Nutzlast
    debris: [],         // abgeworfene Stufen
    options: { ...DEFAULT_OPTIONS, ...options },
    x: 0, y: R_EARTH, vx: -w * R_EARTH, vy: 0, // auf der Rampe dreht die Rakete mit der Erde mit
    earthAngle: 0,      // rad, wie weit sich die Erde seit dem Start gedreht hat (für Startplatz)
    t: 0,               // s Flugzeit (zählt nur im Flug)
    mission: 0,         // s seit dem Abheben, für Ereignisse
    throttle: 0,        // 0..1
    pitch: 90,          // Grad gegen den lokalen Horizont: 90 = senkrecht, 0 = waagerecht nach Osten
    state: 'ready',     // ready | flying | crashed
    maxAlt: 0,
    q: 0, maxQ: 0,      // Staudruck in Pa (aktuell, Maximum)
    dragAccel: 0,       // km/s²
    dragLoss: 0,        // km/s, aufsummierter Geschwindigkeitsverlust durch Luft
    gravLoss: 0,        // km/s, Schwerkraftverlust (Schwerkraft entgegen der Flugrichtung)
  };
}

export const currentStage = (r) => r.stages[r.stage] || null;
export function mass(r) {
  if (r.mass !== undefined) return r.mass; // abgeworfene Stufe
  let m = r.payload;
  for (let i = r.stage; i < r.stages.length; i++) m += r.stages[i].dryMass + r.stages[i].fuel;
  return m;
}
// Δv je Stufe nach der Raketengleichung, in km/s, jeweils mit allem darüber als Last
export function stageDeltaV(params) {
  const out = [];
  for (let i = 0; i < params.stages.length; i++) {
    let above = params.payload;
    for (let j = i + 1; j < params.stages.length; j++) above += params.stages[j].dryMass + params.stages[j].fuelMass;
    const st = params.stages[i];
    const m0 = above + st.dryMass + st.fuelMass, m1 = above + st.dryMass;
    out.push({ dv: st.isp * G0 * Math.log(m0 / m1) / 1000, twr: st.thrust * 1000 / (m0 * G0) });
  }
  return out;
}
export const radius = (r) => Math.hypot(r.x, r.y);
export const altitude = (r) => radius(r) - R_EARTH;
export const speed = (r) => Math.hypot(r.vx, r.vy);

// Lokale Richtungen: "oben" (radial) und "Osten" (waagerecht, gegen den Uhrzeigersinn)
export function localFrame(r) {
  const d = radius(r);
  const ux = r.x / d, uy = r.y / d;
  return { ux, uy, ex: -uy, ey: ux };
}

export function thrustDirection(r) {
  if (r.retro) { // Bremszündung: genau gegen die Flugrichtung
    const v = speed(r);
    if (v > 0) return { dx: -r.vx / v, dy: -r.vy / v };
  }
  const { ux, uy, ex, ey } = localFrame(r);
  const p = r.pitch * Math.PI / 180;
  return { dx: Math.cos(p) * ex + Math.sin(p) * ux, dy: Math.cos(p) * ey + Math.sin(p) * uy };
}

// Schubbeschleunigung in km/s². kN / kg = 1000 m/s² = 1 km/s², passt also direkt.
export function thrustAccel(r) {
  const st = currentStage(r);
  if (!st || st.fuel <= 0 || r.throttle <= 0) return 0;
  return (st.thrust * r.throttle) / mass(r);
}

// Aktive Stufe abwerfen. Sie fliegt mit gleicher Position und Geschwindigkeit weiter.
export function separate(r) {
  const st = currentStage(r);
  if (!st || r.state !== 'flying') return false;
  r.debris.push({
    name: `Stufe ${r.stage + 1}`, mass: st.dryMass + st.fuel, options: r.options,
    diameter: r.diameter, cd: r.cd, x: r.x, y: r.y, vx: r.vx, vy: r.vy, state: 'flying', t: 0,
    maxQ: 0, maxDecel: 0, t0: r.mission, // t0: Missionszeit der Trennung
  });
  r.stage++;
  return true;
}

// Ein Integrationsschritt (RK4) für einen beliebigen Körper mit fester Masse und Zusatzbeschleunigung
function integrate(b, m, ax, ay, dt) {
  const { x, y, vx, vy } = b;
  const k1 = deriv(b, m, x, y, vx, vy, ax, ay);
  const k2 = deriv(b, m, x + k1[0] * dt / 2, y + k1[1] * dt / 2, vx + k1[2] * dt / 2, vy + k1[3] * dt / 2, ax, ay);
  const k3 = deriv(b, m, x + k2[0] * dt / 2, y + k2[1] * dt / 2, vx + k2[2] * dt / 2, vy + k2[3] * dt / 2, ax, ay);
  const k4 = deriv(b, m, x + k3[0] * dt, y + k3[1] * dt, vx + k3[2] * dt, vy + k3[3] * dt, ax, ay);
  b.x += dt / 6 * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
  b.y += dt / 6 * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
  b.vx += dt / 6 * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
  b.vy += dt / 6 * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
  b.t += dt;
}

// Geografische Länge (Grad) eines Punkts: Startplatz plus Winkel gegenüber der gedrehten Erde
export function longitudeOf(x, y, earthAngle) {
  let lon = PAD_LON + ((Math.atan2(y, x) - Math.PI / 2 - earthAngle) * 180) / Math.PI;
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

// Schritt plus Ereignisse: Wiedereintritt (unter 120 km, sinkend) und Aufschlag
function integrateBody(b, m, ax, ay, dt, earthAngle) {
  const alt0 = Math.hypot(b.x, b.y) - R_EARTH;
  integrate(b, m, ax, ay, dt);
  const alt = Math.hypot(b.x, b.y) - R_EARTH;
  if (b.options.drag && alt < 100) {
    const [dx, dy, q] = dragAt(b, m, b.x, b.y, b.vx, b.vy);
    b.maxQ = Math.max(b.maxQ || 0, q);
    b.maxDecel = Math.max(b.maxDecel || 0, Math.hypot(dx, dy));
  }
  if (alt0 >= REENTRY_ALT && alt < REENTRY_ALT && !b.reentry && b.state === 'flying' && b.t > 60) {
    b.reentry = { t: b.t, speed: Math.hypot(b.vx, b.vy), lon: longitudeOf(b.x, b.y, earthAngle) };
  }
  if (alt <= 0) {
    const [avx, avy] = airVelocity(b);
    b.impact = { t: b.t, speed: Math.hypot(avx, avy), lon: longitudeOf(b.x, b.y, earthAngle) };
    b.state = 'crashed'; b.vx = b.vy = 0; b.q = 0;
    b.groundAngle = Math.atan2(b.y, b.x) - earthAngle; // liegt ab jetzt fest auf der drehenden Erde
  }
}

// Passende Schrittweite: fein beim Schub und in der Luft, grob im Orbit
export function stepSize(b, thrusting) {
  if (thrusting || b.state === 'ready') return 0.05;
  const alt = Math.hypot(b.x, b.y) - R_EARTH;
  return alt < 150 ? 0.2 : alt < 400 ? 2 : 10;
}

// Simuliert T Sekunden für Rakete und alle abgeworfenen Stufen, jeweils mit eigener Schrittweite.
// control(r) wird vor jedem Raketen-Teilschritt aufgerufen (z. B. Autopilot),
// after(r) nach jedem (z. B. um die Flugspur fein genug abzutasten).
export function advance(r, T, control, after) {
  const angle0 = r.earthAngle, w = omegaOf(r);
  let left = T;
  for (let i = 0; left > 1e-9 && i < 200000; i++) {
    if (control && r.state !== 'crashed') control(r);
    const h = Math.min(left, stepSize(r, r.state !== 'crashed' && (r.throttle > 0 || r.state === 'ready')));
    stepRocket(r, h);
    if (after) after(r);
    left -= h;
  }
  for (const d of r.debris) {
    let el = 0;
    for (let i = 0; d.state === 'flying' && el < T - 1e-9 && i < 200000; i++) {
      const h = Math.min(T - el, stepSize(d, false));
      el += h;
      integrateBody(d, d.mass, 0, 0, h, angle0 + w * el);
    }
  }
}

const omegaOf = (r) => (r.options.rotation ? OMEGA_EARTH : 0);

// Geschwindigkeit gegenüber der mitdrehenden Luft (km/s)
export function airVelocity(r, x = r.x, y = r.y, vx = r.vx, vy = r.vy) {
  const w = omegaOf(r);
  return [vx + w * y, vy - w * x];
}

// Widerstandsbeschleunigung in km/s², entgegen der Luftgeschwindigkeit. Liefert auch q in Pa.
function dragAt(r, m, x, y, vx, vy) {
  if (!r.options.drag) return [0, 0, 0];
  const alt = Math.hypot(x, y) - R_EARTH;
  if (alt > 1000) return [0, 0, 0];
  const [ax, ay] = airVelocity(r, x, y, vx, vy);
  const v = Math.hypot(ax, ay) * 1000; // m/s
  if (v === 0) return [0, 0, 0];
  const q = 0.5 * airDensity(alt) * v * v;                 // Pa
  const area = Math.PI * (r.diameter / 2) ** 2;           // m²
  const a = (q * r.cd * area) / m / 1000;                  // N/kg = m/s² -> km/s²
  return [-a * ax * 1000 / v, -a * ay * 1000 / v, q];
}

function deriv(r, m, x, y, vx, vy, ax, ay) {
  const d2 = x * x + y * y;
  const k = -MU / (d2 * Math.sqrt(d2));
  const [dx, dy] = dragAt(r, m, x, y, vx, vy);
  return [vx, vy, k * x + ax + dx, k * y + ay + dy];
}

function sitOnPad(r) {
  const w = omegaOf(r), ang = Math.PI / 2 + r.earthAngle;
  r.x = R_EARTH * Math.cos(ang); r.y = R_EARTH * Math.sin(ang);
  r.vx = -w * r.y; r.vy = w * r.x;
}

// Ein Zeitschritt (RK4). Schub ist während des Schritts konstant, danach sinkt die Masse.
export function step(r, dt) {
  for (const d of r.debris) if (d.state === 'flying') integrateBody(d, d.mass, 0, 0, dt, r.earthAngle + omegaOf(r) * dt);
  stepRocket(r, dt);
}

function stepRocket(r, dt) {
  r.earthAngle += omegaOf(r) * dt;
  if (r.state !== 'ready') r.mission += dt; // Missionszeit seit dem Abheben, läuft auch nach dem Aufschlag
  if (r.state === 'crashed') {
    if (r.groundAngle !== undefined) { // Wrack dreht mit der Erde mit
      const w = omegaOf(r), ang = r.groundAngle + r.earthAngle;
      r.x = R_EARTH * Math.cos(ang); r.y = R_EARTH * Math.sin(ang); r.vx = -w * r.y; r.vy = w * r.x;
    }
    return;
  }
  // Leere Stufe automatisch abwerfen (nicht die letzte, die bleibt am Satelliten)
  const cur = currentStage(r);
  if (r.options.autoStage && cur && cur.fuel <= 0 && r.stage < r.stages.length - 1) separate(r);
  const m = mass(r);
  let a = thrustAccel(r);
  const st = currentStage(r);
  if (a > 0) {
    const mdot = (st.thrust * r.throttle * 1000) / (st.isp * G0); // kg/s
    const burn = Math.min(st.fuel, mdot * dt);
    a *= burn / (mdot * dt); // letzter Schritt mit Resttreibstoff
    st.fuel -= burn;
  }
  const { dx, dy } = thrustDirection(r);
  const ax = a * dx, ay = a * dy;

  if (r.state === 'ready') {
    // Auf der Rampe: erst abheben, wenn der Schub mehr als die Schwerkraft schafft
    const g = MU / (radius(r) ** 2);
    const up = a * (dy * r.y + dx * r.x) / radius(r);
    if (up <= g) { sitOnPad(r); return; }
    r.state = 'flying';
  }

  integrateBody(r, m, ax, ay, dt, r.earthAngle);
  if (r.state === 'crashed') { r.q = 0; r.dragAccel = 0; return; }

  // Anzeige: Staudruck, Widerstand und Verluste (bezogen auf die Flugrichtung)
  const [dax, day, q] = dragAt(r, mass(r), r.x, r.y, r.vx, r.vy);
  r.q = q; if (q > r.maxQ) r.maxQ = q;
  r.dragAccel = Math.hypot(dax, day);
  const v = speed(r);
  if (v > 0) {
    r.dragLoss += -(dax * r.vx + day * r.vy) / v * dt;
  }
  if (v > 0 && a > 0) { // Schwerkraftverlust zählt nur, solange das Triebwerk läuft
    const d = radius(r);
    r.gravLoss += (MU / (d * d)) * ((r.x * r.vx + r.y * r.vy) / (d * v)) * dt;
  }

  const alt = altitude(r);
  if (alt > r.maxAlt) r.maxAlt = alt;
}

// Bahnelemente aus Position und Geschwindigkeit (Kepler, nur Schwerkraft).
export function orbitOf(r) {
  const d = radius(r), v2 = r.vx ** 2 + r.vy ** 2;
  const rv = r.x * r.vx + r.y * r.vy;
  const ex = ((v2 - MU / d) * r.x - rv * r.vx) / MU;
  const ey = ((v2 - MU / d) * r.y - rv * r.vy) / MU;
  const e = Math.hypot(ex, ey);
  const h = r.x * r.vy - r.y * r.vx;   // Drehimpuls (z), > 0 = nach Osten
  const p = h * h / MU;                // Bahnparameter
  const energy = v2 / 2 - MU / d;
  const a = -MU / (2 * energy);
  const rp = p / (1 + e);
  const ra = energy < 0 ? 2 * a - rp : Infinity; // stabil auch bei senkrechtem Flug (e = 1)
  return {
    e, h, p, a,
    omega: Math.atan2(ey, ex),         // Richtung der Periapsis
    periAlt: rp - R_EARTH,
    apoAlt: ra - R_EARTH,
    period: energy < 0 ? 2 * Math.PI * Math.sqrt(a ** 3 / MU) : Infinity,
    vRadial: rv / d,
    vHoriz: h / d,
  };
}

export const inOrbit = (r) => r.state === 'flying' && orbitOf(r).periAlt > ORBIT_MIN_ALT;

// Punkte der vorhergesagten Bahn (Kegelschnitt, ohne Luft), nur der Teil über dem Boden.
// Gibt Liste von Segmenten zurück, jedes ein Array von [x, y].
export function predictPath(r, n = 360) {
  const o = orbitOf(r);
  if (o.p < 1e-6) return [];
  const sign = o.h >= 0 ? 1 : -1;
  const segs = []; let cur = [];
  // Bei Hyperbeln nur den gültigen Winkelbereich
  const lim = o.e >= 1 ? Math.acos(-1 / o.e) - 1e-3 : Math.PI;
  for (let i = 0; i <= n; i++) {
    const nu = -lim + (2 * lim * i) / n;
    const d = o.p / (1 + o.e * Math.cos(nu));
    if (d >= R_EARTH && d < 60 * R_EARTH) {
      const ang = o.omega + sign * nu;
      cur.push([d * Math.cos(ang), d * Math.sin(ang)]);
    } else if (cur.length) { segs.push(cur); cur = []; }
  }
  if (cur.length) segs.push(cur);
  // Bei Ellipsen, die ganz über dem Boden liegen: Anfang und Ende verbinden
  if (o.e < 1 && segs.length === 1 && segs[0].length === n + 1) segs[0].push(segs[0][0]);
  return segs;
}

// Einfacher Autopilot zum Ausprobieren und als Beweis, dass die Standardrakete den Orbit schafft.
// 1. Aufstieg: senkrecht abheben, dann den Neigungswinkel so regeln, dass die Steigrate langsam
//    auf null sinkt. Im Vakuum ist flach und schnell am sparsamsten. Aus, sobald die Apoapsis
//    die Zielhöhe erreicht. 2. Gleiten bis zur Apoapsis. 3. Waagerecht nachschieben, bis die
//    Periapsis auch oben ist (Kreisbahn).
export function autopilot(r, targetAlt = 200) {
  const alt = altitude(r), d = radius(r), o = orbitOf(r);
  r.ap = r.ap || 'ascent';
  if (r.ap === 'ascent') {
    r.throttle = 1;
    const a = thrustAccel(r) || 1e-9;
    const vrTarget = 0.5 * Math.max(0, 1 - alt / targetAlt);          // km/s
    const need = MU / d / d - o.vHoriz ** 2 / d + 0.03 * (vrTarget - o.vRadial);
    r.pitch = alt < 0.5 ? 90 : Math.asin(Math.max(-1, Math.min(1, need / a))) * 180 / Math.PI;
    if (o.apoAlt >= targetAlt) { r.throttle = 0; r.ap = 'coast'; }
  } else if (r.ap === 'coast') {
    r.throttle = 0; r.pitch = 0;
    if (o.vRadial <= 0.005) r.ap = 'circularize';
  } else if (r.ap === 'circularize') {
    r.throttle = 1;
    r.pitch = Math.max(-30, Math.min(30, -o.vRadial * 300)); // waagerecht, Steigrate auf null halten
    if (o.periAlt >= targetAlt - 5 || o.apoAlt > targetAlt + 30) { r.throttle = 0; r.ap = 'done'; }
  } else {
    r.throttle = 0;
  }
}

export const totalFuel = (r) => r.stages.slice(r.stage).reduce((s, st) => s + st.fuel, 0);
