// The runner filter (src/filter.js) against the Python it was trained in, and the odd inputs the app can send it.
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { BUILTIN, DEFAULTS, adultRunner, marathonAny, modelSet, predictEvent, validateModel } from '../src/models.js';
import { fitOne, oneForecast } from '../src/one.js';
import inputs from './hover-cases.json' with { type: 'json' };
import answers from './filter-cases.json' with { type: 'json' };

const id = 'kestrel/kestrel-soar-1.0', model = BUILTIN.find((m) => m.id === id), w = model.weights;
assert.ok(!Object.values(DEFAULTS).includes(id), 'still a model to pick, not the default');

// Python and JavaScript give the same times and ranges.
const ask = [[800, 'track'], [5000, 'road'], [8000, 'xc'], [42195, 'road']];
let compared = 0, worst = 0;
for (const { case: i, day, want } of answers) {
  const c = inputs[i], f = fitOne(w, { races: c.races, runs: c.runs, age: c.age, male: +(c.sex === 'm'), day });
  ask.forEach(([m, surf], k) => {
    const r = f.predict(m, surf);
    if (!want[k] || (!c.races.length && m < 400)) return assert.equal(r, null);
    [r.sec, r.lo, r.hi, r.fit].forEach((x, j) => { worst = Math.max(worst, Math.abs(x / want[k][j] - 1)); compared++; });
  });
}
assert.ok(compared > 700, `only ${compared} numbers compared`); assert.ok(worst < 2e-4, `worst gap ${worst}`);

// Ranges stay ordered, a good day is never slower, and a longer race is never faster or at a faster pace.
// Pace order is held at the twelve distances the network knows; between them it may slip by half a percent.
const far = [400, 800, 1500, 1609.344, 3000, 5000, 8000, 10000, 15000, 21097.5, 30000, 42195, 44000];
const sane = (f, surf = 'road', from = far) => { let time = 0, speed = Infinity; for (const m of from) { const r = f.predict(m, surf); if (!r) continue; assert.ok(r.lo < r.sec && r.sec < r.hi && r.fit <= r.sec && r.sec > time && m / r.sec <= speed * 1.006, `${m} ${surf}`); time = r.sec; speed = m / r.sec; } return f; };
for (const c of inputs) { const f = fitOne(w, { ...c, male: +(c.sex === 'm'), day: 100 }); if (f) for (const s of ['road', 'track', 'indoor', 'xc']) sane(f, s); }

// What the app can send: undated PRs, no sex, a steeplechase, a lone sprint, text in place of a surface, junk, very old or very long races.
const day = 120, pr = { m: 5000, sec: 1200, surf: 'road', best: true };
sane(fitOne(w, { races: [pr], day })); sane(fitOne(w, { races: [pr], male: 0, day })); sane(fitOne(w, { races: [{ ...pr, surf: undefined }], male: 1, day }));
assert.ok(fitOne(w, { races: [{ m: 100, sec: 11.9, surf: 'track' }], male: 1, day }).predict(200, 'track').sec > 20);
const chase = fitOne(w, { races: [pr, { m: 3000, sec: 700, surf: 'track', steeple: true, days: 30 }], male: 1, day });
assert.ok(chase.predict(3000, 'track', true).sec > chase.predict(3000, 'track').sec);
assert.equal(fitOne(w, { races: [{ ...pr, days: 900 }, { m: 5000, sec: 1 }, null, { m: NaN, sec: 5 }], runs: [], male: 1 }), null);
assert.equal(fitOne(w, { male: 1 }), null);
const f1 = fitOne(w, { races: [pr], male: 1, day }); { const r = f1.predict(5000, 'road'); assert.ok(r.fit < r.sec * 0.99, 'with races alone a good day is clearly ahead of a typical one'); } assert.equal(f1.predict(5000, 'moon'), null); assert.equal(f1.predict(60000, 'road'), null); assert.equal(f1.predict(10, 'track'), null);
// Runs alone: any log up to the half, 15 running days for a marathon. Order in must not matter.
const runs = Array.from({ length: 300 }, (_, i) => ({ m: 8000 + 900 * (i % 7), sec: (8000 + 900 * (i % 7)) * (0.31 + 0.01 * (i % 5)), days: 1 + i, hr: i % 3 ? 140 + i % 20 : undefined, hr_max: i % 3 ? 178 : undefined }));
const few = fitOne(w, { runs: runs.slice(0, 5), male: 1, day }); assert.ok(few.predict(10000, 'road')); assert.equal(few.predict(42195, 'road'), null);
const a = sane(fitOne(w, { races: [{ ...pr, days: 40 }], runs, male: 1, day })), b = fitOne(w, { races: [{ ...pr, days: 40 }], runs: [...runs].reverse(), male: 1, day });
assert.ok(Math.abs(a.predict(10000, 'road').sec / b.predict(10000, 'road').sec - 1) < 1e-3); assert.ok(sane(fitOne(w, { runs, male: 0, day })).predict(42195, 'road'));

// Through the app's own doors.
assert.ok(oneForecast(w, { races: [{ ...pr, days: 30 }], runs: [] }, { m: 10000, surf: 'road' }, '').curve.line.length >= 9);
assert.ok(predictEvent(model, [{ key: '1600', m: 1600, sec: 300, surf: 'track' }], { key: '5000', m: 5000, surf: 'track' }, 'm').sec > 900);
const set = modelSet({ race: model, short: model, marathon: model }, 'm'), results = [{ m: 5000, sec: 1150, surf: 'track', days: 40 }, { m: 1600, sec: 320, surf: 'track', days: 20 }];
const before = set.raceAny(results, { m: 10000, surf: 'track' }, '10K'); set.useLog(runs); const after = set.raceAny(results, { m: 10000, surf: 'track' }, '10K');
assert.ok(before.sec > 0 && after.sec > 0 && before.sec !== after.sec, 'training is read'); assert.ok(set.curveNumbers(results, true).line.length === 12);
const today = '2026-12-01', date = (d) => new Date(Date.parse(today) - d * 864e5).toISOString().slice(0, 10), training = runs.slice(0, 80).map((r) => ({ date: date(r.days), miles: r.m / 1609.344, minutes: r.sec / 60 }));
assert.ok(marathonAny(model, training, today, 'm').sec > 7200); assert.ok(marathonAny(model, training, today).hi > 7200); assert.equal(marathonAny(model, training.slice(0, 5), today, 'm'), null);
assert.equal(adultRunner({}), false);
const DB = { prepare: () => ({ bind() { return this; }, async first() { return { calls: 1, n: 0 }; }, async all() { return { results: [] }; }, async run() {} }) };
const api = async (path, body) => (await worker.fetch(new Request('https://example.org/api/' + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), { DB })).json();
const said = await api('lab/try', { model: id, today, event: 'half', prs: [{ event: 'road5k', time: '20:00', date: date(20) }], sex: 'f' });
assert.ok(said.prediction.fit <= said.prediction.sec); assert.equal((await api('lab/models/' + encodeURIComponent(id))).model.name, model.name);

// A file is checked before it is stored.
const { slug, builtin, id: _, ...file } = model; validateModel(structuredClone(file));
for (const [name, spoil] of Object.entries({
  width: (x) => { x.filter.width = 190; }, text: (x) => { x.filter.packed = '!' + x.filter.packed.slice(1); }, short: (x) => { x.filter.packed = x.filter.packed.slice(8); }, infinite: (x) => { x.filter.packed = 'AHwA' + x.filter.packed.slice(4); },
  spread: (x) => { x.filter.stats[1][3] = 0; }, ranges: (x) => { x.filter.ranges.typical[0].pop(); }, curve: (x) => { x.races.cov[0][0] = -1; }, missing: (x) => { delete x.races; },
})) { const bad = structuredClone(file); spoil(bad.weights); assert.throws(() => validateModel(bad), /filter|races/, name); }
console.log(`filter checks passed: ${compared} numbers match Python, worst gap ${(100 * worst).toFixed(4)}%`);
