// Public catalog, inference and account boundaries for the experimental model.
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { DEFAULTS, pickedModels, predictEvent, validateModel } from '../src/models.js';
import file from '../models/kestrel-one.json' with { type: 'json' };

const id = 'kestrel/kestrel-one';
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
assert.ok(!Object.values(cfg.defaults).includes(id));
assert.ok(cfg.oneEvents.find((e) => e.key === 'marathon' && e.m === 42195));
assert.ok(!cfg.labEvents.find((e) => e.key === 'marathon'));
const list = await request('lab/models?q=Kestrel%20One');
assert.ok(list.models.some((m) => m.id === id && m.kind === 'unified-curve'));
const path = 'lab/models/' + encodeURIComponent(id);
assert.equal((await request(path)).model.version, file.version);
const downloaded = await request(path + '?download=1');
assert.deepEqual(downloaded.weights, file.weights);
validateModel(downloaded);
for (const breakModel of [
  (w) => w.heads.pop(), (w) => w.heads[0][0].w[0].pop(), (w) => { w.heads[1][1].b[0] = Infinity; },
  (w) => w.race.mu[0].pop(), (w) => w.load.cov.pop(),
]) {
  const copy = structuredClone(downloaded);
  breakModel(copy.weights);
  assert.throws(() => validateModel(copy), /heads|race|load/);
}
assert.deepEqual(await pickedModels(DB, 'viewer', JSON.stringify({ models: { race: id }, event_models: { 'race:5K': id } })), {});
const today = '2026-12-01';
const ask = (params, status) => request('lab/try', { model: id, today, event: 'road10k', ...params }, status);
const prs = [{ event: 'road5k', time: '20:00', date: '2026-11-30' }];
const example = await ask({ prs });
assert.ok(example.experimental && example.curve.provisional && example.curve.cs === undefined);
assert.equal(example.curve.line.length, 9);
for (const event of ['road5k','half','marathon']) {
  const out = await ask({ prs, event });
  assert.deepEqual(out.curve, example.curve);
  const { m } = cfg.oneEvents.find((e) => e.key === event);
  const { sec, lo, hi } = out.prediction;
  assert.deepEqual(out.curve.line.find(([d]) => m === d), [m,sec,lo,hi]);
}
assert.ok((await ask({ prs, event: '1000', sex: 'f' })).curve.cs > 0);
assert.equal(predictEvent(file, [{ key: '800', m: 800, sec: 139 }], { key: '800', m: 800, surf: 'track' }), null);
for (const event of ['400','S2000','none']) await ask({ prs, event }, 400);
for (const date of [today, '2026-12-02', '2023-01-02', 'bogus']) {
  assert.equal((await ask({ prs: [{ ...prs[0], date }] })).prediction, null);
}
const runs = Array.from({ length: 40 }, (_, i) => ({
  date: new Date(Date.parse(today) - (i + 1) * 864e5).toISOString().slice(0,10), miles: 5, minutes: 40,
}));
const mixed = await ask({ prs, runs: [...runs, { ...runs[0], date: today }], sex: 'm' });
assert.deepEqual(mixed.used, { races: 1, runs: 39, load: true });
assert.equal(mixed.curve.surface, 'road');
assert.equal((await ask({ runs: runs.slice(0,14) })).prediction, null);
const baseline = await request('lab/try', { today, training: runs, sex: 'f' });
const load = await ask({ event: 'marathon', training: runs, sex: 'f' });
assert.equal(baseline.model, DEFAULTS.marathon);
assert.ok(Math.abs(load.prediction.sec - baseline.prediction.sec) < 1e-6);
assert.match(load.note, /extrapolations/);
assert.deepEqual(load, await ask({ event: 'marathon', runs, sex: 'f' }));
await ask({ my_log: true, person_id: 'other' }, 401);
assert.deepEqual(reads, []);
const mine = await request('v1/predict', { model: id, my_log: true, person_id: 'other', event: 'marathon', prs, runs }, 200,
  { Authorization: 'Bearer kst_' + 'a'.repeat(32) });
assert.deepEqual(mine.used, { races: 1, runs: 0, load: false });
assert.deepEqual(reads, ['viewer', 'viewer', 'viewer']);
console.log('ok: Kestrel One catalog, downloads, validation, forecasts, defaults and log ownership');
