// The app's calculation against the Python model's, row by row.   node parity.mjs <v3 dir> <split> <tag> [every nth row]
import { readFileSync } from 'node:fs';
import { fitRaces, racesProblem } from '../../../src/racefit.js';
const [, , dir, split, tag, nth = '10'] = process.argv, full = JSON.parse(readFileSync(`${dir}/${tag}.weights.json`)), w = { ...full, trust: 0, grace: .1 }, // the rule about recent fast races lives only in the app's code
  rows = JSON.parse(readFileSync(`${dir}/${split}.rows.json`)), P = JSON.parse(readFileSync(`${dir}/${split}.${tag}.out.json`)), S = ['xc', 'track', 'indoor', 'road', 'steeple'];
console.log('problem:', racesProblem(full)); const err = [], by = {}; let ms = 0;
rows.forEach((r, i) => {
  if (i % +nth) return;
  const t = performance.now(), f = fitRaces(w, r.h.map(([m, sec, k, days]) => ({ m, sec, surf: S[k], days })), r.male).predict(r.m, S[r.surf]); ms += performance.now() - t;
  const e = Math.max(...[f.fit, f.sec, f.lo, f.hi].map((v, k) => Math.abs(Math.log(v) - P[i][k]))); err.push([e, i]); const b = `${S[r.surf]}${r.m < 700 ? ' under 700' : ''}`; by[b] = [(by[b]?.[0] || 0) + 1, Math.max(by[b]?.[1] || 0, e)];
});
err.sort((a, b) => b[0] - a[0]); console.log(err.length, 'rows, ms each', (ms / err.length).toFixed(2), 'median', err[err.length >> 1][0].toExponential(1), '99%', err[Math.floor(err.length / 100)][0].toExponential(1), 'worst', err.slice(0, 5).map(([e, i]) => `${e.toExponential(1)} (row ${i})`).join(', ')); console.log(by);
