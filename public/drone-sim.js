// Drohnen-Flugsimulator: reine Physik, ohne Zeichnen. Läuft im Browser und in Node (Tests).
// Koordinaten: Welt y = oben, x = Osten, z = Süden (three.js-Konvention). Körper: x rechts, y oben, -z vorne.
// Einheiten: SI (m, kg, s, N, W, V, A).

export const G = 9.81;
export const RHO0 = 1.225;            // Luftdichte Meereshöhe, 15 °C
const R_AIR = 287.05;                 // spezifische Gaskonstante Luft J/(kg K)
const P0 = 101325;                    // Normaldruck Pa

// Fiktive Kameradrohne der 1-kg-Klasse, Werte in der Größenordnung typischer Consumer-Quadcopter.
export const DEFAULT_DRONE = {
  mass: 1.2,              // kg inkl. Akku
  arm: 0.175,             // m Mitte bis Motor
  rotorDiameter: 0.24,    // m
  maxThrust: 9,           // N pro Motor bei Nennspannung und Meereshöhe
  kQ: 0.016,              // m, Gegendrehmoment pro Newton Schub
  inertia: [0.012, 0.022, 0.012], // kg m² um Körper-x, -y (Gier), -z
  cdA: 0.04,              // m² Widerstandsfläche Rumpf
  rotorDrag: 0.02,        // s/m, Blattwiderstand quer zur Rotorachse pro N Schub
  motorTau: 0.04,         // s Zeitkonstante Motor
  cells: 4,               // LiPo 4S
  capacity: 5.0,          // Ah
  rInt: 0.04,             // Ω Innenwiderstand Pack bei 25 °C
  figureOfMerit: 0.55,    // Rotorgüte
  motorEff: 0.8,          // Motor + Regler
  avionics: 8,            // W Elektronik, Kamera, Funk
};

export const DEFAULT_ENV = {
  wind: 3,           // m/s in 10 m Höhe
  windDir: 270,      // ° woher der Wind kommt (270 = aus Westen)
  gust: 30,          // % Turbulenzstärke
  rain: 0,           // mm/h
  payload: 0,        // kg
  payloadOffset: 0,  // m seitlicher Versatz der Zuladung (nach rechts)
  charge: 100,       // % Startladung
  temp: 15,          // °C
  elevation: 0,      // m über NN (Startplatz)
};

export const CRASH = { vSink: 3, vSide: 4, tilt: 50 * Math.PI / 180 };

// ---------- kleine Vektor- und Quaternion-Helfer (Arrays) ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return mul(a, 1 / l); };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Quaternion [w, x, y, z]
function qmul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
export function rotate(q, v) {           // Körper -> Welt
  const p = qmul(qmul(q, [0, v[0], v[1], v[2]]), [q[0], -q[1], -q[2], -q[3]]);
  return [p[1], p[2], p[3]];
}
export const unrotate = (q, v) => rotate([q[0], -q[1], -q[2], -q[3]], v);   // Welt -> Körper
const qnorm = (q) => { const l = Math.hypot(...q); return q.map((c) => c / l); };

// ---------- Umgebung ----------
// Luftdichte aus Temperatur am Boden und Höhe über NN (Barometrische Höhenformel, Standardgradient).
export function airDensity(tempC, elevation) {
  const T0 = tempC + 273.15;
  const T = T0 - 0.0065 * elevation;
  const p = P0 * Math.pow(1 - 0.0065 * elevation / 288.15, 5.2559);
  return p / (R_AIR * T);
}

// Mittlerer Wind in Höhe h: Potenzgesetz mit Exponent 1/7 (offenes Gelände), Referenz 10 m.
export function meanWindAt(env, h) {
  const speed = env.wind * Math.pow(Math.max(h, 0.5) / 10, 1 / 7);
  const dir = env.windDir * Math.PI / 180;     // woher
  // Wind weht in Richtung dir+180°. Nord = -z, Ost = +x.
  return [-Math.sin(dir) * speed, 0, Math.cos(dir) * speed];
}

// LiPo-Leerlaufspannung pro Zelle über Ladezustand (typische Entladekurve, geglättet)
const OCV = [[0, 3.3], [0.05, 3.55], [0.1, 3.65], [0.2, 3.72], [0.5, 3.82], [0.8, 3.98], [1, 4.2]];
export function cellOcv(soc) {
  soc = clamp(soc, 0, 1);
  for (let i = 1; i < OCV.length; i++) {
    if (soc <= OCV[i][0]) {
      const [s0, v0] = OCV[i - 1], [s1, v1] = OCV[i];
      return v0 + (v1 - v0) * (soc - s0) / (s1 - s0);
    }
  }
  return 4.2;
}
// Kälte: weniger nutzbare Kapazität, höherer Innenwiderstand (grobe Näherung)
export const capacityFactor = (tempC) => tempC >= 25 ? 1 : clamp(1 - 0.008 * (25 - tempC), 0.4, 1);
export const rIntFactor = (tempC) => Math.exp(0.03 * (25 - tempC));

// Pseudozufall mit Startwert, damit Tests reproduzierbar sind
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function gauss(rand) {
  const u = Math.max(rand(), 1e-12), v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------- Zustand ----------
// Motoren: 0 vorne rechts, 1 hinten links, 2 vorne links, 3 hinten rechts.
// 0 und 1 drehen gegen den Uhrzeigersinn, 2 und 3 im Uhrzeigersinn (von oben).
export const MOTOR_NAMES = ['vorne rechts', 'hinten links', 'vorne links', 'hinten rechts'];
const SPIN = [1, 1, -1, -1];

export function motorPositions(drone) {
  const a = drone.arm / Math.SQRT2;
  return [[a, 0, -a], [-a, 0, a], [-a, 0, -a], [a, 0, a]];
}

export function createDrone(drone = DEFAULT_DRONE, env = DEFAULT_ENV, seed = 1) {
  return {
    drone, env,
    t: 0,
    pos: [0, 0, 0], vel: [0, 0, 0],
    q: [1, 0, 0, 0], omega: [0, 0, 0],
    thrust: [0, 0, 0, 0], thrustCmd: [0, 0, 0, 0],
    motorHealth: [1, 1, 1, 1],         // 1 = ok, 0.5 = halbe Leistung, 0 = Ausfall
    soc: env.charge / 100, usedAh: 0,
    volt: drone.cells * cellOcv(env.charge / 100), amp: 0, power: 0,
    gustVel: [0, 0, 0], rand: rng(seed),
    landed: true, onPlatform: false, crashed: false, crashReason: '', armed: false,
    ctrl: { vzInt: 0, vhInt: [0, 0] },
    forces: { thrust: [0, 0, 0], gravity: [0, 0, 0], drag: [0, 0, 0], rain: [0, 0, 0], total: [0, 0, 0] },
    maxAlt: 0, distance: 0, agl: 0,
  };
}

export const totalMass = (s) => s.drone.mass + s.env.payload + rainWater(s.env);
const rainWater = (env) => Math.min(0.03, env.rain * 0.0006);           // Wasserfilm, max 30 g
const rainThrustFactor = (env) => 1 - Math.min(0.08, env.rain * 0.0008); // Annahme: bis −8 % Schub
export const rho = (s) => airDensity(s.env.temp, s.env.elevation + Math.max(0, s.pos[1]));
export const windAt = (s) => add(meanWindAt(s.env, s.pos[1]), s.gustVel);

// Maximaler Schub je Motor: wächst mit Spannung² (Drehzahl ~ Spannung) und Luftdichte
export function maxThrust(s) {
  const vNom = s.drone.cells * 3.8;
  return s.drone.maxThrust * (s.volt / vNom) ** 2 * (rho(s) / RHO0) * rainThrustFactor(s.env);
}

export function tiltOf(s) { return Math.acos(clamp(rotate(s.q, [0, 1, 0])[1], -1, 1)); }
export function headingOf(s) {        // Grad, 0 = Nord, 90 = Ost
  const f = rotate(s.q, [0, 0, -1]);
  return ((Math.atan2(f[0], -f[2]) * 180 / Math.PI) + 360) % 360;
}

// ---------- Flugregler ----------
// input: { climb: -1..1, forward: -1..1, right: -1..1, yaw: -1..1 }, mode 'gps' oder 'angle'
// Der Regler kennt nur die Leermasse der Drohne, nicht Zuladung oder Regen: Der Integrator gleicht das aus.
const MAX_CLIMB = 4, MAX_SINK = 3, MAX_TILT = 35 * Math.PI / 180, MAX_SPEED = 12, MAX_YAW = 1.5;

function controller(s, input, mode, dt) {
  const d = s.drone, c = s.ctrl;
  if (s.landed && input.climb <= 0) return [0.3, 0.3, 0.3, 0.3];   // Leerlauf am Boden
  const yawR = headingOf(s) * Math.PI / 180;
  const fwd = [Math.sin(yawR), 0, -Math.cos(yawR)];
  const right = [Math.cos(yawR), 0, Math.sin(yawR)];

  // Vertikal: Sollsteigrate, PI-Regler
  // Landehilfe: unter 3 m über Grund höchstens 1 m/s sinken (wie bei üblichen Kameradrohnen)
  const maxSink = s.agl < 3 ? 1 : MAX_SINK;
  const vzSet = input.climb >= 0 ? input.climb * MAX_CLIMB : input.climb * maxSink;
  const ez = vzSet - s.vel[1];
  if (!s.landed) c.vzInt = clamp(c.vzInt + ez * dt, -8, 8);
  const az = clamp(3 * ez + 2.5 * c.vzInt, -0.6 * G, 1.5 * G);   // nach unten drücken geht nicht

  // Horizontal: Sollbeschleunigung in Weltkoordinaten
  let ah;
  if (mode === 'gps') {
    const vSet = add(mul(fwd, input.forward * MAX_SPEED), mul(right, input.right * MAX_SPEED));
    const ex = vSet[0] - s.vel[0], ezz = vSet[2] - s.vel[2];
    if (!s.landed) {
      c.vhInt[0] = clamp(c.vhInt[0] + ex * dt, -12, 12);
      c.vhInt[1] = clamp(c.vhInt[1] + ezz * dt, -12, 12);
    }
    ah = [1.6 * ex + 0.6 * c.vhInt[0], 0, 1.6 * ezz + 0.6 * c.vhInt[1]];
  } else {
    const tf = Math.tan(input.forward * 25 * Math.PI / 180) * G;
    const tr = Math.tan(input.right * 25 * Math.PI / 180) * G;
    ah = add(mul(fwd, tf), mul(right, tr));
  }
  // Neigung begrenzen
  const hl = Math.hypot(ah[0], ah[2]), hmax = Math.tan(MAX_TILT) * (G + az);
  if (hl > hmax) ah = mul(ah, hmax / hl);

  const accDes = [ah[0], G + az, ah[2]];
  const upDes = norm(accDes);
  const up = rotate(s.q, [0, 1, 0]);
  const collective = d.mass * len(accDes) / Math.max(0.3, dot(up, upDes));

  // Lage: Achse zwischen Ist- und Soll-Hochachse, PD-Regler; Gieren als Ratenregler
  const eW = cross(up, upDes);
  const eB = unrotate(s.q, eW);
  const I = d.inertia;
  const tau = [
    I[0] * (60 * eB[0] - 12 * s.omega[0]),
    I[1] * (6 * (input.yaw * -MAX_YAW - s.omega[1])),
    I[2] * (60 * eB[2] - 12 * s.omega[2]),
  ];
  return mix(s, collective, tau);
}

// Mischer: Gesamtschub und Drehmomente auf vier Motoren verteilen (Gieren hat niedrigste Priorität)
function mix(s, T, tau) {
  const a = s.drone.arm / Math.SQRT2, k = s.drone.kQ, tmax = maxThrust(s);
  const base = (yawScale) => [
    T / 4 + tau[0] / (4 * a) + tau[2] / (4 * a) - yawScale * tau[1] / (4 * k),
    T / 4 - tau[0] / (4 * a) - tau[2] / (4 * a) - yawScale * tau[1] / (4 * k),
    T / 4 + tau[0] / (4 * a) - tau[2] / (4 * a) + yawScale * tau[1] / (4 * k),
    T / 4 - tau[0] / (4 * a) + tau[2] / (4 * a) + yawScale * tau[1] / (4 * k),
  ];
  // Größten Gieranteil suchen, der keinen Motor über die Grenzen treibt
  const b0 = base(0), b1 = base(1);
  let lam = 1;
  for (let i = 0; i < 4; i++) {
    const dlt = b1[i] - b0[i];
    if (b1[i] > tmax && dlt > 0) lam = Math.min(lam, Math.max(0, (tmax - b0[i]) / dlt));
    if (b1[i] < 0 && dlt < 0) lam = Math.min(lam, Math.max(0, -b0[i] / dlt));
  }
  return base(lam).map((x) => clamp(x, 0, tmax));
}

// ---------- Schritt ----------
// world: { ground(x,z) -> Höhe, platform: {pos,vel,size} | null, obstacles: [{min,max}] }
export function step(s, input, mode, dt, world = null) {
  if (s.crashed) return;
  const d = s.drone, env = s.env;
  s.t += dt;

  // Turbulenz: Ornstein-Uhlenbeck-Prozess je Achse (vereinfachte Dryden-Idee)
  const sigma = env.gust / 100 * (0.25 * env.wind + 0.6);
  const tauG = 1.5;
  for (let i = 0; i < 3; i++) {
    const sg = i === 1 ? sigma * 0.4 : sigma;
    s.gustVel[i] += -s.gustVel[i] / tauG * dt + sg * Math.sqrt(2 * dt / tauG) * gauss(s.rand);
  }

  // Höhe über Grund bzw. Plattform (für die Landehilfe)
  const pl = world?.platform;
  const overPlat = pl && Math.abs(s.pos[0] - pl.pos[0]) < pl.size[0] / 2 && Math.abs(s.pos[2] - pl.pos[2]) < pl.size[2] / 2 && s.pos[1] > pl.pos[1] - 0.3;
  s.agl = s.pos[1] - (overPlat ? pl.pos[1] : 0);

  // Motoren: Sollwert vom Regler, Ausfall und Akku begrenzen
  const empty = s.soc <= 0;
  if (s.armed && !empty) s.thrustCmd = controller(s, input, mode, dt);
  else s.thrustCmd = [0, 0, 0, 0];
  const tmax = maxThrust(s);
  for (let i = 0; i < 4; i++) {
    const target = Math.min(s.thrustCmd[i], tmax * s.motorHealth[i]);
    s.thrust[i] += (target - s.thrust[i]) * (1 - Math.exp(-dt / d.motorTau));
  }

  // Akku: Leistung nach Strahltheorie, Spannung sackt unter Last ab
  const r = rho(s);
  const disk = Math.PI * (d.rotorDiameter / 2) ** 2;
  let pMech = 0;
  for (const T of s.thrust) pMech += Math.pow(Math.max(T, 0), 1.5) / Math.sqrt(2 * r * disk) / d.figureOfMerit;
  const pElec = pMech / d.motorEff + (s.armed ? d.avionics : 0);
  const voc = d.cells * cellOcv(s.soc);
  const rIn = d.rInt * rIntFactor(env.temp);
  const disc = voc * voc - 4 * rIn * pElec;
  s.volt = disc > 0 ? (voc + Math.sqrt(disc)) / 2 : voc / 2;
  s.amp = pElec / s.volt;
  s.power = pElec;
  const capAh = d.capacity * capacityFactor(env.temp);
  s.usedAh += s.amp * dt / 3600;
  s.soc = Math.max(0, s.soc - s.amp * dt / 3600 / capAh);

  // Kräfte (Welt)
  const m = totalMass(s);
  const up = rotate(s.q, [0, 1, 0]);
  const Tsum = s.thrust.reduce((a, b) => a + b, 0);
  const fThrust = mul(up, Tsum);
  const fGrav = [0, -m * G, 0];
  const vRel = sub(s.vel, windAt(s));
  const vr = len(vRel);
  const fBody = mul(vRel, -0.5 * r * d.cdA * vr);
  const vPerp = sub(vRel, mul(up, dot(vRel, up)));
  const fRotor = mul(vPerp, -d.rotorDrag * Tsum);
  const fDrag = add(fBody, fRotor);
  // Regen: Impuls der Tropfen (Massenstrom × Fallgeschwindigkeit ~ 7 m/s) auf die Rotorkreise
  const rainForce = env.rain / 3.6e6 * 1000 * 7 * 4 * disk * (s.armed ? 1 : 0);
  const fRain = [0, -rainForce, 0];
  const fTotal = add(add(fThrust, fGrav), add(fDrag, fRain));
  s.forces = { thrust: fThrust, gravity: fGrav, drag: fDrag, rain: fRain, total: fTotal };

  // Drehmomente (Körper): Schubdifferenz, Gegendrehmoment, Zuladung außermittig
  const mp = motorPositions(d);
  let tau = [0, 0, 0];
  for (let i = 0; i < 4; i++) {
    tau = add(tau, cross(mp[i], [0, s.thrust[i], 0]));
    tau[1] += -SPIN[i] * d.kQ * s.thrust[i];
  }
  if (env.payload > 0 && env.payloadOffset) {
    const gB = unrotate(s.q, [0, -env.payload * G, 0]);
    tau = add(tau, cross([env.payloadOffset, -0.08, 0], gB));
  }
  // Rotierende Rotoren dämpfen die Drehung etwas
  tau = add(tau, mul(s.omega, -0.002));
  const I = d.inertia.map((x, i) => x + (i !== 1 ? env.payload * 0.08 * 0.08 : 0) + env.payload * env.payloadOffset ** 2);
  const Iw = [I[0] * s.omega[0], I[1] * s.omega[1], I[2] * s.omega[2]];
  const gyro = cross(s.omega, Iw);
  const domega = [(tau[0] - gyro[0]) / I[0], (tau[1] - gyro[1]) / I[1], (tau[2] - gyro[2]) / I[2]];

  // Integration (semi-implizit)
  const acc = mul(fTotal, 1 / m);
  if (s.landed) {
    // Am Boden: nur abheben, wenn der Schub das Gewicht übersteigt
    if (fTotal[1] > 0) { s.landed = false; s.onPlatform = false; }
    else {
      s.vel = s.onPlatform && world?.platform ? [...world.platform.vel] : [0, 0, 0];
      s.omega = [0, 0, 0];
      s.pos = add(s.pos, mul(s.vel, dt));
      if (s.onPlatform && world?.platform) s.pos[1] = world.platform.pos[1];
      s.ctrl.vzInt = 0; s.ctrl.vhInt = [0, 0];
      return;
    }
  }
  s.vel = add(s.vel, mul(acc, dt));
  const prev = s.pos;
  s.pos = add(s.pos, mul(s.vel, dt));
  s.distance += Math.hypot(s.pos[0] - prev[0], s.pos[2] - prev[2]);
  s.omega = add(s.omega, mul(domega, dt));
  const w = s.omega, h = 0.5 * dt;
  s.q = qnorm(add4(s.q, qmul(s.q, [0, w[0] * h, w[1] * h, w[2] * h])));
  s.maxAlt = Math.max(s.maxAlt, s.pos[1]);

  contact(s, world);
}
const add4 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];

// Bodenkontakt, Plattform, Hindernisse
const RADIUS = 0.25;
function contact(s, world) {
  let floor = 0, relVel = s.vel, plat = null;
  const p = world?.platform;
  if (p && Math.abs(s.pos[0] - p.pos[0]) < p.size[0] / 2 + RADIUS && Math.abs(s.pos[2] - p.pos[2]) < p.size[2] / 2 + RADIUS) {
    const inside = Math.abs(s.pos[0] - p.pos[0]) < p.size[0] / 2 && Math.abs(s.pos[2] - p.pos[2]) < p.size[2] / 2;
    if (inside && s.pos[1] >= p.pos[1] - 0.3) { floor = p.pos[1]; relVel = sub(s.vel, p.vel); plat = p; }
    else if (s.pos[1] < p.pos[1] - 0.3 + RADIUS && s.pos[1] > p.pos[1] - p.size[1]) return crash(s, 'seitlich gegen die Plattform geflogen');
  }
  if (s.pos[1] <= floor) {
    const sink = -relVel[1], side = Math.hypot(relVel[0], relVel[2]), tilt = tiltOf(s);
    if (sink > CRASH.vSink) return crash(s, `zu hart aufgesetzt (${sink.toFixed(1)} m/s)`);
    if (side > CRASH.vSide) return crash(s, `zu schnell seitlich am Boden (${side.toFixed(1)} m/s)`);
    if (tilt > CRASH.tilt) return crash(s, `gekippt (${(tilt * 180 / Math.PI).toFixed(0)}°)`);
    s.pos[1] = floor;
    s.landed = true;
    s.onPlatform = !!plat;
    s.vel = plat ? [...plat.vel] : [0, 0, 0];
    s.omega = [0, 0, 0];
    // Aufrichten (Landebeine)
    const yaw = headingOf(s) * Math.PI / 180;
    s.q = [Math.cos(-yaw / 2), 0, Math.sin(-yaw / 2), 0];
  }
  for (const o of world?.obstacles ?? []) {
    const c = [clamp(s.pos[0], o.min[0], o.max[0]), clamp(s.pos[1], o.min[1], o.max[1]), clamp(s.pos[2], o.min[2], o.max[2])];
    if (len(sub(s.pos, c)) < RADIUS) return crash(s, `gegen ${o.name ?? 'Hindernis'} geflogen`);
  }
}
function crash(s, reason) {
  s.crashed = true; s.crashReason = reason; s.armed = false;
  s.thrust = [0, 0, 0, 0];
}

// Schwebeschub in Prozent des aktuell möglichen Schubs (Kennzahl für die Telemetrie)
export function hoverThrottle(s) {
  return totalMass(s) * G / (4 * maxThrust(s));
}

// Restflugzeit bei aktueller Leistung (Minuten), mit 10 % Reserve
export function remainingMinutes(s) {
  if (s.amp < 0.5) return null;
  const capAh = s.drone.capacity * capacityFactor(s.env.temp);
  return Math.max(0, (s.soc - 0.1) * capAh / s.amp * 60);
}
