// Curve Hover (src/hover.js): the app gives Python's own answers for made-up runners with every mix of inputs, results alone give the
// Kestrel Curve's exact numbers, a log is read the way it was trained, and a damaged file is refused.   node scripts/check-hover.mjs
import { readFileSync } from 'node:fs';
import { hover, hoverProblem } from '../src/hover.js';
import { fitCurve } from '../src/curve.js';
import { hoverLog, bestStretch } from '../src/train/hoverlog.js';
import { validateModel, hoverPredict, modelSet, BUILTIN, ModelError } from '../src/models.js';

let failed = 0, n = 0;
const ok = (cond, msg) => { n++; if (!cond) { failed++; if (failed < 15) console.error('FAIL', msg); } };
const J = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const model = J('../models/curve-hover.json'), race = J('../models/kestrel-curve.json').weights, w = model.weights, K = J('./hover-cases.json'), KEEP = { curve: 'race curve', races: 'races', runs: 'runs', trees: 'trees', average: 'average runner' };

// 1. Python's answers: time, range, which path answered and how much each clue counted.
K.forEach((c, i) => {
  const h = hover(w, race, { ...c, male: c.sex === 'm' ? 1 : 0 });
  for (const q of c.want) {
    ok(!!q === !!h, `case ${i}: one of the two has no answer`); if (!q || !h) continue;
    const [m, surf, sec, lo, hi, path, trust] = q, r = h.predict(m, surf), t = h.trusted(m);
    ok([r.sec / sec, r.lo / lo, r.hi / hi].every((x) => Math.abs(x - 1) < 5e-4), `case ${i}, ${m} m: ${[r.sec, r.lo, r.hi]} not ${[sec, lo, hi]}`); ok(h.path === path, `case ${i}: ${h.path} not ${path}`);
    if (trust) for (const k in KEEP) ok(Math.abs(t[k] - (trust[KEEP[k]] || 0)) < 0.012, `case ${i}: ${k} counted ${t[k]} not ${trust[KEEP[k]]}`);
  }
});

// 2. Results alone are the Kestrel Curve to the last digit, in the Lab and in the training engine.
for (const c of K.filter((x) => x.races.length)) for (const m of [800, 5000, 21097.5]) {
  const a = hoverPredict(model, { races: c.races }, { m, surf: 'track' }, c.sex), b = fitCurve(race, c.races, c.sex === 'm' ? 1 : 0)?.predict(m, 'track');
  ok(!!a === !!b && (!a || (a.sec === b.sec && a.lo === b.lo && a.hi === b.hi && a.path === 'race curve')), `races only: ${a?.sec} not ${b?.sec}`);
}
{ const rs = [{ m: 1600, sec: 300, surf: 'track', days: 30 }], pick = (slug) => modelSet({ race: BUILTIN.find((x) => x.slug === slug) }, 'm').raceAny(rs, { m: 5000, surf: 'track' }, '5K').sec; ok(pick('curve-hover') === pick('kestrel-curve'), 'picked in an account, it should be the Kestrel Curve'); }

// 3. The shape: farther is never faster, for the estimate and both ends of the range; one jog never makes the answer jump.
const D = [800, 1609.344, 3000, 5000, 10000, 21097.5, 42195], jog = (days, x = {}) => ({ m: 8000, sec: 2700, days, ...x }), old = [{ m: 5000, sec: 1200, days: 40, surf: 'road' }];
for (const races of [[], old]) for (const k of [1, 2, 3, 5, 20]) for (const x of [{}, { hr: 150, hr_max: 171 }]) {
  const h = hover(w, race, { races, runs: Array.from({ length: k }, (_, i) => jog(2 + 3 * i, x)) }), v = D.map((m) => h.predict(m, 'road')), sum = Object.values(h.trusted(5000)).reduce((a, b) => a + b, 0);
  v.forEach((r, i) => { ok(r.lo < r.sec && r.sec < r.hi, `${k} runs, ${D[i]} m: the range misses the estimate`); if (i) for (const e of ['sec', 'lo', 'hi']) ok(r[e] / D[i] >= v[i - 1][e] / D[i - 1] - 1e-9, `${k} runs: ${D[i]} m at a faster pace than ${D[i - 1]} m (${e})`); }); ok(Math.abs(sum - 1) < 1e-9, `counted ${sum}`);
}
{ const a = hover(w, race, { races: old }).predict(10000, 'road').sec, b = hover(w, race, { races: old, runs: [jog(3)] }).predict(10000, 'road').sec; ok(Math.abs(b / a - 1) < 0.04, `one jog moved a 10K from ${a} to ${b}`); }
ok(hover(w, race, {}) === null && hover(w, race, { runs: [{ m: 5000, sec: 60, days: 2 }] }) === null, 'nothing usable should be no answer');
{ // what a hand-written or glitchy log can hold
  const ten = Array.from({ length: 10 }, (_, i) => jog(2 + 4 * i)), five = (runs, r = {}, races = [{ m: 5000, sec: 1000, surf: 'road', ...r }]) => hover(w, race, { runs, races }), sec = (...a) => five(...a).predict(5000, 'road').sec, same = (a, b, msg, tol = 1e-9) => ok(Math.abs(a / b - 1) < tol, `${msg}: ${a} and ${b}`);
  same(sec(ten, { days: 280 }), sec(ten, { days: 281 }), 'a race one day past 40 weeks', 2e-3); same(sec(ten), sec(ten, { days: 365 }), 'no date is a year old'); same(sec(ten, { days: 0 }), sec(ten, { days: 1 }), 'a race today'); ok(sec(ten) < 0.97 * sec(ten, {}, []), 'a race with no date was forgotten');
  ok(five(ten, { days: 800 }).used.races === 0, 'a race over two years old was counted'); same(sec([...ten, jog(3, { best: { m: 1000, sec: 100 } })]), sec([...ten, jog(3)]), 'a best kilometre at 10 m/s'); ok(five(Array.from({ length: 9 }, (_, i) => ({ m: 2400, sec: 780, days: 2 + i })), {}, []) && five([jog(3, { elapsed: 3600 })], {}, []), 'short or stop-start runs gave no answer');
}

// 4. A Kestrel log: a race that is also a PR counts once, races and cross-training are not runs, today is left out, laps give the best stretch.
{
  const today = '2026-12-29', row = (date, o) => ({ date, category: 'easy', distance_mi: 5, moving_sec: 2400, elapsed_sec: 2450, avg_hr: 145, max_hr: 160, laps: '', surface: '', course: '', course_id: '', ...o });
  const L = hoverLog([row('2026-12-29'), row('2026-12-27'), row('2026-12-20', { category: 'race', distance_mi: 3.12, moving_sec: 1180, elapsed_sec: 1182 }), row('2026-12-10', { category: 'race', distance_mi: 3.1, moving_sec: 1200, elapsed_sec: 2400, course_id: 'vc' }), row('2026-12-01', { category: 'crosstrain' }), row('2026-11-01', { laps: JSON.stringify([{ m: 1600, s: 480, hr: 140 }, { m: 1600, s: 360, hr: 170 }, { m: 1600, s: 500, hr: 150 }]) }), row('2025-11-01')], [{ m: 5000, sec: 1181, surf: 'road', days: 9 }], today);
  ok(L.races.length === 2 && L.races[1].surf === 'xc' && L.races[1].sec === 1200, `races: ${JSON.stringify(L.races)}`); ok(L.runs.length === 2 && L.runs[1].best.sec === 360 && L.runs[1].best.hr === 170 && L.runs[1].hr_5min === 170, `runs: ${JSON.stringify(L.runs)}`);
  ok(bestStretch([{ m: 400, s: 60 }, { m: 400, s: 200 }]) === null && !('hr' in bestStretch([{ m: 1000, s: 240 }])), 'best stretch of short or HR-less laps');
}

// 5. Files.
ok(hoverProblem(w) === null, `built-in: ${hoverProblem(w)}`);
const R = w.trees.race, set = (trees) => ({ trees: { ...w.trees, race: { ...R, trees } } }), bad = [{ fit: {} }, { trees: null }, { fit: { ...w.fit, prec: [[1]] } }, { fit: { ...w.fit, walk: [0, 0] } }, { fit: { ...w.fit, target: [9, 9] } }, { fit: { ...w.fit, net: [] } }, { trees: { race: R } }, { trees: { ...w.trees, extra: R } }, set([[[0, 1, 0, 0, 0]]]), set([[[0, 1, 0, 1, 9], [-1, 0]]]), set([...R.trees, [[99, 1, 0, 1, 2], [-1, 0], [-1, 0]]])];
for (const b of bad) { try { validateModel({ ...model, weights: { ...w, ...b } }); ok(false, `a damaged file was accepted: ${JSON.stringify(b).slice(0, 80)}`); } catch (e) { ok(e instanceof ModelError, `wrong error: ${e}`); } }
console.log(failed ? `${failed} of ${n} FAILED` : `ok: ${n} Curve Hover checks hold`);
process.exit(failed ? 1 : 0);
