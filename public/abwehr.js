// Ballistische Flugbahn: Oberfläche und Zeichnen. Physik in ballistic-sim.js / rocket-sim.js.
import { R_EARTH, G0, predictPath, altitude, speed } from './rocket-sim.js';
import {
  DEFAULT_BALLISTIC, DEFAULT_INTERCEPTOR, createBallistic, groundRange, vacuumPrediction, simulateToImpact,
  createEngagement, stepEngagement, runEngagement, scanLaunchTimes,
} from './ballistic-sim.js';

const DT = 0.05;                    // s, Physik-Zeitschritt
const WARPS = [1, 5, 25, 100];
const $ = (id) => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d');
const nf = (x, d = 1) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });

let params = { ...DEFAULT_BALLISTIC }, drag = true;
let iparams = { ...DEFAULT_INTERCEPTOR }, interOn = true;
let eng, body, track, itrack, launched, warp = 25, userZoom = null, kepler, forecast, vacuumPath, engForecast, scan = [];
const activeInter = () => (interOn ? iparams : null);
let mode = '2d', view3d = null; // 3D-Modul wird erst bei Bedarf geladen (three.js)
const sitePos = () => { const a = Math.PI / 2 + iparams.siteRange / R_EARTH; return [R_EARTH * Math.cos(a), R_EARTH * Math.sin(a)]; };

// ---------- Zustand ----------
function reset() {
  eng = createEngagement(params, activeInter(), { drag });
  body = eng.threat;
  track = [[body.x, body.y]];
  itrack = [];
  launched = false;
  userZoom = null;
  kepler = vacuumPrediction(params);
  forecast = simulateToImpact(params, { drag });
  vacuumPath = predictPath(createBallistic(params, { drag: false }), 720);
  engForecast = interOn ? runEngagement(params, iparams, { drag }) : null;
  if (view3d && mode === '3d') frame3d();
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
  iparams = {
    ...iparams, siteRange: Number($('i-site').value), launchTime: Number($('i-time').value),
    speed: Number($('i-speed').value), angle: Number($('i-angle').value),
  };
  interOn = $('i-on').checked;
  reset();
}
// Das Diagramm braucht ~60 komplette Durchläufe, darum nur nach dem Loslassen eines Reglers
function updateScan() {
  scan = interOn ? scanLaunchTimes(params, iparams, { drag, n: 60, dt: 0.5 }) : [];
}

function syncInputs() {
  $('speed').value = params.speed; $('angle').value = params.angle; $('alt').value = params.burnoutAlt;
  $('p-mass').value = params.mass; $('p-diameter').value = params.diameter; $('p-cd').value = params.cd;
  $('o-drag').checked = drag;
  $('v-speed').textContent = `${nf(params.speed, 2)} km/s`;
  $('v-angle').textContent = `${nf(params.angle, 1)}°`;
  $('v-alt').textContent = `${nf(params.burnoutAlt, 0)} km`;
  $('i-on').checked = interOn;
  $('i-site').value = iparams.siteRange; $('i-time').value = iparams.launchTime;
  $('i-speed').value = iparams.speed; $('i-angle').value = iparams.angle;
  $('v-isite').textContent = `${nf(iparams.siteRange, 0)} km`;
  $('v-itime').textContent = `${nf(iparams.launchTime, 0)} s`;
  $('v-ispeed').textContent = `${nf(iparams.speed, 2)} km/s`;
  $('v-iangle').textContent = `${nf(iparams.angle, 1)}°`;
  $('v-ihit').textContent = `${nf(iparams.hitRadius, 1)} km (fiktiv)`;
  for (const id of ['i-site', 'i-time', 'i-speed', 'i-angle']) $(id).disabled = !interOn;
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
$('defaults').addEventListener('click', () => {
  params = { ...DEFAULT_BALLISTIC }; iparams = { ...DEFAULT_INTERCEPTOR }; drag = true; interOn = true;
  reset(); updateScan();
});
for (const id of ['speed', 'angle', 'alt', 'i-site', 'i-time', 'i-speed', 'i-angle']) {
  $(id).addEventListener('input', readParams);
  if (id !== 'i-time') $(id).addEventListener('change', updateScan); // Startzeit ändert das Diagramm nicht
}
for (const id of ['p-mass', 'p-diameter', 'p-cd', 'o-drag', 'i-on']) $(id).addEventListener('change', () => { readParams(); updateScan(); });
async function setMode(m) {
  mode = m;
  $('mode-2d').classList.toggle('on', m === '2d');
  $('mode-3d').classList.toggle('on', m === '3d');
  canvas.style.display = m === '2d' ? 'block' : 'none';
  $('view3d').style.display = m === '3d' ? 'block' : 'none';
  if (m === '3d' && !view3d) {
    view3d = await import('./abwehr3d.js');
    view3d.init($('view3d'));
  }
  if (m === '3d') frame3d();
}
function frame3d() {
  const pts = [[0, R_EARTH], ...vacuumPath.flat()];
  if (interOn) pts.push(sitePos());
  view3d.frameView(pts);
}
$('mode-2d').addEventListener('click', () => setMode('2d'));
$('mode-3d').addEventListener('click', () => setMode('3d'));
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
  if (!launched || eng.done) return;
  const simDt = frameDt * warp;
  const n = Math.max(1, Math.ceil(simDt / DT));
  for (let i = 0; i < n && !eng.done; i++) stepEngagement(eng, simDt / n);
  if (body.state === 'flying') track.push([body.x, body.y]);
  if (eng.inter && eng.inter.state === 'flying') itrack.push([eng.inter.x, eng.inter.y]);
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
  const pts = [[0, R_EARTH], ...vacuumPath.flat(), ...track, ...itrack];
  if (interOn) { const a = Math.PI / 2 + iparams.siteRange / R_EARTH; pts.push([R_EARTH * Math.cos(a), R_EARTH * Math.sin(a)]); }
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

  // Abfangkörper: Standort, Spur, Körper
  if (interOn) {
    const a = Math.PI / 2 + iparams.siteRange / R_EARTH;
    const [sx, sy] = pt(R_EARTH * Math.cos(a), R_EARTH * Math.sin(a));
    ctx.fillStyle = '#7fd1ff'; ctx.fillRect(sx - 3, sy - 3, 6, 6);
    ctx.textAlign = 'center'; ctx.fillText('Abfang', sx, sy + 16);
    const I = eng.inter;
    if (I) {
      ctx.strokeStyle = '#7fd1ff'; ctx.lineWidth = 1.6;
      line([...itrack, [I.x, I.y]]);
      const [ix, iy] = pt(I.x, I.y);
      ctx.fillStyle = I.state === 'crashed' ? '#ff4d6d' : '#7fd1ff';
      ctx.beginPath(); ctx.arc(ix, iy, 3.5, 0, 2 * Math.PI); ctx.fill();
    }
    // Engste Annäherung markieren (nach dem Flug, oder sobald sie feststeht)
    const b = eng.best;
    if (Number.isFinite(b.d) && (eng.done || eng.hit)) {
      const [cx2, cy2] = pt(b.x, b.y);
      ctx.strokeStyle = eng.hit ? '#78e696' : '#ffd166'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx2, cy2, eng.hit ? 12 : 8, 0, 2 * Math.PI); ctx.stroke();
    }
  }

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

  const ef = engForecast;
  $('e-d').textContent = ef && Number.isFinite(ef.best.d) ? `${nf(ef.best.d, ef.best.d < 10 ? 2 : 0)} km` : '–';
  $('e-t').textContent = ef && ef.best.t !== null ? fmtTime(ef.best.t) : '–';
  $('e-alt').textContent = ef && ef.best.alt !== null ? fmtKm(ef.best.alt) : '–';
  $('e-v').textContent = ef && ef.best.closing !== null ? `${nf(ef.best.closing, 2)} km/s` : '–';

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
    if (interOn) text += ` · Abfangen verfehlt (engster Abstand ${nf(eng.best.d, 1)} km)`;
  }
  if (eng.hit) { text = `Abgefangen in ${fmtKm(eng.best.alt)} Höhe nach ${fmtTime(eng.t)}`; cls = 'ok'; }
  if (!launched && ef) text = ef.hit ? 'Bereit · Vorausrechnung: Treffer' : `Bereit · Vorausrechnung: ${nf(ef.best.d, 1)} km vorbei`;
  $('status').textContent = text; $('status').className = cls;
  $('launch').disabled = launched;
}

// Diagramm: geringster Abstand (km, bis 200 km) über der Startzeit
function drawScan() {
  const c = $('scan'), w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!scan.length) { g.fillStyle = '#8f9bb3'; g.font = '11px system-ui'; g.fillText('Abfangkörper aus', 4, 14); return; }
  const tMax = scan[scan.length - 1][0] || 1, dMax = 200, L = 28, B = 14;
  const X = (t) => L + (w - L - 4) * t / tMax, Y = (d) => 4 + (h - B - 4) * (1 - Math.min(d, dMax) / dMax);
  g.strokeStyle = '#2f3a50'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(L, 4); g.lineTo(L, h - B); g.lineTo(w - 4, h - B); g.stroke();
  g.fillStyle = '#8f9bb3'; g.font = '10px system-ui'; g.textAlign = 'right';
  g.fillText('200', L - 3, 12); g.fillText('0 km', L - 3, h - B);
  g.textAlign = 'center'; g.fillText(`Startzeit 0 … ${nf(tMax, 0)} s`, (L + w) / 2, h - 2);
  g.strokeStyle = '#7fd1ff'; g.lineWidth = 1.4; g.beginPath();
  let pen = false;
  for (const [t, d] of scan) {
    if (!Number.isFinite(d)) { pen = false; continue; }
    pen ? g.lineTo(X(t), Y(d)) : g.moveTo(X(t), Y(d)); pen = true;
  }
  g.stroke();
  g.strokeStyle = '#ffd166'; g.beginPath(); g.moveTo(X(iparams.launchTime), 4); g.lineTo(X(iparams.launchTime), h - B); g.stroke();
}

// ---------- Schleife ----------
let last = performance.now();
function frame(now) {
  const frameDt = Math.min(0.1, (now - last) / 1000);
  last = now;
  simulate(frameDt);
  if (mode === '3d' && view3d) {
    view3d.render({ vacuumPath, track, itrack, threat: body, inter: eng.inter, interOn, sitePos: sitePos(), best: eng.best, hit: eng.hit, done: eng.done });
  } else draw();
  drawScan();
  updatePanel();
  requestAnimationFrame(frame);
}
resize();
setWarp(warp);
reset();
updateScan();
requestAnimationFrame(frame);
