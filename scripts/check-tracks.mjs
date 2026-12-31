// A run recorded with Kestrel keeps its route for its owner only, and deleting the run deletes the route.
// Real SQL: every migration applied to an in-memory SQLite. Run: node --no-warnings scripts/check-tracks.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { getTrack, saveRecordedTrack } from '../src/train/tracks.js';
import { deleteHandRun } from '../src/train/coach.js';

const sql = new DatabaseSync(':memory:');
const migDir = new URL('../migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(f, migDir), 'utf8'));
const stmt = (q) => {
  const st = sql.prepare(q);
  let args = [];
  const o = { bind: (...a) => { args = a; return o; }, first: async () => st.get(...args) ?? null, run: async () => ({ meta: { changes: st.run(...args).changes } }), _run: () => st.run(...args) };
  return o;
};
const db = { prepare: stmt, batch: async (list) => { for (const s of list) s._run(); } };
const env = { DB: db }, now = Date.now();
for (const p of ['p', 'q']) sql.prepare('INSERT INTO people (id, name, created_at) VALUES (?, ?, ?)').run(p, p, now);
for (const id of ['hand:a', 'hand:b']) sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, sport, category, distance_mi, moving_sec, created_at, updated_at) VALUES (?, 'p', ?, '2026-12-24', 'Run', 'easy', 3, 1500, ?, ?)").run(id, id, now, now);

const pts = Array.from({ length: 1500 }, (_, i) => [40.8 + i * 1e-5, -73.95, i % 2 ? 12.34 : null, i]);
assert.equal(await saveRecordedTrack(db, 'p', 'hand:a', pts), true);
const t = await getTrack(env, 'p', 'hand:a');
assert.ok(t.pts.length > 300 && t.pts.length <= 401, 'thinned out like a watch route');
assert.deepEqual([t.pts[0][0], t.pts[0][3], t.pts.at(-1)[3]], [40.8, 0, 1499]);
assert.ok(Math.abs(t.stats.distance_m - 1667) < 10);
assert.equal((await getTrack(env, 'q', 'hand:a')).error, 'not_found', 'nobody else can read it');

for (const bad of [null, 'x', [], [[1, 2]], Array(20).fill(['a', {}]), Array(20).fill([999, 999]), Array(20).fill(null)]) assert.equal(await saveRecordedTrack(db, 'p', 'hand:b', bad), false);
assert.equal((await getTrack(env, 'p', 'hand:b')).error, 'no_gps');

await deleteHandRun(db, 'p', 'hand:a');
assert.equal(sql.prepare('SELECT COUNT(*) n FROM run_tracks').get().n, 0, 'the route goes with the run');
console.log('track checks passed');
