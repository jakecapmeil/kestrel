// Each runner's "today" is their own calendar day (train/tz.js): the same instant is Dec 5 in Los Angeles and Dec 6 in
// New York, a scope's zone follows awaits and timers, two calls at once keep their own zones, a bad zone falls back to New
// York instead of throwing, and the zone kept in a person's settings is read back. Real SQL for the kept zone.
// Run: node --no-warnings scripts/check-tz.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { todayInTz, withTz, adoptTz, currentTz, validTz, storedTz, inPersonTz, DEFAULT_TZ } from '../src/train/tz.js';

const at = new Date('2026-12-06T06:00:00Z'); // 1:00 am Dec 6 in New York, 10:00 pm Dec 5 in Los Angeles

assert.equal(validTz('America/Los_Angeles'), 'America/Los_Angeles');
assert.equal(validTz('Etc/GMT+5'), 'Etc/GMT+5');
for (const bad of ['Mars/Olympus', '', null, 42, '../etc', 'America/New York', 'x'.repeat(80)]) assert.equal(validTz(bad), null, String(bad));

assert.equal(todayInTz(at), '2026-12-06', 'outside any scope: New York');
assert.equal(currentTz(), DEFAULT_TZ);
assert.equal(withTz('America/Los_Angeles', () => todayInTz(at)), '2026-12-05');
assert.equal(withTz('America/New_York', () => todayInTz(at)), '2026-12-06');
assert.equal(withTz('Asia/Tokyo', () => todayInTz(at)), '2026-12-06');
assert.equal(withTz('Not/AZone', () => todayInTz(at)), '2026-12-06', 'a bad zone is New York, not an error');
assert.equal(todayInTz(at, 'America/Los_Angeles'), '2026-12-05', 'an explicit zone wins');

// The zone follows awaits and timers, and two calls running at once keep their own.
const later = (ms) => new Promise((r) => setTimeout(r, ms));
const [la, ny] = await Promise.all([
  withTz('America/Los_Angeles', async () => { await later(5); await Promise.resolve(); return [todayInTz(at), currentTz()]; }),
  withTz('America/New_York', async () => { await later(1); return [todayInTz(at), currentTz()]; }),
]);
assert.deepEqual(la, ['2026-12-05', 'America/Los_Angeles']);
assert.deepEqual(ny, ['2026-12-06', 'America/New_York']);
assert.equal(currentTz(), DEFAULT_TZ, 'nothing leaks out of a scope');

// A call with no phone zone takes the kept one; a phone zone is never overridden by it.
assert.equal(withTz(null, () => { adoptTz('America/Denver'); return currentTz(); }), 'America/Denver');
assert.equal(withTz('America/Chicago', () => { adoptTz('America/Denver'); return currentTz(); }), 'America/Chicago');
assert.equal(withTz(null, () => { adoptTz('nope'); return currentTz(); }), DEFAULT_TZ);

// The kept zone, from the settings JSON.
const sql = new DatabaseSync(':memory:');
const migDir = new URL('../migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(f, migDir), 'utf8'));
const db = { prepare: (q) => { const st = sql.prepare(q); let args = []; const o = { bind: (...a) => { args = a; return o; }, first: async () => st.get(...args) ?? null }; return o; } };
const now = Date.now();
sql.prepare("INSERT INTO people (id, name, created_at, settings) VALUES ('la', 'LA', ?, ?)").run(now, JSON.stringify({ tz: 'America/Los_Angeles', shoes: [] }));
sql.prepare("INSERT INTO people (id, name, created_at, settings) VALUES ('none', 'None', ?, '{}')").run(now);
sql.prepare("INSERT INTO people (id, name, created_at, settings) VALUES ('junk', 'Junk', ?, 'not json')").run(now);
sql.prepare("INSERT INTO people (id, name, created_at, settings) VALUES ('bad', 'Bad', ?, ?)").run(now, JSON.stringify({ tz: 'Mars/Olympus' }));
assert.equal(await storedTz(db, 'la'), 'America/Los_Angeles');
assert.equal(await storedTz(db, 'none'), null);
assert.equal(await storedTz(db, 'junk'), null);
assert.equal(await storedTz(db, 'bad'), null);
assert.equal(await storedTz(db, 'missing'), null);
assert.equal(await inPersonTz(db, 'la', async () => todayInTz(at)), '2026-12-05', 'the cron runs a runner in their own zone');
assert.equal(await inPersonTz(db, 'none', async () => todayInTz(at)), '2026-12-06');

console.log('check-tz: ok');
