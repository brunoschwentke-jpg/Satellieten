// Raketensimulator, Schritt 1: Oberfläche und Zeichnen. Die Physik steckt in rocket-sim.js.
import {
  R_EARTH, G0, DEFAULT_ROCKET, DEFAULT_OPTIONS, ORBIT_MIN_ALT, createRocket, step, autopilot, orbitOf,
  predictPath, altitude, speed, mass, thrustAccel, thrustDirection, inOrbit, airVelocity,
} from './rocket-sim.js';

const DT = 0.05;                 // s, Physik-Zeitschritt
const WARPS = [1, 5, 25, 100, 500];
const TRACK_EVERY = 1;           // s Simulationszeit zwischen zwei Punkten der Flugspur

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d');
const nf = (x, d = 1) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });

let params = { ...DEFAULT_ROCKET };
let options = { ...DEFAULT_OPTIONS };
const PARAM_IDS = ['p-dry', 'p-fuel', 'p-thrust', 'p-isp', 'p-diameter', 'p-cd', 'o-drag', 'o-rotation'];
let rocket, track, lastTrackT, warp = 1, viewMode = 'follow', userZoom = null;
const keys = new Set();

// ---------- Zustand ----------
function reset() {
  rocket = createRocket(params, options);
  track = [[rocket.x, rocket.y]];
  lastTrackT = 0;
  userZoom = null;
  setWarp(1);
  syncInputs();
}

function readParams() {
  const num = (id, fallback) => { const v = parseFloat($(id).value); return Number.isFinite(v) && v > 0 ? v : fallback; };
  params = {
    dryMass: num('p-dry', DEFAULT_ROCKET.dryMass),
    fuelMass: Math.max(0, parseFloat($('p-fuel').value) || 0),
    thrust: num('p-thrust', DEFAULT_ROCKET.thrust),
    isp: num('p-isp', DEFAULT_ROCKET.isp),
    diameter: num('p-diameter', DEFAULT_ROCKET.diameter),
    cd: Math.max(0, parseFloat($('p-cd').value) || 0),
  };
  options = { drag: $('o-drag').checked, rotation: $('o-rotation').checked };
  reset();
}

function syncInputs() {
  $('p-dry').value = params.dryMass;
  $('p-fuel').value = params.fuelMass;
  $('p-thrust').value = params.thrust;
  $('p-isp').value = params.isp;
  $('p-diameter').value = params.diameter;
  $('p-cd').value = params.cd;
  $('o-drag').checked = options.drag;
  $('o-rotation').checked = options.rotation;
  const m0 = params.dryMass + params.fuelMass;
  const dv = params.isp * G0 * Math.log(m0 / params.dryMass) / 1000;
  const twr = params.thrust * 1000 / (m0 * G0);
  $('dv').textContent = `Δv ${nf(dv, 2)} km/s · Schub/Gewicht ${nf(twr, 2)}`;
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
for (const id of PARAM_IDS) $(id).addEventListener('change', readParams);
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

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'number') return;
  if (e.key === ' ') { rocket.throttle = 1; e.preventDefault(); }
  if (e.key === 'x' || e.key === 'X') rocket.throttle = 0;
  if (e.key === 'z' || e.key === 'Z') rocket.throttle = 1;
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
  const simDt = frameDt * warp;
  const n = Math.min(5000, Math.ceil(simDt / DT));
  const auto = $('auto').checked;
  for (let i = 0; i < n; i++) {
    if (auto && rocket.state !== 'crashed') autopilot(rocket);
    step(rocket, simDt / n);
    if (rocket.state === 'flying' && rocket.t - lastTrackT >= TRACK_EVERY) {
      track.push([rocket.x, rocket.y]);
      lastTrackT = rocket.t;
      if (track.length > 20000) track.splice(0, track.length - 20000);
    }
  }
}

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
  const ox = W / 2, oy = viewMode === 'follow' ? H * 0.6 : H / 2;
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
  drawPolyline(T, [...track, [rocket.x, rocket.y]]);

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
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = Math.floor(s % 60);
  return `T+ ${h ? h + ':' : ''}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
const fmtAlt = (km) => (Number.isFinite(km) ? `${nf(km, km < 10 ? 2 : 1)} km` : '∞ (Fluchtbahn)');

function updatePanel() {
  const r = rocket, o = orbitOf(r), flying = r.state === 'flying';
  $('t-time').textContent = fmtTime(r.t);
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
  const fuelPct = r.fuelMass > 0 ? (r.fuel / r.fuelMass) * 100 : 0;
  $('t-fuel').textContent = `${nf(r.fuel, 0)} kg`;
  $('fuel-bar').style.width = `${fuelPct}%`;
  $('t-apo').textContent = flying ? fmtAlt(o.apoAlt) : '–';
  $('t-peri').textContent = flying ? (o.periAlt < 0 ? 'unter dem Boden' : fmtAlt(o.periAlt)) : '–';
  $('t-period').textContent = flying && inOrbit(r) ? `${nf(o.period / 60, 1)} min` : '–';

  let text = 'Bereit auf der Startrampe', cls = '';
  if (r.state === 'ready' && r.throttle > 0) text = r.fuel > 0 ? 'Schub zu schwach zum Abheben' : 'Kein Treibstoff';
  if (flying) {
    if (inOrbit(r)) {
      text = `Orbit erreicht: ${nf(o.periAlt, 0)} × ${nf(o.apoAlt, 0)} km`; cls = 'ok';
      if (r.options.drag && o.periAlt < 150) text += ' (Restluft bremst, Bahn sinkt langsam)';
    }
    else if (!Number.isFinite(o.apoAlt)) { text = 'Fluchtbahn: verlässt die Erde'; cls = 'ok'; }
    else if (r.fuel <= 0) text = 'Treibstoff leer, fällt zurück';
    else text = 'Im Flug (noch suborbital)';
  }
  if (r.state === 'crashed') { text = `Aufgeschlagen (max. ${nf(r.maxAlt, 0)} km hoch)`; cls = 'bad'; }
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
  const locked = r.state !== 'ready' || r.fuel < r.fuelMass;
  for (const id of PARAM_IDS) $(id).disabled = locked;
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
