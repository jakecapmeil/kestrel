// Hugging Face takes a person's own work only: no Kestrel model, no copy of its weights, no copy of someone else's.
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { BUILTIN, modelSet, validateModel, DEFAULTS } from '../src/models.js';
import { huggingfaceProblem } from '../src/publish.js';
import oneFile from '../models/kestrel-one.json' with { type: 'json' };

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

// Every job's default is one it can do, and a runner can pick each model back.
for (const [task, id] of Object.entries(DEFAULTS)) assert.ok(BUILTIN.some((m) => m.id === id), `${task} default missing`);
for (const m of BUILTIN.filter((x) => ['race', 'short', 'marathon'].includes(x.task))) {
  const set = modelSet({ [m.task]: m }, 'm');
  assert.equal(set.ids[m.task], m.id);
  if (m.task === 'race') assert.ok(set.raceAny([{ m: 1600, sec: 320, surf: 'track', days: 20 }, { m: 3200, sec: 690, surf: 'track', days: 30 }], { m: 5000, surf: 'track' }, '5K')?.sec > 0, `${m.id} cannot run the app`);
}
console.log('ok: Hugging Face takes own work only; every race model runs the app');
