// Public catalog, inference and account boundaries for the experimental model.
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { DEFAULTS, pickedModels, predictEvent, validateModel } from '../src/models.js';
import file from '../models/kestrel-lift-1.0.json' with { type: 'json' };
import hoverFile from '../models/curve-hover.json' with { type: 'json' };
import { fitOne } from '../src/one.js';
import { hover } from '../src/hover.js';
import { fitRaces } from '../src/racefit.js';
import curveFile from '../models/kestrel-curve.json' with { type: 'json' };
import cases from './hover-cases.json' with { type: 'json' };
import { BUILTIN, adultRunner, modelSet } from '../src/models.js';

const id = 'kestrel/kestrel-lift-1.0';
const reads = [];
const DB = { prepare(sql) {
  let values;
  return {
    bind(...args) { values = args; return this; },
    async run() {},
    async first() {
      if (sql.includes('FROM api_keys')) return { id: 'test-key', person_id: 'viewer' };
      if (sql.includes('FROM people WHERE id')) reads.push(values[0]);
      return { calls: 1, n: 0 };
    },
    async all() {
      if (sql.includes('FROM workouts')) {
        reads.push(values[0]);
        return { results: [{ date: new Date(Date.parse(values[1]) - 7 * 864e5).toISOString().slice(0,10),
          category: 'race', distance_mi: 5000 / 1609.344, moving_sec: 1260 }] };
      }
      return { results: [] };
    },
  };
} };
async function request(path, body, status = 200, headers = {}) {
  const init = body && { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
  const res = await worker.fetch(new Request('https://example.org/api/' + path, init), { DB });
  const data = await res.json();
  assert.equal(res.status, status, path + ' ' + JSON.stringify(data).slice(0,200));
  return data;
}
const cfg = await request('config');
assert.deepEqual(cfg.defaults, DEFAULTS);
assert.equal(cfg.defaults.race, id);
assert.equal(cfg.defaults.marathon, id);
assert.ok(cfg.oneEvents.find((e) => e.key === 'marathon' && e.m === 42195));
assert.ok(!cfg.labEvents.find((e) => e.key === 'marathon'));
const list = await request('lab/models?q=Kestrel%20Lift');
assert.ok(list.models.some((m) => m.id === id && m.kind === 'unified-curve'));
const path = 'lab/models/' + encodeURIComponent(id);
assert.equal((await request(path)).model.version, file.version);
const downloaded = await request(path + '?download=1');
const { hover: hoverWeights, ...own } = downloaded.weights;
assert.deepEqual(own, file.weights);
assert.deepEqual(hoverWeights, hoverFile.weights);
validateModel(downloaded);
for (const breakModel of [
  (w) => w.heads.pop(), (w) => w.heads[0][0].w[0].pop(), (w) => { w.heads[1][1].b[0] = Infinity; },
  (w) => w.races.att.blocks[0].qkv.w[3].pop(), (w) => { w.races.cov[0][0] = -1; }, (w) => w.race.mu[0].pop(), (w) => w.load.cov.pop(),
]) {
  const copy = structuredClone(downloaded);
  breakModel(copy.weights);
  assert.throws(() => validateModel(copy), /heads|race|load/);
}
// A saved pick of One is honoured for both of its purposes and for an event; other models keep their one purpose.
const lite = 'kestrel/kestrelpredict-lite';
const chosen = await pickedModels(DB, 'viewer', JSON.stringify({ models: { race: lite }, event_models: { 'race:5K': id } }));
assert.equal(chosen.race.id, lite);
assert.equal(chosen.$slots['race:5K'].id, id);
assert.deepEqual(await pickedModels(DB, 'viewer', JSON.stringify({ models: { marathon: lite } })), {});
const today = '2026-12-01';
const ask = (params, status) => request('lab/try', { model: id, today, event: 'road10k', ...params }, status);
const prs = [{ event: 'road5k', time: '20:00', date: '2026-11-30' }];
const example = await ask({ prs });
assert.ok(example.curve.provisional && example.curve.cs === undefined);
assert.equal(example.curve.line.length, 9);
for (const event of ['road5k','half','marathon']) {
  const out = await ask({ prs, event });
  assert.deepEqual(out.curve, example.curve);
  const { m } = cfg.oneEvents.find((e) => e.key === event);
  const { sec, lo, hi, fit } = out.prediction;
  assert.deepEqual(out.curve.line.find(([d]) => m === d), [m,sec,lo,hi,fit]);
  assert.ok(fit < sec, 'a good day is faster than a typical race');
}
assert.ok((await ask({ prs, event: '1000', sex: 'f' })).curve.cs > 0);
assert.equal(predictEvent(file, [{ key: '800', m: 800, sec: 139 }], { key: '800', m: 800, surf: 'track' }), null);
for (const event of ['none','S5000']) await ask({ prs, event }, 400);
for (const event of ['100','400','600','S2000']) assert.ok((await ask({ prs, event })).prediction.fit > 0);
for (const date of [today, '2026-12-02', '2023-01-02', 'bogus']) {
  assert.equal((await ask({ prs: [{ ...prs[0], date }] })).prediction, null);
}
const runs = Array.from({ length: 40 }, (_, i) => ({
  date: new Date(Date.parse(today) - (i + 1) * 864e5).toISOString().slice(0,10), miles: 5, minutes: 40,
}));
const mixed = await ask({ prs, runs: [...runs, { ...runs[0], date: today }], sex: 'm' });
assert.deepEqual(mixed.used, { races: 1, runs: 39, load: true, hover: true });
assert.equal(mixed.curve.surface, 'road');
assert.ok((await ask({ runs: runs.slice(0,14) })).prediction.sec > 0); // a few runs are enough up to the half
assert.equal((await ask({ runs: runs.slice(0,14), event: 'marathon' })).prediction, null);
const baseline = await request('lab/try', { today, training: runs, sex: 'f' });
const load = await ask({ event: 'marathon', training: runs, sex: 'f' });
assert.equal(baseline.model, DEFAULTS.marathon);
assert.ok(Math.abs(load.prediction.sec - baseline.prediction.sec) < 1e-6);
assert.match(load.note, /training alone/);
assert.deepEqual(load, await ask({ event: 'marathon', runs, sex: 'f' }));
await ask({ my_log: true, person_id: 'other' }, 401);
assert.deepEqual(reads, []);
const mine = await request('v1/predict', { model: id, my_log: true, person_id: 'other', event: 'marathon', prs, runs }, 200,
  { Authorization: 'Bearer kst_' + 'a'.repeat(32) });
assert.deepEqual(mine.used, { races: 1, runs: 0, load: false });
assert.deepEqual(reads, ['viewer', 'viewer', 'viewer']);
// One with Curve Hover inside: a longer race is never faster, ranges stay ordered, and the Curve answers up to the mile.
const full = BUILTIN.find((m) => m.id === id);
const distances = [400, 800, 1500, 1609.344, 2000, 3000, 4000, 5000, 8000, 10000, 15000, 21097.5, 30000, 42195];
let ordered = 0;
for (const c of cases) {
  const male = c.sex === 'm' ? 1 : 0;
  const one = fitOne(full.weights, { ...c, male });
  if (!one) continue;
  let time = 0, speed = Infinity;
  for (const m of distances) {
    const r = one.predict(m, 'road');
    if (!r) continue;
    assert.ok(r.lo <= r.sec && r.sec <= r.hi, `range at ${m}`);
    assert.ok(r.sec > time && m / r.sec <= speed * 1.002, `order at ${m}: ${time} then ${r.sec} ${one.used.hover}`);
    time = r.sec; speed = m / r.sec; ordered++;
  }
  const raced = c.races.filter((r) => r.m >= 400 && (r.days ?? 365) <= 730);
  if (raced.length && one.used.hover) {
    const curveOnly = fitOne({ ...full.weights, hover: hoverFile.weights }, { races: c.races, runs: c.runs, male }).predict(1609.344, 'track');
    const bare = fitRaces(full.weights.races, c.races.filter((r) => r.days == null || r.days >= 1 && r.days <= 730), male).predict(1609.344, 'track');
    assert.ok(Math.abs(curveOnly.sec / bare.sec - 1) < 0.01, `mile left the race curve: ${curveOnly.sec} ${bare.sec}`);
  }
}
assert.ok(ordered > 300, `only ${ordered} points checked`);
// The app's own path: results plus training runs.
const app = modelSet({}, 'm');
const results = [{ m: 5000, sec: 1150, surf: 'track', days: 40 }, { m: 1600, sec: 320, surf: 'track', days: 20 }];
const before = app.raceAny(results, { m: 10000, surf: 'track' }, '10K');
// Without training (school age, unknown age), the app's results are all track, so One is the race curve.
for (const m of [800, 1609.344, 5000, 10000]) {
  const a = app.raceAny(results, { m, surf: 'track' }).sec, b = fitRaces(full.weights.races, results, 1).predict(m, 'track').sec;
  assert.ok(Math.abs(a / b - 1) < 0.005, `school-age estimate left the race curve at ${m}: ${a} ${b}`);
}
assert.ok(!adultRunner({ class_year: 'Junior', settings: '{"profile":{"birth_year":1980}}' }) && !adultRunner({}) && adultRunner({ class_year: 'Adult' }) && adultRunner({ settings: '{"profile":{"birth_year":1990}}' }), 'who counts as an adult');
app.useLog(Array.from({ length: 40 }, (_, i) => ({ m: 8000, sec: 2400, days: 2 * i + 1 })));
const after = app.raceAny(results, { m: 10000, surf: 'track' }, '10K');
assert.ok(before.sec > 0 && after.sec > 0 && before.sec !== after.sec, 'training did not reach the app estimate');
assert.ok(app.curveNumbers(results, true).line.length > 8, 'no curve numbers on the default');
console.log('ok: Kestrel Lift-1.0 catalog, downloads, validation, forecasts, defaults and log ownership');
