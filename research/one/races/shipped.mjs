// The live models on the same rows. node shipped.mjs <v3 dir> <split>   (rows.json from rows.py)
import { readFileSync, writeFileSync } from 'node:fs';
import { modelSet, BUILTIN } from '../../../src/models.js';
import { fitOne } from '../../../src/one.js';
const [, , dir, split] = process.argv, rows = JSON.parse(readFileSync(`${dir}/${split}.rows.json`, 'utf8')), one = BUILTIN.find((m) => m.kind === 'unified-curve').weights, S = ['xc', 'track', 'indoor', 'road', 'steeple'];
const EV = { 100: '100', 200: '200', 400: '400', 600: '600', 1000: '1000' }, sets = { m: modelSet({}, 'm'), f: modelSet({}, 'f') };
const out = rows.map(({ h, m, surf, male }) => {
  const rs = h.filter((r) => r[2] !== 4).map(([d, s, k, days]) => ({ m: d, sec: s, surf: S[k], days })); let near = null, riegel = null, app = null;
  for (const r of rs) if (!near || Math.abs(Math.log(r.m / m)) < Math.abs(Math.log(near.m / m)) - 1e-9 || (r.m === near.m && r.sec < near.sec)) near = r;
  if (near) riegel = near.sec * (m / near.m) ** 1.06;
  try {
    if (EV[m] && surf !== 4) { // as the app does it: race estimates from 400 m up feed KestrelPredict-Short, with sprint PRs beside them
      const RM = sets[male ? 'm' : 'f'], src = [], long = rs.filter((r) => r.m >= 400), pr = (d) => Math.min(...rs.filter((r) => r.m === d).map((r) => r.sec));
      if (long.length) for (const k of [400, 800, 1600, 3200, 5000]) { const p = RM.raceAny(long, { m: k, surf: 'track' }); const q = p && RM.shortSource(k, p.sec); if (q) src.push({ ...q, extra: Math.log(p.hi / p.lo) / 2.5631 }); }
      for (const d of [100, 200, 300, 600, 1000]) if (d !== m && pr(d) < 1e9) src.push({ ev: String(d), sec: pr(d), extra: 0.008 });
      const r = src.length ? RM.shortAny(src, EV[m]) : null, own = pr(m); app = r?.sec ?? null; if (own < 1e9) app = app ? Math.exp(.7 * Math.log(own) + .3 * Math.log(app)) : own;
    } else if (surf !== 4 && m >= 400) app = fitOne(one, { races: rs.filter((r) => r.m >= 400), runs: [], male })?.predict(m, S[surf])?.sec ?? null;
  } catch { app = null; }
  return [app, riegel];
});
writeFileSync(`${dir}/${split}.shipped.json`, JSON.stringify(out));
