// Wiedereintritts-Vorhersage: lädt die Bahndaten, rechnet im Browser, zeigt Liste und Verlauf.
import { predictReentry, elementsFromOmm, REENTRY_ALT } from './reentry-sim.js';
import { R_EARTH } from './rocket-sim.js';
import { loadMeta } from './orbit-data.js';

const MAX_PERIGEE = 500;  // km: darüber dauert es Jahre, das rechnen wir nicht
const MAX_DAYS = 365;
const HORIZONS = [[30, '30 Tage'], [90, '90 Tage'], [365, '12 Monate']];
const QUALITY = { gut: 'gut', mittel: 'mittel', unsicher: 'unsicher' };

const $ = (id) => document.getElementById(id);
const fmtDate = (d) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtShort = (d) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
const nf = (x, d = 0) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });

let results = [], horizon = 90, selected = null, log = null;
const now = new Date();

async function main() {
  const meta = await loadMeta();
  $('src').textContent = `${meta.source}, abgerufen ${new Date(meta.generatedAt).toLocaleString('de-DE')}. ${meta.notes[0]}`;

  // Nur Trümmer und Raketenstufen, jedes Objekt einmal
  const ids = meta.groupOrder.filter((id) => meta.groups[id].kind !== 'satellite');
  const seen = new Set(), todo = [];
  for (const id of ids) {
    const res = await fetch('data/' + meta.groups[id].file);
    if (!res.ok) continue;
    for (const omm of await res.json()) {
      if (seen.has(omm.NORAD_CAT_ID)) continue;
      seen.add(omm.NORAD_CAT_ID);
      const { a, e } = elementsFromOmm(omm);
      if (a * (1 - e) - R_EARTH < MAX_PERIGEE) todo.push({ omm, group: meta.groups[id].label });
    }
  }

  // In Häppchen rechnen, damit die Seite nicht einfriert
  for (let i = 0; i < todo.length; i += 40) {
    for (const { omm, group } of todo.slice(i, i + 40)) {
      results.push({ ...predictReentry(omm, { maxDays: MAX_DAYS, history: true }), group });
    }
    $('progress').textContent = `Rechne Bahnzerfall … ${Math.min(i + 40, todo.length)} von ${todo.length}`;
    await new Promise((r) => setTimeout(r));
  }
  $('progress').textContent = '';
  log = await loadLog();
  summary();
  renderCheck();
  renderHorizon();
  renderList();
}

function summary() {
  const future = results.filter((r) => r.date && r.date >= now);
  const inDays = (d) => future.filter((r) => (r.date - now) / 864e5 <= d).length;
  $('c-total').textContent = nf(results.length);
  $('c-30').textContent = nf(inDays(30));
  $('c-365').textContent = nf(inDays(365));
  const good = results.filter((r) => r.quality === 'gut').length;
  $('c-density').textContent = results.length ? `${nf((100 * good) / results.length)} %` : '–';
}

function renderHorizon() {
  const box = $('horizon');
  box.replaceChildren();
  for (const [d, label] of HORIZONS) {
    const b = document.createElement('button');
    b.textContent = label;
    b.classList.toggle('on', d === horizon);
    b.addEventListener('click', () => { horizon = d; renderHorizon(); renderList(); });
    box.append(b);
  }
}
$('show-overdue').addEventListener('change', renderList);

function renderList() {
  const showOverdue = $('show-overdue').checked;
  const rows = results
    .filter((r) => r.date && (r.date - now) / 864e5 <= horizon && (showOverdue || r.date >= now))
    .sort((a, b) => a.date - b.date);
  const tbody = $('list');
  tbody.replaceChildren();
  for (const r of rows) {
    const tr = tbody.insertRow();
    tr.classList.toggle('sel', r === selected);
    const overdue = r.date < now;
    const ageDays = (now - r.epoch) / 864e5;
    const cells = [
      `${r.name} (${r.id})`,
      r.group,
      `${nf(r.periAlt)} × ${nf(r.apoAlt)} km`,
      log?.decays[r.id] ? `verglüht am ${fmtDate(new Date(log.decays[r.id]))} (bestätigt)` : overdue ? 'überfällig' : fmtDate(r.date),
      r.earliest && r.latest ? `${fmtShort(r.earliest)} – ${fmtShort(r.latest)}` : (r.earliest ? `ab ${fmtShort(r.earliest)}` : ''),
      `${fmtShort(r.epoch)} (vor ${nf(ageDays, 1)} Tagen)`,
      QUALITY[r.quality] ?? r.quality,
    ];
    cells.forEach((text, i) => {
      const td = tr.insertCell();
      td.textContent = text; // Namen kommen aus fremden Daten: nur als Text einsetzen
      if (i === 3 && overdue) td.className = 'overdue';
      if (i === 6) td.className = `q-${r.quality}`;
    });
    tr.addEventListener('click', () => { selected = r; renderList(); showDetail(r); });
  }
  if (!rows.length) {
    const td = tbody.insertRow().insertCell();
    td.colSpan = 7; td.className = 'muted';
    td.textContent = results.length ? 'Keine Wiedereintritte in diesem Zeitraum.' : 'Noch keine Daten.';
  }
}

function showDetail(r) {
  $('detail').style.display = 'block';
  $('d-title').textContent = `${r.name} (NORAD ${r.id})`;
  const src = r.source === 'ndot' ? 'gemessener Bahnzerfall (MEAN_MOTION_DOT)' : 'Drag-Term B*';
  $('d-text').textContent =
    `Vorhersage ${r.date < now ? 'überfällig seit' : ''} ${fmtDate(r.date)}, Spanne ${r.earliest ? fmtDate(r.earliest) : '?'} bis ${r.latest ? fmtDate(r.latest) : 'nach 12 Monaten'}. ` +
    `Bremsung aus ${src}: c_w·A/m = ${nf(r.bc, 4)} m²/kg. Bahndaten vom ${r.epoch.toLocaleString('de-DE')}.`;
  drawChart(r);
  $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Verlauf von Periapsis und Apoapsis bis zum Wiedereintritt
function drawChart(r) {
  const canvas = $('chart'), dpr = devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pad = { l: 48, r: 12, t: 12, b: 26 };
  const hist = r.hist;
  const tMax = Math.max(hist[hist.length - 1][0], 1);
  const hMax = Math.max(...hist.map((p) => p[2])) * 1.05;
  const hMin = REENTRY_ALT - 20;
  const X = (t) => pad.l + (t / tMax) * (W - pad.l - pad.r);
  const Y = (h) => pad.t + (1 - (h - hMin) / (hMax - hMin)) * (H - pad.t - pad.b);

  ctx.strokeStyle = '#222a3a'; ctx.fillStyle = '#8f9bb3'; ctx.font = '11px system-ui'; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const h = hMin + ((hMax - hMin) * i) / 4;
    ctx.beginPath(); ctx.moveTo(pad.l, Y(h)); ctx.lineTo(W - pad.r, Y(h)); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(`${nf(h)} km`, pad.l - 6, Y(h) + 4);
  }
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const t = (tMax * i) / 4;
    const d = new Date(r.epoch.getTime() + t * 864e5);
    ctx.fillText(tMax < 4 ? `${fmtShort(d)} ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : fmtShort(d), X(t), H - 8);
  }
  // Grenze 120 km
  ctx.strokeStyle = '#ff4d6d'; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(pad.l, Y(REENTRY_ALT)); ctx.lineTo(W - pad.r, Y(REENTRY_ALT)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#ff4d6d'; ctx.textAlign = 'left'; ctx.fillText('120 km: verglüht', pad.l + 4, Y(REENTRY_ALT) - 4);
  // Heute
  const tNow = (now - r.epoch) / 864e5;
  if (tNow > 0 && tNow < tMax) {
    ctx.strokeStyle = '#8f9bb3'; ctx.beginPath(); ctx.moveTo(X(tNow), pad.t); ctx.lineTo(X(tNow), H - pad.b); ctx.stroke();
    ctx.fillStyle = '#8f9bb3'; ctx.fillText('heute', X(tNow) + 4, pad.t + 10);
  }
  for (const [idx, color, label] of [[2, '#5fb4ff', 'Apoapsis'], [1, '#ffb86b', 'Periapsis']]) {
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath();
    hist.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Y(p[idx])) : ctx.moveTo(X(p[0]), Y(p[idx]))));
    ctx.stroke();
    ctx.fillStyle = color; ctx.fillText(label, X(0) + 4, Y(hist[0][idx]) - 5);
  }
}

// ---------- Abgleich mit echten Abstürzen ----------
async function loadLog() {
  try {
    const res = await fetch('data/reentry-log.json', { cache: 'no-cache' });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

const BUCKETS = [[1, 3, '1–3 Tage'], [4, 10, '4–10 Tage'], [11, 30, '11–30 Tage'], [31, 120, '31–120 Tage']];
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };

function renderCheck() {
  const text = $('check-text');
  if (!log || !Object.keys(log.snapshots).length) {
    text.textContent = 'Die Mitschrift startet mit dem nächsten Datenabruf der GitHub Action. Ab dann wird jeden Tag gespeichert, was das Modell vorhersagt.';
    return;
  }
  const days = Object.keys(log.snapshots).sort();
  // Alle Paare (Vorhersage von Tag S, echter Absturz an Tag D) mit S vor D
  const pairs = [], firsts = new Map();
  for (const S of days) {
    for (const [id, name, , pred, early, late] of log.snapshots[S]) {
      const D = log.decays[id];
      if (!D || S >= D) continue;
      const actual = new Date(D + 'T12:00:00Z'); // SATCAT nennt nur den Tag
      const lead = Math.round((actual - new Date(S + 'T12:00:00Z')) / 864e5);
      const err = (new Date(pred) - actual) / 864e5;
      const tol = 12 * 3600e3; // halber Tag, weil das echte Datum nur tagesgenau ist
      const inBand = !!(early && late) && actual - new Date(early) >= -tol && new Date(late) - actual >= -tol;
      pairs.push({ lead, err, inBand });
      if (!firsts.has(id)) firsts.set(id, { name, D, S, pred, err });
    }
  }
  const decayed = Object.keys(log.decays).length;
  text.textContent = `Mitschrift seit ${fmtDate(new Date(days[0]))}: ${days.length} Tage, ${decayed} Objekte inzwischen laut CelesTrak-Satellitenkatalog verglüht. ` +
    (pairs.length ? 'Fehler = vorhergesagtes minus echtes Datum (positiv: zu spät vorhergesagt).'
      : 'Noch kein bestätigter Absturz mit früherer Vorhersage. CelesTrak trägt Abstürze mit etwas Verzögerung ein.');
  if (!pairs.length) return;

  const tb = $('check-table').tBodies[0];
  tb.replaceChildren();
  for (const [lo, hi, label] of BUCKETS) {
    const ps = pairs.filter((p) => p.lead >= lo && p.lead <= hi);
    if (!ps.length) continue;
    const tr = tb.insertRow();
    for (const t of [label, nf(ps.length), `${nf(median(ps.map((p) => Math.abs(p.err))), 1)} Tage`,
      `${nf((100 * ps.filter((p) => p.inBand).length) / ps.length)} %`]) tr.insertCell().textContent = t;
  }
  $('check-table').style.display = '';

  const lb = $('check-list').tBodies[0];
  lb.replaceChildren();
  for (const f of [...firsts.values()].sort((a, b) => b.D.localeCompare(a.D)).slice(0, 30)) {
    const tr = lb.insertRow();
    for (const t of [f.name, fmtDate(new Date(f.D)), fmtDate(new Date(f.S)), fmtDate(new Date(f.pred)),
      `${f.err > 0 ? '+' : ''}${nf(f.err, 1)} Tage`]) tr.insertCell().textContent = t;
  }
  $('check-list').style.display = '';
}

main().catch((err) => { $('progress').textContent = `Fehler: ${err.message}`; });
