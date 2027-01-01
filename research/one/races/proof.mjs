// Rules set after training: a recent fast race keeps its say (trust, days) and the curve never sits slower than it by more than `grace`.   node proof.mjs <v3 dir> <split> <tag> '{"trust":42,"grace":0.005}' ...
import { readFileSync } from 'node:fs';
import { fitRaces } from '../../../src/racefit.js';
const [, , D, split, tag, ...tries] = process.argv, w0 = JSON.parse(readFileSync(`${D}/${tag}.weights.json`)), dev = JSON.parse(readFileSync(`${D}/${split}.rows.json`)), Y = JSON.parse(readFileSync(`${D}/${split}.y.json`)), S = ['xc', 'track', 'indoor', 'road', 'steeple'];
const R = (now, then) => [...[250, 230, 215, 100, 60].map((d, i) => ({ m: 1600, sec: then - 4 * i, surf: 'track', days: d })), { m: 1600, sec: now, surf: 'track', days: 18, best: true }, { m: 800, sec: then * .46, surf: 'track', days: 210, best: true }];
for (const t of tries) {
  const w = { ...w0, ...JSON.parse(t) }; let n = 0, e = 0, b = 0, k = 0, moved = 0, em = 0, eo = 0, hit = 0;
  dev.forEach((r, i) => { if (i % 3) return; const h = r.h.map(([m, sec, f, days]) => ({ m, sec, surf: S[f], days })), p = fitRaces(w, h, r.male), q = p.predict(r.m, S[r.surf]), y = Math.exp(Y[i]), a = Math.abs(q.sec / y - 1); e += a; n++; hit += y >= q.lo && y <= q.hi;
    const o = fitRaces({ ...w, grace: .1 }, h, r.male).predict(r.m, S[r.surf]); if (Math.abs(o.sec / q.sec - 1) > 1e-6) { moved++; em += a; eo += Math.abs(o.sec / y - 1); }
    for (const x of h) if (x.days <= 35 && h.every((z) => z.m !== x.m || z.surf !== x.surf || z.sec >= x.sec) && h.filter((z) => z.m === x.m).length > 1) { k++; if (p.predict(x.m, x.surf).fit > x.sec * 1.01) b++; } });
  console.log(t, 'typical error', (100 * e / n).toFixed(3), 'range', (100 * hit / n).toFixed(1), `| fitness over 1% slower than a fresh PR: ${b} of ${k} | ${moved} of ${n} rows moved, error there ${(100 * eo / moved).toFixed(2)} to ${(100 * em / moved).toFixed(2)} |`, [[274, 320], [300, 330], [330, 360]].map(([a, c]) => `${a}: ${fitRaces(w, R(a, c), 1).predict(1600).fit.toFixed(1)}`).join('  '));
}
