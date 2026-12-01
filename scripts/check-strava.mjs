// Strava push: matches a Kestrel run to the same run on Strava, sets the shoes and (opt-in) the description, once.
// node --no-warnings scripts/check-strava.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { encrypt } from '../src/train/intervals.js';
import { pushRecent, matchRun, describe, setShoeResolver, saveSettings, handleCallback } from '../src/strava.js';

const raw = new DatabaseSync(':memory:');
for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((n) => n.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const db = { prepare: (sql) => { const st = raw.prepare(sql); let args = []; const o = { bind: (...a) => { args = a; return o; }, all: async () => ({ results: st.all(...args) }), first: async () => st.get(...args) || null, run: async () => st.run(...args) }; return o; } };
const env = { DB: db, KESTREL_SECRET: 'test-secret', STRAVA_CLIENT_ID: '1', STRAVA_CLIENT_SECRET: 's' };

const date = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
raw.prepare("INSERT INTO people (id, email, name, color, created_at) VALUES ('p', 'p@x.test', 'P', '#000', 0)").run();
raw.prepare("INSERT INTO workouts (person_id, strava_id, date, name, category, distance_mi, raw_distance_mi, moving_sec, start_local, summary, created_at, updated_at) VALUES ('p', 'intervals:i1', ?, 'Morning', 'workout', 5, 5, 2100, '07:30', 'Strong session.', 0, 0)").run(date);
raw.prepare("INSERT INTO training_days (person_id, date, splits, updated_at) VALUES ('p', ?, '6 x 800', 0)").run(date);
raw.prepare("INSERT INTO strava_links (person_id, athlete_id, access_enc, refresh_enc, expires_at, options, gear_map) VALUES ('p', '9', ?, ?, ?, ?, ?)")
  .run(await encrypt(env, 'tok'), await encrypt(env, 'ref'), Date.now() + 3600000, '{"shoes":true,"description":false}', '{"shoe1":"g99"}');
setShoeResolver(async (_db, _p, ids) => new Map(ids.map((i) => [i, 'shoe1'])));

const puts = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
  if (u.includes('/athlete/activities')) return ok([{ id: 555, type: 'Run', sport_type: 'Run', start_date_local: `${date}T07:31:00Z`, distance: 8046, gear_id: 'g1' }, { id: 556, type: 'Ride', start_date_local: `${date}T07:30:00Z`, distance: 8046 }]);
  if (u.match(/\/activities\/555$/) && init.method === 'PUT') { puts.push(JSON.parse(init.body)); return ok({}); }
  if (u.match(/\/activities\/555$/)) return ok({ id: 555, description: 'Felt good' });
  throw new Error('unexpected ' + u);
};

let r = await pushRecent(env, 'p');
assert.equal(r.updated, 1); assert.deepEqual(puts[0], { gear_id: 'g99' }, 'shoes only: gear set, description untouched');
assert.equal((await pushRecent(env, 'p')).updated, 0, 'each run is touched once');

// With descriptions on, a new run gets the note under the Kestrel line, after the runner's own words
raw.prepare('DELETE FROM strava_pushed').run();
await saveSettings(db, 'p', { description: true });
puts.length = 0;
r = await pushRecent(env, 'p');
assert.equal(puts[0].description, 'Felt good\n\n— Kestrel —\nStrong session.\nSplits: 6 x 800');
assert.equal(puts[0].gear_id, 'g99');

// Matching and wording
assert.equal(matchRun({ date: '2026-11-18', start_local: '07:30', distance_mi: 5 }, [{ id: 1, type: 'Run', start_date_local: '2026-11-18T09:00:00Z', distance: 8046 }]), null, 'a run 90 minutes off is not it');
assert.equal(describe({ summary: '', category: 'easy' }, { splits: 'x' }), '', 'nothing to say: no empty block');

// The callback refuses a sign-in without permission to update activities
const res = await handleCallback(env, new URL('http://x/api/strava/callback?code=c&state=bad&scope=read'));
assert.match(res.headers.get('Location'), /strava=(error|scope|expired)/);
console.log('strava checks passed');
