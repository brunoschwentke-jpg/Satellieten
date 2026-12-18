// Raketenphysik in 2D, ohne DOM, damit sie später auch im Globus läuft.
//
// Einheiten wie beim Globus und bei SGP4: km, km/s, Sekunden. Masse in kg, Schub in kN.
// Koordinaten: Erdmittelpunkt im Ursprung, x/y liegen in der Äquatorebene des ECI-Systems
// (raumfest). Der Startplatz liegt am Äquator bei (0, R). "Osten" = gegen den Uhrzeigersinn,
// also in Drehrichtung der Erde, so wie fast alle Satelliten fliegen.
//
// Stand Schritt 1: Punktmasse, Schwerkraft (1/r²), Schub mit Treibstoffverbrauch über den
// spezifischen Impuls. Noch nicht drin: Luftwiderstand, Erdrotation, Stufen.

export const MU = 398600.4418;  // Gravitationsparameter der Erde, km³/s²
export const R_EARTH = 6371;    // km, gleicher Wert wie im Globus
export const G0 = 9.80665;      // m/s², nur für Isp und g-Anzeige
export const ORBIT_MIN_ALT = 100; // km: Periapsis darüber gilt als "Orbit erreicht"

export const DEFAULT_ROCKET = {
  dryMass: 1000,    // kg, Rakete ohne Treibstoff (fiktiv: eine Stufe reicht nur ohne Luft)
  fuelMass: 19000,  // kg
  thrust: 350,      // kN
  isp: 360,         // s, spezifischer Impuls (Vakuum)
};

export function createRocket(params = DEFAULT_ROCKET) {
  return {
    ...params,
    fuel: params.fuelMass,
    x: 0, y: R_EARTH, vx: 0, vy: 0,
    t: 0,               // s seit Zündung
    throttle: 0,        // 0..1
    pitch: 90,          // Grad gegen den lokalen Horizont: 90 = senkrecht, 0 = waagerecht nach Osten
    state: 'ready',     // ready | flying | crashed
    maxAlt: 0,
  };
}

export const mass = (r) => r.dryMass + r.fuel;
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
  const { ux, uy, ex, ey } = localFrame(r);
  const p = r.pitch * Math.PI / 180;
  return { dx: Math.cos(p) * ex + Math.sin(p) * ux, dy: Math.cos(p) * ey + Math.sin(p) * uy };
}

// Schubbeschleunigung in km/s². kN / kg = 1000 m/s² = 1 km/s², passt also direkt.
export function thrustAccel(r) {
  if (r.fuel <= 0 || r.throttle <= 0) return 0;
  return (r.thrust * r.throttle) / mass(r);
}

function deriv(x, y, vx, vy, ax, ay) {
  const d2 = x * x + y * y;
  const k = -MU / (d2 * Math.sqrt(d2));
  return [vx, vy, k * x + ax, k * y + ay];
}

// Ein Zeitschritt (RK4). Schub ist während des Schritts konstant, danach sinkt die Masse.
export function step(r, dt) {
  if (r.state === 'crashed') return;
  let a = thrustAccel(r);
  if (r.fuel > 0 && a > 0) {
    const mdot = (r.thrust * r.throttle * 1000) / (r.isp * G0); // kg/s
    const burn = Math.min(r.fuel, mdot * dt);
    a *= burn / (mdot * dt); // letzter Schritt mit Resttreibstoff
    r.fuel -= burn;
  }
  const { dx, dy } = thrustDirection(r);
  const ax = a * dx, ay = a * dy;

  if (r.state === 'ready') {
    // Auf der Rampe: erst abheben, wenn der Schub mehr als die Schwerkraft schafft
    const g = MU / (radius(r) ** 2);
    const up = a * (dy * r.y + dx * r.x) / radius(r);
    if (up <= g) return;
    r.state = 'flying';
  }

  const { x, y, vx, vy } = r;
  const k1 = deriv(x, y, vx, vy, ax, ay);
  const k2 = deriv(x + k1[0] * dt / 2, y + k1[1] * dt / 2, vx + k1[2] * dt / 2, vy + k1[3] * dt / 2, ax, ay);
  const k3 = deriv(x + k2[0] * dt / 2, y + k2[1] * dt / 2, vx + k2[2] * dt / 2, vy + k2[3] * dt / 2, ax, ay);
  const k4 = deriv(x + k3[0] * dt, y + k3[1] * dt, vx + k3[2] * dt, vy + k3[3] * dt, ax, ay);
  r.x += dt / 6 * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
  r.y += dt / 6 * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
  r.vx += dt / 6 * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
  r.vy += dt / 6 * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
  r.t += dt;

  const alt = altitude(r);
  if (alt > r.maxAlt) r.maxAlt = alt;
  if (alt <= 0) { r.state = 'crashed'; r.vx = r.vy = 0; }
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

// Punkte der vorhergesagten Bahn (Kegelschnitt), nur der Teil über dem Boden.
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
