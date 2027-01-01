// Personal plans (src/train/personalplan.js and kai.js): resolution order, fitting weeks to target_miles, every guardrail
// and the override path, zones to paces, goals (upsert and the one-main rule) and that teammates never change.
// Real SQL: every migration applied to an in-memory SQLite. Run: node --no-warnings scripts/check-personal-plan.mjs
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { PLANS } from '../src/train/plans.js';
import { loadPerson, addDays, restampMany } from '../src/train/coach.js';
import { planWeek, applyPlanChange, resetPlanDay, setRank } from '../src/train/kai.js';
import {
  generateWeek, renderSession, cleanSession, sessionMiles, savePlanWeeks, cleanWeek, blockWeeks, clearPlanWeek, planWeeksView,
  setPhase, phasesOf, phaseView, phaseAt, actualReference, PlanRefusal, PlanError, racingDays,
} from '../src/train/personalplan.js';
import { setGoals, deleteGoalForCoach, goalsForCoach, goalsView, saveGoal } from '../src/train/tracking.js';
import { getFitness } from '../src/train/fitness.js';

let failed = 0, passed = 0;
const ok = (cond, msg) => { if (cond) passed++; else { failed++; console.error('FAIL', msg); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const refusedWith = async (fn, rule, msg) => {
  try { await fn(); ok(false, `${msg}: was not refused`); return null; } catch (e) {
    ok(e instanceof PlanRefusal || e instanceof PlanError, `${msg}: threw ${e.constructor.name}: ${e.message}`);
    ok((e.refusals || [{ rule: e.rule }]).some((r) => r.rule === rule), `${msg}: rule ${rule} in ${JSON.stringify(e.refusals || e.rule)}`);
    ok(!!e.message, `${msg}: has a reason`);
    return e;
  }
};
const throwsMsg = async (fn, re, msg) => { try { await fn(); ok(false, `${msg}: did not throw`); } catch (e) { ok(re.test(e.message), `${msg}: "${e.message}"`); } };

// ---- a D1-shaped database over node:sqlite with every migration
const sql = new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys = ON');
const migDir = new URL('../migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(f, migDir), 'utf8'));
const stmt = (q) => {
  const st = sql.prepare(q);
  let args = [];
  const o = {
    bind: (...a) => { args = a; return o; },
    first: async () => st.get(...args) ?? null,
    all: async () => ({ results: st.all(...args) }),
    run: async () => { const r = st.run(...args); return { meta: { changes: r.changes } }; },
    _run: () => st.run(...args),
  };
  return o;
};
const db = {
  prepare: stmt,
  batch: async (list) => { sql.exec('BEGIN'); try { for (const s of list) s._run(); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; } return list.map(() => ({})); },
};
const q = (s, ...a) => sql.prepare(s).all(...a);

// ---- a team on the built-in plans, two athletes on its 40 mi level, a third who gives captains plan access
const TODAY = '2026-11-30'; // a Monday
const now = Date.now();
const rank40 = Number(Object.keys(PLANS).find((r) => PLANS[r].weeks[0].miles === 40));
for (const [id, name, settings] of [['jake', 'Jake', '{}'], ['mia', 'Mia', '{}'], ['sam', 'Sam', '{"plan_edit":"captains"}']]) sql.prepare('INSERT INTO people (id, name, created_at, plan_rank, settings) VALUES (?, ?, ?, ?, ?)').run(id, name, now, rank40, settings);
sql.prepare("INSERT INTO teams (id, name, school, invite_code, created_by, created_at) VALUES ('t1', 'Hawks', 'Hunter', 'abc', 'jake', ?)").run(now);
sql.prepare('INSERT INTO team_plans (team_id, data, updated_by, updated_at) VALUES (?, ?, ?, ?)').run('t1', JSON.stringify(PLANS), 'jake', now);
for (const id of ['jake', 'mia', 'sam']) {
  sql.prepare("INSERT INTO team_members (team_id, person_id, role, joined_at) VALUES ('t1', ?, ?, ?)").run(id, id === 'jake' ? 'owner' : 'member', now);
}
// Jake's last four weeks: 24, 26, 27, 26 mi (a 4-week average of 25.75); longest run 8 mi.
const runs = { '2026-11-02': [6, 4, 6, 8], '2026-11-09': [7, 5, 6, 8], '2026-11-16': [7, 6, 6, 8], '2026-11-23': [6, 6, 6, 8] };
let n = 0;
for (const [wk, list] of Object.entries(runs)) list.forEach((mi, i) => sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, category, distance_mi, created_at, updated_at) VALUES (?, 'jake', ?, ?, ?, ?, ?, ?)").run(`w${++n}`, `s${n}`, addDays(wk, i * 2), mi === 8 ? 'long' : 'easy', mi, now, now));
// Meets: Saturday 2026-12-05 and Sunday 2026-12-06; Friday 2026-12-18 and Saturday 2026-12-19.
for (const [id, date] of [['m1', '2026-12-05'], ['m2', '2026-12-06'], ['m3', '2026-12-18'], ['m4', '2026-12-19']]) {
  sql.prepare("INSERT INTO events (id, team_id, date, title, type, created_by, created_at) VALUES (?, 't1', ?, 'Meet', 'meet', 'jake', ?)").run(id, date, now);
}
const jake = await loadPerson(db, 'jake');
const mia = await loadPerson(db, 'mia');
eq(jake.plan_source, 'team', 'Jake trains from the team plan');

const FIT = { zones: [
  { key: 'recovery', sec: [486, 533] }, { key: 'easy', sec: [417, 461] }, { key: 'steady', sec: 371 }, { key: 'tempo', sec: 357 }, { key: 'threshold', sec: 347 },
  { key: '10k', sec: 346 }, { key: '5k', sec: 334 }, { key: '3200', sec: 310 }, { key: 'mile', sec: 282 }, { key: '800', sec: 256 }, { key: '400', sec: 227 },
] };
const THRESH = cleanSession({ name: '3 x 1 mi threshold', reps: [{ count: 3, distance_m: 1609.344, zone: 'Threshold', recovery: { type: 'jog', duration_s: 90 } }], warmup_mi: 2, cooldown_mi: 2 });
const snapshot = async (p) => JSON.stringify(await Promise.all([0, 1, 2, 3, 4].map((i) => planWeek(db, p, addDays(TODAY, 7 * i), TODAY, null))));
const miaBefore = await snapshot(mia);
const teamPlanBefore = q('SELECT data FROM team_plans')[0].data;

// ---- 1. zones to paces
{
  const r = renderSession(THRESH, FIT);
  eq(r.text, '3 x 1 mi @ Threshold, 90s jog', 'session text');
  eq(r.targets[0], { text: '3 x 1 mi', zone: 'Threshold', per_mile: '5:47', per_rep: '5:47' }, 'threshold target from fitness');
  const two = renderSession(cleanSession({ reps: [{ count: 3, distance_m: 2000, zone: '5K', recovery: { type: 'stand', duration_s: 120 } }] }), FIT);
  eq(two.targets[0], { text: '3 x 2K', zone: '5K', per_mile: '5:34', per_rep: '6:55' }, '5K reps like the existing plan targets ("3 x 2K · 5K pace · 5:34 · 6:55")');
  const cv = renderSession(cleanSession({ reps: [{ count: 4, duration_s: 300, zone: 'CV' }] }), FIT);
  eq(cv.targets[0].per_mile, '5:47', 'CV without a CV estimate: halfway between threshold and 10K');
  ok(/^~\d+m$/.test(cv.targets[0].per_rep), 'time reps show a distance');
  const badCv = renderSession(cleanSession({ reps: [{ count: 4, duration_s: 300, zone: 'CV' }] }), { zones: [...FIT.zones, { key: 'cv', sec: 368 }] });
  eq(badCv.targets[0].per_mile, '5:47', 'a CV slower than threshold falls back between threshold and 10K');
  const goodCv = renderSession(cleanSession({ reps: [{ count: 4, duration_s: 300, zone: 'CV' }] }), { zones: [...FIT.zones, { key: 'cv', sec: 340 }] });
  eq(goodCv.targets[0].per_mile, '5:40', 'a sensible CV is used as is');
  const faster = renderSession(THRESH, { zones: FIT.zones.map((z) => (z.key === 'threshold' ? { ...z, sec: 337 } : z)) });
  eq(faster.targets[0].per_mile, '5:37', 'targets follow fitness (zones stored, not paces)');
  ok(Math.abs(sessionMiles(THRESH, FIT) - 7.3) < 0.15, `session miles ~7.3 (${sessionMiles(THRESH, FIT)})`);
  await throwsMsg(async () => cleanSession({ reps: [{ count: 3, distance_m: 1609, zone: 'Fast' }] }), /zone must be one of/, 'unknown zone refused');
  await throwsMsg(async () => cleanSession({ reps: [{ count: 3, zone: 'Easy' }] }), /distance_m or duration_s/, 'rep needs distance or time');
}

// ---- 2. fitting a week to target_miles
{
  const tmpl = PLANS[rank40];
  const g = generateWeek({ template: tmpl, weekOf: '2026-12-07', row: { target_miles: 38, week_type: 'build' } });
  eq(g.total, 38, 'build week hits 38');
  const base = tmpl.days.map((d) => d.cells[0]);
  g.days.forEach((d, i) => { if (/work/i.test(base[i].type)) eq(d.miles, parseFloat(base[i].miles), `${d.day} workout keeps its miles`); });
  g.days.forEach((d, i) => eq(d.type === 'Off', /off/i.test(base[i].type) || parseFloat(base[i].miles) === 0, `${d.day} keeps the rest-day pattern`));
  const easyBefore = base.filter((c) => /easy|lr|long/i.test(c.type)).reduce((a, c) => a + parseFloat(c.miles), 0);
  ok(g.days.filter((d) => d.type === 'Easy' || d.type === 'Long run').reduce((a, d) => a + d.miles, 0) < easyBefore, 'a lighter target comes off easy days and the long run');
  const up = generateWeek({ template: tmpl, weekOf: '2026-12-07', row: { target_miles: 46, week_type: 'build' } });
  eq(up.total, 46, 'heavier week hits 46');
  g.days.forEach((d, i) => { if (d.type === 'Workout') eq(up.days[i].miles, d.miles, 'extra miles do not go on workouts'); });
  // Thursday quality next to a Friday meet moves; a Sunday meet takes the long run as a post-meet long run.
  const m = generateWeek({ template: tmpl, weekOf: '2026-12-14', row: { target_miles: 40, week_type: 'build', long_run_mi: 9, quality: [{ weekday: 'Thursday', session: THRESH }] }, raceDays: ['2026-12-18', '2026-12-19'], fitness: FIT });
  const types = m.days.map((d) => d.type);
  for (let i = 1; i < 7; i++) ok(!(types[i] === 'Workout' && types[i - 1] === 'Workout') && !((types[i] === 'Workout') !== (types[i - 1] === 'Workout') && ['Workout', 'Race'].includes(types[i]) && ['Workout', 'Race'].includes(types[i - 1])), `no workout next to a hard day (${m.days[i - 1].day}/${m.days[i].day}: ${types[i - 1]}/${types[i]})`);
  eq(types.filter((t) => t === 'Workout').length, 1, 'one quality day');
  ok(m.notes.some((x) => /Thursday's workout moved/.test(x)), 'the move is explained');
  eq(m.days[6].type, 'Long run', 'Sunday long run after a Saturday meet');
  eq(m.days[6].miles, 9, 'long run is 9');
  eq(m.total, 40, 'meet week still hits 40');
  const sun = generateWeek({ template: tmpl, weekOf: '2026-11-30', row: { target_miles: 35, week_type: 'race', long_run_mi: 8 }, raceDays: ['2026-12-05', '2026-12-06'] });
  eq(sun.days[6].type, 'Race', 'Sunday meet stays a race');
  eq(sun.days[6].miles, 8, 'post-meet long run: race plus easy miles to 8');
  ok(/post-meet/.test(sun.days[6].notes), 'post-meet long run is labelled');
  eq(sun.total, 35, 'race week hits 35');
}

// ---- 2b. which meets are race days: entered (when the meet lists entries) and not RSVP'd unavailable
{
  eq(await racingDays(db, 'jake', '2026-12-14', '2026-12-20'), ['2026-12-18', '2026-12-19'], 'meets with no entries listed are race days');
  sql.prepare("INSERT INTO meet_events (id, meet_id, team_id, name, sort, created_at) VALUES ('me1', 'm3', 't1', '1600m', 0, 1)").run();
  sql.prepare("INSERT INTO meet_entries (meet_event_id, person_id, team_id, created_at) VALUES ('me1', 'mia', 't1', 1)").run();
  eq(await racingDays(db, 'jake', '2026-12-14', '2026-12-20'), ['2026-12-19'], 'a meet that lists entries without him is not a race day');
  eq(await racingDays(db, 'mia', '2026-12-14', '2026-12-20'), ['2026-12-18', '2026-12-19'], 'it is for the teammate who is entered');
  sql.prepare("INSERT INTO rsvps (event_id, person_id, status) VALUES ('m4', 'jake', 'unavailable')").run();
  eq(await racingDays(db, 'jake', '2026-12-14', '2026-12-20'), [], "a meet he said he can't make is not a race day");
  sql.exec("DELETE FROM meet_entries; DELETE FROM meet_events; DELETE FROM rsvps;");
}

// ---- 3. the actual-mileage reference: one missed week doesn't lock the athlete out
{
  const ref = await actualReference(db, 'jake', TODAY);
  eq(ref.last_week, 26, 'last completed week');
  eq(ref.avg_4wk, 25.8, '4-week average');
  eq(ref.reference, 26, 'reference is the larger');
  sql.prepare("DELETE FROM workouts WHERE person_id = 'jake' AND date >= '2026-11-23'").run();
  const hurt = await actualReference(db, 'jake', TODAY);
  eq(hurt.last_week, 0, 'a missed week');
  ok(hurt.reference >= 19, `the 4-week average still counts (${hurt.reference})`);
  runs['2026-11-23'].forEach((mi, i) => sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, category, distance_mi, created_at, updated_at) VALUES (?, 'jake', ?, ?, ?, ?, ?, ?)").run(`r${i}`, `r${i}`, addDays('2026-11-23', i * 2), mi === 8 ? 'long' : 'easy', mi, now, now));
}

// ---- 4. guardrails and the override path
const save = (weeks, opts = {}) => savePlanWeeks(db, jake, 'jake', weeks.map((w) => cleanWeek(w, TODAY)), { reason: 'test', fitness: FIT, today: TODAY, ...opts });
{
  // 26 mi reference: 28.5 ok (9.6%), 29.5 warns (13.5%), 35 refused (35%).
  const okWeek = await save([{ week_of: '2026-11-30', target_miles: 28.5, week_type: 'build' }]);
  ok(!okWeek.warnings.some((w) => w.rule === 'weekly_jump'), 'up to 10% over is fine');
  const warn = await save([{ week_of: '2026-11-30', target_miles: 29.5, week_type: 'build' }]);
  ok(warn.warnings.some((w) => w.rule === 'weekly_jump'), '10-15% over warns');
  await refusedWith(() => save([{ week_of: '2026-11-30', target_miles: 35, week_type: 'race' }]), 'weekly_jump', '35 mi on a 26 mi reference');
  // Later weeks measure against the planned week before (cutbacks skipped).
  const chain = await save(blockWeeks('2026-11-30', [{ target_miles: 28, week_type: 'build' }, { target_miles: 30.5, week_type: 'build' }, { target_miles: 33, week_type: 'build' }], null).map((w) => ({ ...w })));
  eq(chain.weeks.map((w) => w.target_miles), [28, 30.5, 33], 'a block that builds ~9% a week passes');
  await refusedWith(() => save([{ week_of: '2026-12-21', target_miles: 40, week_type: 'build' }]), 'weekly_jump', '40 after a planned 33');
  // Cutbacks: required after 4 build weeks, and 20-30% lighter.
  await refusedWith(() => save([{ week_of: '2026-12-21', target_miles: 35, week_type: 'build' }, { week_of: '2026-12-28', target_miles: 36, week_type: 'build' }]), 'cutback_required', '5 build weeks in a row');
  await refusedWith(() => save([{ week_of: '2026-12-21', target_miles: 31, week_type: 'cutback' }]), 'cutback_depth', 'a cutback only 6% lighter');
  const cut = await save([{ week_of: '2026-12-21', target_miles: 25, week_type: 'cutback' }]);
  eq(cut.weeks[0].week_type, 'cutback', 'a 24% cutback is fine');
  // A phase can ask for cutbacks more often.
  await setPhase(db, 'jake', 'jake', { name: 'Short blocks', kind: 'base', start_week: '2027-01-04', end_week: '2027-02-22', cutback_every_n_weeks: 2 });
  await save([{ week_of: '2026-12-28', target_miles: 30, week_type: 'build' }]);
  await save([{ week_of: '2027-01-04', target_miles: 32, week_type: 'build' }]);
  await refusedWith(() => save([{ week_of: '2027-01-11', target_miles: 33, week_type: 'build' }]), 'cutback_required', "a phase's own cutback rhythm (every 2)");
  // Single runs: at most 110% of the longest in 30 days (8 mi -> 8.8).
  await refusedWith(() => save([{ week_of: '2026-12-14', target_miles: 33, week_type: 'build', long_run_mi: 10 }]), 'single_run_cap', 'a 10 mi long run after an 8');
  // ...but a long run can build week to week through planned weeks: 8.5 then 9 (each within 110% of the one before).
  const lr = await save([{ week_of: '2026-11-30', target_miles: 28, week_type: 'build', long_run_mi: 8.5 }, { week_of: '2026-12-07', target_miles: 30.5, week_type: 'build', long_run_mi: 9 }]);
  ok(!lr.overridden.length, 'long runs chain through planned weeks');
  await refusedWith(() => save([{ week_of: '2026-11-30', target_miles: 28, week_type: 'build', long_run_mi: 8.5 }, { week_of: '2026-12-07', target_miles: 30.5, week_type: 'build', long_run_mi: 10 }]), 'single_run_cap', 'a 10 after a planned 8.5');
  await clearPlanWeek(db, 'jake', '2026-11-30'); await clearPlanWeek(db, 'jake', '2026-12-07');
  await save(blockWeeks('2026-11-30', [{ target_miles: 28, week_type: 'build' }, { target_miles: 30.5, week_type: 'build' }, { target_miles: 33, week_type: 'build' }], null).map((w) => ({ ...w })));
  // Back to back: a day given exactly next to a workout.
  await refusedWith(() => save([{ week_of: '2026-12-14', target_miles: 33, week_type: 'build', days: [{ date: '2026-12-17', type: 'Workout', miles: 6 }, { date: '2026-12-16', type: 'Workout', miles: 6 }] }]), 'back_to_back_hard', 'two workouts in a row');
  // The refusal is machine-readable.
  const e = await refusedWith(() => save([{ week_of: '2026-12-14', target_miles: 45, week_type: 'build', long_run_mi: 10 }]), 'weekly_jump', 'several rules at once');
  ok(e?.refusals?.length >= 2 && e.can_override === true, 'every refused rule is listed and override is offered');
  // Override: goes ahead, and every overridden rule is logged with who and why.
  const before = q('SELECT COUNT(*) AS n FROM plan_override_log')[0].n;
  const forced = await save([{ week_of: '2026-12-14', target_miles: 45, week_type: 'build', long_run_mi: 10 }], { override: true, reason: 'Coach says the long run is fine' });
  ok(forced.overridden.length >= 2, 'override reports what it overrode');
  const logged = q('SELECT * FROM plan_override_log ORDER BY created_at DESC');
  eq(logged.length - before, forced.overridden.length, 'one log row per overridden rule');
  ok(logged.every((r) => r.actor_id === 'jake' && r.reason && r.rule), 'log has who, rule and reason');
  await throwsMsg(() => savePlanWeeks(db, jake, 'jake', [cleanWeek({ week_of: '2026-12-14', target_miles: 30, week_type: 'build' }, TODAY)], { override: true, reason: '', today: TODAY }), /reason/, 'override needs a reason');
  // Input checks.
  await throwsMsg(async () => cleanWeek({ week_of: '2026-12-15', target_miles: 30, week_type: 'build' }, TODAY), /Monday/, 'weeks start on Monday');
  await throwsMsg(async () => cleanWeek({ week_of: '2027-07-05', target_miles: 30, week_type: 'build' }, TODAY), /26 weeks/, 'up to 26 weeks out');
  await clearPlanWeek(db, 'jake', '2026-12-14');
}

// ---- 5. resolution order: athlete_day > athlete_week > team, and clearing
{
  sql.exec("DELETE FROM athlete_plan_weeks; UPDATE athlete_plan_days SET cleared = 1; DELETE FROM athlete_phases;");
  const team = await planWeek(db, jake, '2026-12-07', TODAY, null);
  ok(team.days.every((d) => d.plan_source === 'team') && team.source === 'team', 'no overrides: every day from the team plan');
  await save([{ week_of: '2026-12-07', target_miles: 28, week_type: 'build' }]);
  const wk = await planWeek(db, jake, '2026-12-07', TODAY, null);
  eq(wk.source, 'athlete_week', 'week source');
  eq(wk.target_miles, 28, 'week target');
  ok(wk.days.every((d) => d.plan_source === 'athlete_week'), 'days from the week override');
  eq(Math.round(wk.planned_miles), 28, 'planned miles follow the target');
  const easy = wk.days.find((d) => d.type === 'Easy');
  await applyPlanChange(db, jake, { date: easy.date, type: 'Easy', miles: Math.max(2, easy.miles - 1), reason: 'tired' }, 'kai', { today: TODAY });
  const day = (await planWeek(db, jake, '2026-12-07', TODAY, null)).days.find((d) => d.date === easy.date);
  eq(day.plan_source, 'athlete_day', 'a day override beats the week');
  eq(day.source, 'kai', 'the app still sees a coach change');
  // An older plan_changes row counts as a day override too.
  const other = wk.days.find((d) => d.type === 'Easy' && d.date !== easy.date);
  sql.prepare("INSERT INTO plan_changes (id, person_id, date, type, miles, source, created_at) VALUES ('pc1', 'jake', ?, 'Off', 0, 'hawky', ?)").run(other.date, Date.now());
  eq((await planWeek(db, jake, '2026-12-07', TODAY, null)).days.find((d) => d.date === other.date).plan_source, 'athlete_day', 'legacy plan_changes still a day override');
  await resetPlanDay(db, 'jake', easy.date, false);
  eq((await planWeek(db, jake, '2026-12-07', TODAY, null)).days.find((d) => d.date === easy.date).plan_source, 'athlete_week', 'clear_plan_day falls back to the week');
  await clearPlanWeek(db, 'jake', '2026-12-07');
  const back = await planWeek(db, jake, '2026-12-07', TODAY, null);
  ok(back.days.every((d) => d.plan_source === 'team'), 'clear_plan_week falls back to the team plan');
  eq(JSON.stringify(back.days.map((d) => [d.type, d.miles])), JSON.stringify(team.days.map((d) => [d.type, d.miles])), 'exactly the team plan again');
  // A run that synced before today's plan changed is graded against the day as it is now, and again after a reset.
  const monday = (await planWeek(db, jake, TODAY, TODAY, null)).days[0];
  sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, name, sport, category, distance_mi, moving_sec, planned_type, planned_miles, plan_score, created_at, updated_at) VALUES ('wrs', 'jake', 'restamp1', ?, 'Run', 'Run', 'recovery', 2.5, 1200, ?, ?, 40, ?, ?)")
    .run(TODAY, monday.type, monday.miles, now, now);
  await applyPlanChange(db, jake, { date: TODAY, type: 'Shakeout', miles: 2.5, reason: 'legs heavy' }, 'kai', { today: TODAY });
  const stamped = q("SELECT planned_type, planned_miles, plan_score FROM workouts WHERE strava_id = 'restamp1'")[0];
  eq([stamped.planned_type, stamped.planned_miles], ['Shakeout', 2.5], 'a change to today restamps the run already synced');
  ok(stamped.plan_score === 100, `the run now matches its plan (score ${stamped.plan_score})`);
  await resetPlanDay(db, 'jake', TODAY, false);
  const restored = q("SELECT planned_type, planned_miles FROM workouts WHERE strava_id = 'restamp1'")[0];
  eq([restored.planned_type, restored.planned_miles], [monday.type, monday.miles], 'clear_plan_day restamps it back');
  sql.prepare("DELETE FROM workouts WHERE strava_id = 'restamp1'").run();
  // get_plan_weeks
  await save([{ week_of: '2026-12-14', target_miles: 28, week_type: 'build', quality: [{ weekday: 'Thursday', session: THRESH }] }]);
  const view = await planWeeksView(db, jake, { from: '2026-11-23', to: '2026-12-21', today: TODAY, fitness: FIT });
  const w14 = view.weeks.find((w) => w.week_of === '2026-12-14');
  eq([w14.source, w14.target_miles, w14.week_type], ['athlete_week', 28, 'build'], 'get_plan_weeks: source, target, type');
  eq(view.weeks.find((w) => w.week_of === '2026-11-23').actual_miles, 26, 'get_plan_weeks: actual miles for a past week');
  ok(w14.days.some((d) => d.session === '3 x 1 mi @ Threshold, 90s jog'), 'get_plan_weeks shows the session');
  const withFit = await planWeek(db, jake, '2026-12-14', TODAY, null, FIT);
  const thu = withFit.days.find((d) => d.type === 'Workout');
  eq(thu.session?.targets?.[0]?.per_mile, '5:47', 'the plan day resolves the zone to a pace');
}

// ---- 6. change_plan_day: 26 weeks out, sessions, rule ids, override
{
  const far = addDays(TODAY, 7 * 20 + 1);
  const saved = await applyPlanChange(db, jake, { date: far, type: 'Workout', miles: 7, session: { reps: [{ count: 5, distance_m: 1000, zone: '5K', recovery: { type: 'jog', distance_m: 400 } }] }, reason: 'track' }, 'kai', { today: TODAY, fitness: FIT });
  eq(saved.session.targets[0].per_rep, '3:28', '20 weeks out, with a structured session');
  await throwsMsg(() => applyPlanChange(db, jake, { date: addDays(TODAY, 190), type: 'Easy', miles: 5 }, 'kai', { today: TODAY }), /26 weeks/, 'past 26 weeks is refused');
  const tue = (await planWeek(db, jake, '2026-12-28', TODAY, null)).days.find((d) => d.type === 'Workout');
  await refusedWith(() => applyPlanChange(db, jake, { date: addDays(tue.date, 1), type: 'Workout', miles: 5 }, 'kai', { today: TODAY }), 'back_to_back_hard', 'change_plan_day: back to back');
  const easyDay = (await planWeek(db, jake, '2026-12-28', TODAY, null)).days.find((d) => d.type === 'Easy' && d.miles >= 5);
  await refusedWith(() => applyPlanChange(db, jake, { date: easyDay.date, type: 'Easy', miles: easyDay.miles + 3 }, 'kai', { today: TODAY }), 'day_growth', 'change_plan_day: growth');
  const n0 = q('SELECT COUNT(*) AS n FROM plan_override_log')[0].n;
  const forced = await applyPlanChange(db, jake, { date: easyDay.date, type: 'Easy', miles: easyDay.miles + 3, override: true, reason: 'feeling great' }, 'kai', { today: TODAY });
  ok(forced.overridden.includes('day_growth'), 'change_plan_day override');
  ok(q('SELECT COUNT(*) AS n FROM plan_override_log')[0].n > n0, 'change_plan_day override logged');
}

// ---- 7. phases
{
  const p = await setPhase(db, 'jake', 'jake', { name: 'Indoor build', kind: 'base', start_week: '2026-11-30', end_week: '2026-12-28', focus: 'base -> threshold' });
  eq(p.phase.weeks, 5, 'a 5-week phase');
  await throwsMsg(() => setPhase(db, 'jake', 'jake', { name: 'Clash', kind: 'sharpen', start_week: '2026-12-21', end_week: '2027-01-11' }), /overlaps/, 'phases cannot overlap');
  const cur = phaseView(phaseAt(await phasesOf(db, 'jake'), '2026-12-14'), '2026-12-14');
  eq([cur.week_n, cur.weeks_left], [3, 3], 'week 3 of 5, 3 left counting this one');
}

// ---- 8. goals: upsert, exactly one main, milestones, delete
{
  // An existing goal (with a milestone) that a replace must remove.
  await setGoals(db, 'jake', [{ title: 'Old 5K goal', kind: 'race', event: '5K', target: '17:30', main: true, milestones: [{ target: '17:45', by_date: '2026-12-31' }] }, { title: '40 a week', kind: 'mileage', target: 40 }]);
  eq(q("SELECT kind, target FROM goals WHERE title = '40 a week'")[0], { kind: 'mileage', target: 40 }, 'a numeric mileage target');
  const a = await setGoals(db, 'jake', [
    { title: 'Mile 4:37 (CMU walk-on)', kind: 'race', event: '1600', target: '4:37', target_date: '2027-05-31', main: true, milestones: [{ label: 'Walk-on standard', target: '4:36–4:38', by_date: '2026-12-19' }] },
    { title: '800 2:00', kind: 'race', event: '800', target: '2:00', target_date: '2027-06-15' },
  ], { replace: true });
  eq(a.saved.length, 2, 'two goals saved');
  eq(a.removed.map((r) => r.title).sort(), ['40 a week', 'Old 5K goal'], 'replace removed the old goals');
  eq(q("SELECT COUNT(*) AS n FROM goals WHERE title IN ('Old 5K goal', '40 a week')")[0].n, 0, 'old goals are gone');
  const rows = q("SELECT title, priority FROM goals WHERE person_id = 'jake' AND status = 'active' ORDER BY priority DESC");
  eq(rows.map((r) => [r.title, r.priority]), [['Mile 4:37 (CMU walk-on)', 1], ['800 2:00', 0]], 'one main goal');
  const ms = q('SELECT target_low, target_high, by_date FROM goal_milestones'); // the old goal's milestone went with it
  eq(ms, [{ target_low: 276, target_high: 278, by_date: '2026-12-19' }], 'milestone range 4:36-4:38');
  await throwsMsg(() => setGoals(db, 'jake', [{ title: 'A', kind: 'other', target: 'x', main: true }, { title: 'B', kind: 'other', target: 'y', main: true }]), /Only one goal/, 'two mains refused');
  await throwsMsg(() => setGoals(db, 'jake', [{ title: 'C', kind: 'other', target: 'z' }], { replace: true }), /Mark one goal main/, 'a replace that leaves no main is refused');
  const mile = q("SELECT id FROM goals WHERE title LIKE 'Mile%'")[0].id;
  await setGoals(db, 'jake', [{ id: mile, title: 'Mile 4:37 (CMU walk-on)', kind: 'race', event: '1600', target: '4:37', target_date: '2027-05-31' }]);
  eq(q(`SELECT priority FROM goals WHERE id = '${mile}'`)[0].priority, 1, 'an update without main keeps it main');
  sql.prepare("UPDATE people SET prs = ? WHERE id = 'jake'").run(JSON.stringify({ '1600': { time: '4:43' } }));
  const view = await goalsForCoach(db, 'jake', TODAY, FIT);
  const g = view.find((x) => x.id === mile);
  eq(g.progress.pr, '4:43', 'progress shows the PR');
  eq(g.progress.pr_vs_target, '+6', 'PR vs target');
  eq(g.progress.days_left, 182, 'days left');
  eq([g.milestones[0].target, g.milestones[0].days_left, g.milestones[0].met], ['4:36-4:38', 19, false], 'milestone with days left');
  const d = await deleteGoalForCoach(db, 'jake', mile);
  eq(d.new_main?.title, '800 2:00', 'deleting the main goal makes the next one main');
  eq(q("SELECT COUNT(*) AS n FROM goal_milestones")[0].n, 0, 'its milestones go too');
}

// ---- 9. teammates never change
{
  eq(await snapshot(mia), miaBefore, "Mia's weeks are exactly as before");
  eq(q('SELECT data FROM team_plans')[0].data, teamPlanBefore, 'the team plan is untouched');
  eq(q("SELECT COUNT(*) AS n FROM athlete_plan_weeks WHERE athlete_id != 'jake'")[0].n, 0, 'no week overrides for anyone else');
  eq(q("SELECT COUNT(*) AS n FROM athlete_plan_days WHERE athlete_id != 'jake'")[0].n, 0, 'no day overrides for anyone else');
}

// ---- 10. a team plan edit or a level change re-grades the runs it affects, and only those
{
  const stampOf = (id) => q('SELECT planned_type, planned_miles FROM workouts WHERE strava_id = ?', id)[0];
  const miaNow = await loadPerson(db, 'mia');
  const day = (await planWeek(db, miaNow, TODAY, TODAY, null)).days[0];
  const yday = addDays(TODAY, -1);
  for (const [id, date] of [['tp_today', TODAY], ['tp_before', yday]]) {
    sql.prepare("INSERT INTO workouts (id, person_id, strava_id, date, name, sport, category, distance_mi, moving_sec, planned_type, planned_miles, plan_score, created_at, updated_at) VALUES (?, 'mia', ?, ?, 'Run', 'Run', 'easy', 4, 2000, ?, ?, 50, ?, ?)")
      .run(id, id, date, date === TODAY ? day.type : 'Long', date === TODAY ? day.miles : 8, now, now);
  }
  const edited = JSON.parse(teamPlanBefore);
  edited[rank40].days.find((d) => d.day === 'Monday').cells.forEach((c) => { c.type = 'Easy'; c.miles = '4'; });
  sql.prepare("UPDATE team_plans SET data = ? WHERE team_id = 't1'").run(JSON.stringify(edited));
  await restampMany(db, ['mia'], TODAY, TODAY, TODAY);
  eq([stampOf('tp_today').planned_type, stampOf('tp_today').planned_miles], ['Easy', 4], "a team plan edit re-grades this week's run");
  eq(q("SELECT plan_score FROM workouts WHERE strava_id = 'tp_today'")[0].plan_score, 100, 'and it now matches');
  sql.prepare("UPDATE team_plans SET data = ? WHERE team_id = 't1'").run(teamPlanBefore);
  await restampMany(db, ['mia'], TODAY, TODAY, TODAY);
  eq([stampOf('tp_today').planned_type, stampOf('tp_today').planned_miles], [day.type, day.miles], 'putting the plan back restores it');
  // A level change starts today: today's run follows the new level; yesterday's keeps the old stamp.
  const lighter = Number(Object.keys(PLANS).find((r) => PLANS[r].weeks[0].miles < 40 && PLANS[r].days[0].cells[0].miles !== PLANS[rank40].days[0].cells[0].miles) || rank40 - 1);
  await setRank(db, await loadPerson(db, 'mia'), lighter, 'test', 'captain', TODAY);
  const want = (await planWeek(db, await loadPerson(db, 'mia'), TODAY, TODAY, null)).days[0];
  eq([stampOf('tp_today').planned_type, stampOf('tp_today').planned_miles], [want.type, want.miles], "a level change re-grades today's run");
  eq([stampOf('tp_before').planned_type, stampOf('tp_before').planned_miles], ['Long', 8], "yesterday's run keeps its stamp");
  ok(want.miles !== day.miles || want.type !== day.type, `the lighter level differs today (${day.type} ${day.miles} -> ${want.type} ${want.miles})`);
  sql.prepare("UPDATE people SET plan_rank = ? WHERE id = 'mia'").run(rank40);
  sql.prepare("DELETE FROM workouts WHERE strava_id IN ('tp_today', 'tp_before')").run();
  sql.prepare("DELETE FROM level_changes WHERE person_id = 'mia'").run();
}

// Estimates lead with a good day and keep the typical race beside it. Nothing saved before that may read as improvement.
{
  const was = { estimates: [{ event: '5K', sec: 1200 }, { event: '1600', sec: 330 }] }, is = { estimates: [{ event: '5K', sec: 1176, typical_sec: 1200 }, { event: '1600', sec: 323.4, typical_sec: 330 }] };
  const { id } = await saveGoal(db, 'sam', { kind: 'race', event: '1600', target: '5:00' }, was);
  const past = (n, estimates) => sql.prepare('INSERT INTO fitness_history (person_id, date, vdot, five_k_sec, mpw, estimates) VALUES (?, ?, 50, ?, 20, ?)').run('sam', addDays(TODAY, -n), estimates.est['5K'][0], JSON.stringify(estimates));
  past(21, { est: { '5K': [1200, 1150, 1260, 'high'] } });
  past(7, { est: { '5K': [1176, 1150, 1260, 'high', 1200] } });
  const g = (await goalsView(db, 'sam', TODAY, is)).goals.find((x) => x.id === id);
  eq([g.start, g.estimate, g.pct], ['5:23', '5:23', 0], 'the new headline alone is not progress toward a goal');
  eq(g.trend.map((x) => x.sec), [323, 323], 'nor does the goal trend move');
  eq((await goalsView(db, 'sam', TODAY, { estimates: [{ event: '5K', sec: 1100, typical_sec: 1122 }, { event: '1600', sec: 308.7, typical_sec: 315 }] })).goals.find((x) => x.id === id).pct, 63, 'a faster typical race is');
  await getFitness(db, 'sam', TODAY);
  const saved = () => JSON.parse(q("SELECT data FROM fitness_states WHERE person_id = 'sam'")[0].data);
  ok(saved().shape > 0, 'a Fitness State says which version saved it');
  sql.prepare("UPDATE fitness_states SET data = ? WHERE person_id = 'sam'").run(JSON.stringify({ ...saved(), shape: undefined, note: 'old' }));
  ok((await getFitness(db, 'sam', TODAY)).note !== 'old', 'one saved by an older version is worked out again');
}

console.log(failed ? `personal plan: ${failed} failed, ${passed} passed` : `personal plan: ${passed} checks passed`);
process.exit(failed ? 1 : 0);
