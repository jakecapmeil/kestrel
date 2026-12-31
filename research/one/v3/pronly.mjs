// What if the app has only a runner's PRs (the best at each distance) and not every race?   node pronly.mjs <v3 dir> <split> <tag>
import { readFileSync } from 'node:fs';
import { fitRaces } from '../../../src/racefit.js';
const [, , dir, split, tag, ...tries] = process.argv, w = JSON.parse(readFileSync(`${dir}/${tag}.weights.json`)), R = JSON.parse(readFileSync(`${dir}/${split}.rows.json`)), Y = JSON.parse(readFileSync(`${dir}/${split}.y.json`)), S = ['xc', 'track', 'indoor', 'road', 'steeple'], med = (a) => a.sort((x, y) => x - y)[a.length >> 1], out = {};
R.forEach((r, i) => {
  if (i % 3 || r.h.length < 4) return;
  const best = new Map(); for (const h of r.h) { const k = `${h[0]}|${h[2] === 0}`; if (!best.has(k) || h[1] < best.get(k)[1]) best.set(k, h); }
  const rec = Math.min(...r.h.filter((h) => Math.abs(h[0] / r.m - 1) < .02 && h[2] === r.surf).map((h) => h[1])), pr = Math.exp(Y[i]) < rec && rec < 1e9;
  for (const [n, h, b] of [['every race', r.h], ['PRs only', [...best.values()]], ...(tries.length ? tries : [w.best]).map((b) => [`told, ${b}`, [...best.values()], +b])]) { const p = fitRaces(b ? { ...w, best: b } : w, h.map(([m, sec, k, days]) => ({ m, sec, surf: S[k], days, best: !!b })), r.male).predict(r.m, S[r.surf]), y = Math.exp(Y[i]), o = (out[n] ??= { typ: [], hit: 0, fast: 0, fitPR: [], n: 0 }); o.n++; o.typ.push(p.sec / y - 1); o.hit += y >= p.lo && y <= p.hi; o.fast += y < p.fit; if (pr) o.fitPR.push(p.fit / y - 1); }
});
for (const [n, o] of Object.entries(out)) console.log(n.padEnd(11), o.n, `typical: error ${(100 * o.typ.reduce((a, b) => a + Math.abs(b), 0) / o.n).toFixed(2)} bias ${(100 * med(o.typ)).toFixed(2)}  range holds ${(100 * o.hit / o.n).toFixed(1)}  races faster than fitness ${(100 * o.fast / o.n).toFixed(0)}%  fitness on the ${o.fitPR.length} that were PRs: bias ${(100 * med(o.fitPR)).toFixed(2)}`);
