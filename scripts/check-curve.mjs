// The curve models (src/curve.js): the app gives the trained models' own answers (research/curve/cases.py wrote them for made-up
// runners), every curve behaves like a runner, and a damaged model file is refused.   node scripts/check-curve.mjs
import { readFileSync } from 'node:fs';
import { fitCurve, loadCurve, speedScore, curveProblem } from '../src/curve.js';
import { validateModel, ModelError } from '../src/models.js';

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
  const t = EV.map((m) => f.predict(m));
  for (let k = 1; k < EV.length; k++) ok(t[k].sec > t[k - 1].sec && t[k].sec / EV[k] >= t[k - 1].sec / EV[k - 1] - 1e-9, `race case ${i}: ${EV[k]} m is not slower than ${EV[k - 1]} m`);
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

// 4. Files.
for (const [file, bad] of [[race, [{ mu: [] }, { cov: [[1]] }, { enc: {} }, { s: 'x' }]], [mara, [{ mu: null }, { gru: {} }, { head: [] }]]]) {
  ok(curveProblem(file.kind, file.weights) === null, `built-in ${file.slug}: ${curveProblem(file.kind, file.weights)}`);
  for (const b of bad) { try { validateModel({ ...file, weights: { ...file.weights, ...b } }); ok(false, `a damaged ${file.slug} was accepted: ${JSON.stringify(b)}`); } catch (e) { ok(e instanceof ModelError, `wrong error: ${e}`); } }
}
console.log(failed ? `${failed} of ${n} FAILED` : `ok: ${n} curve checks hold`);
process.exit(failed ? 1 : 0);
