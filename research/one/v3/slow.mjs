// Runners unlike the college ones it was trained on: the Vickers and Vertosick survey (5K to marathon, all on the road, undated so counted as 90 days old).
// node slow.mjs <v3 dir> <design|test> <weights tag> ['{"reach":1.5}' ...]   each JSON is a change to the weights to try
import { readFileSync } from 'node:fs';
import { fitRaces } from '../../../src/racefit.js';
import { fitCurve } from '../../../src/curve.js';
import { BUILTIN } from '../../../src/models.js';
const [, , dir, half, tag, ...tries] = process.argv, w = JSON.parse(readFileSync(`${dir}/${tag}.weights.json`)), R = JSON.parse(readFileSync(`${dir}/vick/${half}.json`)), curve = BUILTIN.find((m) => m.kind === 'speed-curve').weights, dev = JSON.parse(readFileSync(`${dir}/dev.rows.json`)), Y = JSON.parse(readFileSync(`${dir}/dev.y.json`)), S = ['xc', 'track', 'indoor', 'road', 'steeple'];
const near = (r) => r.h.reduce((a, b) => (Math.abs(Math.log(b[0] / r.m)) < Math.abs(Math.log(a[0] / r.m)) ? b : a)), five = R.map((r) => { const [m, s] = near(r); return s * (5000 / m) ** 1.06 / 60; }), G = { all: () => 1, '<20': (f) => f < 20, '20-25': (f) => f >= 20 && f < 25, '25-30': (f) => f >= 25 && f < 30, '30+': (f) => f >= 30 };
const line = (l, P) => console.log(l.padEnd(26), Object.entries(G).map(([k, g]) => { const e = P.map((p, i) => 100 * (p.sec / R[i].sec - 1)).filter((_, i) => g(five[i])); return `${k} ${(e.reduce((a, b) => a + Math.abs(b), 0) / e.length).toFixed(2)} (${(e.reduce((a, b) => a + b, 0) / e.length).toFixed(1)})`; }).join('  '), 'range', (100 * P.filter((p, i) => p.lo && R[i].sec >= p.lo && R[i].sec <= p.hi).length / P.length).toFixed(1));
line('riegel', R.map((r) => { const [m, s] = near(r); return { sec: s * (r.m / m) ** 1.06 }; }));
line('Kestrel Curve', R.map((r) => fitCurve(curve, r.h.map(([m, sec]) => ({ m, sec, surf: 'road', days: 90 })), r.male).predict(r.m, 'road')));
for (const t of ['{}', ...tries]) {
  const c = JSON.parse(t), k = { ...w, ...c, ...(c.wide ? { cov: w.cov.map((r, i) => r.map((v, j) => v * (i ? 1 : c.wide) * (j ? 1 : c.wide))) } : {}) };
  line(t, R.map((r) => fitRaces(k, r.h.map(([m, sec]) => ({ m, sec, surf: 'road', days: 90 })), r.male).predict(r.m, 'road')));
  let n = 0, e = 0, q = 0; dev.forEach((r, i) => { if (i % 6) return; const p = fitRaces(k, r.h.map(([m, sec, f, days]) => ({ m, sec, surf: S[f], days })), r.male).predict(r.m, S[r.surf]); n++; e += Math.abs(p.sec / Math.exp(Y[i]) - 1); q += Math.exp(Y[i]) >= p.lo && Math.exp(Y[i]) <= p.hi; }); console.log(' '.repeat(26), `college runners ${(100 * e / n).toFixed(3)}, range ${(100 * q / n).toFixed(1)}`);
}
