// Kestrel Lift-1.0's race curve (src/racefit.js) and what the app makes of it. Every runner here is made up.
import assert from 'node:assert/strict';
import one from '../models/kestrel-lift-1.0.json' with { type: 'json' };
import cases from './race-cases.json' with { type: 'json' };
import { fitRaces, racesProblem } from '../src/racefit.js';
import { modelSet } from '../src/models.js';
import { computeFitness } from '../src/train/fitness.js';

const w = one.weights.races, near = (a, b, by, what) => assert.ok(Math.abs(a / b - 1) <= by, `${what}: ${a} and ${b}`);
assert.equal(racesProblem(w), null);
// 1. The same numbers as the PyTorch model, which does not have the rule about recent fast races.
const plain = { ...w, trust: 0, grace: 0.1 };
for (const [i, c] of cases.entries()) {
  const p = fitRaces(plain, c.results, c.male).predict(c.m, c.surf);
  [p.fit, p.sec, p.lo, p.hi].forEach((v, k) => assert.ok(Math.abs(Math.log(v) - c.want[k]) < 5e-4, `case ${i} value ${k}: ${Math.log(v)} and ${c.want[k]}`));
}
// 2. Order of the list does not matter. Nothing usable gives no answer.
const c = cases[7]; near(fitRaces(w, [...c.results].reverse(), 1).predict(800).sec, fitRaces(w, c.results, 1).predict(800).sec, 1e-6, 'order of results');
for (const bad of [[], null, [{ m: 100, sec: 5, days: 3 }], [{ m: 5000, sec: 1200, days: 900 }]]) assert.equal(fitRaces(w, bad, 1), null);
// 3. A longer race takes longer, and past 400 m never comes out faster than 0.5% over the pace of a shorter one, for every kind of runner.
const M = Array.from({ length: 40 }, (_, i) => 60 * (42195 / 60) ** (i / 39)), runners = [[[100, 11]], [[100, 18]], [[400, 52], [800, 118]], [[5000, 840]], [[5000, 1500]], [[5000, 1800]], [[5000, 2400]], [[5000, 3300]], [[42195, 18000]], [[800, 400]], [[100, 12.5], [5000, 1300]]];
for (const r of runners) for (const male of [0, 1]) for (const best of [false, true]) {
  const f = fitRaces(w, r.map(([m, sec]) => ({ m, sec, surf: 'track', days: 20, best })), male); let last = null;
  for (const m of M) {
    const p = f.predict(m); assert.ok(p.fit < p.sec && p.lo < p.sec && p.sec < p.hi, `range at ${m}`);
    if (last) for (const k of ['fit', 'sec', 'lo', 'hi']) { assert.ok(p[k] > last[1][k], `${JSON.stringify(r)} ${k}: ${m} m not slower than ${last[0]} m`); if (last[0] >= 400) assert.ok(p[k] / m > 0.995 * last[1][k] / last[0], `${JSON.stringify(r)} ${k}: pace at ${m}`); }
    last = [m, p];
  }
  // 4. Asked for the race it was given, it stays near it, slow runners included; and a slow distance runner is no sprinter.
  const [m, sec] = r[0]; near(f.predict(m).sec, sec, 0.1, `${m} m in ${sec}`);
}
assert.ok(fitRaces(w, [{ m: 5000, sec: 2400, surf: 'track', days: 20 }], 1).predict(100).fit > 14, 'a 40-minute 5K is not an 11-second 100');

// ---- the app ----
const today = '2026-12-31', day = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10), T = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const app = (prs, races = [], sex = 'm') => computeFitness({ person: { prs: JSON.stringify(prs), sex, class_year: 'Junior', settings: '{}' }, models: modelSet({}, sex), days: [], maxHr: null,
  workouts: races.map(([m, sec, ago], i) => ({ strava_id: `r${i}`, date: day(ago), name: 'race', category: 'race', distance_mi: m / 1609.344, raw_distance_mi: m / 1609.344, moving_sec: sec, elapsed_sec: sec, surface: 'track' })) }, today);
const row = (f, k) => f.estimates.find((e) => e.event === k);
// 5. The flaw this model was made to fix: a runner who has just run faster than ever is never told they can only run slower, whatever last season says.
for (const [now, then] of [[274, 320], [300, 330], [330, 360]]) {
  const f = app({ 1600: { time: T(now), date: day(18) }, 800: { time: T(then * 0.46), date: day(210) } }, [250, 230, 215, 100, 60].map((ago, i) => [1600, then - 4 * i, ago])), e = row(f, '1600');
  assert.ok(e.sec <= now * 1.0055, `ran ${now}, told ${e.sec}`); assert.ok(e.sec > now * 0.96, `told ${e.sec} after ${now}`); assert.ok(e.typical_sec > e.sec && e.lo <= e.sec && e.hi > e.typical_sec);
  assert.equal(e.plus_minus_pct, undefined); near(f.zones.find((z) => z.key === 'mile').sec, e.typical_sec * 1609.344 / 1600, 0.002, 'training paces come from a typical race');
}
// One PR and nothing else: what the runner could do is near it, and an ordinary race is not faster than it.
for (const [k, s] of [['1600', 290], ['5K', 1150], ['5K', 1900], ['800', 150]]) { const e = row(app({ [k]: { time: T(s), date: day(26) } }), k); assert.ok(e.sec > s * 0.983 && e.sec < s * 1.006 && e.typical_sec > s, `${k} PR ${s}, told ${e.sec}, usually ${e.typical_sec}`); }
// 6. Sprints and steeples count as evidence, alone too, and one good mark is not read as an ordinary day.
const sprinter = app({ 100: { time: '11.4', date: day(20) }, 200: { time: '23.1', date: day(20) } });
assert.equal(sprinter.estimates.length, 13); near(row(sprinter, '100').sec, 11.4, 0.025, 'sprinter 100'); near(row(sprinter, '400').sec, 51, 0.05, 'sprinter 400'); assert.equal(row(sprinter, '5K').confidence, 'low'); assert.equal(sprinter.sources.length, 2);
near(row(app({ '3000 SC': { time: '10:40', date: day(60) } }), '3000SC').sec, 640, 0.05, 'steeple');
assert.ok(row(app({ 100: { time: '13.2', date: day(9) } }, [], ''), '100').sec > 12.5, 'sex not given');
// 7. Another model picked for the race slot never sees a 100 or a steeple, and one picked for the short slot still works.
const LITE = (await import('../src/models.js')).BUILTIN.find((m) => m.slug === 'kestrelpredict-lite'), SHORT = (await import('../src/models.js')).BUILTIN.find((m) => m.slug === 'kestrelpredict-short');
const picked = (prs) => computeFitness({ person: { prs: JSON.stringify(prs), sex: 'm', settings: '{}' }, models: modelSet({ race: LITE, short: SHORT }, 'm'), workouts: [], days: [], maxHr: null }, today);
const five = { '5K': { time: '18:00', date: day(20) } }, a = picked(five), b = picked({ ...five, 100: { time: '12.0', date: day(20) } });
assert.equal(row(a, '5K').sec, row(b, '5K').sec); assert.equal(row(a, '5K').typical, undefined); assert.ok(row(a, '5K').plus_minus_pct > 0 && row(a, '600').sec > 0);
// 8. Broken weights are refused.
for (const f of [(x) => x.mu.pop(), (x) => { x.cov[0][1] += 1; }, (x) => { x.t0[0] = 9; }, (x) => { x.att.u = 0; }, (x) => { x.att.heads = 3; }, (x) => x.att.blocks[1].a.w.pop(), (x) => { x.best = 0; }, (x) => { x.room = [0.01]; }, (x) => { x.s[2] = NaN; }]) { const x = structuredClone(w); f(x); assert.ok(racesProblem(x), String(f)); }
let ms = performance.now(); for (let i = 0; i < 50; i++) fitRaces(w, cases[7].results, 1).predict(1600); ms = (performance.now() - ms) / 50; assert.ok(ms < 25, `${ms} ms a runner`);
console.log(`ok: race curve matches the trained model, orders every distance, and the app leads with a good day (${ms.toFixed(1)} ms a runner)`);
