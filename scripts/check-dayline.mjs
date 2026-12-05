// A day's line written from fewer runs than the day now has is written again from all of them (train/dayline.js), and a
// day with no line is left alone. Real SQL: every migration applied to an in-memory SQLite.
// Run: node --no-warnings scripts/check-dayline.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { refreshDayLine } from '../src/train/dayline.js';

const sql = new DatabaseSync(':memory:');
const migDir = new URL('../migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(f, migDir), 'utf8'));
const stmt = (q) => {
  const st = sql.prepare(q);
  let args = [];
  const o = { bind: (...a) => { args = a; return o; }, first: async () => st.get(...args) ?? null, all: async () => ({ results: st.all(...args) }), run: async () => ({ meta: { changes: st.run(...args).changes } }), _run: () => st.run(...args) };
  return o;
};
const db = { prepare: stmt, batch: async (list) => { for (const s of list) s._run(); return list.map(() => ({})); } };
const now = Date.now(), D = '2026-11-27';
sql.prepare("INSERT INTO people (id, name, created_at) VALUES ('p', 'P', ?)").run(now);
const run = (id, start, cat, mi, sec, laps = '[]') => sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, name, sport, category, distance_mi, moving_sec, avg_hr, start_local, laps, created_at, updated_at) VALUES (?, 'p', ?, ?, 'Treadmill Running', 'Run', ?, ?, ?, 155, ?, ?, ?, ?)").run(id, 'intervals:' + id, D, cat, mi, sec, start, laps, now, now);

// The warm-up synced first and got its line.
run('a1', '12:19', 'recovery', 0.97, 481);
sql.prepare("INSERT INTO training_days (person_id, date, day_line, updated_at) VALUES ('p', ?, 'Recovery run, 1 mi at 8:16/mi.', ?)").run(D, now);
// The workout and cool-down came in later.
const laps = JSON.stringify([800, 200, 800, 200, 800, 200].map((m, i) => ({ m, s: i % 2 ? 65 : 181 })));
run('a2', '12:28', 'workout', 2.98, 1050, laps);
run('a3', '12:50', 'recovery', 1.0, 500);
const line = await refreshDayLine(db, 'p', D);
assert.ok(line && line !== 'Recovery run, 1 mi at 8:16/mi.', `the line is written again: ${line}`);
assert.match(line, /4\.\d mi|5 mi/, `it covers the whole day's miles: ${line}`);
assert.equal(sql.prepare("SELECT day_line FROM training_days WHERE person_id = 'p' AND date = ?").get(D).day_line, line, 'and saved');
assert.equal(await refreshDayLine(db, 'p', D), null, 'a second pass changes nothing');
// A day without a line stays without one (Kestrel AI or the runner writes it).
sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, name, sport, category, distance_mi, moving_sec, created_at, updated_at) VALUES ('b1', 'p', 'intervals:b1', '2026-11-28', 'Run', 'Run', 'easy', 5, 2500, ?, ?)").run(now, now);
assert.equal(await refreshDayLine(db, 'p', '2026-11-28'), null, 'no line, nothing written');
console.log('day line checks passed');
