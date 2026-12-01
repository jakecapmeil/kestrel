// Friends, the feed's privacy rules and the billboard, against a real SQLite (the migrations, run in order).
// node --no-warnings scripts/check-social.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { feedActivities, setActivityPrivacy, friendsView, requestFriend, respondFriend, removeFriend, boardView, addBoardLink, addStandard, SocialError } from '../src/social.js';

const raw = new DatabaseSync(':memory:');
raw.exec('PRAGMA foreign_keys = OFF');
for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((n) => n.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
const db = { prepare: (sql) => { const st = raw.prepare(sql); let args = []; const o = { bind: (...a) => { args = a; return o; }, all: async () => ({ results: st.all(...args) }), first: async () => st.get(...args) || null, run: async () => st.run(...args) }; return o; } };
const run = (sql, ...a) => raw.prepare(sql).run(...a);

for (const [id, name] of [['a', 'Ana'], ['b', 'Ben'], ['c', 'Cy']]) run('INSERT INTO people (id, email, name, color, created_at, share_miles, share_activities) VALUES (?, ?, ?, ?, 0, 1, 1)', id, `${id}@x.test`, name, '#000000');
const me = { id: 'a' };
const wk = (id, person, date, extra = '') => run(`INSERT INTO workouts (person_id, strava_id, date, name, category, distance_mi, moving_sec, start_local, laps, created_at, updated_at${extra ? ', hidden' : ''}) VALUES (?, ?, ?, ?, 'workout', 5, 2100, '16:00', '[]', 0, 0${extra ? ', 1' : ''})`, person, id, date, 'Run ' + id);

// Friends: a code, a request, an accept
const v0 = await friendsView(db, me);
assert.match(v0.code, /^[A-Z2-9]{8}$/);
await assert.rejects(() => requestFriend(db, me, { code: 'ZZZZZZZZ' }), SocialError);
await assert.rejects(() => requestFriend(db, me, { code: v0.code }), /own code/);
const bCode = (await friendsView(db, { id: 'b' })).code;
assert.equal((await requestFriend(db, me, { code: bCode.toLowerCase() })).status, 'pending');
assert.equal((await friendsView(db, { id: 'b' })).incoming[0].id, 'a');
await respondFriend(db, { id: 'b' }, 'a', true);
assert.equal((await friendsView(db, me)).friends[0].id, 'b');

// The friends feed: you, your friends, nobody else; private runs and splits stay private
wk('w-a', 'a', '2026-11-18'); wk('w-b', 'b', '2026-11-18'); wk('w-c', 'c', '2026-11-18'); wk('w-b2', 'b', '2026-11-17', 'hidden');
run("INSERT INTO training_days (person_id, date, splits, day_line, updated_at) VALUES ('b', '2026-11-18', '6 x 800', 'Hard day, felt strong.', 0)");
let feed = await feedActivities(db, { friends: true }, me, '');
assert.deepEqual(feed.activities.map((x) => x.person.id).sort(), ['a', 'b'], 'me and my friend, not Cy');
assert.ok(!feed.activities.some((x) => x.date === '2026-11-17'), "a friend's private run is not shown");
assert.equal(feed.activities.find((x) => x.person.id === 'b').splits, undefined, 'splits are off until the runner turns them on');
run("UPDATE people SET share_splits = 1 WHERE id = 'b'");
feed = await feedActivities(db, { friends: true }, me, '');
const b = feed.activities.find((x) => x.person.id === 'b');
assert.equal(b.splits, '6 x 800'); assert.equal(b.day_line, 'Hard day, felt strong.');
// Private on the same day hides the day-level text too
run("UPDATE workouts SET hidden = 1 WHERE strava_id = 'w-b'");
feed = await feedActivities(db, { friends: true }, me, '');
assert.ok(!feed.activities.some((x) => x.person.id === 'b'), "a friend's only run that day is private: no card");
// Your own private run still shows to you, flagged, and flips back
await setActivityPrivacy(db, 'a', { ids: ['w-a'], hidden: true });
feed = await feedActivities(db, { friends: true }, me, '');
assert.equal(feed.activities.find((x) => x.person.id === 'a').hidden, true);
assert.ok(!(await feedActivities(db, { friends: true }, { id: 'b' }, '')).activities.some((x) => x.person.id === 'a'), 'Ben does not see it');
await removeFriend(db, me, 'b');
assert.equal((await friendsView(db, me)).friends.length, 0);

// The team feed works the same way
run("INSERT INTO teams (id, name, school, invite_code, created_by, created_at) VALUES ('t', 'Team', '', 'CODE', 'a', 0)");
for (const id of ['a', 'c']) run("INSERT INTO team_members (team_id, person_id, role, joined_at) VALUES ('t', ?, 'member', 0)", id);
assert.deepEqual((await feedActivities(db, { team: 't' }, me, '')).activities.map((x) => x.person.id).sort(), ['a', 'c']);

// The billboard
const link = await addBoardLink(db, 't', me, { title: 'State meet info', url: 'milesplit.com/state', section: 'League, city and state' });
assert.equal(link.url, 'https://milesplit.com/state');
await assert.rejects(() => addBoardLink(db, 't', me, { title: 'x', url: 'javascript:alert(1)' }), SocialError);
await assert.rejects(() => addStandard(db, 't', me, { event: '1600', time: 'fast' }), SocialError);
await addStandard(db, 't', me, { level: 'State', event: '1600', gender: 'Boys', time: '4:25.00' });
const board = await boardView(db, 't');
assert.equal(board.links.length, 1); assert.equal(board.standards[0].time, '4:25.00');
console.log('social checks passed');
