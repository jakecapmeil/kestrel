// The curve models (src/curve.js): the app gives the trained models' own answers (research/curve/cases.py wrote them for made-up
// runners), every curve behaves like a runner, and a damaged model file is refused.   node scripts/check-curve.mjs
import { readFileSync } from 'node:fs';
import { fitCurve, loadCurve, speedScore, curveProblem } from '../src/curve.js';
import { computeFitness } from '../src/train/fitness.js';
import { snapshotModel, snapshotOf } from '../src/train/calibration.js';
import { modelSet, pickedModels, validateModel, marathonAny, ModelError } from '../src/models.js';

let failed = 0, n = 0;
const ok = (cond, msg) => { n++; if (!cond) { failed++; if (failed < 15) console.error('FAIL', msg); } };
const J = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const race = J('../models/kestrel-curve.json'), mara = J('../models/kestrel-curve-marathon.json'), cases = J('./curve-cases.json');
const near = (r, want, tol, name) => ok(r && [r.sec, r.lo, r.hi].every((v, i) => Math.abs(v / want[i] - 1) < tol), `${name}: ${[r?.sec, r?.lo, r?.hi]} not ${want}`);

// 1. Python's answers, and 2. the shape: farther takes longer at a slower pace, the range holds the estimate, 0 to 100 scores.
const EV = [400, 800, 1000, 1609.344, 3000, 3200, 5000, 8000, 10000, 16093.4, 21097.5];
cases.race.forEach((c, i) => {
  const f = fitCurve(race.weights, c.results, c.male);
  near(f.predict(c.m, c.surf), c.want, 2e-4, `race case ${i}`);
  for (const surf of ['road', 'indoor', 'xc', 'track']) {
    const v = EV.map((m) => f.predict(m, surf));
    for (let k = 1; k < EV.length; k++) ok(v[k].sec > v[k - 1].sec && v[k].sec / EV[k] >= v[k - 1].sec / EV[k - 1] - 1e-9, `race case ${i}, ${surf}: ${EV[k]} m is not slower than ${EV[k - 1]} m`);
  }
  const t = EV.map((m) => f.predict(m));
  ok(t.every((x) => x.lo < x.sec && x.sec < x.hi), `race case ${i}: the range misses the estimate`);
  const s = speedScore(t[6].sec, c.male); ok(s > 0 && s < 100, `race case ${i}: score ${s}`);
});
cases.marathon.forEach((c, i) => near(loadCurve(mara.weights, c.days.map(([ago, km, min]) => ({ ago, km, min })), c.male, c.age, c.span), c.want, 5e-4, `marathon case ${i}`));

// 3. The order results are listed in does not matter, and one old slow race says less than a new one.
{
  const rs = cases.race.find((c) => c.results.length === 8).results, a = fitCurve(race.weights, rs, 1).predict(5000).sec, b = fitCurve(race.weights, [...rs].reverse(), 1).predict(5000).sec;
  ok(Math.abs(a / b - 1) < 1e-6, `order changed the answer: ${a} ${b}`);
  const one = (days) => fitCurve(race.weights, [{ m: 5000, sec: 1000, surf: 'track', days }], 1).predict(5000);
  ok(one(7).hi / one(7).lo < one(600).hi / one(600).lo, 'an old result should leave a wider range');
}

// 4. A slower runner gets a slower estimate, far past the college runners the race curve learned from.
for (const male of [0, 1]) {
  const est = (sec) => fitCurve(race.weights, [{ m: 5000, sec, surf: 'road', days: 20 }], male), t = Array.from({ length: 95 }, (_, i) => est(780 + 30 * i));
  t.forEach((f, i) => { if (i) for (const m of [1609.344, 5000, 10000]) ok(f.predict(m).sec > t[i - 1].predict(m).sec, `a slower 5K (${780 + 30 * i} s) gave a faster ${m} m`); });
  // One result is weighed against the average runner, but never pulled far from what was run.
  t.forEach((f, i) => { const r = f.predict(5000).sec / (780 + 30 * i); ok(r > 0.88 && r < 1.12, `a 5K of ${780 + 30 * i} s was read as ${(r * 100).toFixed(0)}% of it`); });
  const log = (pace) => loadCurve(mara.weights, Array.from({ length: 78 }, (_, i) => ({ ago: 1 + Math.floor(i * 7 / 3), km: i % 3 ? 8 : 20, min: (i % 3 ? 8 : 20) * pace * (1 + 0.04 * Math.sin(i)) })), male, 1, 300);
  let was = 0; for (let p = 3.6; p <= 9; p += 0.2) { const f = log(p); ok(f.sec > was, `slower training (${p.toFixed(1)} min/km) gave a faster marathon`); was = f.sec; }
}

// 5. Files. Limits stop a file whose range or chart would have no end.
for (const [file, bad] of [[race, [{ mu: [] }, { cov: [[1]] }, { enc: {} }, { s: 'x' }, { gate: null }, { s: [40, 40, 40, 40] }, { tau: [0.02, 0.02, 0.02, 1e6] }, { q: 9 }, { offd: [0, 0, 0, -0.03] }]], [mara, [{ mu: null }, { gru: {} }, { head: [] }, { gate: [1, 0] }, { sm: 1e9 }, { t: [1e9, 0, 0, 0] }]]]) {
  ok(curveProblem(file.kind, file.weights) === null, `built-in ${file.slug}: ${curveProblem(file.kind, file.weights)}`);
  for (const b of bad) { try { validateModel({ ...file, weights: { ...file.weights, ...b } }); ok(false, `a damaged ${file.slug} was accepted: ${JSON.stringify(b)}`); } catch (e) { ok(e instanceof ModelError, `wrong error: ${e}`); } }
}
// 6. A training row without a date is dropped, not counted as a day.
{
  const log = Array.from({ length: 80 }, (_, i) => ({ date: new Date(Date.UTC(2026, 11, 28 - i)).toISOString().slice(0, 10), miles: i % 7 ? 5 : 12, minutes: (i % 7 ? 5 : 12) * 8.5 }));
  const a = marathonAny(mara, log, '2026-12-29', 'm').sec; for (const date of ['', undefined, 'soon']) ok(marathonAny(mara, [...log, { date, miles: 5, minutes: 40 }], '2026-12-29', 'm').sec === a, `a row dated ${date} changed the marathon`);
  ok(marathonAny(mara, [...log].reverse(), '2026-12-29', 'm').sec === a, 'reordering tied runs changed the marathon');
}
// Defaults flow through API and Fitness States. A saved old choice must still take precedence.
{
  const empty = modelSet({}, 'm');
  const pick = { models: { race: 'kestrel/kestrelpredict-lite', marathon: 'kestrel/kestrelpredict-marathon' },
    event_models: { 'race:5K': 'kestrel/vdot' } };
  const prior = modelSet(await pickedModels(null, 'runner', JSON.stringify(pick)), 'm');
  ok(empty.ids.race === 'kestrel/kestrel-lift-1.0' && empty.ids.marathon === 'kestrel/kestrel-lift-1.0', 'wrong default models');
  ok(empty.ids.short === 'kestrel/kestrel-lift-1.0' && !empty.ids.course, 'wrong short default');
  ok(prior.ids.race === pick.models.race && prior.ids.marathon === pick.models.marathon && prior.ids['race:5K'] === 'kestrel/vdot', 'lost saved choices');
  const old = modelSet(await pickedModels(null, 'runner', JSON.stringify({ models: { race: 'kestrel/kestrel-one' }, event_models: { 'race:5K': 'kestrel/kestrel-one' } })), 'm');
  ok(old.ids.race === empty.ids.race && old.ids['race:5K'] === empty.ids.race, 'a pick saved under the old name was lost');
  const person = { sex: 'm', prs: JSON.stringify({ '1600': { time: '5:10', date: '2026-09-01' } }) };
  const workouts = Array.from({ length: 25 }, (_, i) => ({ date: new Date(Date.UTC(2026, 11, 28 - i * 3)).toISOString().slice(0, 10),
    category: 'easy', distance_mi: 5, moving_sec: 2700 }));
  const run = (models) => computeFitness({ person, workouts, days: [], models }, '2026-12-29');
  const a = run(empty), b = run(prior);
  ok(a.curve && a.race_model.name === 'Kestrel Lift-1.0' && a.model_marathon.startsWith('Kestrel Lift-1.0'), 'fitness did not use curves');
  ok(!b.curve && b.model === 'KestrelPredict-Lite v1.1' && b.model_marathon.startsWith('KestrelPredict-Marathon'), 'lost old models');
  const snap = JSON.parse(snapshotOf(b)).models;
  ok(snapshotModel(snap, '5K') === 'Daniels VDOT 1979' && snapshotModel(snap, 'marathon') === b.model_marathon &&
    snapshotModel(snap, '600') === b.model_short && snapshotModel(snap, '800') === b.model, 'snapshot lost model identity');
  const { default: worker } = await import('../src/index.js');
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ calls: 1 }) }) }) } };
  const ask = async (body) => {
    const res = await worker.fetch(new Request('https://example.org/api/lab/try', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), env);
    const data = await res.json();
    ok(res.ok && data.prediction?.sec > 0, 'no Lab prediction for ' + (body.event || 'training'));
    return data.model;
  };
  const five = { event: '5000', prs: [{ event: '1600', time: '5:05' }], sex: 'f' };
  const training = workouts.map((r) => ({ date: r.date, miles: r.distance_mi, minutes: r.moving_sec / 60 }));
  ok(await ask(five) === empty.ids.race, 'Lab race default');
  ok(await ask({ ...five, event: '600' }) === empty.ids.short, 'Lab short default');
  ok(await ask({ training, today: '2026-12-29' }) === empty.ids.marathon, 'Lab marathon default');
  ok(await ask({ ...five, model: pick.models.race }) === pick.models.race, 'Lab ignored the requested model');
}
console.log(failed ? `${failed} of ${n} FAILED` : `ok: ${n} curve checks hold`);
process.exit(failed ? 1 : 0);
