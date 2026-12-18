// Minimale Testseite: lädt alle Objekte, misst die Rechenzeit und zeigt 100 davon live an.
import { loadMeta, loadObjects, positionsAt, positionAt } from './orbit-data.js';

const $ = (id) => document.getElementById(id);
const fmtAge = (ms) => {
  const h = ms / 3_600_000;
  return h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} Tage`;
};

// 100 Anzeige-Objekte: Mischung aus allen Gruppen, damit man Satelliten und Trümmer sieht.
function pickSample(objects, meta, n = 100) {
  const ids = meta.groupOrder;
  const perGroup = Math.floor(n / ids.length);
  const sample = ids.flatMap((id) => objects.filter((o) => o.group === id).slice(0, perGroup));
  return sample.concat(objects.filter((o) => !sample.includes(o)).slice(0, n - sample.length));
}

async function main() {
  const meta = await loadMeta();

  const groupsText = meta.groupOrder.map((id) => {
    const g = meta.groups[id];
    return `${g.label}: <b>${g.count}</b> (geladen ${new Date(g.fetchedAt).toLocaleString('de-DE')})`;
  }).join(' · ');
  $('source').innerHTML = `Quelle: <b>${meta.source}</b>. ${groupsText}`;
  $('notes').textContent = 'Einschränkungen: ' + meta.notes.join(' ');

  let t0 = performance.now();
  const objects = await loadObjects(meta);
  const initMs = performance.now() - t0;

  t0 = performance.now();
  const all = positionsAt(objects, new Date());
  const propMs = performance.now() - t0;

  $('s-total').textContent = objects.length.toLocaleString('de-DE');
  $('s-init').textContent = `${initMs.toFixed(0)} ms`;
  $('s-prop').textContent = `${propMs.toFixed(1)} ms`;
  $('s-err').textContent = all.filter((p) => p === null).length;

  const sample = pickSample(objects, meta);
  const groupLabel = (id) => meta.groups[id].label;

  function render() {
    const now = new Date();
    $('s-time').textContent = now.toISOString().slice(11, 19);
    $('rows').innerHTML = sample.map((o) => {
      const p = positionAt(o, now);
      const pos = p
        ? `<td class="num">${p.lat.toFixed(2)}</td><td class="num">${p.lon.toFixed(2)}</td><td class="num">${p.altKm.toFixed(0)}</td>`
        : `<td colspan="3" class="err">SGP4-Fehler (Code ${o.satrec.error})</td>`;
      return `<tr><td class="${o.kind}">${escapeHtml(o.name)}</td><td>${o.norad}</td><td>${groupLabel(o.group)}</td>${pos}<td>${fmtAge(now - o.epoch)}</td></tr>`;
    }).join('');
  }
  render();
  setInterval(render, 1000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

main().catch((err) => {
  $('source').innerHTML = `<span class="err">${escapeHtml(err.message)}</span>`;
  console.error(err);
});
