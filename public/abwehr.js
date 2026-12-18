// Ballistische Flugbahn: Oberfläche und Zeichnen. Physik in ballistic-sim.js / rocket-sim.js.
import { R_EARTH, G0, predictPath, altitude, speed } from './rocket-sim.js';
import { DEFAULT_BALLISTIC, createBallistic, stepBallistic, groundRange, vacuumPrediction, simulateToImpact } from './ballistic-sim.js';

const DT = 0.05;                    // s, Physik-Zeitschritt
const WARPS = [1, 5, 25, 100];
const $ = (id) => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d');
const nf = (x, d = 1) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });

let params = { ...DEFAULT_BALLISTIC }, drag = true;
let body, track, launched, warp = 25, userZoom = null, kepler, forecast, vacuumPath;

// ---------- Zustand ----------
function reset() {
  body = createBallistic(params, { drag });
  track = [[body.x, body.y]];
  launched = false;
  userZoom = null;
  kepler = vacuumPrediction(params);
  forecast = simulateToImpact(params, { drag });
  vacuumPath = predictPath(createBallistic(params, { drag: false }), 720);
  syncInputs();
}

function readParams() {
  const num = (el, fallback, min) => { const v = parseFloat(el.value); return Number.isFinite(v) && v >= min ? v : fallback; };
  params = {
    speed: Number($('speed').value), angle: Number($('angle').value), burnoutAlt: Number($('alt').value),
    mass: num($('p-mass'), DEFAULT_BALLISTIC.mass, 1),
    diameter: num($('p-diameter'), DEFAULT_BALLISTIC.diameter, 0.05),
    cd: num($('p-cd'), DEFAULT_BALLISTIC.cd, 0),
  };
  drag = $('o-drag').checked;
  reset();
}

function syncInputs() {
  $('speed').value = params.speed; $('angle').value = params.angle; $('alt').value = params.burnoutAlt;
  $('p-mass').value = params.mass; $('p-diameter').value = params.diameter; $('p-cd').value = params.cd;
  $('o-drag').checked = drag;
  $('v-speed').textContent = `${nf(params.speed, 2)} km/s`;
  $('v-angle').textContent = `${nf(params.angle, 1)}°`;
  $('v-alt').textContent = `${nf(params.burnoutAlt, 0)} km`;
  const area = Math.PI * (params.diameter / 2) ** 2;
  const beta = params.cd > 0 ? params.mass / (params.cd * area) : Infinity;
  $('beta').textContent = `Ballistischer Koeffizient m/(c_w·A) = ${Number.isFinite(beta) ? nf(beta, 0) : '∞'} kg/m². ` +
    'Je größer, desto weniger bremst die Luft.';
}

for (const w of WARPS) {
  const b = document.createElement('button');
  b.textContent = `${w}×`; b.dataset.w = w;
  b.addEventListener('click', () => setWarp(w));
  $('warp').append(b);
}
function setWarp(w) {
  warp = w;
  for (const b of $('warp').children) b.classList.toggle('on', Number(b.dataset.w) === w);
}
$('launch').addEventListener('click', () => { if (body.state !== 'crashed') launched = true; });
$('reset').addEventListener('click', reset);
$('defaults').addEventListener('click', () => { params = { ...DEFAULT_BALLISTIC }; drag = true; reset(); });
for (const id of ['speed', 'angle', 'alt']) $(id).addEventListener('input', readParams);
for (const id of ['p-mass', 'p-diameter', 'p-cd', 'o-drag']) $(id).addEventListener('change', readParams);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  userZoom = currentView().s * Math.exp(-e.deltaY * 0.0015);
}, { passive: false });
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'number') return;
  if (e.key === ' ') { $('launch').click(); e.preventDefault(); }
});

// ---------- Simulation ----------
function simulate(frameDt) {
  if (!launched || body.state === 'crashed') return;
  const simDt = frameDt * warp;
  const n = Math.max(1, Math.ceil(simDt / DT));
  for (let i = 0; i < n && body.state !== 'crashed'; i++) stepBallistic(body, simDt / n);
  track.push([body.x, body.y]);
}

// ---------- Ansicht ----------
let W = 0, H = 0, dpr = 1;
function resize() {
  dpr = devicePixelRatio || 1;
  W = innerWidth; H = innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
}
addEventListener('resize', resize);

// Ausschnitt so wählen, dass die ganze Flugbahn plus etwas Erde zu sehen ist
function currentView() {
  const pts = [[0, R_EARTH], ...vacuumPath.flat(), ...track];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const pad = 0.15 * Math.max(x1 - x0, y1 - y0, 400);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  // Platz zwischen den Panels links (ca. 310 px) und rechts (ca. 270 px), wenn das Fenster breit genug ist
  const left = W > 1000 ? 320 : 20, right = W > 1000 ? 280 : 20;
  const s = Math.min((W - left - right) / (x1 - x0 + 2 * pad), (H - 60) / (y1 - y0 + 2 * pad));
  return { s: userZoom ?? s, cx, cy, ox: left + (W - left - right) / 2 };
}

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#05070c'; ctx.fillRect(0, 0, W, H);
  const { s, cx, cy, ox } = currentView();
  // x gespiegelt, damit der Flug nach Osten (gegen den Uhrzeigersinn) auf dem Bildschirm von links nach rechts läuft
  const pt = (x, y) => [ox - s * (x - cx), H / 2 - s * (y - cy)];
  const line = (pts) => { ctx.beginPath(); pts.forEach(([x, y], i) => { const [a, b] = pt(x, y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.stroke(); };
  const [ex, ey] = pt(0, 0);

  // Atmosphäre (bis 100 km angedeutet) und Erde
  ctx.fillStyle = 'rgba(80, 140, 255, 0.10)';
  ctx.beginPath(); ctx.arc(ex, ey, (R_EARTH + 100) * s, 0, 2 * Math.PI); ctx.fill();
  ctx.fillStyle = '#163a5c';
  ctx.beginPath(); ctx.arc(ex, ey, R_EARTH * s, 0, 2 * Math.PI); ctx.fill();
  ctx.strokeStyle = '#3d7fb8'; ctx.lineWidth = 1.5; ctx.stroke();

  // Bodenpunkt unter dem Brennschluss
  const [px, py] = pt(0, R_EARTH);
  ctx.fillStyle = '#ffd166'; ctx.fillRect(px - 3, py - 3, 6, 6);
  ctx.font = '11px system-ui'; ctx.textAlign = 'center'; ctx.fillText('Start', px, py + 16);

  // Kepler-Bahn ohne Luft
  ctx.setLineDash([6, 5]); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
  for (const seg of vacuumPath) line(seg);
  ctx.setLineDash([]);

  // Flugspur und Körper
  ctx.strokeStyle = '#ffb86b'; ctx.lineWidth = 1.8;
  line([...track, [body.x, body.y]]);
  const [bx, by] = pt(body.x, body.y);
  ctx.fillStyle = body.state === 'crashed' ? '#ff4d6d' : '#ffffff';
  ctx.beginPath(); ctx.arc(bx, by, 4, 0, 2 * Math.PI); ctx.fill();

  // Maßstab
  const kmPerBar = niceKm(120 / s);
  ctx.strokeStyle = '#8f9bb3'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(W - 20 - kmPerBar * s, H - 20); ctx.lineTo(W - 20, H - 20); ctx.stroke();
  ctx.fillStyle = '#8f9bb3'; ctx.textAlign = 'right';
  ctx.fillText(`${nf(kmPerBar, 0)} km`, W - 20, H - 26);
}
function niceKm(x) {
  const p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return (m < 2 ? 1 : m < 5 ? 2 : 5) * p;
}

// ---------- Anzeige ----------
const fmtTime = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')} min`;
const fmtKm = (km) => (Number.isFinite(km) ? `${nf(km, 0)} km` : '–');
const gOf = (a) => `${nf(a * 1000 / G0, 1)} g`;

function updatePanel() {
  const b = body;
  $('t-time').textContent = fmtTime(b.t);
  $('t-alt').textContent = `${nf(Math.max(0, altitude(b)), 1)} km`;
  $('t-v').textContent = b.state === 'crashed' ? '0 km/s' : `${nf(speed(b), 3)} km/s`;
  $('t-range').textContent = fmtKm(groundRange(b));
  $('t-decel').textContent = drag ? gOf(b.state === 'crashed' ? 0 : b.decel) : 'aus';
  $('t-q').textContent = drag ? `${nf(b.q / 1000, 1)} kPa` : 'aus';

  const f = forecast, fb = f.body, ok = fb.state === 'crashed';
  $('r-src').textContent = drag ? '(mit Luft, vorausgerechnet)' : '(ohne Luft, vorausgerechnet)';
  $('r-apo').textContent = fmtKm(fb.maxAlt);
  $('r-range').textContent = ok ? fmtKm(f.range) : 'kein Aufschlag';
  $('r-time').textContent = ok ? fmtTime(f.time) : '–';
  $('r-vre').textContent = fb.maxSpeedReentry ? `${nf(fb.maxSpeedReentry, 2)} km/s` : '–';
  $('r-vimp').textContent = ok ? `${nf(f.impactSpeed, 2)} km/s` : '–';
  $('r-decel').textContent = drag ? gOf(fb.maxDecel) : '–';
  $('r-q').textContent = drag ? `${nf(fb.maxQ / 1e6, 2)} MPa` : '–';
  $('k-apo').textContent = fmtKm(kepler.apoAlt);
  $('k-range').textContent = kepler.orbit ? 'Orbit, kein Aufschlag' : fmtKm(kepler.range);
  $('k-time').textContent = kepler.orbit ? '–' : fmtTime(kepler.time);

  let text = 'Bereit', cls = '';
  if (kepler.orbit) text = 'Bahn geht um die Erde herum: zu schnell für eine ballistische Bahn';
  if (launched && b.state === 'flying') {
    text = b.x * b.vx + b.y * b.vy >= 0 ? 'Steigt' : (altitude(b) < 120 ? 'Wiedereintritt' : 'Fällt');
  }
  if (b.state === 'crashed') {
    text = `Aufschlag nach ${fmtKm(groundRange(b))} und ${fmtTime(b.t)}`; cls = 'bad';
  }
  $('status').textContent = text; $('status').className = cls;
  $('launch').disabled = launched;
}

// ---------- Schleife ----------
let last = performance.now();
function frame(now) {
  const frameDt = Math.min(0.1, (now - last) / 1000);
  last = now;
  simulate(frameDt);
  draw();
  updatePanel();
  requestAnimationFrame(frame);
}
resize();
setWarp(warp);
reset();
requestAnimationFrame(frame);
