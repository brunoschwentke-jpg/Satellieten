// Plausibilitätstests der Drohnenphysik:  node scripts/test-drone.mjs
import {
  createDrone, step, DEFAULT_DRONE, DEFAULT_ENV, totalMass, tiltOf, headingOf, hoverThrottle, remainingMinutes, airDensity, G,
} from '../public/drone-sim.js';

let fail = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${info}`); if (!ok) fail++; };
const run = (s, input, secs, mode = 'gps', world = null) => { for (let i = 0; i < secs * 500; i++) step(s, input, mode, 1 / 500, world); };
const calm = { ...DEFAULT_ENV, wind: 0, gust: 0 };
const idle = { climb: 0, forward: 0, right: 0, yaw: 0 };

check('Luftdichte 15 °C / 0 m', Math.abs(airDensity(15, 0) - 1.225) < 0.002, airDensity(15, 0).toFixed(4));
check('Luftdichte 15 °C / 3000 m ~0,909', Math.abs(airDensity(15, 3000) - 0.909) < 0.01, airDensity(15, 3000).toFixed(3));

// Steigen und Schweben
let s = createDrone(DEFAULT_DRONE, calm); s.armed = true;
run(s, { ...idle, climb: 1 }, 3);
check('steigt mit ~4 m/s', Math.abs(s.vel[1] - 4) < 0.3, `vz=${s.vel[1].toFixed(2)}`);
run(s, idle, 4);
const sumT = s.thrust.reduce((a, b) => a + b);
check('Schweben: Schub = Gewicht', Math.abs(sumT - totalMass(s) * G) < 0.1, `${sumT.toFixed(2)} N`);
check('Schweben: ruhig', Math.abs(s.vel[1]) < 0.05 && tiltOf(s) < 0.01, `h=${s.pos[1].toFixed(1)} m`);
check('Schwebeleistung 120–200 W', s.power > 120 && s.power < 200, `${s.power.toFixed(0)} W, ${s.amp.toFixed(1)} A, ${s.volt.toFixed(2)} V`);
check('Restflugzeit 15–35 min', remainingMinutes(s) > 15 && remainingMinutes(s) < 35, `${remainingMinutes(s).toFixed(1)} min`);

// Vorwärtsflug: Drohne neigt sich
run(s, { ...idle, forward: 1 }, 6);
check('Vorwärtsflug ~12 m/s nach Norden', Math.abs(-s.vel[2] - 12) < 0.8, `v=${(-s.vel[2]).toFixed(1)} m/s, Neigung ${(tiltOf(s) * 57.3).toFixed(0)}°`);

// Gieren
s = createDrone(DEFAULT_DRONE, calm); s.armed = true; run(s, { ...idle, climb: 1 }, 2);
run(s, { ...idle, yaw: 1 }, 0.5);
check('Gieren nach rechts', headingOf(s) > 20 && headingOf(s) < 90, `${headingOf(s).toFixed(0)}°`);

// Wind im GPS-Modus: Position halten, Drohne neigt sich gegen den Wind
s = createDrone(DEFAULT_DRONE, { ...calm, wind: 10, windDir: 270 }); s.armed = true;
run(s, { ...idle, climb: 1 }, 3); run(s, idle, 15);
check('GPS hält Position bei 10 m/s Wind', Math.hypot(s.vel[0], s.vel[2]) < 0.3, `v=${Math.hypot(s.vel[0], s.vel[2]).toFixed(2)} m/s, Neigung ${(tiltOf(s) * 57.3).toFixed(0)}°`);
s = createDrone(DEFAULT_DRONE, { ...calm, wind: 10, windDir: 270 }); s.armed = true;
run(s, { ...idle, climb: 1 }, 3); run(s, idle, 10, 'angle');
check('Winkelmodus: driftet mit dem Wind nach Osten', s.vel[0] > 4, `vx=${s.vel[0].toFixed(1)} m/s`);

// Zuladung: Regler gleicht aus, braucht mehr Schub
s = createDrone(DEFAULT_DRONE, { ...calm, payload: 0.8 }); s.armed = true;
run(s, { ...idle, climb: 1 }, 3); run(s, idle, 6);
check('Zuladung 0,8 kg: hält Höhe', Math.abs(s.vel[1]) < 0.05, `Schwebeschub ${(hoverThrottle(s) * 100).toFixed(0)} %, ${s.power.toFixed(0)} W`);
s = createDrone(DEFAULT_DRONE, { ...calm, payload: 2.5 }); s.armed = true;
run(s, { ...idle, climb: 1 }, 3);
check('Zuladung 2,5 kg: zu schwer zum Abheben', s.pos[1] < 0.01, `h=${s.pos[1].toFixed(2)}`);

// Motorausfall: Quadcopter kann das nicht ausgleichen
s = createDrone(DEFAULT_DRONE, calm); s.armed = true;
run(s, { ...idle, climb: 1 }, 5); run(s, idle, 1); s.motorHealth[0] = 0;
run(s, idle, 15);
check('Motorausfall endet am Boden', s.crashed || s.landed, s.crashReason || `landed, h=${s.pos[1].toFixed(1)}`);

// Akku: leer -> fällt
s = createDrone(DEFAULT_DRONE, { ...calm, charge: 3 }); s.armed = true;
run(s, { ...idle, climb: 1 }, 3); run(s, idle, 120);
check('Akku leer: Absturz', s.crashed, s.crashReason);

// Kälte und Höhe: weniger Restflugzeit
const mins = (env) => { const x = createDrone(DEFAULT_DRONE, { ...calm, ...env }); x.armed = true; run(x, { ...idle, climb: 1 }, 2); run(x, idle, 3); return remainingMinutes(x); };
const m15 = mins({}), mCold = mins({ temp: -10 }), mHigh = mins({ elevation: 3000 });
check('Kälte verkürzt Flugzeit', mCold < m15 * 0.85, `${m15.toFixed(1)} -> ${mCold.toFixed(1)} min`);
check('Höhe 3000 m verkürzt Flugzeit', mHigh < m15 * 0.95, `${m15.toFixed(1)} -> ${mHigh.toFixed(1)} min`);

// Harte Landung
s = createDrone(DEFAULT_DRONE, calm); s.armed = true;
run(s, { ...idle, climb: 1 }, 4); s.armed = false; run(s, idle, 5);
check('Motoren aus in 16 m: Absturz', s.crashed, s.crashReason);
s = createDrone(DEFAULT_DRONE, calm); s.armed = true;
run(s, { ...idle, climb: 1 }, 2); run(s, { ...idle, climb: -1 }, 8);
check('Sinken mit 3 m/s: sanfte Landung', s.landed && !s.crashed, `landed=${s.landed}`);

process.exit(fail ? 1 : 0);
