// Hugging Face takes a person's own work only: no Kestrel model, no copy of its weights, no copy of someone else's.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import worker from '../src/index.js';
import { BUILTIN, modelSet, pickedModels, validateModel, DEFAULTS } from '../src/models.js';
import { huggingfaceProblem } from '../src/publish.js';
import oneFile from '../models/kestrel-lift-1.0.json' with { type: 'json' };

const mine = (weights, extra = {}) => ({ owner_id: 'me', weights, ...extra });
const own = { exponent: 1.0777, sd: 0.05 };
assert.equal(huggingfaceProblem(mine(own), 'me'), null);
assert.match(huggingfaceProblem(mine(own), 'someone-else'), /your own/);
for (const m of BUILTIN) {
  assert.match(huggingfaceProblem(m, 'me'), /not published/, m.id);
  // a fork, a re-upload of the download, and the same with its keys in another order
  const copy = validateModel(structuredClone({ ...m, kestrel: 1 })).weights;
  assert.ok(huggingfaceProblem(mine(copy), 'me'), `${m.id} copy got through`);
  assert.ok(huggingfaceProblem(mine(Object.fromEntries(Object.entries(copy).reverse())), 'me'), `${m.id} reordered got through`);
}
assert.ok(huggingfaceProblem(mine(oneFile.weights), 'me'), 'the file in the repository got through');
const one = BUILTIN.find((m) => m.id === DEFAULTS.race);
assert.ok(huggingfaceProblem(mine({ ...one.weights, heads: [] }), 'me'), 'a changed wrapper around Kestrel encoders got through');
assert.match(huggingfaceProblem(mine(own), 'me', [own]), /another person/);

// The route refuses before anything is sent anywhere.
let sent = 0;
globalThis.fetch = async () => { sent++; throw new Error('no network here'); };
const DB = { prepare(sql) { return { bind() { return this; }, async run() {}, async all() { return { results: [] }; },
  async first() { return sql.includes('FROM models') ? null : { calls: 1, n: 0 }; } }; } };
const res = await worker.fetch(new Request('https://example.org/api/lab/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: DEFAULTS.race, target: 'huggingface', repo: 'a/b', token: 'x' }) }), { DB });
assert.ok(res.status >= 400 && sent === 0, `signed-out export answered ${res.status}`);

// A lite-trees model retrained by its owner keeps the required feature list and is still theirs.
const lite = BUILTIN.find((m) => m.kind === 'lite-trees');
const retrained = structuredClone(lite.weights);
const nudge = (x, k) => { if (typeof x[k] === 'number' && !Number.isInteger(x[k])) x[k] *= 1.01; else if (x[k] && typeof x[k] === 'object') for (const i of Object.keys(x[k])) if (i !== 'feats') nudge(x[k], i); };
for (const k of Object.keys(retrained)) if (k !== 'feats') nudge(retrained, k);
assert.equal(huggingfaceProblem(mine(retrained), 'me'), null, 'a retrained trees model was refused');

// Signed in, against the real routes and schema: picks are saved and used, and the Hugging Face gate is the one that answers.
const sql = new DatabaseSync(':memory:');
const dir = new URL('../migrations/', import.meta.url);
for (const f of readdirSync(dir).sort()) sql.exec(readFileSync(new URL(f, dir), 'utf8'));
const db = {
  prepare(q) {
    let args = [];
    const o = { bind: (...a) => { args = a; return o; }, first: async () => sql.prepare(q).get(...args) ?? null, all: async () => ({ results: sql.prepare(q).all(...args) }),
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...args).changes) } }) };
    return o;
  },
  batch: async (list) => Promise.all(list.map((s) => s.run())),
};
const env = { DB: db, SUPABASE_URL: 'http://auth.test', SUPABASE_KEY: 'k' };
let pushed = 0;
globalThis.fetch = async (url, init = {}) => {
  if (String(url).startsWith('http://auth.test')) {
    const id = init.headers.Authorization.slice(7);
    return Response.json({ id, email: `${id}@example.org`, email_confirmed_at: '2026-01-01' });
  }
  pushed++;
  throw new Error('no network here');
};
const call = async (who, method, path, body) => {
  const r = await worker.fetch(new Request(`https://example.org${path}`, { method, headers: { Authorization: `Bearer ${who}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json() };
};
await call('me', 'GET', '/api/me');
await call('them', 'GET', '/api/me');
sql.exec('UPDATE people SET age_ok = 1');
const stored = () => JSON.parse(sql.prepare("SELECT settings FROM people WHERE id = 'me'").get().settings || '{}');
const picked = () => pickedModels(db, 'me', sql.prepare("SELECT settings FROM people WHERE id = 'me'").get().settings);

let r = await call('me', 'PUT', '/api/me', { models: { race: 'kestrel/curve-hover', marathon: 'kestrel/kestrel-curve-marathon' }, event_models: { 'race:5K': DEFAULTS.race } });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.models.race, 'kestrel/curve-hover');
let p = await picked();
assert.equal(p.race.kind, 'curve-hover');
assert.equal(p.marathon.kind, 'load-curve');
assert.equal(p.$slots['race:5K'].kind, 'unified-curve');
r = await call('me', 'PUT', '/api/me', { models: { race: '', marathon: DEFAULTS.marathon } });
assert.equal(r.body.models.race, DEFAULTS.race);
assert.equal(r.body.models.marathon, DEFAULTS.marathon);
assert.ok(!('race' in stored().models) && !('marathon' in stored().models), 'the default was pinned');
r = await call('me', 'PUT', '/api/me', { models: { race: 'kestrel/kestrel-one' }, event_models: { 'race:5K': 'kestrel/kestrel-one' } });
assert.ok(!('race' in stored().models) && r.body.event_models['race:5K'] === DEFAULTS.race, 'the old name of the default was not followed');
r = await call('me', 'PUT', '/api/me', { models: { marathon: 'kestrel/kestrel-curve' } });
assert.equal(r.status, 400, 'a race model was accepted for the marathon');

const upload = async (who, weights, name) => {
  const u = await call(who, 'POST', '/api/lab/models', { model: { kestrel: 1, name, version: 'v1', kind: 'riegel', task: 'race', license: 'CC0-1.0', weights }, visibility: 'public' });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  return u.body.id;
};
const theirs = await upload('them', { exponent: 1.0612, sd: 0.05 }, 'Theirs');
const ours = await upload('me', own, 'Ours');
r = await call('me', 'PUT', '/api/me', { models: { race: ours } });
assert.equal(r.body.models.race, ours);
assert.equal((await picked()).race.id, ours);
const hf = (id) => call('me', 'POST', '/api/lab/export', { id, target: 'huggingface', repo: 'a/b', token: 'x' });
for (const [id, why] of [[DEFAULTS.race, /not published/], [theirs, /your own/]]) {
  r = await hf(id);
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.match(r.body.error, why);
}
assert.equal(pushed, 0, 'a refused export reached the network');
r = await hf(ours);
assert.ok(r.status !== 403 && pushed > 0, `own model was stopped: ${r.status} ${r.body.error}`);

// Every job's default is one it can do, and a runner can pick each model back.
for (const [task, id] of Object.entries(DEFAULTS)) assert.ok(BUILTIN.some((m) => m.id === id), `${task} default missing`);
for (const m of BUILTIN.filter((x) => ['race', 'short', 'marathon'].includes(x.task))) {
  const set = modelSet({ [m.task]: m }, 'm');
  assert.equal(set.ids[m.task], m.id);
  if (m.task === 'race') assert.ok(set.raceAny([{ m: 1600, sec: 320, surf: 'track', days: 20 }, { m: 3200, sec: 690, surf: 'track', days: 30 }], { m: 5000, surf: 'track' }, '5K')?.sec > 0, `${m.id} cannot run the app`);
}
console.log('ok: signed-in picks are saved and used; Hugging Face takes own work only; every race model runs the app');
