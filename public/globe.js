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
import { loadMeta, loadObjects, loadConjunctions, toObject } from './orbit-data.js';
import { setupSpaceports, SITE_COLOR } from './spaceports.js';

const EARTH_KM = 6371;
const REFRESH_FRAMES = 30;  // bei Echtzeit: jedes Objekt alle ~30 Frames exakt neu berechnet
const MAX_EXTRAP_S = 5;     // höchstens so viele Simulations-Sekunden linear fortschreiben
const MAX_OFFSET_MS = 8 * 86_400_000; // Zeitregler: höchstens ±8 Tage (Annäherungen reichen 7 Tage)
const COLORS = {
  active: '#5fb4ff',
  'iridium-33-debris': '#ffd166',
  'cosmos-2251-debris': '#ff8c42',
  'fengyun-1c-debris': '#ff4d6d',
  'debris-other': '#c9a27e',
  'rocket-bodies': '#8fdc7a',
  'new-only': '#ff5cf0',
};
const NEW_COLOR = '#ff5cf0';   // Hervorhebung neu gestarteter Objekte
const REENTRY_COLOR = '#ff6a3d'; // Hervorhebung: verglüht laut Vorhersage in den nächsten 30 Tagen
const REENTRY_DAYS = 30;
const PAD_COLOR = '#ffb347';   // Startplätze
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

// ---------- Simulationszeit ----------
// Simulationszeit = Startwert + verstrichene echte Zeit × Geschwindigkeit.
// speed = 1 ist Echtzeit, 60 heißt eine Minute pro Sekunde, negativ läuft rückwärts.
const clock = { base: Date.now(), realBase: performance.now(), speed: 1, paused: false };

function simNow() {
  const elapsed = clock.paused ? 0 : performance.now() - clock.realBase;
  return clock.base + elapsed * clock.speed;
}

function setClock(baseMs, speed, paused) {
  clock.base = Math.max(Date.now() - MAX_OFFSET_MS, Math.min(Date.now() + MAX_OFFSET_MS, baseMs));
  clock.realBase = performance.now();
  clock.speed = speed;
  clock.paused = paused;
  updateTimeUi();
}

// ---------- Objekte ----------
let groups = [];   // pro Gruppe: { id, objects, points, pos, vel, t }
let all = [];      // flache Liste { group, i } für Auswahl und Neuberechnung
let cursor = 0;    // nächster Index für die schrittweise Neuberechnung
let selected = null; // { g, i } des gewählten Objekts
let partner = null;  // zweites Objekt bei einer Annäherung
let byNorad = new Map(); // NORAD-Nr. -> { g, i }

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
function makeMarker(color) {
  const m = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)),
    new THREE.PointsMaterial({ color, size: 9, sizeAttenuation: false }),
  );
  m.visible = false;
  scene.add(m);
  return m;
}
function makeOrbitLine(color) {
  const l = new THREE.Line(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 }));
  l.visible = false;
  scene.add(l);
  return l;
}
const marker = makeMarker(0xffffff), orbitLine = makeOrbitLine(0xffffff);
const marker2 = makeMarker(0xff3355), orbitLine2 = makeOrbitLine(0xff3355);

function placeMarker(m, sel, nowMs) {
  currentPos(sel.g, sel.i, nowMs, tmp);
  m.geometry.attributes.position.setXYZ(0, tmp.x, tmp.y, tmp.z);
  m.geometry.attributes.position.needsUpdate = true;
}

// Eine Umlaufbahn als Linie (im raumfesten System, daher eine geschlossene Ellipse).
function drawOrbit(obj, date, line = orbitLine) {
  const periodMin = (2 * Math.PI) / obj.satrec.no; // no = mittlere Bewegung in rad/min
  const pts = [];
  for (let s = 0; s <= 180; s++) {
    const pv = propagate(obj.satrec, new Date(date.getTime() + (s / 180) * periodMin * 60_000));
    if (pv && pv.position) pts.push(pv.position.x / EARTH_KM, pv.position.z / EARTH_KM, -pv.position.y / EARTH_KM);
  }
  line.geometry.dispose();
  line.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  line.visible = pts.length > 6;
}

// Klick: nächstes sichtbares Objekt innerhalb von 10 Pixeln, nicht hinter der Erde.
const tmp = new THREE.Vector3();
function pick(clientX, clientY, nowMs) {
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
  if (spaceports?.click(e.clientX, e.clientY)) return; // Weltraumbahnhof getroffen
  select(pick(e.clientX, e.clientY, simNow()));
});
$('i-close').addEventListener('click', () => select(null));

let spaceports = null; // Weltraumbahnhöfe (spaceports.js)

function select(sel) {
  selected = sel;
  if (sel) spaceports?.hide();
  setPartner(null);
  marker.visible = !!sel;
  $('info').style.display = sel ? 'block' : 'none';
  if (!sel) { orbitLine.visible = false; return; }
  const o = sel.g.objects[sel.i];
  $('i-name').textContent = o.name;
  $('i-norad').textContent = o.norad;
  $('i-intl').textContent = o.intlDes || '–';
  $('i-group').textContent = sel.g.label;
  $('i-period').textContent = `${((2 * Math.PI) / o.satrec.no).toFixed(1)} min`;
  const isNew = newNorads.has(o.norad);
  $('i-launch-row').style.display = isNew ? '' : 'none';
  if (isNew) {
    const l = recentByDesignator.get((o.intlDes || '').slice(0, 8));
    $('i-launch').textContent = l ? `${fmtDate(new Date(l.net))} · ${l.name}` : 'in den letzten 30 Tagen';
  }
  const re = reentryByNorad.get(o.norad);
  $('i-reentry-row').style.display = re ? '' : 'none';
  if (re) $('i-reentry').textContent = `${fmtDate(re.date)} (${fmtDate(re.early)} – ${fmtDate(re.late)})`;
  const now = new Date(simNow());
  drawOrbit(o, now);
  updateInfo(now);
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

function setPartner(sel, conj) {
  partner = sel;
  marker2.visible = !!sel;
  $('i-conj').style.display = sel ? 'block' : 'none';
  if (!sel) { orbitLine2.visible = false; return; }
  const o = sel.g.objects[sel.i];
  drawOrbit(o, conj.tca, orbitLine2);
  // Eigene Kontrolle: Abstand laut unserer SGP4-Rechnung zum selben Zeitpunkt.
  const pa = propagate(selected.g.objects[selected.i].satrec, conj.tca)?.position;
  const pb = propagate(o.satrec, conj.tca)?.position;
  const ours = pa && pb ? Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) : NaN;
  $('i-conj').textContent = `Annäherung an ${o.name} (rot) am ${fmtUtc(conj.tca)}: `
    + `${fmtKm(conj.rangeKm)} Abstand, ${conj.relSpeedKms.toFixed(1)} km/s Relativgeschwindigkeit `
    + `(laut SOCRATES). Mit unseren Bahndaten rechnet SGP4 hier ${Number.isFinite(ours) ? fmtKm(ours) : '–'}: `
    + 'SOCRATES nutzt teils ältere oder andere Bahnelemente, und über Tage wächst der Fehler auf mehrere km. '
    + 'Ein Wert ist eine Vorhersage, keine Kollisionswarnung.';
}

// ---------- Annäherungen ----------
let conjunctions = [];
const fmtKm = (km) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);
const pad = (n) => String(n).padStart(2, '0');
const fmtUtc = (d) => `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}. ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
const isJunk = (sel) => sel.g.objects[sel.i].kind === 'debris' || sel.g.objects[sel.i].kind === 'rocket';

function renderConjunctions() {
  const onlyJunk = $('c-junk').checked;
  const now = Date.now();
  const list = conjunctions.filter((c) => {
    const a = byNorad.get(c.a), b = byNorad.get(c.b);
    return a && b && c.tca.getTime() > now && (!onlyJunk || isJunk(a) || isJunk(b));
  }).slice(0, 50);
  const ul = $('c-list');
  ul.replaceChildren();
  for (const c of list) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'c-head';
    head.textContent = `${fmtKm(c.rangeKm)} · ${fmtUtc(c.tca)}`;
    const names = document.createElement('div');
    names.className = 'muted';
    names.textContent = `${c.nameA} ↔ ${c.nameB}`;
    li.append(head, names);
    li.addEventListener('click', () => focusConjunction(c));
    ul.appendChild(li);
  }
  if (!list.length) ul.textContent = 'Keine Annäherungen in den Daten.';
}

// Zeit auf den Moment der größten Annäherung setzen, beide Objekte markieren, Kamera hinfahren.
function focusConjunction(c) {
  let a = byNorad.get(c.a), b = byNorad.get(c.b);
  if (!a || !b) return;
  [a, b] = isJunk(a) && !isJunk(b) ? [b, a] : [a, b]; // aktiver Satellit = weiß, anderes Objekt = rot
  for (const g of [a.g, b.g]) { g.points.visible = true; g.checkbox.checked = true; }
  setClock(c.tca.getTime(), clock.speed, true);
  refreshAll();
  select(a);
  setPartner(b, c);
  const p = currentPos(a.g, a.i, simNow(), new THREE.Vector3());
  camera.position.copy(p.clone().normalize().multiplyScalar(p.length() + 0.9));
  controls.update();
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
    g.checkbox = cb;
    cb.addEventListener('change', () => {
      g.points.visible = cb.checked;
      if (!cb.checked && (selected?.g === g || partner?.g === g)) select(null);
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
  let nowMs = simNow();
  // Am Rand des erlaubten Bereichs anhalten.
  const offset = nowMs - Date.now();
  if (!clock.paused && Math.abs(offset) > MAX_OFFSET_MS) {
    setClock(nowMs, clock.speed, true);
    nowMs = simNow();
  }
  const now = new Date(nowMs);

  earth.rotation.y = gstime(now);

  if (all.length) {
    // 1) Ein Teil der Objekte bekommt eine exakte SGP4-Position. Je schneller die Zeit läuft,
    //    desto größer der Teil, damit kein Objekt mehr als MAX_EXTRAP_S Sekunden fortgeschrieben
    //    wird. Ab etwa 300× wird jeden Frame alles neu gerechnet.
    const simSecPerFrame = clock.paused ? 0 : Math.abs(clock.speed) / 60;
    const frames = Math.max(1, Math.min(REFRESH_FRAMES, Math.floor(MAX_EXTRAP_S / simSecPerFrame)));
    const chunk = Math.ceil(all.length / frames);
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
    if (newOverlay.visible) {
      const a = newOverlay.geometry.attributes.position;
      for (let n = 0; n < newList.length; n++) {
        const { g, i } = newList[n];
        if (g.points.visible) { currentPos(g, i, nowMs, tmp); a.setXYZ(n, tmp.x, tmp.y, tmp.z); }
        else a.setXYZ(n, 0, 0, 0); // Gruppe ausgeblendet: im Erdmittelpunkt verstecken
      }
      a.needsUpdate = true;
    }
    if (reentryOverlay.visible) {
      const a = reentryOverlay.geometry.attributes.position;
      for (let n = 0; n < reentryList.length; n++) {
        const { g, i } = reentryList[n];
        if (g.points.visible) { currentPos(g, i, nowMs, tmp); a.setXYZ(n, tmp.x, tmp.y, tmp.z); }
        else a.setXYZ(n, 0, 0, 0);
      }
      a.needsUpdate = true;
    }
    if (selected) placeMarker(marker, selected, nowMs);
    if (partner) placeMarker(marker2, partner, nowMs);
  }

  controls.update();
  renderer.render(scene, camera);
}

// ---------- Zeitregler ----------
const SPEEDS = [
  { label: '−1 h/s', speed: -3600 }, { label: '−1 min/s', speed: -60 }, { label: 'Pause', speed: 0 },
  { label: '1×', speed: 1 }, { label: '1 min/s', speed: 60 }, { label: '10 min/s', speed: 600 },
  { label: '1 h/s', speed: 3600 },
];
const speedButtons = SPEEDS.map(({ label, speed }) => {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', () => {
    if (speed === 0) setClock(simNow(), clock.speed, true);
    else setClock(simNow(), speed, false);
  });
  $('speeds').appendChild(b);
  return { b, speed };
});
$('now').addEventListener('click', () => { setClock(Date.now(), 1, false); refreshAll(); });

// Schieberegler: Versatz zur echten Zeit in Minuten (±24 h). Ziehen springt sofort.
const slider = $('offset');
let dragging = false;
slider.addEventListener('input', () => {
  dragging = true;
  setClock(Date.now() + Number(slider.value) * 60_000, clock.speed, clock.paused);
  refreshAll();
});
slider.addEventListener('change', () => { dragging = false; });

// Nach einem Sprung alle Positionen sofort exakt rechnen (sonst stimmt die Fortschreibung nicht).
function refreshAll() {
  const now = new Date(simNow());
  for (const { g, i } of all) refresh(g, i, now);
  if (selected) { drawOrbit(selected.g.objects[selected.i], now); updateInfo(now); }
  if (partner) drawOrbit(partner.g.objects[partner.i], now, orbitLine2);
}

function fmtOffset(ms) {
  const sign = ms < 0 ? '−' : '+', a = Math.abs(ms);
  if (a < 60_000) return 'Echtzeit';
  const h = a / 3_600_000;
  return h < 1 ? `${sign}${Math.round(a / 60_000)} min` : h < 48 ? `${sign}${h.toFixed(1)} h` : `${sign}${(h / 24).toFixed(1)} Tage`;
}

function updateTimeUi() {
  const nowMs = simNow(), offset = nowMs - Date.now();
  $('clock').textContent = `${new Date(nowMs).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
  const live = !clock.paused && clock.speed === 1 && Math.abs(offset) < 60_000;
  $('offset-text').textContent = live ? 'Echtzeit' : `${fmtOffset(offset)} zur echten Zeit`
    + (clock.paused ? ', angehalten' : '');
  $('accuracy').style.display = Math.abs(offset) > 86_400_000 ? 'block' : 'none';
  if (!dragging) slider.value = Math.max(-1440, Math.min(1440, Math.round(offset / 60_000)));
  for (const { b, speed } of speedButtons) {
    b.classList.toggle('on', speed === 0 ? clock.paused : !clock.paused && clock.speed === speed);
  }
}

setInterval(() => {
  updateTimeUi();
  if (selected) updateInfo(new Date(simNow()));
}, 200);

// ---------- Bald verglühende Objekte ----------
// Kommt aus der täglichen Mitschrift der Wiedereintritts-Vorhersage (scripts/reentry-log.mjs),
// der Globus rechnet nichts selbst. Neuester Schnappschuss, nur Wiedereintritte ab heute.
let reentryList = [];               // { g, i }
let reentryByNorad = new Map();     // NORAD -> { date, early, late }
const reentryOverlay = new THREE.Points(new THREE.BufferGeometry(),
  new THREE.PointsMaterial({ color: REENTRY_COLOR, size: 6, sizeAttenuation: false }));
reentryOverlay.frustumCulled = false;
reentryOverlay.visible = false;
scene.add(reentryOverlay);

async function loadReentries() {
  try {
    const res = await fetch('data/reentry-log.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const log = await res.json();
    const day = Object.keys(log.snapshots).sort().pop();
    if (!day) return;
    const now = Date.now();
    for (const [norad, , , pred, early, late] of log.snapshots[day]) {
      const date = new Date(pred);
      if (log.decays?.[norad] || date < now || date - now > REENTRY_DAYS * 864e5) continue;
      const sel = byNorad.get(norad);
      if (!sel) continue;
      reentryByNorad.set(norad, { date, early: new Date(early ?? pred), late: new Date(late ?? pred) });
      reentryList.push(sel);
    }
  } catch { /* ohne Mitschrift einfach keine Hervorhebung */ }
  const attr = new THREE.BufferAttribute(new Float32Array(reentryList.length * 3), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  reentryOverlay.geometry.setAttribute('position', attr);
  reentryOverlay.visible = reentryList.length > 0;
}

// ---------- Neu gestartete Objekte ----------
let newNorads = new Set();     // NORAD-Nummern aus CelesTrak "Last 30 Days' Launches"
let newList = [];              // dieselben als { g, i }
let recentByDesignator = new Map(); // "2026-287" -> Start aus Launch Library
const newOverlay = new THREE.Points(new THREE.BufferGeometry(),
  new THREE.PointsMaterial({ color: NEW_COLOR, size: 5, sizeAttenuation: false }));
newOverlay.frustumCulled = false;
newOverlay.visible = false;
scene.add(newOverlay);

function buildNewOverlay() {
  const attr = new THREE.BufferAttribute(new Float32Array(newList.length * 3), 3);
  attr.setUsage(THREE.DynamicDrawUsage);
  newOverlay.geometry.setAttribute('position', attr);
  newOverlay.visible = newList.length > 0;
}

function kindFromName(name) {
  if (/\bDEB\b/.test(name)) return 'debris';
  if (/R\/B/.test(name)) return 'rocket';
  return 'satellite';
}

async function loadJsonOr(entry, fallback) {
  if (!entry?.file) return fallback;
  try {
    const res = await fetch('data/' + entry.file);
    return res.ok ? await res.json() : fallback;
  } catch { return fallback; }
}

// Zusätzliche Schalter unter den Gruppen: Hervorhebung neuer Objekte und Startplätze.
function addLegendToggles(meta) {
  const box = $('legend');
  const add = (color, text, count, initial, onChange) => {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = initial;
    cb.addEventListener('change', () => onChange(cb.checked));
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = color;
    dot.style.boxShadow = `0 0 0 2px ${color}55`;
    const name = document.createElement('span'); name.textContent = text;
    const n = document.createElement('span'); n.className = 'n'; n.textContent = count.toLocaleString('de-DE');
    label.append(cb, dot, name, n);
    box.appendChild(label);
  };
  if (newList.length) {
    add(NEW_COLOR, 'Neu gestartet (30 Tage) hervorheben', newList.length, true, (on) => { newOverlay.visible = on; });
  }
  if (reentryList.length) {
    add(REENTRY_COLOR, `Verglüht in ${REENTRY_DAYS} Tagen (Vorhersage)`, reentryList.length, true, (on) => { reentryOverlay.visible = on; });
  }
  if (spaceports) {
    add(SITE_COLOR, 'Weltraumbahnhöfe (Orbitalstarts seit 2025)', spaceports.count, true, (on) => spaceports.setVisible(on));
  }
  if (meta.launches) {
    add(PAD_COLOR, 'Startplätze kommender Starts', meta.launches.count, true, (on) => { padPoints.visible = on; padRing.visible = on && !!selectedLaunch; });
  }
}

// ---------- Raketenstarts (Launch Library 2) ----------
// Startplätze sitzen fest auf der Erde, deshalb hängen sie an der Gruppe "earth" und drehen mit.
const padPoints = new THREE.Points(new THREE.BufferGeometry(),
  new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, vertexColors: true }));
padPoints.visible = false;
earth.add(padPoints);
const padRing = new THREE.Points(
  new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)),
  new THREE.PointsMaterial({ color: 0xffffff, size: 14, sizeAttenuation: false, transparent: true, opacity: 0.45 }));
padRing.visible = false;
earth.add(padRing);

let launches = [];
let selectedLaunch = null;
const FINE_PRECISION = new Set(['Second', 'Minute', 'Hour']);
const fmtDate = (d) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
const fmtLocal = (d) => d.toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function fmtCountdown(ms) {
  const sign = ms >= 0 ? 'T−' : 'T+';
  let s = Math.floor(Math.abs(ms) / 1000);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  if (d > 0) return `${sign}${d} Tg ${h} h`;
  if (h > 0) return `${sign}${h} h ${pad(m)} min`;
  return `${sign}${pad(m)}:${pad(s)}`;
}

// Text für den Startzeitpunkt: genaue Countdowns nur, wenn die Zeit mindestens auf die Stunde bekannt ist.
function whenText(l, nowMs) {
  const net = new Date(l.net);
  if (FINE_PRECISION.has(l.netPrecision)) return fmtCountdown(net - nowMs);
  return `frühestens ${net.toLocaleDateString('de-DE', { day: l.netPrecision === 'Day' ? '2-digit' : undefined, month: 'short', year: 'numeric' })}`;
}

function setupLaunches(list, meta) {
  launches = list.filter((l) => l.lat !== null && l.lon !== null);
  if (!launches.length) return;
  // Ein Punkt pro Start; die nächsten 48 h hell, spätere gedämpft.
  const pos = [], col = [];
  const now = Date.now(), bright = new THREE.Color(PAD_COLOR), dim = new THREE.Color(PAD_COLOR).multiplyScalar(0.45);
  for (const l of launches) {
    pos.push(...lonLatToVec(l.lon, l.lat, 1.004));
    const c = new Date(l.net) - now < 48 * 3_600_000 ? bright : dim;
    col.push(c.r, c.g, c.b);
  }
  padPoints.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  padPoints.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  padPoints.visible = true;

  const fetched = new Date(meta.launches.fetchedAt);
  $('l-source').textContent = `Quelle: Launch Library 2 (The Space Devs), Stand ${fmtLocal(fetched)}, alle 6 h neu. `
    + 'Startzeiten verschieben sich oft. Countdown in echter Zeit.';

  const ul = $('l-list');
  for (const l of launches) {
    const li = document.createElement('li');
    const head = document.createElement('div'); head.className = 'l-head';
    const cd = document.createElement('span'); cd.className = 'cd';
    const badge = document.createElement('span');
    badge.className = 'badge' + (l.status === 'Go' ? ' go' : '');
    badge.textContent = l.status; badge.title = l.statusName;
    head.append(cd, badge);
    const name = document.createElement('div'); name.textContent = l.name;
    const where = document.createElement('div'); where.className = 'muted small'; where.textContent = l.location;
    const more = document.createElement('div'); more.className = 'l-more';
    const rows = [
      ['Start (deine Zeit)', `${fmtLocal(new Date(l.net))}${FINE_PRECISION.has(l.netPrecision) ? '' : ' (ungenau)'}`],
      ['Startfenster', l.windowStart && l.windowEnd && l.windowStart !== l.windowEnd
        ? `${fmtLocal(new Date(l.windowStart))} – ${new Date(l.windowEnd).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : '–'],
      ['Status', l.statusName], ['Rakete', l.rocket], ['Anbieter', l.provider],
      ['Mission', [l.mission, l.missionType].filter(Boolean).join(', ')], ['Zielbahn', l.orbit || '–'],
      ['Startplatz', `${l.pad} (${l.lat.toFixed(2)}°, ${l.lon.toFixed(2)}°)`],
    ];
    for (const [k, v] of rows) {
      const r = document.createElement('div');
      const kk = document.createElement('span'); kk.className = 'muted'; kk.textContent = `${k}: `;
      r.append(kk, document.createTextNode(v || '–'));
      more.appendChild(r);
    }
    if (l.video && l.video.startsWith('https://')) {
      const a = document.createElement('a'); a.href = l.video; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = l.webcastLive ? 'Livestream (läuft)' : 'Livestream';
      more.appendChild(a);
    }
    li.append(head, name, where, more);
    li.addEventListener('click', () => focusLaunch(l, li));
    l.li = li; l.cd = cd;
    ul.appendChild(li);
  }
  updateCountdowns();
  setInterval(updateCountdowns, 1000);
  $('launches').style.display = 'flex';
}

function updateCountdowns() {
  const now = Date.now();
  for (const l of launches) l.cd.textContent = whenText(l, now);
}

function focusLaunch(l, li) {
  const same = selectedLaunch === l;
  for (const x of launches) x.li.classList.remove('sel');
  selectedLaunch = same ? null : l;
  padRing.visible = !same && padPoints.visible;
  if (same) return;
  li.classList.add('sel');
  li.scrollIntoView({ block: 'nearest' });
  padRing.geometry.attributes.position.setXYZ(0, ...lonLatToVec(l.lon, l.lat, 1.004));
  padRing.geometry.attributes.position.needsUpdate = true;
  // Kamera über den Startplatz drehen (Abstand bleibt).
  earth.updateMatrixWorld();
  const p = new THREE.Vector3(...lonLatToVec(l.lon, l.lat, 1)).applyMatrix4(earth.matrixWorld);
  camera.position.copy(p.normalize().multiplyScalar(Math.max(2.2, camera.position.length())));
  controls.update();
}

async function main() {
  animate();
  const meta = await loadMeta();
  showMeta(meta);
  const objects = await loadObjects(meta);
  groups = meta.groupOrder.map((id) => buildGroup(id, meta.groups[id].label, objects.filter((o) => o.group === id)));
  // Neu gestartete Objekte: die meisten stecken schon in einer Gruppe, der Rest bekommt eine eigene.
  const newOmms = await loadJsonOr(meta.newObjects, []);
  const known = new Set(objects.map((o) => o.norad));
  const extra = newOmms.filter((m) => !known.has(m.NORAD_CAT_ID))
    .map((m) => toObject(m, 'new-only', kindFromName(m.OBJECT_NAME)));
  if (extra.length) groups.push(buildGroup('new-only', 'Neu gestartet, sonst nicht erfasst', extra));
  all = groups.flatMap((g) => g.objects.map((_, i) => ({ g, i })));
  byNorad = new Map(all.map((s) => [s.g.objects[s.i].norad, s]));
  newNorads = new Set(newOmms.map((m) => m.NORAD_CAT_ID));
  newList = [...newNorads].map((n) => byNorad.get(n)).filter(Boolean);
  buildNewOverlay();
  await loadReentries();

  // Startzustand einmal komplett berechnen, danach schrittweise.
  refreshAll();

  buildLegend();
  spaceports = await setupSpaceports({ earth, camera, lonLatToVec, onSelect: () => select(null) });
  addLegendToggles(meta);
  $('status').remove();

  const launchData = await loadJsonOr(meta.launches, { upcoming: [], recent: [] });
  recentByDesignator = new Map(launchData.recent.filter((l) => l.designator).map((l) => [l.designator, l]));
  setupLaunches(launchData.upcoming, meta);

  conjunctions = await loadConjunctions(meta);
  if (meta.conjunctions) {
    $('c-source').textContent = `${meta.conjunctions.source}, berechnet ${fmtUtc(new Date(meta.conjunctions.computedAt ?? meta.conjunctions.fetchedAt))}. `
      + 'Nur Paare, bei denen beide Objekte in unseren Daten sind. Die 50 engsten:';
  }
  $('c-junk').addEventListener('change', renderConjunctions);
  renderConjunctions();
  $('conj').style.display = 'flex';
}

main().catch((err) => {
  $('status').innerHTML = '';
  const span = document.createElement('span');
  span.className = 'err';
  span.textContent = err.message;
  $('status').appendChild(span);
  console.error(err);
});
