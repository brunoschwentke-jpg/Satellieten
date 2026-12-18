// 3D-Ansicht für abwehr.html: dieselben Bahnen wie in 2D, auf einer neutralen Kugel.
// Bewusst ohne Kontinente und ohne echte Koordinaten: Die Flugbahnen sind fiktiv und sollen
// keinem realen Ort zugeordnet werden. Die Bahnebene ist die Äquatorebene (wie im Raketensimulator).
// Einheiten in der Szene: 1 = Erdradius.
import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { R_EARTH } from './rocket-sim.js';

let renderer, scene, camera, controls, container;
let threatLine, interLine, vacuumLines = [], threatDot, interDot, startMark, siteMark, ring;

// 2D (km) -> 3D. x gespiegelt wie in der 2D-Ansicht, damit "Osten" nach rechts zeigt.
const v3 = ([x, y]) => new THREE.Vector3(-x / R_EARTH, y / R_EARTH, 0);

function makeLine(color, dashed = false) {
  const mat = dashed
    ? new THREE.LineDashedMaterial({ color, dashSize: 0.01, gapSize: 0.008, transparent: true, opacity: 0.6 })
    : new THREE.LineBasicMaterial({ color });
  const l = new THREE.Line(new THREE.BufferGeometry(), mat);
  l.frustumCulled = false;
  scene.add(l);
  return l;
}
function setLine(line, pts) {
  line.geometry.dispose();
  line.geometry = new THREE.BufferGeometry().setFromPoints(pts.map(v3));
  if (line.material.isLineDashedMaterial) line.computeLineDistances();
  line.visible = pts.length > 1;
}
function makeDot(color, size) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(size, 16, 12), new THREE.MeshBasicMaterial({ color }));
  scene.add(m);
  return m;
}

// Gitter aus Breiten- und Längenkreisen, nur zur Orientierung
function grid() {
  const pts = [];
  const seg = (a, b) => pts.push(a, b);
  for (let lat = -60; lat <= 60; lat += 30) {
    const r = Math.cos(lat * Math.PI / 180), z = Math.sin(lat * Math.PI / 180);
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * 2 * Math.PI, b = ((i + 1) / 96) * 2 * Math.PI;
      seg(new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), z), new THREE.Vector3(r * Math.cos(b), r * Math.sin(b), z));
    }
  }
  for (let lon = 0; lon < 180; lon += 30) {
    const c = Math.cos(lon * Math.PI / 180), s = Math.sin(lon * Math.PI / 180);
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * 2 * Math.PI, b = ((i + 1) / 96) * 2 * Math.PI;
      seg(new THREE.Vector3(Math.cos(a) * c, Math.cos(a) * s, Math.sin(a)), new THREE.Vector3(Math.cos(b) * c, Math.cos(b) * s, Math.sin(b)));
    }
  }
  return new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts.map((p) => p.multiplyScalar(1.001))),
    new THREE.LineBasicMaterial({ color: 0x2a4f78, transparent: true, opacity: 0.5 }));
}

export function init(el) {
  if (renderer) return;
  container = el;
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05070c);
  camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 1.1;
  controls.maxDistance = 12;

  scene.add(new THREE.Mesh(new THREE.SphereGeometry(0.998, 96, 64), new THREE.MeshBasicMaterial({ color: 0x163a5c })));
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(1 + 100 / R_EARTH, 96, 64),
    new THREE.MeshBasicMaterial({ color: 0x5088ff, transparent: true, opacity: 0.08, depthWrite: false })));
  scene.add(grid());
  // Bahnebene als feiner Kreis (Äquator), damit man sieht, wo die Bahnen liegen
  const eq = [];
  for (let i = 0; i <= 256; i++) { const a = (i / 256) * 2 * Math.PI; eq.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(1.002)); }
  scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(eq), new THREE.LineBasicMaterial({ color: 0x3d7fb8 })));

  threatLine = makeLine(0xffb86b);
  interLine = makeLine(0x7fd1ff);
  threatDot = makeDot(0xffffff, 0.008);
  interDot = makeDot(0x7fd1ff, 0.007);
  startMark = makeDot(0xffd166, 0.006);
  siteMark = makeDot(0x7fd1ff, 0.006);
  ring = new THREE.Mesh(new THREE.RingGeometry(0.014, 0.018, 32), new THREE.MeshBasicMaterial({ color: 0x78e696, side: THREE.DoubleSide }));
  scene.add(ring);

  addEventListener('resize', resize);
  resize();
}

function resize() {
  if (!renderer) return;
  const w = container.clientWidth || innerWidth, h = container.clientHeight || innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

// Kamera schräg auf die Bahn richten (einmal pro neuer Einstellung)
export function frameView(points) {
  if (!points.length) return;
  const c = new THREE.Vector3();
  for (const p of points) c.add(v3(p));
  c.divideScalar(points.length);
  const dir = c.clone().normalize();
  controls.target.set(0, 0, 0);
  camera.position.copy(dir.multiplyScalar(3.4).add(new THREE.Vector3(0, 0, 1.6)));
  controls.update();
}

// s: { vacuumPath, track, itrack, threat, inter, interOn, sitePos, best, hit, done }
let lastVacuum = null;
export function render(s) {
  if (s.vacuumPath !== lastVacuum) { // Kepler-Bahn nur bei neuer Einstellung neu aufbauen
    for (const l of vacuumLines) { scene.remove(l); l.geometry.dispose(); }
    vacuumLines = s.vacuumPath.map((seg) => { const l = makeLine(0xffffff, true); setLine(l, seg); return l; });
    lastVacuum = s.vacuumPath;
  }
  setLine(threatLine, [...s.track, [s.threat.x, s.threat.y]]);
  threatDot.position.copy(v3([s.threat.x, s.threat.y]));
  threatDot.material.color.set(s.threat.state === 'crashed' ? 0xff4d6d : 0xffffff);
  startMark.position.copy(v3([0, R_EARTH]));
  siteMark.visible = s.interOn;
  if (s.interOn) siteMark.position.copy(v3(s.sitePos));
  const I = s.inter;
  interLine.visible = interDot.visible = !!I;
  if (I) {
    setLine(interLine, [...s.itrack, [I.x, I.y]]);
    interDot.position.copy(v3([I.x, I.y]));
  }
  ring.visible = s.interOn && Number.isFinite(s.best.d) && (s.done || s.hit);
  if (ring.visible) {
    ring.position.copy(v3([s.best.x, s.best.y]));
    ring.material.color.set(s.hit ? 0x78e696 : 0xffd166);
    ring.lookAt(camera.position);
  }
  controls.update();
  renderer.render(scene, camera);
}
