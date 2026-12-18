// Weltraumbahnhöfe auf dem Globus: Orte mit Orbitalstarts seit 2025 (aus spaceports.json, gebaut
// von scripts/build-spaceports.mjs), mit Raketentypen und Bahnneigungen. Eigenes Modul, damit
// globe.js nur drei Aufrufe braucht.
import * as THREE from 'three';

export const SITE_COLOR = '#5ee6c8';

const $ = (id) => document.getElementById(id);
const fmt = (x) => x.toLocaleString('de-DE', { maximumFractionDigits: 1 });

// ctx: { earth, camera, controls, lonLatToVec, onSelect } (onSelect: anderes Panel schließen)
export async function setupSpaceports(ctx) {
  let data;
  try {
    const res = await fetch('spaceports.json');
    if (!res.ok) return null;
    data = await res.json();
  } catch { return null; }
  const sites = data.sites;
  if (!sites?.length) return null;

  const pos = [];
  for (const s of sites) pos.push(...ctx.lonLatToVec(s.lon, s.lat, 1.003));
  const points = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)),
    new THREE.PointsMaterial({ color: SITE_COLOR, size: 11, sizeAttenuation: false, transparent: true, opacity: 0.8 }));
  ctx.earth.add(points);
  const ring = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)),
    new THREE.PointsMaterial({ color: 0xffffff, size: 18, sizeAttenuation: false, transparent: true, opacity: 0.4 }));
  ring.visible = false;
  ctx.earth.add(ring);

  let current = null;
  const tmp = new THREE.Vector3();

  function show(s) {
    current = s;
    ring.visible = !!s && points.visible;
    $('site').style.display = s ? 'block' : 'none';
    if (!s) return;
    ctx.onSelect?.();
    ring.geometry.attributes.position.setXYZ(0, ...ctx.lonLatToVec(s.lon, s.lat, 1.003));
    ring.geometry.attributes.position.needsUpdate = true;
    $('s-name').textContent = s.name;
    $('s-country').textContent = s.country || '–';
    $('s-pos').textContent = `${fmt(s.lat)}° / ${fmt(s.lon)}°`;
    $('s-launches').textContent = `${s.launches} (${s.success} erfolgreich)`;
    $('s-min').textContent = `ab ${fmt(Math.abs(s.lat))}°`;
    const inc = s.inclination;
    $('s-incl').textContent = inc
      ? `${fmt(inc.min)}° bis ${fmt(inc.max)}°, häufig ${inc.common.map((c) => `${c.deg}° (${c.n}×)`).join(', ')}`
      : 'keine Bahndaten zugeordnet';
    const ul = $('s-rockets');
    ul.replaceChildren();
    for (const r of s.rockets.slice(0, 8)) {
      const li = document.createElement('li');
      const name = document.createElement('span'); name.textContent = r.name;
      const n = document.createElement('span'); n.className = 'muted'; n.textContent = `${r.n}×`;
      li.append(name, n);
      ul.appendChild(li);
    }
    if (s.rockets.length > 8) {
      const li = document.createElement('li'); li.className = 'muted';
      li.textContent = `und ${s.rockets.length - 8} weitere`;
      ul.appendChild(li);
    }
    $('s-providers').textContent = s.providers.slice(0, 4).map((p) => p.name).join(', ');
  }
  $('s-close').addEventListener('click', () => show(null));
  $('s-source').textContent = `Quelle: ${data.source}. Starts seit ${new Date(data.since).toLocaleDateString('de-DE')}, `
    + `Stand ${new Date(data.generatedAt).toLocaleDateString('de-DE')}. Nur Orbitalstarts von festen Startplätzen.`;

  // Klick auf einen Bahnhof (innerhalb von 9 Pixeln, nicht hinter der Erde). true = getroffen.
  function click(clientX, clientY) {
    if (!points.visible) return false;
    const w = window.innerWidth, h = window.innerHeight;
    ctx.earth.updateMatrixWorld();
    const camDir = ctx.camera.position.clone().normalize();
    let best = null, bestD2 = 9 * 9;
    for (const s of sites) {
      tmp.set(...ctx.lonLatToVec(s.lon, s.lat, 1)).applyMatrix4(ctx.earth.matrixWorld);
      if (tmp.dot(camDir) < 0.15) continue; // Rückseite der Erde
      const p = tmp.clone().project(ctx.camera);
      const dx = (p.x + 1) / 2 * w - clientX, dy = (1 - p.y) / 2 * h - clientY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { best = s; bestD2 = d2; }
    }
    if (best) show(best);
    return !!best;
  }

  function setVisible(on) {
    points.visible = on;
    ring.visible = on && !!current;
    if (!on) show(null);
  }

  return { click, setVisible, hide: () => show(null), count: sites.length };
}
