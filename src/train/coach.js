// Kestrel AI in the athlete's own Claude (or any MCP client). Each athlete's assistant pulls their runs from
// whatever activity connector they have (COROS, Strava, or a Garmin one) and logs them here through a
// per-person MCP endpoint (/mcp/coach/<coach_token>). The assistant only labels each run and writes a short
// note; the numbers (effort, load, plan match) are worked out here so every run is scored the same way no
// matter which AI sent it. The built-in Kestrel AI (gemini.js) uses the same scoring.
import { DEFAULT_TZ, validTz, currentTz, withTz, adoptTz, storedTz, inPersonTz, todayInTz } from './tz.js';
import { coachTracking, goalsForCoach } from './tracking.js';
import { plansOf, rankOf } from './plans.js';
import { logTools, callLogTool, LogError, getDays, compactDays, fiveKFor, getPrs, PR_EVENTS, isHandRun, setRunTag, BUILTIN_TAGS } from './log.js';
import { getFitness } from './fitness.js';
import { trackMiles } from './workouts.js';
import { BODY_PARTS } from './body.js';
import { ethosBlock } from './ethos.js';
import { weatherFor } from './conditions.js';
import { gradeRun, checkedCategory, plannedPaceOf } from './grade.js';
import { planWeek } from './kai.js';
import { plannedDays, planWeeksView, recentOverrides, phasesOf, phaseAt, phaseView } from './personalplan.js';

// Health, training status and the body map, as Kai reads them.
export async function bodyStatus(db, personId) {
  const [p, marks] = await Promise.all([
    db.prepare('SELECT health_status, training_status FROM people WHERE id = ?').bind(personId).first(),
    db.prepare('SELECT part, status FROM body_marks WHERE person_id = ?').bind(personId).all(),
  ]);
  return {
    health: p?.health_status || 'healthy',
    training: p?.training_status || '',
    marked: marks.results.map((m) => ({ part: m.part, name: BODY_PARTS[m.part] || m.part, status: m.status })),
  };
}

export class CoachError extends Error {}
export { DEFAULT_TZ, validTz, currentTz, withTz, adoptTz, storedTz, inPersonTz, todayInTz };

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const CATEGORIES = ['easy', 'recovery', 'long', 'workout', 'race', 'shakeout', 'crosstrain'];
const HARD = new Set(['workout', 'race']);
const DEFAULT_MAX_HR = 200;
export const SOURCES = ['coros', 'strava', 'garmin', 'intervals'];

// Shown to Claude in get_coach_context so it labels runs the same way the
// scoring below expects.
export const COACH_RUBRIC = `How Kestrel scores a run (the server does the math; you pick the category and write the note):

CATEGORY — pick one per activity:
- easy: steady conversational run, avg HR under ~80% of max HR
- recovery: very easy and short (usually under 4 mi), avg HR under ~72% of max
- long: the longest run of the week, usually Sunday, 8+ mi, mostly easy effort
- workout: intervals, tempo, hills, fartlek or progression — laps that swing between FAST (marathon-to-tempo pace or quicker, from their Fitness States paces) and slow, at least ~800 m of fast running in all, or a steady run at tempo pace. Warm-up and cool-down inside the same activity still count as the workout.
- PACE DECIDES: a run at recovery or easy pace is NOT a workout, however many laps it has. Watches split every mile or km by themselves, so "5 x 1 mi" at an even easy pace is an easy run. Strides (laps under ~250 m) don't make a workout either. Kestrel checks the pace and relabels a "workout" with no fast running as easy, recovery or long.
- race: a meet or time trial (name says race/meet/XC/5k, or it falls on a meet day at near-max HR)
- shakeout: short (2-3 mi) easy run the day before or the morning of a race
- crosstrain: bike, swim, elliptical, walk, hike, lift — anything that isn't a run

DIFFICULTY (effort, 1-10) is judged against the runner's own Fitness States paces, then checked with heart rate. Pace is turned into a share of the runner's race VO2max (Daniels): under 62% = 1-2, easy 62-70% = 3, 70-76% = 4, steady 76-82% = 5, marathon-to-tempo 82-86% = 6, threshold 86-90% = 7, 10K pace 90-94% = 8, 5K pace 94-99% = 9, faster = 10. Heart rate as a share of max HR (highest seen in their logged runs, 200 until known): under 65% = 2, 65-72% = 3, 72-78% = 4, 78-83% = 5, 83-87% = 6, 87-90% = 7, 90-93% = 8, 93-96% = 9, over 96% = 10. The two are averaged (for rep workouts pace counts 65%, since the heart rate lags short reps). Workouts are judged on their work reps only, not the warm-up or cool-down; reps of 500 m or less top out at 9. Hills, heat and Van Cortlandt are credited back to a flat course first, so a slow hilly tempo still grades as a tempo. With no pace fitness it falls back on heart rate alone (plus up to +3 for heat and hills), and with neither on the category. Plan matching uses the pace/HR effort without the weather credit, so an easy day run easy in the heat still counts as easy.

LOAD = moving minutes x intensity (difficulty 1-3 = 1, 4-5 = 1.5, 6 = 2, 7 = 2.5, 8 = 3, 9-10 = 4). A 45-minute easy run is about 45-70; a hard workout is about 120-200.

CONDITIONS: in your note, say when heat or hills explain a slow pace or a high heart rate. Races at Van Cortlandt run about 5.5% slower than a flat 5K (about a minute for an 18-minute runner), and Fitness States credit them back.

PLAN MATCH (0-100) compares the run to that day's plan:
- Type, 50 pts: the right kind of run for the day (easy/long/shakeout on easy days, workout/race on workout and race days). Going hard on an easy day gets 15. Running on an off day gets 25 (crosstraining on an off day gets the full 50).
- Distance, 50 pts: 50 x (1 - miss/planned), where a miss within 10% counts as on target.
- Easy-day guard: an easy, recovery or long run at effort 6+ loses 15 more (easy days should be easy).
Kestrel shows plan match per DAY, not per activity: a warm-up, workout and cool-down saved separately are one session and are judged together against the day's plan (On plan / Close / Off plan, with the reason).

BODY: body (in get_coach_context) is the runner's health status and body map (parts marked sore or pain). Check in on marked parts, and on easy days after a hard week ask how their legs feel. Pain that lasts or gets worse goes to their coach or a doctor; never diagnose.

SESSIONS: activities less than ~75 min apart are one session. Write ONE report per session on its main activity (the workout, race or longest run) and leave the warm-up/cool-down summaries empty.

YOUR NOTE (summary, 2-4 sentences, on the session's main activity): what the session was, how it compared to the plan, how the reps or pace compared to the runner's Fitness States paces, and one useful coaching point (pacing, HR drift, cadence under ~165 spm, too fast on an easy day, a strong workout). Be honest but encouraging, like a good high school XC coach.

TRACK: if a session was on a track (the watch says track run, the name says track, or the reps land on 200/400/800/1600 marks on flat ground), send surface "track". Report track reps as 200/400/800/1200/1600 m (round to the nearest 100 m, a mile is 1600 m) and track mileage in eighths of a mile. No elevation on the track.

FITNESS STATES: fitness (in get_coach_context) holds the runner's current estimates for 400 to half marathon (what they could run rested on a good day; a typical race is a little slower), VO2max estimate, recent mileage and pace zones. Use those paces for every workout target. Never invent a pace that isn't from there or from the library.

DAILY LOG (log_day) — after logging runs, write one log_day per date like a coach's log: status (as_planned, harder, easier, missed, adjusted, rest), types, planned (the plan's session), day_line (one sentence on the whole day), summary (dose and pace vs prescription, HR drift, conditions), split_reps for reps, coach_note (what you'd change for the next days and why), load_note (rolling read on the last 7-10 days). Miles, minutes and difficulty come from the synced runs; don't send them for days with runs. A planned run day with no activity is "missed".

WORKOUT LIBRARY — when suggesting or adjusting a workout, pick it with find_workouts (filter by the race they're training for, phase, level and time available) and give paces from get_workout. Set library_id on the run and the day so get_workout_history can compare it next time. Judge improvement by comparing the same workout over time, not single runs.`;

const r = (n) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n));

function num(v, { min = 0, max = 1e7 } = {}) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function clip(v, max) {
  return String(v ?? '').trim().slice(0, max);
}


export function addDays(dateKey, n) {
  const d = new Date(dateKey + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekStartOf(dateKey) {
  const dow = new Date(dateKey + 'T12:00:00Z').getUTCDay();
  return addDays(dateKey, dow === 0 ? -6 : 1 - dow);
}

export function planFor(person) {
  return plansOf(person)[rankOf(person)] || null;
}

// An athlete with the plan levels they train from attached (their first team's template, if it has one).
const PERSON_COLS = 'id, name, class_year, plan_rank, coach_rank, health_status, health_updated_at, training_status, coach_token';
export async function withPlans(db, person) {
  if (!person) return person;
  // A plan the person built themselves comes first, then their first team's plan, then Kestrel's built-in plans.
  const mine = await db.prepare('SELECT settings FROM people WHERE id = ?').bind(person.id).first();
  let own = null;
  try { own = JSON.parse(mine?.settings || '{}').personal_plan?.plans || null; } catch { /* ignore */ }
  // plan_source: 'own' (built by the athlete), 'team' (the captain decides their level) or null.
  if (own) { person.plans = own; person.plan_source = 'own'; }
  else {
    const row = await db.prepare(
      'SELECT tp.data, tp.team_id FROM team_plans tp JOIN team_members tm ON tm.team_id = tp.team_id WHERE tm.person_id = ? ORDER BY tm.joined_at LIMIT 1'
    ).bind(person.id).first();
    if (row) { try { person.plans = JSON.parse(row.data); person.plan_source = 'team'; person.plan_team_id = row.team_id; } catch { /* fall back to the built-in plans */ } }
  }
  person.first_name = person.first_name || String(person.name || '').split(/\s+/)[0] || 'Athlete';
  return person;
}
export async function loadPerson(db, personId) {
  return await withPlans(db, await db.prepare(`SELECT ${PERSON_COLS} FROM people WHERE id = ?`).bind(personId).first());
}

// The kinds of week a plan has, in the order of its three columns (plan.weeks / day.cells).
export const WEEK_KINDS = ['normal', 'race', 'taper'];

// Meets on any of the athlete's teams, plus the weeks a captain has set by hand. The result is the list of meet
// dates; `.weekKinds` (Monday -> 0 normal, 1 race, 2 taper) carries the captain's choices for plannedFor.
export async function meetDates(db, personId, from, to) {
  const first = weekStartOf(from);
  const [rows, set] = await Promise.all([
    db.prepare(
      `SELECT DISTINCT e.date FROM events e JOIN team_members tm ON tm.team_id = e.team_id AND tm.person_id = ?
       WHERE e.type = 'meet' AND e.date >= ? AND e.date <= ?`
    ).bind(personId, first, to).all(),
    db.prepare('SELECT week_of, kind FROM week_types WHERE person_id = ? AND week_of >= ? AND week_of <= ?').bind(personId, first, to).all(),
  ]);
  const meets = rows.results.map((x) => x.date);
  meets.weekKinds = new Map(set.results.map((x) => [x.week_of, WEEK_KINDS.indexOf(x.kind)]).filter(([, i]) => i >= 0));
  return meets;
}

// Which of the plan's three weeks a Monday-to-Sunday week is: the captain's choice, else race week when a meet is
// on the calendar that week, else a normal week. The whole week shares one answer.
export function weekKindOf(meets, dateKey) {
  const start = weekStartOf(dateKey);
  const set = meets.weekKinds?.get(start);
  if (set !== undefined) return set;
  return meets.some((m) => m >= start && m <= addDays(start, 6)) ? 1 : 0;
}

export function plannedFor(plan, dateKey, meets) {
  if (!plan) return null;
  const week = weekKindOf(meets, dateKey);
  const dayName = DAY_NAMES[new Date(dateKey + 'T12:00:00Z').getUTCDay()];
  const day = plan.days.find((d) => d.day === dayName);
  const cell = day?.cells[week];
  if (!cell) return null;
  const miles = parseFloat(cell.miles) || 0;
  return { type: cell.type, miles, detail: cell.miles, shoes: cell.shoes, notes: cell.notes, week: plan.weeks[week]?.name };
}

// Race fitness (race VO2max) the paces come from; null before there is any.
export async function vo2rFor(db, personId) {
  try { return (await getFitness(db, personId, todayInTz()))?.vo2r || null; } catch { return null; }
}

export async function maxHrFor(db, personId) {
  const row = await db.prepare('SELECT MAX(max_hr) AS m FROM workouts WHERE person_id = ?').bind(personId).first();
  return row?.m && row.m >= 160 ? row.m : DEFAULT_MAX_HR;
}

// Difficulty from pace against the runner's Fitness States paces, checked by
// heart rate (grade.js). `effort` includes heat/hill credit; `hr_effort`
// (plan matching) doesn't.
function gradeOfRun(w, ctx) {
  return gradeRun(w, ctx);
}

function loadOf(w, effort) {
  const minutes = (w.moving_sec ?? w.elapsed_sec ?? 0) / 60;
  const factor = effort <= 3 ? 1 : effort <= 5 ? 1.5 : effort === 6 ? 2 : effort === 7 ? 2.5 : effort === 8 ? 3 : 4;
  return r(minutes * factor);
}

function planScoreOf(w, effort, planned) {
  if (!planned) return null;
  const t = planned.type.toLowerCase();
  const plannedHard = t === 'workout' || t === 'race';
  const plannedOff = t === 'off' || planned.miles === 0;
  let typePts;
  if (plannedOff) typePts = w.category === 'crosstrain' ? 50 : 25;
  else if (plannedHard) typePts = HARD.has(w.category) ? 50 : (w.category === 'crosstrain' ? 10 : 25);
  else typePts = HARD.has(w.category) ? 15 : (w.category === 'crosstrain' ? 20 : 50);

  let distPts = 50;
  if (!plannedOff && planned.miles > 0 && w.category !== 'crosstrain') {
    const miss = Math.abs((w.distance_mi ?? 0) - planned.miles) / planned.miles;
    distPts = miss <= 0.1 ? 50 : Math.max(0, 50 * (1 - miss));
  } else if (!plannedOff && w.category === 'crosstrain') {
    distPts = 20;
  }

  let score = typePts + distPts;
  if (['easy', 'recovery', 'long'].includes(w.category) && effort >= 6) score -= 15;
  return Math.max(0, Math.min(100, r(score)));
}

function gradeOf(score) {
  if (score === null) return '';
  return score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
}

// Some services count one foot (84), others both (168). Runners never run
// under ~120 steps/min, so anything below that is one-foot and gets doubled.
function cadenceSpm(c) {
  if (c === null) return null;
  return r(c < 120 ? c * 2 : c);
}

// Work reps: [{ m, s, hr }], kept small.
function cleanLaps(v) {
  let arr = v;
  if (typeof v === 'string') { try { arr = JSON.parse(v); } catch { return ''; } }
  if (!Array.isArray(arr)) return '';
  const out = arr.slice(0, 40).map((l) => ({ m: r(num(l?.m, { max: 20000 })), s: Math.round((num(l?.s, { max: 7200 }) || 0) * 10) / 10, hr: r(num(l?.hr, { min: 30, max: 250 })), ...(l?.f === 0 || l?.f === 1 || l?.f === 2 ? { f: l.f } : {}) }))
    .filter((l) => l.m && l.s);
  return out.length ? JSON.stringify(out) : '';
}

function cleanWorkout(raw) {
  const date = clip(raw?.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new CoachError('Each workout needs date as YYYY-MM-DD (the local start date)');
  // The column is still called strava_id; other sources are stored as
  // "coros:<id>" / "garmin:<id>" so ids from different services never collide.
  const source = SOURCES.includes(raw?.source) ? raw.source : 'strava';
  const rawId = clip(raw?.activity_id ?? raw?.strava_id, 40);
  if (!rawId) throw new CoachError(`Workout on ${date} is missing activity_id`);
  const strava_id = source === 'strava' ? rawId : `${source}:${rawId}`;
  const category = clip(raw?.category, 20).toLowerCase();
  if (!CATEGORIES.includes(category)) throw new CoachError(`Workout ${strava_id}: category must be one of ${CATEGORIES.join(', ')}`);
  const surface = raw?.surface === 'track' ? 'track' : '';
  const gpsMi = num(raw.raw_distance_mi ?? raw.distance_mi, { max: 200 });
  const gpsElev = r(num(raw.elev_gain_ft, { max: 50000 }));
  return {
    strava_id, date, category, surface,
    raw_distance_mi: gpsMi,
    raw_elev_ft: gpsElev,
    name: clip(raw.name, 200),
    sport: clip(raw.sport, 40) || 'Run',
    // On the track: miles in eighths (200 m) and no elevation.
    distance_mi: surface ? (num(raw.distance_mi, { max: 200 }) != null ? trackMiles(num(raw.distance_mi, { max: 200 })) : null) : num(raw.distance_mi, { max: 200 }),
    moving_sec: r(num(raw.moving_sec, { max: 86400 })),
    elapsed_sec: r(num(raw.elapsed_sec, { max: 172800 })),
    avg_hr: r(num(raw.avg_hr, { min: 30, max: 250 })),
    max_hr: r(num(raw.max_hr, { min: 30, max: 250 })),
    avg_cadence: cadenceSpm(num(raw.avg_cadence, { max: 260 })),
    elev_gain_ft: surface ? 0 : gpsElev,
    start_local: /^\d{1,2}:\d{2}$/.test(clip(raw.start_local, 5)) ? clip(raw.start_local, 5).padStart(5, '0') : '',
    laps: cleanLaps(raw.laps),
    summary: clip(raw.summary, 1000),
    library_id: clip(raw.library_id, 60),
    temp_f: num(raw.temp_f, { min: -40, max: 130 }),
    dew_point_f: num(raw.dew_point_f, { min: -60, max: 100 }),
    metrics: cleanMetrics(raw.metrics),
    course: ['vc', 'xc', 'flat'].includes(raw?.course) ? raw.course : '',
  };
}

// Display-only numbers from the watch (see intervals.js), kept small.
function cleanMetrics(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return '';
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, 30)) {
    if (typeof x === 'number' && Number.isFinite(x)) out[k] = Math.round(x * 100) / 100;
    else if (Array.isArray(x) && x.length <= 12 && x.every((n) => Number.isFinite(n))) out[k] = x.map((n) => Math.round(n));
  }
  return Object.keys(out).length ? JSON.stringify(out) : '';
}

function toPublic(row) {
  const pace = row.distance_mi && row.moving_sec ? row.moving_sec / row.distance_mi : null;
  return {
    strava_id: row.strava_id, date: row.date, name: row.name, sport: row.sport, category: row.category,
    distance_mi: row.distance_mi, moving_sec: row.moving_sec, elapsed_sec: row.elapsed_sec,
    pace_per_mi: pace ? `${Math.floor(pace / 60)}:${String(Math.round(pace % 60)).padStart(2, '0')}` : null,
    avg_hr: row.avg_hr, max_hr: row.max_hr, avg_cadence: row.avg_cadence, elev_gain_ft: row.elev_gain_ft,
    planned_type: row.planned_type, planned_miles: row.planned_miles,
    effort: row.effort, load: row.load, plan_score: row.plan_score, rating: row.rating, summary: row.summary,
  };
}

async function listWorkouts(db, personId, from, to) {
  const rows = await db.prepare(
    'SELECT * FROM workouts WHERE person_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, created_at DESC'
  ).bind(personId, from, to).all();
  return rows.results.map(toPublic);
}

// This week (Mon-Sun): planned vs done per day, plus totals.
async function weekSummary(db, person, today) {
  const start = weekStartOf(today);
  const end = addDays(start, 6);
  // The plan as it stands for this athlete (their personal weeks and day changes included), like get_plan_status.
  const wk = await planWeek(db, person, start, today, null);
  const done = await listWorkouts(db, person.id, start, end);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const p = wk?.days[i];
    days.push({
      date, day: DAY_NAMES[new Date(date + 'T12:00:00Z').getUTCDay()],
      planned: p ? { type: p.type, miles: p.miles, detail: p.detail || p.base?.detail || '', notes: p.base?.notes || '', plan_source: p.plan_source } : null,
      logged: done.filter((w) => w.date === date).map((w) => ({ category: w.category, miles: w.distance_mi })),
    });
  }
  const miles = done.filter((w) => w.category !== 'crosstrain').reduce((s, w) => s + (w.distance_mi || 0), 0);
  const scored = done.filter((w) => w.plan_score !== null);
  const plannedMiles = days.reduce((s, d) => s + (d.planned?.miles || 0), 0);
  return {
    week_of: start,
    week_type: wk?.week_type || null,
    source: wk?.source || null,
    target_miles: wk?.target_miles ?? null,
    planned_miles: plannedMiles,
    miles_done: Math.round(miles * 10) / 10,
    load: done.reduce((s, w) => s + (w.load || 0), 0),
    avg_plan_score: scored.length ? r(scored.reduce((s, w) => s + w.plan_score, 0) / scored.length) : null,
    days,
  };
}

export async function personForToken(db, token) {
  if (!token || token.length < 20) return null;
  return await withPlans(db, await db.prepare(`SELECT ${PERSON_COLS} FROM people WHERE coach_token = ?`).bind(token).first());
}

// What Kai needs from Fitness States, without the bookkeeping.
export function compactFitness(f) {
  if (!f || !f.vo2r) return { note: f?.note || 'No fitness data yet', weekly_miles_last_4_weeks: f?.mpw ?? null };
  return {
    vo2max: f.vo2max,
    vo2max_source: f.vo2max_source,
    race_vo2max: f.vo2r,
    fitness_score: f.fitness_score ? { fitness: f.fitness_score.fitness, fatigue: f.fitness_score.fatigue, form: f.fitness_score.form, change_4wk: f.fitness_score.change_4wk } : null,
    confidence: f.confidence,
    based_on: f.sources.map((s) => s.label),
    race_estimates: Object.fromEntries([...f.estimates, ...(f.course_estimates || [])].map((e) => [e.label, e.time])),
    paces_per_mile: Object.fromEntries(f.zones.map((z) => [z.label, z.per_mile])),
    weekly_miles_last_4_weeks: f.mpw,
    weekly_miles_4_weeks_before: f.mpw_prev,
    profile: f.profile,
    trend: f.trend || null,
  };
}

export async function getCoachContext(db, person) {
  const today = todayInTz();
  const prsNow = await getPrs(db, person.id);
  const logged = await db.prepare(
    'SELECT strava_id FROM workouts WHERE person_id = ? AND date >= ?'
  ).bind(person.id, addDays(today, -30)).all();
  const fit = await getFitness(db, person.id, today);
  const phases = await phasesOf(db, person.id);
  const ahead = await planWeeksView(db, person, { from: today, to: addDays(today, 21), today, fitness: fit }).catch(() => ({ weeks: [] }));
  return {
    athlete: person.first_name || person.name,
    today,
    timezone: currentTz(),
    has_plan: !!planFor(person),
    max_hr_used: await maxHrFor(db, person.id),
    this_week: await weekSummary(db, person, today),
    recent_workouts: await listWorkouts(db, person.id, addDays(today, -14), today),
    already_logged: SOURCES.reduce((o, src) => {
      o[src] = logged.results.map((x) => x.strava_id)
        .filter((id) => (src === 'strava' ? !id.includes(':') : id.startsWith(src + ':')))
        .map((id) => (src === 'strava' ? id : id.slice(src.length + 1)));
      return o;
    }, {}),
    prs: await getPrs(db, person.id),
    missing_prs: PR_EVENTS.filter((e) => !(e in prsNow)),
    five_k_time: (await fiveKFor(db, person.id)) || null,
    fitness: compactFitness(fit),
    body: await bodyStatus(db, person.id),
    training_log_last_14_days: compactDays(await getDays(db, person.id, addDays(today, -13), today)),
    ...(await coachTracking(db, person, today).catch(() => ({}))),
    // Goals with progress (PR and estimate against the target, days left) and their milestones; set_goals edits them.
    goals: await goalsForCoach(db, person.id, today, fit).catch(() => []),
    // Where each planned day comes from: athlete_day > athlete_week > team > plan. set_plan_week / set_plan_block plan
    // this athlete's own weeks on top of the team plan; teammates are never affected.
    plan_order: 'athlete_day > athlete_week > team > plan',
    plan_weeks_ahead: ahead.weeks.map(({ days, ...w }) => w),
    current_phase: phaseView(phaseAt(phases, weekStartOf(today)), today),
    next_phase: phaseView(phases.find((p) => p.start_week > weekStartOf(today)) || null, today),
    // Every time a guardrail was overridden in the last 90 days: who, when, which rule and why.
    plan_overrides: await recentOverrides(db, person.id, 90).catch(() => []),
    rubric: COACH_RUBRIC,
    // How Kestrel coaches (and the runner's own additions). Follow it in every reply and plan change.
    ethos: ethosBlock(await db.prepare('SELECT settings FROM people WHERE id = ?').bind(person.id).first().then((r) => { try { return JSON.parse(r?.settings || '{}').ethos || ''; } catch { return ''; } })),
  };
}

// The same run can arrive twice: once from the intervals.icu sync and once
// from the runner's own Claude reading COROS or Strava. If a run from another
// source matches on date and distance (1.5%, or 0.02 mi on short jogs), reuse
// its row so the newer write updates it in place. Moving time only has to be
// within 25% (or elapsed time within 5%): Strava and Garmin count pauses
// differently, so moving time often differs by 10-20% for the very same run.
async function mergeDuplicates(db, personId, clean) {
  const dates = [...new Set(clean.map((w) => w.date))];
  if (!dates.length) return;
  const rows = (await db.prepare(
    `SELECT strava_id, date, distance_mi, COALESCE(raw_distance_mi, distance_mi) AS gps_mi, moving_sec, elapsed_sec, avg_hr, max_hr, avg_cadence, elev_gain_ft, temp_f, dew_point_f,
       laps LIKE '%"f":2%' AS hand FROM workouts WHERE person_id = ? AND date IN (${dates.map(() => '?').join(',')})`
  ).bind(personId, ...dates).all()).results;
  const srcOf = (id) => (id.includes(':') ? id.split(':')[0] : 'strava');
  const sameDistance = (a, b) => a && b && Math.abs(a - b) <= Math.max(0.02, 0.015 * Math.max(a, b));
  const sameTime = (a, b) => !a || !b || Math.abs(a - b) / Math.max(a, b) <= 0.25;
  // Some Strava runs were logged with elapsed time as moving time.
  const sameElapsed = (a, b) => a && b && Math.abs(a - b) <= Math.max(5, 0.05 * Math.max(a, b));
  for (const w of clean) {
    if (rows.some((r) => r.strava_id === w.strava_id)) continue;
    // A run added by hand is never the same run as a watch's: a double on the same day can match on distance. If
    // the watch later sends that run too, the runner deletes the hand copy.
    if (isHandRun(w.strava_id)) continue;
    // A run the runner corrected by typing its laps no longer has the watch's distance (0.87 mi became 1.49): the same
    // activity from another source is known by its times instead.
    const twin = rows.find((r) => r.date === w.date && !isHandRun(r.strava_id) && srcOf(r.strava_id) !== srcOf(w.strava_id)
      && (r.hand ? sameElapsed(r.moving_sec, w.moving_sec) && sameElapsed(r.elapsed_sec, w.elapsed_sec) : sameDistance(r.gps_mi, w.raw_distance_mi ?? w.distance_mi)
        && (sameTime(r.moving_sec, w.moving_sec) || sameElapsed(r.elapsed_sec, w.elapsed_sec) || sameElapsed(r.moving_sec, w.elapsed_sec)))
      && !clean.some((o) => o !== w && o.strava_id === r.strava_id));
    if (twin) w.strava_id = twin.strava_id;
  }
  // Score with the best numbers we have: fill gaps from the stored row.
  for (const w of clean) {
    const row = rows.find((r) => r.strava_id === w.strava_id);
    if (!row) continue;
    for (const k of ['distance_mi', 'moving_sec', 'elapsed_sec', 'avg_hr', 'max_hr', 'avg_cadence', 'elev_gain_ft', 'temp_f', 'dew_point_f']) {
      if (w[k] === null || w[k] === undefined) w[k] = row[k];
    }
  }
}

// Where the runner's team practices, for the weather: a practice place with coordinates, else any place with them.
// null (the weather default) when their teams have none.
async function homeGround(db, personId) {
  const row = await db.prepare(
    `SELECT l.lat, l.lng FROM locations l JOIN team_members m ON m.team_id = l.team_id AND m.person_id = ?
     WHERE l.lat IS NOT NULL AND l.lng IS NOT NULL ORDER BY (l.kind = 'practice') DESC LIMIT 1`
  ).bind(personId).first();
  return row ? { lat: row.lat, lon: row.lng } : undefined;
}

export async function logWorkouts(db, person, list) {
  if (!Array.isArray(list) || !list.length) throw new CoachError('workouts must be a non-empty array');
  if (list.length > 60) throw new CoachError('Send at most 60 workouts per call');
  const clean = list.map(cleanWorkout);
  await mergeDuplicates(db, person.id, clean);
  // Weather for every run, whichever way it arrived.
  const needWx = clean.filter((w) => w.temp_f == null && w.category !== 'crosstrain');
  if (needWx.length) {
    const wx = await weatherFor(needWx, todayInTz(), await homeGround(db, person.id));
    needWx.forEach((w, i) => { if (wx[i]) Object.assign(w, wx[i]); });
  }

  // Max HR can come from this batch too, so a first sync is scored sensibly.
  const batchMax = Math.max(0, ...clean.map((w) => w.max_hr || 0));
  const knownMax = await maxHrFor(db, person.id);
  const maxHr = knownMax === DEFAULT_MAX_HR ? (batchMax >= 160 ? batchMax : DEFAULT_MAX_HR) : Math.max(knownMax, batchMax);

  const gctx = { maxHr, vo2r: await vo2rFor(db, person.id) };
  const dates = clean.map((w) => w.date).sort();
  const meets = await meetDates(db, person.id, dates[0], addDays(dates[dates.length - 1], 6));
  const planned = await plannedDays(db, person, dates[0], dates[dates.length - 1]);
  // Runs the runner corrected by hand (typed laps, f: 2) keep their laps, distance and time when logged again (Claude's
  // log_workouts, a re-import): they are scored from the runner's numbers, not the watch's GPS.
  const own = new Map((await db.prepare(
    `SELECT strava_id, laps, distance_mi, raw_distance_mi, moving_sec FROM workouts
     WHERE person_id = ? AND laps LIKE '%"f":2%' AND strava_id IN (${clean.map(() => '?').join(',')})`
  ).bind(person.id, ...clean.map((w) => w.strava_id)).all()).results.map((x) => [x.strava_id, x]));
  const now = Date.now();
  const results = [];
  const stmts = clean.map((w) => {
    const mine = own.get(w.strava_id);
    if (mine) {
      // A report sent with the watch's numbers describes a run that is no longer there: the corrected one keeps its own.
      if (w.summary && (movedBy(w.distance_mi, mine.distance_mi, 0.05) || movedBy(w.moving_sec, mine.moving_sec, 10))) w.summary = '';
      Object.assign(w, { laps: mine.laps, distance_mi: mine.distance_mi, raw_distance_mi: mine.raw_distance_mi, moving_sec: mine.moving_sec });
    }
    // Whoever labeled the run (rules, Kestrel AI, Claude), its pace has the last word on "workout".
    w.category = checkedCategory(w, gctx, { meetDay: meets.includes(w.date), handLaps: !!mine }).category;
    const plannedDay = planned.get(w.date) || null;
    const g = gradeOfRun(w, gctx);
    const effort = g.effort;
    const hr_effort = g.hr_effort;
    const load = loadOf(w, effort);
    const plan_score = planScoreOf(w, hr_effort, plannedDay);
    const rating = gradeOf(plan_score);
    results.push({ strava_id: w.strava_id, date: w.date, category: w.category, planned: plannedDay ? `${plannedDay.type} ${plannedDay.detail}` : null, effort, load, plan_score });
    return db.prepare(
      `INSERT INTO workouts (id, person_id, strava_id, date, name, sport, category, distance_mi, moving_sec, elapsed_sec,
         avg_hr, max_hr, avg_cadence, elev_gain_ft, planned_type, planned_miles, planned_pace, effort, plan_score, load, rating, summary, library_id, start_local, laps,
         surface, raw_distance_mi, raw_elev_ft, temp_f, dew_point_f, weather_checked, hr_effort, metrics, course, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(person_id, strava_id) DO UPDATE SET
         date=excluded.date, name=COALESCE(NULLIF(excluded.name, ''), name), sport=excluded.sport,
         category=CASE WHEN COALESCE(tag, '') <> '' THEN category ELSE excluded.category END, auto_category=CASE WHEN COALESCE(tag, '') <> '' THEN excluded.category ELSE '' END,
         distance_mi=COALESCE(excluded.distance_mi, distance_mi), moving_sec=COALESCE(excluded.moving_sec, moving_sec),
         elapsed_sec=COALESCE(excluded.elapsed_sec, elapsed_sec),
         avg_hr=COALESCE(excluded.avg_hr, avg_hr), max_hr=COALESCE(excluded.max_hr, max_hr),
         avg_cadence=COALESCE(excluded.avg_cadence, avg_cadence), elev_gain_ft=COALESCE(excluded.elev_gain_ft, elev_gain_ft),
         planned_type=excluded.planned_type, planned_miles=excluded.planned_miles, planned_pace=excluded.planned_pace, effort=excluded.effort,
         plan_score=excluded.plan_score, load=excluded.load, rating=excluded.rating,
         summary=COALESCE(NULLIF(excluded.summary, ''), summary), library_id=COALESCE(NULLIF(excluded.library_id, ''), library_id),
         start_local=COALESCE(NULLIF(excluded.start_local, ''), start_local), laps=CASE WHEN laps LIKE '%"f":2%' THEN laps ELSE COALESCE(NULLIF(excluded.laps, ''), laps) END,
         surface=CASE WHEN excluded.surface = 'track' THEN 'track' ELSE surface END,
         raw_distance_mi=COALESCE(excluded.raw_distance_mi, raw_distance_mi), raw_elev_ft=COALESCE(excluded.raw_elev_ft, raw_elev_ft),
         temp_f=COALESCE(excluded.temp_f, temp_f), dew_point_f=COALESCE(excluded.dew_point_f, dew_point_f),
         weather_checked=MAX(excluded.weather_checked, COALESCE(weather_checked, 0)), hr_effort=excluded.hr_effort,
         metrics=COALESCE(NULLIF(excluded.metrics, ''), metrics),
         course=COALESCE(NULLIF(excluded.course, ''), course),
         updated_at=excluded.updated_at`
    ).bind(
      'w_' + crypto.randomUUID(), person.id, w.strava_id, w.date, w.name, w.sport, w.category, w.distance_mi,
      w.moving_sec, w.elapsed_sec, w.avg_hr, w.max_hr, w.avg_cadence, w.elev_gain_ft,
      plannedDay?.type ?? '', plannedDay?.miles ?? null, plannedDay ? plannedPaceOf(plannedDay.type, plannedDay.detail, plannedDay.notes) : '', effort, plan_score, load, rating, w.summary, w.library_id, w.start_local, w.laps,
      w.surface, w.raw_distance_mi, w.raw_elev_ft, w.temp_f, w.dew_point_f, w.temp_f != null ? 1 : 0, hr_effort, w.metrics, w.course, now, now
    );
  });
  await db.batch(stmts);
  return { logged: results, max_hr_used: maxHr, this_week: await weekSummary(db, person, todayInTz()) };
}

// A run added by hand: no watch, or one the watch missed. It is its own row, scored like a synced run, so it can sit
// beside a watch's runs on the same day and be edited the same way. tag: a run type the runner picked ('' lets the
// pace decide). Returns { id }.
export async function addHandRun(db, person, b, today) {
  const date = clip(b?.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new CoachError('date must be YYYY-MM-DD');
  if (date > today) throw new CoachError('Runs can be added for today or earlier.');
  const mi = num(b?.distance_mi, { max: 200 });
  const sec = r(num(b?.moving_sec, { max: 86400 }));
  if (!(mi > 0)) throw new CoachError('Add the distance in miles.');
  if (!(sec > 0)) throw new CoachError('Add how long it took.');
  const tag = clip(b?.tag, 24);
  const builtin = tag ? BUILTIN_TAGS.find((t) => t.id === tag) : null;
  const custom = tag && !builtin ? await db.prepare('SELECT base FROM run_tags WHERE person_id = ? AND name = ?').bind(person.id, tag).first() : null;
  if (tag && (!(builtin || custom) || tag === 'crosstrain')) throw new CoachError('Unknown run type.');
  const handId = () => 'hand:' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const id = handId();
  const list = [];
  // A day logged by hand before runs were rows (miles typed on the day): that run becomes a row too, or adding this
  // one would hide its miles (a day with runs counts only its runs).
  const hasRuns = await db.prepare('SELECT 1 FROM workouts WHERE person_id = ? AND date = ? LIMIT 1').bind(person.id, date).first();
  const day = hasRuns ? null : await db.prepare('SELECT manual_miles, minutes FROM training_days WHERE person_id = ? AND date = ?').bind(person.id, date).first();
  const carry = day?.manual_miles > 0;
  if (carry) list.push({ activity_id: handId(), date, category: 'easy', distance_mi: day.manual_miles, moving_sec: day.minutes > 0 ? day.minutes * 60 : null });
  list.push({
    activity_id: id, date, category: builtin?.base || custom?.base || 'easy', distance_mi: mi, moving_sec: sec,
    start_local: clip(b?.start_local, 5), name: clip(b?.name, 200), surface: b?.surface === 'track' ? 'track' : '', laps: b?.laps,
  });
  await logWorkouts(db, person, list);
  if (carry) await db.prepare('UPDATE training_days SET manual_miles = NULL, minutes = NULL, runs = NULL, difficulty = NULL WHERE person_id = ? AND date = ?').bind(person.id, date).run();
  if (tag) await setRunTag(db, person.id, id, tag);
  return { id, date };
}

// Remove a run added by hand. Synced runs can't be deleted here (the next sync would bring them back).
export async function deleteHandRun(db, personId, id) {
  id = clip(id, 40);
  if (!isHandRun(id)) throw new CoachError('Only runs added by hand can be deleted. Delete a watch run on the watch.');
  const row = await db.prepare('SELECT date FROM workouts WHERE person_id = ? AND strava_id = ?').bind(personId, id).first();
  if (!row) throw new CoachError('That run is already gone.');
  await db.batch([
    db.prepare('DELETE FROM workouts WHERE person_id = ? AND strava_id = ?').bind(personId, id),
    db.prepare('DELETE FROM run_tracks WHERE person_id = ? AND strava_id = ?').bind(personId, id),
  ]);
  return { date: row.date };
}

// What each run was planned as is stamped on it when it syncs, so a plan change made after that (a day changed or reset,
// a week set or cleared) would leave the day graded against the old plan ("Off plan, short by 1.5 mi" on a day that
// became a 2.5 mi shakeout). Stamp past days' runs again from the plan as it stands now, with their plan score.
// person: a full person (loadPerson) or an id. Returns how many runs changed.
export async function restampPlanned(db, person, from, to = from, today = todayInTz()) {
  if (!from || from > today) return 0;
  if (!to || to > today) to = today;
  // The runs first: someone with none on those days costs one query (a team plan edit reaches a whole roster).
  const id = typeof person === 'string' ? person : person?.id;
  if (!id) return 0;
  const rows = (await db.prepare(
    'SELECT strava_id, date, category, distance_mi, effort, hr_effort, planned_type, planned_miles, planned_pace, plan_score FROM workouts WHERE person_id = ? AND date >= ? AND date <= ?'
  ).bind(id, from, to).all()).results;
  if (!rows.length) return 0;
  if (typeof person === 'string') person = await loadPerson(db, person);
  if (!person) return 0;
  const planned = await plannedDays(db, person, from, to);
  const stmts = [];
  for (const w of rows) {
    const p = planned.get(w.date) || null;
    const type = p?.type ?? '', miles = p?.miles ?? null, pace = p ? plannedPaceOf(p.type, p.detail, p.notes) : '';
    const plan_score = planScoreOf(w, w.hr_effort ?? w.effort ?? 0, p);
    if (type === (w.planned_type || '') && miles === w.planned_miles && pace === w.planned_pace && plan_score === w.plan_score) continue;
    stmts.push(db.prepare('UPDATE workouts SET planned_type = ?, planned_miles = ?, planned_pace = ?, plan_score = ?, rating = ?, updated_at = ? WHERE person_id = ? AND strava_id = ?')
      .bind(type, miles, pace, plan_score, gradeOf(plan_score), Date.now(), person.id, w.strava_id));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return stmts.length;
}
// Many athletes at once (a team plan edit reaches everyone on it). One athlete's failure doesn't stop the rest: a stale
// verdict is not worth failing the save that caused it.
export async function restampMany(db, ids, from, to = from, today = todayInTz()) {
  let n = 0;
  for (const id of ids) {
    try { n += await restampPlanned(db, id, from, to, today); } catch (e) { console.error('restamp', id, e?.message || e); }
  }
  return n;
}

// Runs labeled before the pace check (every lapped run used to come out a "workout"): run the check again on
// everything the runner hasn't tagged, rescore what changes, and clear the "intervals"/"threshold" day types the
// sync wrote for those days when no hard run is left on them. Safe to repeat; returns the runs it relabeled.
const AUTO_HARD_TYPES = new Set(['["intervals"]', '["threshold"]', '["track"]', '["tempo"]']);
// upgradesOnly: look only at runs labeled easy, and only turn them into workouts (a rule change that adds an upgrade
// shouldn't also re-judge every workout against today's paces).
export async function recheckCategories(db, person, { upgradesOnly = false } = {}) {
  const rows = (await db.prepare(
    `SELECT strava_id, date, name, category, distance_mi, raw_distance_mi, moving_sec, elapsed_sec, avg_hr, laps, elev_gain_ft,
       temp_f, dew_point_f, surface, course FROM workouts
     WHERE person_id = ? AND category IN (${upgradesOnly ? "'easy'" : "'workout', 'easy', 'long'"}) AND COALESCE(tag, '') = ''`
  ).bind(person.id).all()).results;
  if (!rows.length) return [];
  const gctx = { maxHr: await maxHrFor(db, person.id), vo2r: await vo2rFor(db, person.id) };
  const dates = rows.map((w) => w.date).sort();
  const meets = await meetDates(db, person.id, dates[0], addDays(dates[dates.length - 1], 6));
  const planned = await plannedDays(db, person, dates[0], dates[dates.length - 1]);
  const changed = [];
  const stmts = [];
  for (const row of rows) {
    const { category } = checkedCategory(row, gctx, { meetDay: meets.includes(row.date) });
    if (category === row.category || (upgradesOnly && category !== 'workout')) continue;
    const w = { ...row, category };
    const g = gradeOfRun(w, gctx);
    const plan_score = planScoreOf(w, g.hr_effort, planned.get(w.date) || null);
    changed.push({ strava_id: w.strava_id, date: w.date, from: row.category, to: category });
    stmts.push(db.prepare('UPDATE workouts SET category = ?, effort = ?, hr_effort = ?, load = ?, plan_score = ?, rating = ?, updated_at = ? WHERE person_id = ? AND strava_id = ?')
      .bind(category, g.effort, g.hr_effort, loadOf(w, g.effort), plan_score, gradeOf(plan_score), Date.now(), person.id, w.strava_id));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  const days = [...new Set(changed.filter((c) => c.from === 'workout').map((c) => c.date))];
  for (const date of days) {
    const hard = await db.prepare("SELECT 1 FROM workouts WHERE person_id = ? AND date = ? AND category IN ('workout', 'race') LIMIT 1").bind(person.id, date).first();
    if (hard) continue;
    const day = await db.prepare('SELECT types FROM training_days WHERE person_id = ? AND date = ?').bind(person.id, date).first();
    if (day && AUTO_HARD_TYPES.has(day.types)) await db.prepare("UPDATE training_days SET types = '[]' WHERE person_id = ? AND date = ?").bind(person.id, date).run();
  }
  return changed;
}

// Laps the runner typed or corrected: [{ m, s, hr, rest }], marked f: 2 so a sync never swaps them back for the
// watch file's laps.
export function handLaps(v) {
  return (Array.isArray(v) ? v : []).slice(0, 40)
    .map((l) => ({ m: Math.round(Number(l?.m)), s: Math.round(Number(l?.s) * 10) / 10, hr: num(l?.hr, { min: 30, max: 250 }) ? Math.round(Number(l.hr)) : null, rest: clip(l?.rest, 12), f: 2 }))
    .filter((l) => l.m >= 50 && l.m <= 20000 && l.s > 0 && l.s < 7200);
}

// The miles a run's laps add up to, when they cover its moving time (within 10%, or 15 s) and its distance doesn't
// (more than 10%, or 80 m, apart). null when the run's own distance stands. The editor applies the same rule
// (public/dayview.js lapsRule) so the runner sees the distance before saving.
export function lapsMiles(laps, w) {
  const ok = (Array.isArray(laps) ? laps : []).filter((l) => l?.m > 0 && l?.s > 0);
  if (!ok.length || ok.length !== laps.length || !(w.moving_sec > 0)) return null;
  const m = ok.reduce((a, l) => a + l.m, 0), s = ok.reduce((a, l) => a + l.s, 0), had = (w.distance_mi || 0) * 1609.344;
  if (Math.abs(s - w.moving_sec) > Math.max(15, w.moving_sec * 0.1) || Math.abs(m - had) <= Math.max(80, had * 0.1)) return null;
  return Math.round(m / 16.09344) / 100;
}
// Did a number move enough that a report quoting the old one is now wrong? (3%, and at least the floor.)
const movedBy = (now, was, floor) => Math.abs((now || 0) - (was || 0)) > Math.max(floor, Math.abs(was || 0) * 0.03);

// The runner's own corrections to synced runs. edits: [{ strava_id, distance_mi?, moving_sec?, laps? }]. Each run is
// then scored again the way a sync scores it: the pace check on its category (unless the runner tagged it),
// difficulty, load and plan score. The edited distance is also the run's GPS distance from now on, so grading and the
// track toggle both start from it. Typed laps that are the whole run set its distance (lapsMiles).
// Returns [{ strava_id, date, category, effort, stale?, remeasured?, laps_before?, laps_after?, track? }]: stale when
// the type, distance or time changed enough to make a report wrong, remeasured when the distance or time changed at all.
export async function editRuns(db, person, edits) {
  if (!Array.isArray(edits) || !edits.length) return [];
  if (edits.length > 20) throw new CoachError('Edit at most 20 runs at once');
  const ids = [...new Set(edits.map((e) => clip(e?.strava_id, 80)).filter(Boolean))];
  if (!ids.length) return [];
  const rows = (await db.prepare(
    `SELECT strava_id, date, name, category, tag, distance_mi, raw_distance_mi, moving_sec, elapsed_sec, avg_hr, laps, elev_gain_ft,
       temp_f, dew_point_f, surface, course FROM workouts WHERE person_id = ? AND strava_id IN (${ids.map(() => '?').join(',')})`
  ).bind(person.id, ...ids).all()).results;
  if (rows.length !== ids.length) throw new CoachError('Unknown run');
  const gctx = { maxHr: await maxHrFor(db, person.id), vo2r: await vo2rFor(db, person.id) };
  const dates = rows.map((w) => w.date).sort();
  const meets = await meetDates(db, person.id, dates[0], addDays(dates[dates.length - 1], 6));
  const planned = await plannedDays(db, person, dates[0], dates[dates.length - 1]);
  const out = [];
  const stmts = [];
  for (const e of edits) {
    const saved = rows.find((x) => x.strava_id === clip(e?.strava_id, 80));
    if (!saved) continue;
    const w = { ...saved };
    if (e.distance_mi !== undefined) {
      const mi = num(e.distance_mi, { min: 0.01, max: 200 });
      if (mi === null) throw new CoachError('Distance must be between 0.01 and 200 miles');
      w.distance_mi = Math.round(mi * 100) / 100;
      w.raw_distance_mi = w.distance_mi;
    }
    if (e.moving_sec !== undefined) {
      const sec = num(e.moving_sec, { min: 1, max: 86400 });
      if (sec === null) throw new CoachError('Time must be between 1 second and 24 hours');
      w.moving_sec = Math.round(sec);
      if (!(w.elapsed_sec >= w.moving_sec)) w.elapsed_sec = w.moving_sec;
    }
    const lapsBefore = w.laps || '';
    if (e.laps !== undefined) {
      const laps = handLaps(e.laps);
      // Splits sent but none readable: a mistake, not a request to clear them (that is an empty list).
      if (!laps.length && Array.isArray(e.laps) && e.laps.length) throw new CoachError('Every split needs a distance (50 m or more) and a time.');
      w.laps = laps.length ? JSON.stringify(laps) : '';
    }
    // Laps the runner typed (now or before) are what was run, so they can make it a workout on their own.
    let typed = false, lapList = [];
    try { lapList = JSON.parse(w.laps || '[]') || []; typed = lapList.some((l) => l?.f === 2); } catch { /* none */ }
    // Typed laps that take as long as the run are the run: a watch indoors reads 0.87 mi for 2400 m of reps, and the
    // miles count what was run. A distance the runner typed wins.
    const fromLaps = typed && e.distance_mi === undefined ? lapsMiles(lapList, w) : null;
    if (fromLaps != null) { w.distance_mi = fromLaps; w.raw_distance_mi = fromLaps; }
    if (!w.tag) w.category = checkedCategory(w, gctx, { meetDay: meets.includes(w.date), handLaps: typed }).category;
    const g = gradeOfRun(w, gctx);
    const plan_score = planScoreOf(w, g.hr_effort, planned.get(w.date) || null);
    out.push({ strava_id: w.strava_id, date: w.date, category: w.category, effort: g.effort,
      // What a report written from the old numbers would now get wrong: the run type, the distance or the time
      // (a tweak of a few hundredths leaves it standing).
      ...(w.category !== saved.category || movedBy(w.distance_mi, saved.distance_mi, 0.05) || movedBy(w.moving_sec, saved.moving_sec, 10) ? { stale: true } : {}),
      ...(w.distance_mi !== saved.distance_mi || w.moving_sec !== saved.moving_sec ? { remeasured: true } : {}),
      // The laps' record for the day's splits line: when they changed, or when they are the runner's own (a run whose
      // distance was just made to match its typed laps can only now become the day's workout).
      ...(e.laps !== undefined || typed ? { laps_before: lapsBefore, laps_after: w.laps || '', track: w.surface === 'track' } : {}) });
    stmts.push(db.prepare(
      `UPDATE workouts SET distance_mi = ?, raw_distance_mi = ?, moving_sec = ?, elapsed_sec = ?, laps = ?, category = ?, effort = ?, hr_effort = ?,
         load = ?, plan_score = ?, rating = ?, updated_at = ? WHERE person_id = ? AND strava_id = ?`
    ).bind(w.distance_mi, w.raw_distance_mi, w.moving_sec, w.elapsed_sec, w.laps || '', w.category, g.effort, g.hr_effort, loadOf(w, g.effort),
      plan_score, gradeOf(plan_score), Date.now(), person.id, w.strava_id));
  }
  if (stmts.length) {
    stmts.push(db.prepare('UPDATE fitness_states SET computed_at = 0 WHERE person_id = ?').bind(person.id));
    await db.batch(stmts);
  }
  return out;
}

// The day's splits line was written from a run's laps at sync. When those laps are corrected, the line follows: when it
// is still the one made from the old laps, or when it is a sync-written line ("384m 1:43 (7:11/mi, 145); ...") and the
// corrected run is now the day's workout (a line the runner or the coach wrote in their own words stays).
// changed: editRuns' own record, [{ date, category, laps_before, laps_after, track }]. text(laps, track) builds the line.
const SYNC_SPLIT = String.raw`(?:\d+m|1 mi) (?:\d+:\d{2}|\d+s) \(\d+:\d{2}/mi(?:, \d+)?\)`;
export const SYNC_SPLITS = new RegExp(`^${SYNC_SPLIT}(?:; ${SYNC_SPLIT})*$`);
export async function followSplitsText(db, personId, changed, text) {
  const parse = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a.filter((l) => l?.m > 0 && l?.s > 0) : []; } catch { return []; } };
  for (const c of changed) {
    const before = parse(c.laps_before), after = parse(c.laps_after);
    const day = await db.prepare('SELECT splits FROM training_days WHERE person_id = ? AND date = ?').bind(personId, c.date).first();
    if (!day) continue;
    const fromOld = day.splits && before.length && (day.splits === text(before, c.track) || day.splits === text(before, !c.track));
    // An empty line counts as the sync's: splits cleared and typed again bring it back.
    const synced = (!day.splits || SYNC_SPLITS.test(day.splits)) && (c.category === 'workout' || c.category === 'race') && after.length;
    if (!fromOld && !synced) continue;
    await db.prepare('UPDATE training_days SET splits = ? WHERE person_id = ? AND date = ?').bind(after.length ? text(after, c.track) : '', personId, c.date).run();
  }
}

// Runs logged before Kestrel read the weather: look it up, then rescore
// difficulty and load. Newest first, a batch per call (one or two weather
// requests). Runs the weather service has nothing for are marked 2 so they
// aren't asked for again.
export async function backfillConditions(db, personId, limit = 150) {
  const rows = (await db.prepare(
    `SELECT strava_id, date, name, start_local, moving_sec, elapsed_sec, category, avg_hr, distance_mi, raw_distance_mi, elev_gain_ft, surface, course, laps FROM workouts
     WHERE person_id = ? AND COALESCE(weather_checked, 0) = 0 AND category != 'crosstrain' AND date <= ? ORDER BY date DESC LIMIT ?`
  ).bind(personId, todayInTz(), limit).all()).results;
  if (!rows.length) return 0;
  const wx = await weatherFor(rows, todayInTz(), await homeGround(db, personId));
  if (!wx.some(Boolean)) return 0;
  const gctx = { maxHr: await maxHrFor(db, personId), vo2r: await vo2rFor(db, personId) };
  const stmts = rows.map((w, i) => {
    if (!wx[i]) return db.prepare('UPDATE workouts SET weather_checked = 2 WHERE person_id = ? AND strava_id = ?').bind(personId, w.strava_id);
    Object.assign(w, wx[i]);
    const g = gradeOfRun(w, gctx);
    return db.prepare('UPDATE workouts SET temp_f = ?, dew_point_f = ?, weather_checked = 1, effort = ?, hr_effort = ?, load = ? WHERE person_id = ? AND strava_id = ?')
      .bind(w.temp_f, w.dew_point_f, g.effort, g.hr_effort, loadOf(w, g.effort), personId, w.strava_id);
  });
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return wx.filter(Boolean).length;
}

export async function getMyWorkouts(db, person, args) {
  const today = todayInTz();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(args?.from || '') ? args.from : addDays(today, -30);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(args?.to || '') ? args.to : today;
  return { from, to, workouts: await listWorkouts(db, person.id, from, to) };
}

// For the web app's Training tab.
export async function workoutsForApp(db, personId) {
  const person = await loadPerson(db, personId);
  if (!person) return null;
  const today = todayInTz();
  return {
    connected: !!person.coach_token,
    this_week: await weekSummary(db, person, today),
    workouts: await listWorkouts(db, personId, addDays(today, -28), today),
  };
}

export async function issueCoachToken(db, personId, regenerate) {
  const row = await db.prepare('SELECT coach_token FROM people WHERE id = ?').bind(personId).first();
  if (!row) return null;
  if (row.coach_token && !regenerate) return row.coach_token;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  await db.prepare('UPDATE people SET coach_token = ? WHERE id = ?').bind(token, personId).run();
  return token;
}

export const COACH_TOOLS = [
  {
    name: 'get_coach_context',
    description: "Start here every time. Returns who you're coaching, today's date, this week's training plan day by day (planned type and miles) with what's already logged, the last 14 days of logged runs, the activity ids already logged per source (skip those), the runner's PRs, their Fitness States (race estimates, VO2max estimate, mileage and pace zones) and the scoring rubric to follow when picking categories.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'log_workouts',
    description: 'Save activities from the runner\'s COROS, Strava or Garmin connector to Kestrel. Send the raw numbers, local start time, your category, work laps if it was a workout, and one session report on the main activity of each session; Kestrel works out effort (1-10), training load and plan match, saves it to the Training log, and returns the scores plus the updated week. Re-sending the same source + activity_id updates it.',
    inputSchema: {
      type: 'object',
      required: ['workouts'],
      properties: {
        workouts: {
          type: 'array',
          minItems: 1,
          maxItems: 60,
          items: {
            type: 'object',
            required: ['source', 'activity_id', 'date', 'category'],
            properties: {
              source: { type: 'string', enum: SOURCES, description: 'Which connector the activity came from' },
              activity_id: { type: 'string', description: "The activity's id in that service" },
              date: { type: 'string', description: 'Local start date, YYYY-MM-DD' },
              name: { type: 'string', description: 'Activity title' },
              sport: { type: 'string', description: 'Sport type, e.g. Run, TrailRun, Ride, Swim, Workout' },
              category: { type: 'string', enum: CATEGORIES },
              distance_mi: { type: 'number', description: 'Miles (meters / 1609.34, km x 0.6214)' },
              moving_sec: { type: 'integer' },
              elapsed_sec: { type: 'integer' },
              avg_hr: { type: 'integer' },
              max_hr: { type: 'integer' },
              avg_cadence: { type: 'integer', description: 'Average cadence as the connector reports it; Kestrel doubles one-foot values (under 120) automatically.' },
              elev_gain_ft: { type: 'integer', description: 'Feet (meters x 3.281)' },
              start_local: { type: 'string', description: 'Local start time HH:MM (groups warm-up, workout and cool-down into one session)' },
              surface: { type: 'string', enum: ['track', ''], description: '"track" for sessions run on a track: Kestrel rounds reps to 100 m and miles to eighths, and drops elevation' },
              laps: { type: 'array', description: 'Work reps only (not warm-up/recovery): meters, seconds, avg HR', items: { type: 'object', properties: { m: { type: 'number' }, s: { type: 'number' }, hr: { type: 'number' } }, required: ['m', 's'] } },
              summary: { type: 'string', description: 'Session report (2-4 sentences) on the main activity of the session; empty for warm-ups and cool-downs' },
              library_id: { type: 'string', description: 'Workout library id if this run was a library workout (see find_workouts)' },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_my_workouts',
    description: 'Logged workouts with their scores between two dates (default: the last 30 days). Use it for weekly reviews or questions like "how was my week?".',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'YYYY-MM-DD' },
        to: { type: 'string', description: 'YYYY-MM-DD' },
      },
      additionalProperties: false,
    },
  },
];

COACH_TOOLS.push(...logTools(false));

export async function callCoachTool(db, person, name, args) {
  try {
    const out = await callLogTool(db, person.id, name, args || {}, todayInTz());
    if (out !== undefined) return out;
  } catch (err) {
    throw err instanceof LogError ? new CoachError(err.message) : err;
  }
  switch (name) {
    case 'get_coach_context': return await getCoachContext(db, person);
    case 'log_workouts': return await logWorkouts(db, person, args?.workouts);
    case 'get_my_workouts': return await getMyWorkouts(db, person, args);
    default: throw new CoachError(`Unknown tool: ${name}`);
  }
}
