// Raketensimulator: Oberfläche und Zeichnen. Die Physik steckt in rocket-sim.js.
import {
  R_EARTH, G0, DEFAULT_ROCKET, DEFAULT_OPTIONS, ORBIT_MIN_ALT, PAD_LON, createRocket, advance, autopilot, orbitOf,
  predictPath, altitude, speed, mass, thrustAccel, thrustDirection, inOrbit, airVelocity,
  currentStage, separate, stageDeltaV, totalFuel,
} from './rocket-sim.js';

const WARPS = [1, 5, 25, 100, 500, 5000, 50000];
const TRACK_EVERY = 1;           // s Simulationszeit zwischen zwei Punkten der Flugspur

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d');
const nf = (x, d = 1) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });

const cloneParams = (p) => ({ ...p, stages: p.stages.map((st) => ({ ...st })) });
let params = cloneParams(DEFAULT_ROCKET);
let options = { ...DEFAULT_OPTIONS };
const MAX_STAGES = 3;
const STAGE_FIELDS = [['dryMass', 'Leer kg', 100], ['fuelMass', 'Treibst. kg', 500], ['thrust', 'Schub kN', 5], ['isp', 'Isp s', 5]];
const PARAM_IDS = ['p-payload', 'p-diameter', 'p-cd', 'o-drag', 'o-rotation', 'o-autostage', 'stage-add', 'stage-remove'];
let rocket, track, lastTrackT, warp = 1, viewMode = 'follow', userZoom = null;
const keys = new Set();

// ---------- Zustand ----------
function reset() {
  rocket = createRocket(params, options);
  track = [[rocket.x, rocket.y, rocket.earthAngle]];
  lastTrackT = 0;
  userZoom = null;
  setWarp(1);
  syncInputs();
}

function readParams() {
  const num = (el, fallback, min = 0) => { const v = parseFloat(el.value); return Number.isFinite(v) && v >= min ? v : fallback; };
  params = {
    payload: num($('p-payload'), DEFAULT_ROCKET.payload),
    diameter: num($('p-diameter'), DEFAULT_ROCKET.diameter, 0.1),
    cd: num($('p-cd'), DEFAULT_ROCKET.cd),
    stages: params.stages.map((st, i) => {
      const out = { ...st };
      for (const [key] of STAGE_FIELDS) {
        const el = document.querySelector(`[data-stage="${i}"][data-key="${key}"]`);
        out[key] = num(el, st[key], key === 'fuelMass' ? 0 : 1);
      }
      return out;
    }),
  };
  options = { drag: $('o-drag').checked, rotation: $('o-rotation').checked, autoStage: $('o-autostage').checked };
  reset();
}

// Tabelle der Stufen (Stufe 1 = unten, zündet zuerst)
function renderStages() {
  const tbl = $('stages');
  tbl.replaceChildren();
  const head = tbl.insertRow();
  for (const h of ['', ...STAGE_FIELDS.map((f) => f[1])]) {
    const th = document.createElement('th'); th.textContent = h; head.append(th);
  }
  params.stages.forEach((st, i) => {
    const row = tbl.insertRow();
    row.insertCell().textContent = `${i + 1}`;
    for (const [key, , stepVal] of STAGE_FIELDS) {
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min: 0, step: stepVal, value: st[key] });
      input.dataset.stage = i; input.dataset.key = key;
      input.addEventListener('change', readParams);
      row.insertCell().append(input);
    }
  });
}

function syncInputs() {
  renderStages();
  $('p-payload').value = params.payload;
  $('p-diameter').value = params.diameter;
  $('p-cd').value = params.cd;
  $('o-drag').checked = options.drag;
  $('o-rotation').checked = options.rotation;
  $('o-autostage').checked = options.autoStage;
  const dvs = stageDeltaV(params);
  const total = dvs.reduce((a, b) => a + b.dv, 0);
  $('dv').textContent = `Δv gesamt ${nf(total, 2)} km/s · ` +
    dvs.map((d, i) => `S${i + 1}: ${nf(d.dv, 2)} km/s, Schub/Gewicht ${nf(d.twr, 2)}`).join(' · ');
}

function setWarp(w) {
  warp = w;
  for (const b of $('warp').children) b.classList.toggle('on', Number(b.dataset.w) === w);
}

// ---------- Bedienung ----------
for (const w of WARPS) {
  const b = document.createElement('button');
  b.textContent = `${w}×`; b.dataset.w = w;
  b.addEventListener('click', () => setWarp(w));
  $('warp').append(b);
}
$('launch').addEventListener('click', () => { rocket.throttle = 1; });
$('reset').addEventListener('click', reset);
$('throttle').addEventListener('input', (e) => { rocket.throttle = e.target.value / 100; });
$('pitch').addEventListener('input', (e) => { rocket.pitch = Number(e.target.value); });
$('auto').addEventListener('change', (e) => { if (e.target.checked) rocket.ap = null; });
for (const id of ['p-payload', 'p-diameter', 'p-cd', 'o-drag', 'o-rotation', 'o-autostage']) $(id).addEventListener('change', readParams);
$('stage-add').addEventListener('click', () => {
  if (params.stages.length >= MAX_STAGES) return;
  params.stages.push({ dryMass: 200, fuelMass: 1000, thrust: 20, isp: 340 });
  reset();
});
$('stage-remove').addEventListener('click', () => {
  if (params.stages.length <= 1) return;
  params.stages.pop();
  reset();
});
$('stage-sep').addEventListener('click', () => separate(rocket));
$('retro').addEventListener('click', toggleRetro);
$('cam-reset').addEventListener('click', () => { panX = panY = 0; userZoom = null; });
function toggleRetro() {
  rocket.retro = !rocket.retro;
  if (rocket.retro) { $('auto').checked = false; rocket.throttle = 1; } else rocket.throttle = 0;
}
$('defaults').addEventListener('click', () => { params = cloneParams(DEFAULT_ROCKET); options = { ...DEFAULT_OPTIONS }; reset(); });
$('view-follow').addEventListener('click', () => setView('follow'));
$('view-earth').addEventListener('click', () => setView('earth'));
function setView(m) {
  viewMode = m; userZoom = null;
  $('view-follow').classList.toggle('on', m === 'follow');
  $('view-earth').classList.toggle('on', m === 'earth');
}
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  userZoom = currentScale() * Math.exp(-e.deltaY * 0.0015);
}, { passive: false });
// Freie Kamera: mit gedrückter Maus verschieben
let panX = 0, panY = 0, drag = null;
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX - panX, y: e.clientY - panY }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => { if (drag) { panX = e.clientX - drag.x; panY = e.clientY - drag.y; } });
canvas.addEventListener('pointerup', () => { drag = null; });

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'number') return;
  if (e.key === ' ') { rocket.throttle = 1; e.preventDefault(); }
  if (e.key === 'x' || e.key === 'X') { rocket.throttle = 0; rocket.retro = false; }
  if (e.key === 'r' || e.key === 'R') toggleRetro();
  if (e.key === 'z' || e.key === 'Z') rocket.throttle = 1;
  if (e.key === 's' || e.key === 'S') separate(rocket);
  if (e.key === '.') setWarp(WARPS[Math.min(WARPS.length - 1, WARPS.indexOf(warp) + 1)]);
  if (e.key === ',') setWarp(WARPS[Math.max(0, WARPS.indexOf(warp) - 1)]);
  if (e.key.startsWith('Arrow')) { keys.add(e.key); e.preventDefault(); }
});
addEventListener('keyup', (e) => keys.delete(e.key));

function handleHeldKeys(frameDt) {
  if (keys.has('ArrowUp')) rocket.throttle = Math.min(1, rocket.throttle + frameDt * 0.5);
  if (keys.has('ArrowDown')) rocket.throttle = Math.max(0, rocket.throttle - frameDt * 0.5);
  if (keys.has('ArrowLeft')) rocket.pitch = Math.min(90, rocket.pitch + frameDt * 20);
  if (keys.has('ArrowRight')) rocket.pitch = Math.max(-30, rocket.pitch - frameDt * 20);
}

// ---------- Simulation ----------
function simulate(frameDt) {
  const auto = $('auto').checked;
  // Spurpunkte innerhalb der Teilschritte setzen, nicht nur einmal pro Bild: Bei 50.000× liegen
  // sonst 800 s zwischen zwei Punkten und die gerade Verbindung schneidet durch die Erde.
  const every = warp > 500 ? 30 : TRACK_EVERY;
  advance(rocket, frameDt * warp, auto ? (r) => autopilot(r) : null, (r) => {
    if (r.state === 'flying' && r.t - lastTrackT >= every) {
      track.push([r.x, r.y, r.earthAngle, r.mission]); // mit Erdwinkel, für die bodenfeste Spur
      lastTrackT = r.t;
    }
  });
  if (track.length > 20000) track.splice(0, track.length - 20000);
  if (rocket.retro && totalFuel(rocket) <= 0) { rocket.retro = false; rocket.throttle = 0; }
  // Auf der Rampe dreht die Rakete mit der Erde mit. Die Flugspur beginnt erst beim Abheben,
  // sonst würde sie eine Sehne quer durch den Boden zum alten Startpunkt ziehen.
  if (rocket.state === 'ready') track = [[rocket.x, rocket.y, rocket.earthAngle]];
  brakeForReentry();
}

// Zeitraffer automatisch bremsen, wenn etwas in die dichte Luft sinkt, damit man es sieht
function brakeForReentry() {
  let limit = Infinity;
  for (const b of [rocket, ...rocket.debris]) {
    if (b.state !== 'flying') continue;
    const o = orbitOf(b), alt = altitude(b);
    if (o.vRadial >= 0 || o.periAlt > ORBIT_MIN_ALT) continue; // steigt oder bleibt sicher im Orbit
    if (alt < 130) limit = Math.min(limit, 25);
    else if (alt < 300) limit = Math.min(limit, 500);
  }
  if (warp > limit) { setWarp(limit); flash = 'Zeitraffer gebremst: Wiedereintritt'; flashUntil = performance.now() + 4000; }
}
let flash = '', flashUntil = 0;

// Land oder Meer am Äquator: Schnittpunkte der Küstenlinien mit dem Äquator (Natural Earth 1:110m)
let equatorLand = null;
fetch('vendor/world-110m.json').then((res) => res.json()).then((world) => {
  const xs = [];
  for (const line of world.coast) {
    for (let i = 1; i < line.length; i++) {
      const [x1, y1] = line[i - 1], [x2, y2] = line[i];
      if ((y1 > 0) !== (y2 > 0) && Math.abs(x2 - x1) < 180) xs.push(x1 + ((0 - y1) * (x2 - x1)) / (y2 - y1));
    }
  }
  xs.sort((a, b) => a - b);
  equatorLand = [];
  for (let i = 0; i + 1 < xs.length; i += 2) equatorLand.push([xs[i], xs[i + 1]]); // abwechselnd Land/Meer
}).catch(() => { equatorLand = null; });
const surfaceAt = (lon) => (!equatorLand ? '' : equatorLand.some(([a, b]) => lon >= a && lon <= b) ? 'an Land' : 'im Meer');
const fmtLon = (lon) => `${nf(Math.abs(lon), 1)}° ${lon < 0 ? 'W' : 'O'}`;

// ---------- Ansicht ----------
let W = 0, H = 0, dpr = 1;
function resize() {
  dpr = devicePixelRatio || 1;
  W = innerWidth; H = innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
}
addEventListener('resize', resize);

function autoScale() {
  if (viewMode === 'earth') {
    const o = rocket.state === 'flying' ? orbitOf(rocket) : null;
    const far = o && Number.isFinite(o.apoAlt) ? Math.min(o.apoAlt, 5 * R_EARTH) : rocket.maxAlt;
    return Math.min(W, H) / 2 / ((R_EARTH + Math.max(far, 300)) * 1.15);
  }
  // Rakete folgen: Sichtfeld wächst mit der Höhe, damit Erdkrümmung und Bahn erkennbar werden
  return Math.min(W, H) / (altitude(rocket) * 3 + 40);
}
const currentScale = () => userZoom ?? autoScale();

// Welt (km, ECI-Ebene) -> Bildschirm (px)
function makeTransform() {
  const s = currentScale();
  let cx = 0, cy = 0, phi = 0;
  if (viewMode === 'follow') {
    cx = rocket.x; cy = rocket.y;
    phi = Math.PI / 2 - Math.atan2(rocket.y, rocket.x); // lokales "oben" zeigt nach oben
  }
  const c = Math.cos(phi), sn = Math.sin(phi);
  const ox = W / 2 + panX, oy = (viewMode === 'follow' ? H * 0.6 : H / 2) + panY;
  return {
    s,
    pt: (x, y) => {
      const dx = x - cx, dy = y - cy;
      return [ox + s * (dx * c - dy * sn), oy - s * (dx * sn + dy * c)];
    },
    dir: (x, y) => [x * c - y * sn, -(x * sn + y * c)], // Richtung ohne Verschiebung
  };
}

const stars = Array.from({ length: 220 }, () => [Math.random(), Math.random(), Math.random() * 1.2 + 0.2]);

function drawPolyline(T, pts) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => { const [sx, sy] = T.pt(x, y); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
  ctx.stroke();
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#05070c'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#8f9bb3';
  for (const [x, y, r] of stars) { ctx.globalAlpha = 0.5; ctx.fillRect(x * W, y * H, r, r); }
  ctx.globalAlpha = 1;

  const T = makeTransform();
  const [ex, ey] = T.pt(0, 0);

  // Atmosphäre bis 100 km nur als Orientierung (wirkt in Schritt 1 noch nicht)
  ctx.fillStyle = 'rgba(80, 140, 255, 0.10)';
  ctx.beginPath(); ctx.arc(ex, ey, (R_EARTH + ORBIT_MIN_ALT) * T.s, 0, 2 * Math.PI); ctx.fill();
  // Erde
  ctx.fillStyle = '#163a5c';
  ctx.beginPath(); ctx.arc(ex, ey, R_EARTH * T.s, 0, 2 * Math.PI); ctx.fill();
  ctx.strokeStyle = '#3d7fb8'; ctx.lineWidth = 1.5; ctx.stroke();
  // 100-km-Linie
  ctx.setLineDash([4, 6]); ctx.strokeStyle = 'rgba(127, 182, 255, 0.35)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(ex, ey, (R_EARTH + ORBIT_MIN_ALT) * T.s, 0, 2 * Math.PI); ctx.stroke();
  ctx.setLineDash([]);

  // Markierungen auf der Erdoberfläche alle 10° Länge: zeigen, dass sich die Erde dreht
  ctx.strokeStyle = 'rgba(127, 182, 255, 0.5)'; ctx.lineWidth = 1;
  const tick = Math.min(12, Math.max(4, 40 * T.s)); // px, kurze Striche nach innen
  for (let i = 0; i < 36; i++) {
    const ang = Math.PI / 2 + rocket.earthAngle + (i * Math.PI) / 18;
    const c = Math.cos(ang), sn = Math.sin(ang);
    const [ax, ay] = T.pt(R_EARTH * c, R_EARTH * sn);
    const [bx, by] = T.pt((R_EARTH - tick / T.s) * c, (R_EARTH - tick / T.s) * sn);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  }

  // Startplatz (dreht mit der Erde)
  const pa = Math.PI / 2 + rocket.earthAngle;
  const [px, py] = T.pt(R_EARTH * Math.cos(pa), R_EARTH * Math.sin(pa));
  ctx.fillStyle = '#ffd166'; ctx.fillRect(px - 3, py - 3, 6, 6);

  // Vorhergesagte Bahn
  if (rocket.state === 'flying') {
    ctx.setLineDash([6, 5]); ctx.lineWidth = 1.2;
    ctx.strokeStyle = inOrbit(rocket) ? 'rgba(120, 230, 150, 0.85)' : 'rgba(255, 255, 255, 0.55)';
    for (const seg of predictPath(rocket)) drawPolyline(T, seg);
    ctx.setLineDash([]);
  }
  // Flugspur
  ctx.strokeStyle = '#ffb86b'; ctx.lineWidth = 1.6;
  // "Rakete folgen": Spur relativ zum Boden (dreht mit der Erde mit), so wie man einen Start
  // von der Rampe aus sieht. "Ganze Erde": raumfest, passend zur gestrichelten Kepler-Bahn.
  let pts = track;
  if (viewMode === 'follow') {
    // nur die letzten 45 Minuten, sonst kreuzen sich nach vielen Umläufen die Bodenspuren
    pts = track.filter((p) => !(p[3] < rocket.mission - 2700)).map(([x, y, ang]) => {
      const d = rocket.earthAngle - ang, c = Math.cos(d), sn = Math.sin(d);
      return [x * c - y * sn, x * sn + y * c];
    });
  }
  drawPolyline(T, [...pts, [rocket.x, rocket.y]]);

  // Abgeworfene Stufen
  for (const d of rocket.debris) {
    if (d.state !== 'flying') continue;
    const [dx, dy] = T.pt(d.x, d.y);
    ctx.fillStyle = '#8f9bb3'; ctx.fillRect(dx - 2.5, dy - 2.5, 5, 5);
    ctx.font = '11px system-ui'; ctx.textAlign = 'left'; ctx.fillText(d.name, dx + 6, dy + 4);
  }

  // Rakete (Symbol, nicht maßstäblich)
  const [rx, ry] = T.pt(rocket.x, rocket.y);
  const { dx, dy } = thrustDirection(rocket);
  let [fx, fy] = T.dir(dx, dy); const fl = Math.hypot(fx, fy); fx /= fl; fy /= fl;
  const nx = -fy, ny = fx;
  if (thrustAccel(rocket) > 0 && rocket.state !== 'crashed') {
    const len = 8 + 14 * rocket.throttle;
    ctx.fillStyle = '#ff8c42';
    ctx.beginPath();
    ctx.moveTo(rx - fx * 6 + nx * 3, ry - fy * 6 + ny * 3);
    ctx.lineTo(rx - fx * (6 + len), ry - fy * (6 + len));
    ctx.lineTo(rx - fx * 6 - nx * 3, ry - fy * 6 - ny * 3);
    ctx.fill();
  }
  ctx.fillStyle = rocket.state === 'crashed' ? '#ff4d6d' : '#ffffff';
  ctx.beginPath();
  ctx.moveTo(rx + fx * 10, ry + fy * 10);
  ctx.lineTo(rx - fx * 6 + nx * 4, ry - fy * 6 + ny * 4);
  ctx.lineTo(rx - fx * 6 - nx * 4, ry - fy * 6 - ny * 4);
  ctx.closePath(); ctx.fill();

  // Maßstab
  const kmPerBar = niceKm(120 / T.s);
  ctx.strokeStyle = '#8f9bb3'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(W - 20 - kmPerBar * T.s, H - 20); ctx.lineTo(W - 20, H - 20); ctx.stroke();
  ctx.fillStyle = '#8f9bb3'; ctx.font = '11px system-ui'; ctx.textAlign = 'right';
  ctx.fillText(`${nf(kmPerBar, kmPerBar < 1 ? 1 : 0)} km`, W - 20, H - 26);
}

function niceKm(x) {
  const p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return (m < 2 ? 1 : m < 5 ? 2 : 5) * p;
}

// ---------- Anzeige ----------
function fmtTime(s) {
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60, sec = Math.floor(s % 60);
  return `T+ ${d ? d + ' d ' : ''}${h || d ? h + ':' : ''}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

// Was mit Rakete und Stufen passiert ist: Wiedereintritt und Aufschlag
function eventLines() {
  const out = [];
  const bodies = [{ b: rocket, name: rocket.stage < rocket.stages.length ? 'Rakete' : 'Nutzlast', t0: 0 },
    ...rocket.debris.map((d) => ({ b: d, name: d.name, t0: d.t0 }))];
  for (const { b, name, t0 } of bodies) {
    if (b.impact) {
      out.push(`${name}: ${b.reentry ? `Wiedereintritt ${fmtTime(t0 + b.reentry.t)}, Reste aufgeschlagen` : 'aufgeschlagen'} bei ${fmtLon(b.impact.lon)} ${surfaceAt(b.impact.lon)} (${nf(b.impact.speed * 1000, 0)} m/s, max. ${nf(b.maxDecel * 1000 / G0, 1)} g)`);
    } else if (b.reentry && b.state === 'flying') {
      out.push(`${name}: im Wiedereintritt seit ${fmtTime(t0 + b.reentry.t)}, Höhe ${nf(altitude(b), 0)} km`);
    } else if (b !== rocket && b.state === 'flying' && orbitOf(b).periAlt > ORBIT_MIN_ALT) {
      out.push(`${name}: im Orbit ${nf(orbitOf(b).periAlt, 0)} × ${nf(orbitOf(b).apoAlt, 0)} km, sinkt durch Restluft`);
    }
  }
  return out;
}
const fmtAlt = (km) => (Number.isFinite(km) ? `${nf(km, km < 10 ? 2 : 1)} km` : '∞ (Fluchtbahn)');

function updatePanel() {
  const r = rocket, o = orbitOf(r), flying = r.state === 'flying';
  $('t-time').textContent = fmtTime(r.mission);
  const ev = eventLines();
  $('events').replaceChildren(...ev.map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  $('events').style.display = ev.length ? '' : 'none';
  $('flash').textContent = performance.now() < flashUntil ? flash : '';
  $('retro').classList.toggle('on', !!r.retro);
  $('retro').disabled = r.state !== 'flying' || totalFuel(r) <= 0;
  $('t-alt').textContent = fmtAlt(Math.max(0, altitude(r)));
  $('t-v').textContent = `${nf(speed(r), 3)} km/s`;
  $('t-vair').textContent = `${nf(Math.hypot(...airVelocity(r)), 3)} km/s`;
  $('t-q').textContent = r.options.drag ? `${nf(r.q / 1000, 1)} kPa` : 'aus';
  $('t-maxq').textContent = r.options.drag ? `${nf(r.maxQ / 1000, 1)} kPa` : '–';
  $('t-dloss').textContent = `${nf(r.dragLoss * 1000, 0)} m/s`;
  $('t-gloss').textContent = `${nf(r.gravLoss * 1000, 0)} m/s`;
  $('t-vr').textContent = `${nf(o.vRadial, 3)} km/s`;
  $('t-vh').textContent = `${nf(o.vHoriz, 3)} km/s`;
  $('t-acc').textContent = `${nf(thrustAccel(r) * 1000 / G0, 2)} g`;
  $('t-mass').textContent = `${nf(mass(r), 0)} kg`;
  const st = currentStage(r);
  $('t-stage').textContent = st ? `Stufe ${r.stage + 1} von ${r.stages.length}` : 'nur Nutzlast';
  const fuelPct = st && st.fuelMass > 0 ? (st.fuel / st.fuelMass) * 100 : 0;
  $('t-fuel').textContent = st ? `${nf(st.fuel, 0)} kg (gesamt ${nf(totalFuel(r), 0)} kg)` : '';
  $('fuel-bar').style.width = `${fuelPct}%`;
  $('stage-sep').disabled = !st || r.state !== 'flying';
  $('stage-sep').textContent = r.stage >= r.stages.length - 1 ? 'Nutzlast absetzen' : 'Stufe abwerfen';
  $('t-apo').textContent = flying ? fmtAlt(o.apoAlt) : '–';
  $('t-peri').textContent = flying ? (o.periAlt < 0 ? 'unter dem Boden' : fmtAlt(o.periAlt)) : '–';
  $('t-period').textContent = flying && inOrbit(r) ? `${nf(o.period / 60, 1)} min` : '–';

  let text = r.options.rotation ? 'Bereit auf der Startrampe (dreht mit der Erde)' : 'Bereit auf der Startrampe', cls = '';
  if (r.state === 'ready' && r.throttle > 0) text = totalFuel(r) > 0 ? 'Schub zu schwach zum Abheben' : 'Kein Treibstoff';
  if (flying) {
    if (inOrbit(r)) {
      text = `Orbit erreicht: ${nf(o.periAlt, 0)} × ${nf(o.apoAlt, 0)} km`; cls = 'ok';
      if (r.options.drag && o.periAlt < 150) text += ' (Restluft bremst, Bahn sinkt langsam)';
      const junk = r.debris.filter((d) => d.state === 'flying' && orbitOf(d).periAlt > ORBIT_MIN_ALT).length;
      if (junk) text += ` · ${junk} abgeworfene Stufe${junk > 1 ? 'n' : ''} bleibt als Weltraumschrott im Orbit`;
    }
    else if (!Number.isFinite(o.apoAlt)) { text = 'Fluchtbahn: verlässt die Erde'; cls = 'ok'; }
    else if (st && st.fuel <= 0 && r.stage < r.stages.length - 1) text = 'Stufe leer: abwerfen (S)';
    else if (totalFuel(r) <= 0) text = 'Treibstoff leer, fällt zurück';
    else text = 'Im Flug (noch suborbital)';
  }
  if (r.state === 'crashed') {
    text = r.impact && r.maxAlt > ORBIT_MIN_ALT && r.reentry
      ? `Wieder eingetreten, Reste bei ${fmtLon(r.impact.lon)} ${surfaceAt(r.impact.lon)}`
      : `Aufgeschlagen (max. ${nf(r.maxAlt, 0)} km hoch)`;
    cls = 'bad';
  }
  if (r.retro && r.state === 'flying') text = 'Bremszündung: Schub gegen die Flugrichtung · ' + text;
  if ($('auto').checked && r.ap && r.state !== 'crashed') {
    text += ` · Autopilot: ${{ ascent: 'Aufstieg', coast: 'Gleiten zur Apoapsis', circularize: 'Kreisbahn', done: 'fertig' }[r.ap]}`;
  }
  $('status').textContent = text;
  $('status').className = cls;

  // Regler zeigen, was die Rakete gerade macht (Tasten, Autopilot)
  if (document.activeElement !== $('throttle')) $('throttle').value = Math.round(r.throttle * 100);
  if (document.activeElement !== $('pitch')) $('pitch').value = r.pitch;
  $('throttle-v').textContent = `${Math.round(r.throttle * 100)} %`;
  $('pitch-v').textContent = `${nf(r.pitch, 1)}°`;
  const locked = r.state !== 'ready' || r.stages[0].fuel < r.stages[0].fuelMass;
  for (const id of PARAM_IDS) $(id).disabled = locked;
  for (const el of $('stages').querySelectorAll('input')) el.disabled = locked;
}

// ---------- Schleife ----------
let last = performance.now();
function frame(now) {
  const frameDt = Math.min(0.1, (now - last) / 1000);
  last = now;
  handleHeldKeys(frameDt);
  simulate(frameDt);
  draw();
  updatePanel();
  requestAnimationFrame(frame);
}

resize();
reset();
requestAnimationFrame(frame);
