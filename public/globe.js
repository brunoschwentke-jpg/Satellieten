// 3D-Globus: alle Objekte aus den CelesTrak-Daten in Echtzeit.
//
// Koordinaten: Die Punkte liegen im ECI-System (raumfest, so wie SGP4 rechnet). Die Erde
// dreht sich darunter um den Winkel GMST. ECI (x, y, z mit z = Nordpol) wird auf three.js
// (x, y, z mit y = oben) abgebildet als (x, z, -y). 1 Einheit = Erdradius.
//
// Rechenlast: Alle ~19.600 Objekte auf einmal zu rechnen kostet ~50 ms und würde ruckeln.
// Deshalb rechnet jeder Frame nur einen Teil exakt mit SGP4 neu (alle ~0,5 s ist jedes Objekt
// dran) und dazwischen wird jede Position mit ihrer Geschwindigkeit linear fortgeschrieben.
import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { propagate, gstime, eciToGeodetic, radiansToDegrees } from './vendor/satellite.es.js';
import { loadMeta, loadObjects } from './orbit-data.js';

const EARTH_KM = 6371;
const REFRESH_FRAMES = 30; // jedes Objekt wird alle ~30 Frames exakt neu berechnet
const COLORS = {
  active: '#5fb4ff',
  'iridium-33-debris': '#ffd166',
  'cosmos-2251-debris': '#ff8c42',
  'fengyun-1c-debris': '#ff4d6d',
};
const FALLBACK_COLOR = '#c0c0c0';

const $ = (id) => document.getElementById(id);

// ---------- Szene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
$('globe').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
camera.position.set(0, 1.2, 4.2);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minDistance = 1.15;
controls.maxDistance = 30;

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------- Erde (dreht sich mit GMST) ----------
const earth = new THREE.Group();
scene.add(earth);
earth.add(new THREE.Mesh(
  new THREE.SphereGeometry(0.998, 96, 64),
  new THREE.MeshBasicMaterial({ color: 0x0c1a2e }),
));

// Länge/Breite in Grad -> Punkt auf der Kugel im Erd-Koordinatensystem.
function lonLatToVec(lon, lat, r = 1) {
  const la = THREE.MathUtils.degToRad(lat), lo = THREE.MathUtils.degToRad(lon);
  return [r * Math.cos(la) * Math.cos(lo), r * Math.sin(la), -r * Math.cos(la) * Math.sin(lo)];
}

function linesToSegments(lines, r) {
  const pts = [];
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      pts.push(...lonLatToVec(line[i - 1][0], line[i - 1][1], r), ...lonLatToVec(line[i][0], line[i][1], r));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

function gridLines() {
  const lines = [];
  for (let lat = -60; lat <= 60; lat += 30) {
    const l = []; for (let lon = -180; lon <= 180; lon += 3) l.push([lon, lat]); lines.push(l);
  }
  for (let lon = -180; lon < 180; lon += 30) {
    const l = []; for (let lat = -90; lat <= 90; lat += 3) l.push([lon, lat]); lines.push(l);
  }
  return lines;
}
earth.add(new THREE.LineSegments(linesToSegments(gridLines(), 1.0005),
  new THREE.LineBasicMaterial({ color: 0x1a2c44 })));

fetch('vendor/world-110m.json').then((r) => r.json()).then((world) => {
  earth.add(new THREE.LineSegments(linesToSegments(world.borders, 1.001),
    new THREE.LineBasicMaterial({ color: 0x2c4466 })));
  earth.add(new THREE.LineSegments(linesToSegments(world.coast, 1.0015),
    new THREE.LineBasicMaterial({ color: 0x6f93bf })));
}).catch((e) => console.warn('Küstenlinien nicht geladen', e));

// ---------- Objekte ----------
let groups = [];   // pro Gruppe: { id, objects, points, pos, vel, t }
let all = [];      // flache Liste { group, i } für Auswahl und Neuberechnung
let cursor = 0;    // nächster Index für die schrittweise Neuberechnung
let selected = null;

// SGP4 für ein Objekt: speichert Position (Einheiten Erdradius) und Geschwindigkeit (Einheiten/s).
function refresh(g, i, date) {
  const pv = propagate(g.objects[i].satrec, date);
  const k = i * 3;
  if (!pv || !pv.position) {
    g.pos.fill(0, k, k + 3); g.vel.fill(0, k, k + 3); // landet im Erdmittelpunkt, unsichtbar
  } else {
    const p = pv.position, v = pv.velocity;
    g.pos[k] = p.x / EARTH_KM; g.pos[k + 1] = p.z / EARTH_KM; g.pos[k + 2] = -p.y / EARTH_KM;
    g.vel[k] = v.x / EARTH_KM; g.vel[k + 1] = v.z / EARTH_KM; g.vel[k + 2] = -v.y / EARTH_KM;
  }
  g.t[i] = date.getTime();
}

function buildGroup(id, label, objects) {
  const n = objects.length;
  const geom = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', attr);
  const color = COLORS[id] ?? FALLBACK_COLOR;
  const points = new THREE.Points(geom, new THREE.PointsMaterial({
    color, size: id === 'active' ? 2 : 2.5, sizeAttenuation: false,
  }));
  points.frustumCulled = false;
  scene.add(points);
  return { id, label, color, objects, points, attr,
    pos: new Float64Array(n * 3), vel: new Float64Array(n * 3), t: new Float64Array(n) };
}

// Aktuelle (fortgeschriebene) Position eines Objekts in Szenen-Koordinaten.
function currentPos(g, i, nowMs, out = new THREE.Vector3()) {
  const k = i * 3, dt = (nowMs - g.t[i]) / 1000;
  return out.set(g.pos[k] + g.vel[k] * dt, g.pos[k + 1] + g.vel[k + 1] * dt, g.pos[k + 2] + g.vel[k + 2] * dt);
}

// ---------- Auswahl ----------
const marker = new THREE.Points(
  new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)),
  new THREE.PointsMaterial({ color: 0xffffff, size: 9, sizeAttenuation: false }),
);
marker.visible = false;
scene.add(marker);

const orbitLine = new THREE.Line(new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }));
orbitLine.visible = false;
scene.add(orbitLine);

// Eine Umlaufbahn als Linie (im raumfesten System, daher eine geschlossene Ellipse).
function drawOrbit(obj, date) {
  const periodMin = (2 * Math.PI) / obj.satrec.no; // no = mittlere Bewegung in rad/min
  const pts = [];
  for (let s = 0; s <= 180; s++) {
    const pv = propagate(obj.satrec, new Date(date.getTime() + (s / 180) * periodMin * 60_000));
    if (pv && pv.position) pts.push(pv.position.x / EARTH_KM, pv.position.z / EARTH_KM, -pv.position.y / EARTH_KM);
  }
  orbitLine.geometry.dispose();
  orbitLine.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  orbitLine.visible = pts.length > 6;
}

// Klick: nächstes sichtbares Objekt innerhalb von 10 Pixeln, nicht hinter der Erde.
const tmp = new THREE.Vector3();
function pick(clientX, clientY) {
  const nowMs = Date.now();
  const w = window.innerWidth, h = window.innerHeight;
  const cam = camera.position;
  let best = null, bestD2 = 10 * 10;
  for (const g of groups) {
    if (!g.points.visible) continue;
    for (let i = 0; i < g.objects.length; i++) {
      currentPos(g, i, nowMs, tmp);
      if (tmp.lengthSq() < 0.25) continue; // nicht berechenbar
      const p = tmp.clone().project(camera);
      if (p.z > 1) continue;
      const dx = (p.x + 1) / 2 * w - clientX, dy = (1 - p.y) / 2 * h - clientY;
      const d2 = dx * dx + dy * dy;
      if (d2 >= bestD2 || occludedByEarth(cam, tmp)) continue;
      best = { g, i }; bestD2 = d2;
    }
  }
  return best;
}

function occludedByEarth(cam, p) {
  const dir = p.clone().sub(cam); const dist = dir.length(); dir.divideScalar(dist);
  const b = cam.dot(dir), c = cam.lengthSq() - 1, disc = b * b - c;
  if (disc < 0) return false;
  const tHit = -b - Math.sqrt(disc);
  return tHit > 0 && tHit < dist;
}

let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; // war ein Drag
  select(pick(e.clientX, e.clientY));
});
$('i-close').addEventListener('click', () => select(null));

function select(sel) {
  selected = sel;
  marker.visible = !!sel;
  $('info').style.display = sel ? 'block' : 'none';
  if (!sel) { orbitLine.visible = false; return; }
  const o = sel.g.objects[sel.i];
  $('i-name').textContent = o.name;
  $('i-norad').textContent = o.norad;
  $('i-intl').textContent = o.intlDes || '–';
  $('i-group').textContent = sel.g.label;
  $('i-period').textContent = `${((2 * Math.PI) / o.satrec.no).toFixed(1)} min`;
  drawOrbit(o, new Date());
  updateInfo(new Date());
}

function updateInfo(now) {
  const o = selected.g.objects[selected.i];
  const pv = propagate(o.satrec, now);
  if (!pv || !pv.position) { $('i-alt').textContent = 'SGP4-Fehler'; return; }
  const geo = eciToGeodetic(pv.position, gstime(now));
  const v = pv.velocity;
  $('i-alt').textContent = `${geo.height.toFixed(0)} km`;
  $('i-pos').textContent = `${radiansToDegrees(geo.latitude).toFixed(2)}° / ${radiansToDegrees(geo.longitude).toFixed(2)}°`;
  $('i-vel').textContent = `${Math.hypot(v.x, v.y, v.z).toFixed(2)} km/s`;
  $('i-age').textContent = fmtAge(now - o.epoch);
}

// ---------- Oberfläche ----------
function fmtAge(ms) {
  const h = ms / 3_600_000;
  if (h < 0) return `${(-h).toFixed(1)} h in der Zukunft`; // manche Epochen sind Vorhersagen
  return h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} Tage`;
}

function buildLegend() {
  const box = $('legend');
  for (const g of groups) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = true;
    cb.addEventListener('change', () => {
      g.points.visible = cb.checked;
      if (!cb.checked && selected?.g === g) select(null);
    });
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = g.color;
    const name = document.createElement('span'); name.textContent = g.label;
    const n = document.createElement('span'); n.className = 'n'; n.textContent = g.objects.length.toLocaleString('de-DE');
    label.append(cb, dot, name, n);
    box.appendChild(label);
  }
}

function showMeta(meta) {
  const fetched = new Date(meta.generatedAt);
  const ageH = (Date.now() - fetched) / 3_600_000;
  $('source').textContent = `Quelle: ${meta.source}. Datenstand: ${fetched.toLocaleString('de-DE')} `
    + `(vor ${ageH < 1 ? Math.round(ageH * 60) + ' min' : ageH.toFixed(1) + ' h'}), Aktualisierung alle 6 h.`;
  $('notes').textContent = 'Einschränkungen: ' + meta.notes.join(' ') + ' ';
}

// ---------- Hauptschleife ----------
function animate() {
  requestAnimationFrame(animate);
  const now = new Date(), nowMs = now.getTime();

  earth.rotation.y = gstime(now);

  if (all.length) {
    // 1) Ein Teil der Objekte bekommt eine exakte SGP4-Position.
    const chunk = Math.ceil(all.length / REFRESH_FRAMES);
    for (let n = 0; n < chunk; n++) {
      const { g, i } = all[cursor];
      refresh(g, i, now);
      cursor = (cursor + 1) % all.length;
    }
    // 2) Alle Positionen fortschreiben und an die Grafikkarte geben.
    for (const g of groups) {
      if (!g.points.visible) continue;
      const a = g.attr.array;
      for (let i = 0, k = 0; i < g.objects.length; i++, k += 3) {
        const dt = (nowMs - g.t[i]) / 1000;
        a[k] = g.pos[k] + g.vel[k] * dt;
        a[k + 1] = g.pos[k + 1] + g.vel[k + 1] * dt;
        a[k + 2] = g.pos[k + 2] + g.vel[k + 2] * dt;
      }
      g.attr.needsUpdate = true;
    }
    if (selected) {
      currentPos(selected.g, selected.i, nowMs, tmp);
      marker.geometry.attributes.position.setXYZ(0, tmp.x, tmp.y, tmp.z);
      marker.geometry.attributes.position.needsUpdate = true;
    }
  }

  controls.update();
  renderer.render(scene, camera);
}

let lastSecond = -1;
setInterval(() => {
  const now = new Date();
  if (now.getSeconds() === lastSecond) return;
  lastSecond = now.getSeconds();
  $('clock').textContent = `${now.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  if (selected) updateInfo(now);
}, 200);

async function main() {
  animate();
  const meta = await loadMeta();
  showMeta(meta);
  const objects = await loadObjects(meta);
  groups = meta.groupOrder.map((id) => buildGroup(id, meta.groups[id].label, objects.filter((o) => o.group === id)));
  all = groups.flatMap((g) => g.objects.map((_, i) => ({ g, i })));

  // Startzustand einmal komplett berechnen, danach schrittweise.
  const now = new Date();
  for (const { g, i } of all) refresh(g, i, now);

  buildLegend();
  $('status').remove();
}

main().catch((err) => {
  $('status').innerHTML = '';
  const span = document.createElement('span');
  span.className = 'err';
  span.textContent = err.message;
  $('status').appendChild(span);
  console.error(err);
});
