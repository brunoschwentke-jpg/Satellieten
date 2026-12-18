// Drohnen-Flugsimulator: Szene, Steuerung, Anzeige. Die Physik steckt in drone-sim.js.
import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import {
  DEFAULT_DRONE, DEFAULT_ENV, MOTOR_NAMES, createDrone, step, motorPositions, rotate, totalMass, rho, windAt,
  meanWindAt, maxThrust, hoverThrottle, remainingMinutes, tiltOf, headingOf, len,
} from './drone-sim.js';

const $ = (id) => document.getElementById(id);
const nf = (x, d = 1) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const DT = 1 / 500;

// ---------- Einstellungen ----------
const SLIDERS = {
  wind: (v) => `${nf(v)} m/s`,
  windDir: (v) => `${['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(v / 45) % 8]} (${v}°)`,
  gust: (v) => `${v} %`,
  rain: (v) => v === 0 ? 'kein' : `${v} mm/h${v >= 30 ? ' (Starkregen)' : v >= 8 ? ' (kräftig)' : ''}`,
  temp: (v) => `${v} °C`,
  elevation: (v) => `${v.toLocaleString('de-DE')} m`,
  payload: (v) => v === 0 ? 'keine' : `${(v * 1000).toFixed(0)} g`,
  payloadOffset: (v) => `${(v * 100).toFixed(0)} cm`,
  charge: (v) => `${v} %`,
};
const env = { ...DEFAULT_ENV };
for (const [id, fmt] of Object.entries(SLIDERS)) {
  const el = $(id);
  el.value = env[id];
  const show = () => { $(`${id}-v`).textContent = fmt(Number(el.value)); };
  el.addEventListener('input', () => {
    env[id] = Number(el.value); show();
    if (id === 'charge') { if (sim.landed && !sim.armed) resetSim(); }
  });
  show();
}

let mode = 'gps', scenario = 'free', camMode = 'chase';
let sim;

// ---------- Szene ----------
const container = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
container.append(renderer.domElement);
const scene = new THREE.Scene();
const SKY = new THREE.Color(0x8fb3d6), SKY_RAIN = new THREE.Color(0x5d6670);
scene.background = SKY.clone();
scene.fog = new THREE.Fog(SKY.clone(), 60, 400);
const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 2000);
camera.position.set(0, 2.5, 6);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;

scene.add(new THREE.HemisphereLight(0xdfeaff, 0x4a5a3a, 1.4));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(30, 60, 20);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 200 });
scene.add(sun, sun.target);

// Boden mit Raster (5 m) und Startplatz
const ground = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), new THREE.MeshLambertMaterial({ color: 0x6f8f5a }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(400, 80, 0x53704a, 0x5f7f50);
grid.position.y = 0.01;
scene.add(grid);
function padMesh(radius, color) {
  const g = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, 40), new THREE.MeshLambertMaterial({ color }));
  disc.rotation.x = -Math.PI / 2;
  disc.receiveShadow = true;
  g.add(disc);
  const bar = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const h = radius * 0.9;
  for (const [x, w, d] of [[-h * 0.35, 0.08 * radius, h], [h * 0.35, 0.08 * radius, h], [0, h * 0.7, 0.08 * radius]]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), bar);
    m.rotation.x = -Math.PI / 2; m.position.set(x, 0.005, 0);
    g.add(m);
  }
  return g;
}
const pad = padMesh(1.5, 0x3a4250);
pad.position.y = 0.02;
scene.add(pad);

// Bäume und Häuser als Hindernisse (Kollision über Quader)
const staticObstacles = [];
const treeMat = new THREE.MeshLambertMaterial({ color: 0x2f5a2c }), trunkMat = new THREE.MeshLambertMaterial({ color: 0x5a4030 });
const houseMat = new THREE.MeshLambertMaterial({ color: 0xc9b9a0 }), roofMat = new THREE.MeshLambertMaterial({ color: 0x8a3a2a });
function tree(x, z, h) {
  const t = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, h * 0.35), trunkMat);
  t.position.set(x, h * 0.175, z);
  const c = new THREE.Mesh(new THREE.ConeGeometry(h * 0.22, h * 0.75, 10), treeMat);
  c.position.set(x, h * 0.35 + h * 0.375, z);
  c.castShadow = true;
  scene.add(t, c);
  const r = h * 0.16;
  staticObstacles.push({ name: 'einen Baum', min: [x - r, 0, z - r], max: [x + r, h * 0.95, z + r] });
}
function house(x, z, w, d, h) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), houseMat);
  b.position.set(x, h / 2, z); b.castShadow = true; b.receiveShadow = true;
  const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.hypot(w, d) / 2 * 1.05, h * 0.5, 4), roofMat);
  roof.position.set(x, h + h * 0.25, z); roof.rotation.y = Math.PI / 4; roof.scale.set(w / Math.hypot(w, d) * 1.41, 1, d / Math.hypot(w, d) * 1.41);
  scene.add(b, roof);
  staticObstacles.push({ name: 'ein Haus', min: [x - w / 2, 0, z - d / 2], max: [x + w / 2, h * 1.4, z + d / 2] });
}
const trees = [[-14, -8, 9], [-18, -14, 11], [-12, -22, 8], [16, 10, 10], [22, 4, 12], [-25, 15, 9], [30, -30, 11], [-6, 28, 8], [8, 34, 10], [40, 12, 9], [-38, -30, 12], [-30, 40, 10]];
trees.forEach(([x, z, h]) => tree(x, z, h));
house(-30, -2, 8, 10, 6); house(26, -18, 10, 7, 7); house(-45, 30, 9, 9, 5);

// ---------- Parcours ----------
const GATES = [
  [0, 4, -16, 0], [10, 6, -32, -0.6], [26, 3, -40, -1.4], [36, 8, -24, -2.6], [30, 5, -4, -3.3], [10, 9, 10, Math.PI], [-8, 4, 6, 2.2], [-6, 3, -6, 0],
]; // x, Mitte y, z, Gierwinkel (Normale zeigt in Flugrichtung)
const GATE_OPEN = 2.6, GATE_BAR = 0.18;
const gateGroup = new THREE.Group();
scene.add(gateGroup);
const gates = GATES.map(([x, y, z, yaw]) => {
  const g = new THREE.Group();
  g.position.set(x, y, z); g.rotation.y = yaw;
  const mat = new THREE.MeshLambertMaterial({ color: 0x777777 });
  const o = GATE_OPEN / 2 + GATE_BAR / 2;
  const bars = [[0, o, GATE_OPEN + 2 * GATE_BAR, GATE_BAR], [0, -o, GATE_OPEN + 2 * GATE_BAR, GATE_BAR], [o, 0, GATE_BAR, GATE_OPEN], [-o, 0, GATE_BAR, GATE_OPEN]];
  const boxes = [];
  for (const [bx, by, w, h] of bars) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, GATE_BAR), mat);
    m.position.set(bx, by, 0); m.castShadow = true;
    g.add(m);
  }
  // Stange zum Boden
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, y - o), new THREE.MeshLambertMaterial({ color: 0x555555 }));
  pole.position.set(0, -(o + (y - o) / 2), 0);
  g.add(pole);
  gateGroup.add(g);
  g.updateMatrixWorld(true);
  // Kollisionsquader in Weltkoordinaten (achsparallele Hülle je Balken)
  for (const child of g.children) {
    const bb = new THREE.Box3().setFromObject(child);
    boxes.push({ name: 'das Tor', min: bb.min.toArray(), max: bb.max.toArray() });
  }
  const normal = new THREE.Vector3(0, 0, -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  return { group: g, mat, boxes, center: new THREE.Vector3(x, y, z), normal, yaw };
});
let gateIndex = 0, gateStart = null, gateTime = null, prevSide = null;
const bestKey = 'drone-best-gates';

// ---------- Bewegte Plattform ----------
const PLAT = { size: [3, 1.2, 3], center: [0, -30], amp: 8, period: 22, heave: 0.35, heavePeriod: 6 };
const platform = { pos: [0, PLAT.size[1], -30], vel: [0, 0, 0], size: PLAT.size };
const platMesh = new THREE.Group();
const platBox = new THREE.Mesh(new THREE.BoxGeometry(...PLAT.size), new THREE.MeshLambertMaterial({ color: 0x47546a }));
platBox.position.y = -PLAT.size[1] / 2; platBox.castShadow = true; platBox.receiveShadow = true;
const platPad = padMesh(1.2, 0xd08a2a);
platPad.position.y = 0.01;
platMesh.add(platBox, platPad);
scene.add(platMesh);
let platOnSince = null, platDone = false;
function updatePlatform(t) {
  const w = 2 * Math.PI / PLAT.period, wh = 2 * Math.PI / PLAT.heavePeriod;
  platform.pos = [PLAT.center[0] + PLAT.amp * Math.sin(w * t), PLAT.size[1] + PLAT.heave * Math.sin(wh * t), PLAT.center[1] + 2 * Math.sin(w * t * 0.5)];
  platform.vel = [PLAT.amp * w * Math.cos(w * t), PLAT.heave * wh * Math.cos(wh * t), 2 * w * 0.5 * Math.cos(w * t * 0.5)];
}

// ---------- Drohne ----------
const droneObj = new THREE.Group();
scene.add(droneObj);
const darkMat = new THREE.MeshLambertMaterial({ color: 0x2a2e36 });
const body = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 0.2), new THREE.MeshLambertMaterial({ color: 0xe8e8ea }));
body.position.y = 0.09; body.castShadow = true;
droneObj.add(body);
const cam = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.04), darkMat);
cam.position.set(0, 0.05, -0.11);
droneObj.add(cam);
const rotors = [];
motorPositions(DEFAULT_DRONE).forEach(([x, , z], i) => {
  const front = z < 0;
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.015, DEFAULT_DRONE.arm), new THREE.MeshLambertMaterial({ color: front ? 0xd0453a : 0xe8e8ea }));
  arm.position.set(x / 2, 0.09, z / 2); arm.rotation.y = Math.atan2(x, z);
  arm.castShadow = true;
  const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.03, 12), darkMat);
  motor.position.set(x, 0.105, z);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(DEFAULT_DRONE.rotorDiameter / 2, 24),
    new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.25, side: THREE.DoubleSide }));
  disc.rotation.x = -Math.PI / 2; disc.position.set(x, 0.122, z);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(DEFAULT_DRONE.rotorDiameter, 0.003, 0.018), darkMat);
  blade.position.set(x, 0.124, z);
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.09), darkMat);
  leg.position.set(x * 0.45, 0.045, z * 0.45);
  droneObj.add(arm, motor, disc, blade, leg);
  rotors.push({ blade, disc, spin: i < 2 ? 1 : -1 });
});

// Kraftpfeile
const forceGroup = new THREE.Group();
scene.add(forceGroup);
const SCALE_N = 0.08;   // m Pfeillänge pro Newton
const mkArrow = (color) => { const a = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 1, color, 0.12, 0.07); forceGroup.add(a); return a; };
const motorArrows = [0, 1, 2, 3].map(() => mkArrow(0x5be37a));
const gravArrow = mkArrow(0xff6b6b), dragArrow = mkArrow(0x6bb7ff), totalArrow = mkArrow(0xffd166), windArrow = mkArrow(0x7ff0ff);
function setArrow(a, origin, vec, scale, minLen = 0.02) {
  const v = new THREE.Vector3(...vec).multiplyScalar(scale);
  const l = v.length();
  a.visible = l > minLen;
  if (!a.visible) return;
  a.position.copy(origin);
  a.setDirection(v.normalize());
  a.setLength(l, Math.min(0.15, l * 0.3), Math.min(0.08, l * 0.2));
}

// Windteilchen und Regen um die Drohne
const N_WIND = 1200, BOX = 40;
const windGeo = new THREE.BufferGeometry();
const windPos = new Float32Array(N_WIND * 3);
for (let i = 0; i < N_WIND * 3; i++) windPos[i] = (Math.random() - 0.5) * BOX;
windGeo.setAttribute('position', new THREE.BufferAttribute(windPos, 3));
const windPts = new THREE.Points(windGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.08, transparent: true, opacity: 0.6, depthWrite: false }));
windPts.frustumCulled = false;
scene.add(windPts);
const N_RAIN = 3000;
const rainGeo = new THREE.BufferGeometry();
const rainPos = new Float32Array(N_RAIN * 6);
const rainBase = new Float32Array(N_RAIN * 3);
for (let i = 0; i < N_RAIN * 3; i++) rainBase[i] = (Math.random() - 0.5) * 30;
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
const rainLines = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: 0xc8d8ea, transparent: true, opacity: 0.5 }));
rainLines.frustumCulled = false;
scene.add(rainLines);

// ---------- Steuerung ----------
const keys = new Set();
const input = { climb: 0, forward: 0, right: 0, yaw: 0 };
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  if (e.repeat) return;
  keys.add(k);
  if (k === ' ') arm();
  if (k === 'n') resetSim();
  if (k === 'm') setMode(mode === 'gps' ? 'angle' : 'gps');
  if (k === 'c') setCam(camMode === 'chase' ? 'free' : 'chase');
  if (['1', '2', '3', '4'].includes(k)) cycleMotor(Number(k) - 1);
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
// Buttons nach dem Klick entfokussieren, sonst löst die Leertaste sie erneut aus
addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') e.target.blur(); });
addEventListener('blur', () => keys.clear());

function updateInput(dt) {
  const target = {
    climb: (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0),
    yaw: (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0),
    forward: (keys.has('arrowup') ? 1 : 0) - (keys.has('arrowdown') ? 1 : 0),
    right: (keys.has('arrowright') ? 1 : 0) - (keys.has('arrowleft') ? 1 : 0),
  };
  // weich hochfahren, damit Tastendrücke nicht ruckartig wirken
  for (const k in input) {
    const rate = target[k] === 0 ? 6 : 2.5;
    const d = target[k] - input[k];
    input[k] += Math.sign(d) * Math.min(Math.abs(d), rate * dt);
  }
}

function arm() {
  if (sim.crashed) { resetSim(); }
  sim.armed = true;
}
$('arm').addEventListener('click', arm);
$('reset').addEventListener('click', resetSim);
$('kill').addEventListener('click', () => { sim.armed = false; });

function setMode(m) {
  mode = m;
  $('mode-gps').classList.toggle('on', m === 'gps');
  $('mode-angle').classList.toggle('on', m === 'angle');
  sim.ctrl.vhInt = [0, 0];
}
$('mode-gps').addEventListener('click', () => setMode('gps'));
$('mode-angle').addEventListener('click', () => setMode('angle'));

function setCam(m) {
  camMode = m;
  $('cam-chase').classList.toggle('on', m === 'chase');
  $('cam-free').classList.toggle('on', m === 'free');
}
$('cam-chase').addEventListener('click', () => setCam('chase'));
$('cam-free').addEventListener('click', () => setCam('free'));
controls.addEventListener('start', () => { if (camMode === 'chase') setCam('free'); });

// Motorstörungen
const motorBtns = MOTOR_NAMES.map((name, i) => {
  const b = document.createElement('button');
  b.title = `Motor ${i + 1}: ${name}`;
  b.addEventListener('click', () => cycleMotor(i));
  $('motor-btns').append(b);
  return b;
});
function cycleMotor(i) {
  const h = sim.motorHealth[i];
  sim.motorHealth[i] = h === 1 ? 0.5 : h === 0.5 ? 0 : 1;
  renderMotorBtns();
}
function renderMotorBtns() {
  motorBtns.forEach((b, i) => {
    const h = sim.motorHealth[i];
    b.textContent = `M${i + 1} ${h === 1 ? 'ok' : h === 0.5 ? '50 %' : 'aus'}`;
    b.className = h === 1 ? '' : h === 0.5 ? 'half' : 'off';
  });
}

// Aufgaben
const SC_INFO = {
  free: 'Freies Fliegen. Bäume und Häuser sind Hindernisse.',
  gates: 'Fliege der Reihe nach durch die acht Tore (das nächste leuchtet grün). Die Zeit läuft ab dem Abheben.',
  platform: 'Lande auf der orangefarbenen Plattform, die 30 m nördlich hin und her fährt und schaukelt. 3 Sekunden ruhig stehen bleiben.',
};
function setScenario(sc) {
  scenario = sc;
  for (const [id, s] of [['sc-free', 'free'], ['sc-gates', 'gates'], ['sc-platform', 'platform']]) $(id).classList.toggle('on', s === sc);
  gateGroup.visible = sc === 'gates';
  platMesh.visible = sc === 'platform';
  $('sc-info').textContent = SC_INFO[sc];
  resetSim();
}
$('sc-free').addEventListener('click', () => setScenario('free'));
$('sc-gates').addEventListener('click', () => setScenario('gates'));
$('sc-platform').addEventListener('click', () => setScenario('platform'));

function world() {
  const obstacles = [...staticObstacles];
  if (scenario === 'gates') for (const g of gates) obstacles.push(...g.boxes);
  return { platform: scenario === 'platform' ? platform : null, obstacles };
}

function resetSim() {
  sim = createDrone(DEFAULT_DRONE, env, (Math.random() * 1e9) | 0);
  sim.env = env;                     // Schieberegler wirken live
  gateIndex = 0; gateStart = null; gateTime = null; prevSide = null;
  platOnSince = null; platDone = false;
  renderMotorBtns();
  if (camMode === 'chase') camera.position.set(0, 1.4, 3.2);
}

// Torpassage: Seitenwechsel der Torebene innerhalb der Öffnung
function checkGates() {
  if (scenario !== 'gates' || gateIndex >= gates.length || sim.crashed) return;
  if (gateStart === null && !sim.landed) gateStart = sim.t;
  const g = gates[gateIndex];
  const p = new THREE.Vector3(...sim.pos).sub(g.center);
  const side = Math.sign(p.dot(g.normal));
  const lateral = p.clone().sub(g.normal.clone().multiplyScalar(p.dot(g.normal)));
  if (prevSide !== null && side > 0 && prevSide <= 0 && Math.abs(lateral.y) < GATE_OPEN / 2 && Math.hypot(lateral.x, lateral.z) < GATE_OPEN / 2) {
    gateIndex++;
    if (gateIndex === gates.length) {
      gateTime = sim.t - gateStart;
      const best = Number(localStorage.getItem(bestKey)) || Infinity;
      if (gateTime < best) localStorage.setItem(bestKey, String(gateTime));
    }
    prevSide = null;
    return;
  }
  prevSide = side;
}

// ---------- Anzeige ----------
const motorCells = MOTOR_NAMES.map((name, i) => {
  const d = document.createElement('div');
  d.innerHTML = `<span>M${i + 1} ${name}</span> <span class="muted" style="float:right"></span><div class="bar"><div></div></div>`;
  $('motors').append(d);
  return { pct: d.querySelector('.muted'), bar: d.querySelector('.bar > div') };
});

function status() {
  if (sim.crashed) return ['bad', `Absturz: ${sim.crashReason}`];
  if (sim.soc <= 0) return ['bad', 'Akku leer'];
  if (scenario === 'gates' && gateTime !== null) {
    const best = Number(localStorage.getItem(bestKey));
    return ['ok', `Parcours geschafft: ${nf(gateTime)} s (Bestzeit ${nf(best)} s)`];
  }
  if (scenario === 'platform' && platDone) return ['ok', 'Auf der Plattform gelandet'];
  if (sim.landed && sim.onPlatform) return ['warn', `Auf der Plattform … ${nf(Math.max(0, 3 - (sim.t - platOnSince)))} s`];
  if (!sim.armed) return ['', sim.usedAh > 0 ? 'Motoren aus' : 'Bereit · Leertaste startet die Motoren, W steigt'];
  if (sim.landed) return ['', 'Am Boden, Motoren im Leerlauf'];
  if (scenario === 'gates') return ['', `Tor ${gateIndex + 1} von ${gates.length} · ${nf(sim.t - (gateStart ?? sim.t))} s`];
  return ['ok', 'Fliegt'];
}

function warnings() {
  const w = [];
  const hov = hoverThrottle(sim);
  if (hov > 1) w.push('Zu schwer: Der Schub reicht nicht zum Schweben.');
  else if (hov > 0.75) w.push('Kaum Schubreserve: Drohne reagiert träge.');
  if (sim.soc < 0.2 && sim.soc > 0) w.push('Akku schwach, landen.');
  if (sim.motorHealth.some((h) => h < 1)) w.push('Motorstörung: Ein Quadcopter kann das kaum ausgleichen.');
  if (!sim.landed && sim.armed && sim.motorHealth.every((h) => h === 1) && Math.abs(input.forward) + Math.abs(input.right) < 0.1 && tiltOf(sim) > 33 * Math.PI / 180 && mode === 'gps') w.push('Maximale Neigung beim Positionhalten: Wind zu stark für diese Drohne.');
  if (env.temp < 5) w.push('Kälte: weniger Akkukapazität, mehr Spannungsabfall.');
  return w.join(' ');
}

function updatePanel() {
  const vg = Math.hypot(sim.vel[0], sim.vel[2]);
  const w = windAt(sim);
  const vAir = len([sim.vel[0] - w[0], sim.vel[1] - w[1], sim.vel[2] - w[2]]);
  $('t-time').textContent = `${nf(sim.t)} s`;
  $('t-alt').textContent = `${nf(Math.max(0, sim.agl))} m (max ${nf(sim.maxAlt, 0)} m)`;
  $('t-v').textContent = `${nf(vg)} m/s (${nf(vg * 3.6, 0)} km/h)`;
  $('t-vair').textContent = `${nf(vAir)} m/s`;
  $('t-vz').textContent = `${nf(sim.vel[1])} m/s`;
  $('t-tilt').textContent = `${nf(tiltOf(sim) * 180 / Math.PI, 0)}°`;
  $('t-hdg').textContent = `${nf(headingOf(sim), 0)}°`;
  $('t-wind').textContent = `${nf(Math.hypot(w[0], w[2]))} m/s`;
  $('t-rho').textContent = `${nf(rho(sim), 3)} kg/m³`;
  $('t-mass').textContent = `${nf(totalMass(sim), 2)} kg`;
  $('t-hover').textContent = `${nf(hoverThrottle(sim) * 100, 0)} %`;
  const tmax = maxThrust(sim);
  sim.thrust.forEach((T, i) => {
    const p = Math.min(1, T / tmax);
    motorCells[i].pct.textContent = sim.motorHealth[i] === 0 ? 'aus' : `${nf(p * 100, 0)} %`;
    motorCells[i].bar.style.width = `${p * 100}%`;
    motorCells[i].bar.style.background = p > 0.95 ? '#ff6b6b' : p > 0.8 ? '#ffb86b' : '#6bd18a';
  });
  $('t-soc').textContent = `${nf(sim.soc * 100, 0)} %`;
  $('soc-bar').style.width = `${sim.soc * 100}%`;
  $('soc-bar').style.background = sim.soc < 0.2 ? '#ff6b6b' : sim.soc < 0.4 ? '#ffb86b' : '#6bd18a';
  $('t-volt').textContent = `${nf(sim.volt, 2)} V (${nf(sim.volt / DEFAULT_DRONE.cells, 2)} V/Zelle)`;
  $('t-amp').textContent = `${nf(sim.amp)} A`;
  $('t-pow').textContent = `${nf(sim.power, 0)} W`;
  $('t-used').textContent = `${nf(sim.usedAh * 1000, 0)} mAh`;
  const rem = remainingMinutes(sim);
  $('t-rem').textContent = rem === null || sim.landed ? '–' : `${nf(rem)} min`;
  const [cls, text] = status();
  $('status').className = cls;
  $('status').textContent = text;
  $('warn').textContent = warnings();
  $('arm').disabled = sim.armed && !sim.crashed;
}

// ---------- Hauptschleife ----------
const clock = new THREE.Clock();
let acc = 0, panelTimer = 0, platT = 0;
const chaseOffset = new THREE.Vector3();
const lastDronePos = new THREE.Vector3();

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  updateInput(dt);
  acc += dt;
  const wd = world();
  while (acc >= DT) {
    if (scenario === 'platform') { platT += DT; updatePlatform(platT); }
    step(sim, input, mode, DT, wd);
    acc -= DT;
  }
  checkGates();
  if (scenario === 'platform') {
    if (sim.landed && sim.onPlatform && !sim.crashed) { platOnSince ??= sim.t; if (sim.t - platOnSince >= 3) platDone = true; }
    else platOnSince = null;
    platMesh.position.set(...platform.pos);
  }

  // Drohne zeichnen
  droneObj.position.set(...sim.pos);
  droneObj.quaternion.set(sim.q[1], sim.q[2], sim.q[3], sim.q[0]);
  const spin = sim.thrust.map((T) => Math.sqrt(Math.max(T, 0)));
  rotors.forEach((r, i) => {
    r.blade.rotation.y += r.spin * spin[i] * 25 * dt;
    r.disc.material.opacity = 0.08 + Math.min(0.3, spin[i] * 0.1);
  });

  // Kraftpfeile (Welt), Ursprung im Schwerpunkt
  forceGroup.visible = $('show-forces').checked;
  if (forceGroup.visible) {
    const c = droneObj.position.clone().add(new THREE.Vector3(0, 0.09, 0));
    const up = rotate(sim.q, [0, 1, 0]);
    motorPositions(DEFAULT_DRONE).forEach((mp, i) => {
      const wp = rotate(sim.q, [mp[0], 0.12, mp[2]]);
      setArrow(motorArrows[i], new THREE.Vector3(...wp).add(droneObj.position), up.map((x) => x * sim.thrust[i]), SCALE_N);
    });
    setArrow(gravArrow, c, sim.forces.gravity, SCALE_N);
    setArrow(dragArrow, c, sim.forces.drag, SCALE_N * 3);
    setArrow(totalArrow, c, sim.forces.total, SCALE_N * 3);
    const w = windAt(sim);
    setArrow(windArrow, c.clone().add(new THREE.Vector3(0, 0.7, 0)).sub(new THREE.Vector3(w[0], 0, w[2]).multiplyScalar(0.06)), [w[0], 0, w[2]], 0.12);
  }

  // Windteilchen: bewegen sich mit dem Wind in ihrer Höhe
  windPts.visible = $('show-wind').checked;
  const dp = droneObj.position;
  if (windPts.visible) {
    for (let i = 0; i < N_WIND; i++) {
      const ix = i * 3;
      const y = dp.y + windPos[ix + 1];
      const wv = meanWindAt(env, y);
      windPos[ix] += (wv[0] + sim.gustVel[0]) * dt - (dp.x - lastDronePos.x);
      windPos[ix + 1] += sim.gustVel[1] * dt - (dp.y - lastDronePos.y);
      windPos[ix + 2] += (wv[2] + sim.gustVel[2]) * dt - (dp.z - lastDronePos.z);
      for (let k = 0; k < 3; k++) {
        if (windPos[ix + k] > BOX / 2) windPos[ix + k] -= BOX;
        if (windPos[ix + k] < -BOX / 2) windPos[ix + k] += BOX;
      }
    }
    windGeo.attributes.position.needsUpdate = true;
    windPts.position.copy(dp);
    windPts.material.opacity = 0.25 + Math.min(0.5, env.wind * 0.04);
  }

  // Regen: Linien fallen mit 7 m/s, vom Wind schräg gestellt
  const nRain = Math.round(N_RAIN * Math.min(1, env.rain / 50));
  rainLines.visible = nRain > 0;
  if (rainLines.visible) {
    const wv = meanWindAt(env, dp.y);
    for (let i = 0; i < N_RAIN; i++) {
      const ix = i * 3, ox = i * 6;
      if (i >= nRain) { rainPos.fill(0, ox, ox + 6); continue; }
      rainBase[ix + 1] -= 7 * dt;
      rainBase[ix] += wv[0] * dt; rainBase[ix + 2] += wv[2] * dt;
      for (const k of [0, 1, 2]) { if (rainBase[ix + k] < -15) rainBase[ix + k] += 30; if (rainBase[ix + k] > 15) rainBase[ix + k] -= 30; }
      const x = rainBase[ix] + dp.x, y = rainBase[ix + 1] + Math.max(dp.y, 8), z = rainBase[ix + 2] + dp.z;
      rainPos[ox] = x; rainPos[ox + 1] = y; rainPos[ox + 2] = z;
      rainPos[ox + 3] = x - wv[0] * 0.05; rainPos[ox + 4] = y + 0.35; rainPos[ox + 5] = z - wv[2] * 0.05;
    }
    rainGeo.attributes.position.needsUpdate = true;
  }
  const wet = Math.min(1, env.rain / 40);
  scene.background.copy(SKY).lerp(SKY_RAIN, wet);
  scene.fog.color.copy(scene.background);
  scene.fog.near = 60 - 45 * wet; scene.fog.far = 400 - 300 * wet;
  sun.intensity = 1.6 - wet;

  // Tore einfärben
  if (scenario === 'gates') gates.forEach((g, i) => g.mat.color.set(i < gateIndex ? 0x4a75b8 : i === gateIndex ? 0x4be36a : 0x777777));

  // Kamera
  const delta = dp.clone().sub(lastDronePos);
  if (camMode === 'chase') {
    const h = headingOf(sim) * Math.PI / 180;
    const want = dp.clone().add(new THREE.Vector3(-Math.sin(h) * 3, 1.1, Math.cos(h) * 3));
    want.y = Math.max(want.y, 0.4);
    camera.position.lerp(want, 1 - Math.exp(-dt * 3));
    controls.target.copy(dp).add(new THREE.Vector3(0, 0.3, 0));
  } else {
    camera.position.add(delta);
    controls.target.add(delta);
  }
  lastDronePos.copy(dp);
  sun.position.set(dp.x + 30, 60, dp.z + 20);
  sun.target.position.copy(dp);
  controls.update();

  panelTimer += dt;
  if (panelTimer > 0.1) { updatePanel(); panelTimer = 0; }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

function resize() {
  const w = container.clientWidth || innerWidth, h = container.clientHeight || innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
setScenario('free');
controls.target.set(0, 0.3, 0);
requestAnimationFrame(frame);

// Für automatische Tests und Screenshots
window.__drone = { get sim() { return sim; }, input, keys, setScenario, setMode, platform, get gateIndex() { return gateIndex; } };
