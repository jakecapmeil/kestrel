// Kestrel: open-source AI running coaching for school teams, plus Kestrel Lab for publishing running models.
// Static files come from public/; /api/* and /mcp/* are handled here.
//
// The app and its training engine (src/train/) come from Kestrel Calendar. The API keeps Kestrel' paths and
// request shapes so the same views work, with three rules on top:
//   - who you are comes only from the Supabase sign-in (authUser), never from a personId in the request;
//   - the team comes from the X-Kestrel-Team header and is used only after a membership check;
//   - teammates see each other's name, colour, availability and RSVPs, never training, health or contact details.

import { authUser, AuthError } from './auth.js';
import { OPENAI_MCP, OPENAI_SCOPE, openaiOAuth, openaiConsent, openaiChallenge, openaiPerson, openaiConnections, disconnectOpenai, expireOpenai, readBoundedBody } from './openai-connector.js';
import { EVENT, EVENTS, parseTime } from './events.js';
import { BUILTIN, DEFAULTS, currentId, formerId, TASKS, KINDS, PURPOSES, SLOT_EVENTS, slotPurpose, courseSlot, PLATFORM_NAME, predictEvent, hoverPredict, marathonAny, modelSet, fits, tasksOf, adultRunner, toCourse, validateModel, ModelError, MAX_MODEL_BYTES } from './models.js';
import { PLANS, plansOf, rankOf, milesOfRank, rankForMiles, libraryRank, validateTeamPlans, expandPlanSpec, PlanFormatError, levelByMiles, scaleLevel, setPlanCell, addLevel, removeLevel } from './train/plans.js';
import { getLog, sessionsOf, setRunTag, addCustomTag, removeCustomTag, saveDay, setDayTrack, libraryMeta, setFiveK, fiveKFor, setPrs, getPrs, LogError } from './train/log.js';
import { WORKOUTS, WORKOUT_GROUPS, workoutGroup, workoutTargets, personalWorkout } from './train/workouts.js';
import { maxHrFor, vo2rFor, editRuns, handLaps, bodyStatus, followSplitsText, restampMany } from './train/coach.js';
import { SUMMARY_RUBRIC, activityFacts, templateReport, templateDayLine, allowedNumbers, ungroundedNumbers } from './train/runfacts.js';
import { paceStructure } from './train/grade.js';
import { todayInTz, withTz, adoptTz, storedTz, inPersonTz, validTz, weekStartOf, weekKindOf, meetDates, WEEK_KINDS, getCoachContext, compactFitness, loadPerson, planFor, COACH_TOOLS, callCoachTool, personForToken, workoutsForApp, issueCoachToken, CoachError, addHandRun, deleteHandRun } from './train/coach.js';
import { SHOE_USES, pickShoe } from './train/shoes.js';
import { connect as icuConnect, disconnect as icuDisconnect, status as icuStatus, syncPerson, importHistory, syncDue, IntervalsError, SYNC_CRON, splitsText as icuSplitsText } from './train/intervals.js';
import { getFitness, recomputeFitness, fitnessHistory, dropAutoPrsFrom } from './train/fitness.js';
import { snapshotDue, calibrationFor } from './train/calibration.js';
import { runnerAssessment } from './train/runnertype.js';
import { pushPlan, planWorkouts } from './train/planpush.js';
import { heatCalc, taperCalc, CalcError } from './train/calculators.js';
import { cohortReport } from './train/cohorts.js';
import { racePredictions } from './train/racepredict.js';
import { BODY_PARTS } from './train/body.js';
import { kaiState, planAhead, applyPlanChange, resetPlanDay, changeLevel, healthSummary, levelStatus, setRank, PlanError } from './train/kai.js';
import { WEEK_TYPES, PHASE_KINDS, SESSION_ZONES, DAY_NAMES as PLAN_WEEKDAYS, cleanWeek, savePlanWeeks, blockWeeks, clearPlanWeek, planWeeksView, setPhase, phasesOf, phaseView } from './train/personalplan.js';
import { sessionReportChat, ethosOf, askFood, reportSessions } from './train/gemini.js';
import { foodChat, cleanFoodEstimate, cleanImages, FoodError } from './train/food.js';
import { redeemCode, cleanAppearance, ACCENTS, SupportError } from './train/support.js';
import { SECTIONS as ETHOS_SECTIONS, ETHOS_VERSION, cleanEthos } from './train/ethos.js';
import { aiEnabled, askCoach, coachChat, askPlan, planChat, parseProfileText, askSchedule, scheduleChat, askMeetEvents, meetEventsChat, testOwn, AiError } from './train/gemini.js';
import { accountAi, setChoice, setChatModel, saveProvider, removeProvider, removeAll as removeAiAccount, keyFor as aiKeyFor, AiConfigError } from './train/aiconfig.js';
import { modelList } from './train/aimodels.js';
import { COURSE_DISTANCES, CourseError, listCourses, getCourse, coursesById, createCourse, setTracked, trackedOf, courseStats, parseCourseKey } from './train/courses.js';
import { getTrack, saveRecordedTrack } from './train/tracks.js';
import { moduleMeta } from './train/modules.js';
import { authorizeUrl as stravaAuthorizeUrl, handleCallback as stravaCallback, view as stravaView, saveSettings as stravaSave, disconnect as stravaDisconnect, pushRecent as stravaPush, setShoeResolver, StravaError } from './strava.js';
import { feedActivities, setActivityPrivacy, friendsView, requestFriend, respondFriend, removeFriend, boardView, addBoardLink, deleteBoardLink, addStandard, deleteStandard, SocialError } from './social.js';
import { quickRoute, quickCards } from './train/quick.js';
import { loadRouter, route as sortMessage } from './train/windhover.js';
import { hoverLog } from './train/hoverlog.js';
import { huggingfaceProblem } from './publish.js';
import { oneForecast } from './one.js';
import { filterSize } from './filter.js';
import { TrackError, prefsOf, cleanPrefs, trackMeta, xtrainView, saveXtrain, deleteXtrain, foodView, saveFood, deleteFood, recentFoods, goalsView, saveGoal, deleteGoal, goalFromProfile, setGoals, deleteGoalForCoach } from './train/tracking.js';
import { shareOf, cleanShare, ShareError, exportDataset } from './train/dataset.js';
import { getDays, rolesOf } from './train/log.js';
import { sessionFacts, refreshDayLine } from './train/dayline.js';
import { importModel, exportToGithub, exportToHuggingface, modelFile, SOURCES } from './labsync.js';

class BadRequest extends Error {}
class NotFound extends Error {}
class Forbidden extends Error {}

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));
const COLORS = ['#e1371a', '#2a6fc8', '#1f8a5b', '#8a5ac8', '#c8862a', '#c82a7f', '#4f7a2a', '#2a8fa8'];
const MAX_TEAMS = 10;
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

function randomId(prefix, bytes = 9) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return prefix + [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// 8 characters, no 0/O/1/I/L, from a crypto source.
function inviteCode() {
  const ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ABC[b % ABC.length]).join('');
}
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Compares two secrets without leaking how much of them matched.
function sameText(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function readJson(request) {
  try { return await request.json(); } catch { throw new BadRequest('Expected a JSON body.'); }
}
const settingsOf = (row) => { try { return JSON.parse(row?.settings || '{}'); } catch { return {}; } };

// ------------------------------------------------------------------ people

// The phone's time zone comes with every app call. It is kept (only when it changes) for the calls that come without
// one: the AI connectors, the calendar feed and the cron. A call without it uses the kept one.
async function keepTz(db, me, request) {
  const sent = validTz(request.headers.get('X-Kestrel-TZ'));
  const kept = validTz(settingsOf(me).tz);
  if (!sent) return adoptTz(kept);
  if (sent !== kept) {
    // The row read for this call keeps it too, so a settings save later in the call doesn't drop it.
    me.settings = JSON.stringify({ ...settingsOf(me), tz: sent });
    await db.prepare("UPDATE people SET settings = json_set(CASE WHEN json_valid(settings) THEN settings ELSE '{}' END, '$.tz', ?) WHERE id = ?").bind(sent, me.id).run()
      .catch((err) => console.error('keep time zone failed', err));
  }
}

async function loadMe(db, auth) {
  let row = await db.prepare('SELECT * FROM people WHERE id = ?').bind(auth.id).first();
  if (!row) {
    await db.prepare('INSERT OR IGNORE INTO people (id, email, name, color, created_at, share_miles, share_activities, share_splits) VALUES (?, ?, ?, ?, ?, 1, 1, 1)')
      .bind(auth.id, auth.email, str(auth.name, 60), COLORS[Math.floor(Math.random() * COLORS.length)], Date.now()).run();
    row = await db.prepare('SELECT * FROM people WHERE id = ?').bind(auth.id).first();
  }
  return row;
}

async function myTeams(db, personId) {
  const { results } = await db.prepare(
    `SELECT t.id, t.name, t.school, CASE WHEN m.role = 'owner' THEN 'owner' WHEN m.leader = 1 THEN 'captain' ELSE 'member' END AS role, (SELECT COUNT(*) FROM team_members x WHERE x.team_id = t.id) AS members
     FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.person_id = ? ORDER BY m.joined_at`
  ).bind(personId).all();
  return results;
}

// The tools a runner can turn off, the runner-type presets worked out for them, and which one to suggest.
const modulesFor = (me, teams) => moduleMeta({ profile: settingsOf(me).profile || {}, user: me, teams });

async function meView(db, me) {
  const teams = await myTeams(db, me.id);
  return {
    user: {
      id: me.id, email: me.email, name: me.name, color: me.color, sex: me.sex, class_year: me.class_year,
      age_ok: !!me.age_ok, share_miles: !!me.share_miles, share_activities: !!me.share_activities, share_splits: !!me.share_splits, plan_rank: me.plan_rank,
    },
    profile: settingsOf(me).profile || {},
    prefs: prefsOf(settingsOf(me)),
    modules: modulesFor(me, teams),
    models: { ...DEFAULTS, ...Object.fromEntries(Object.entries(settingsOf(me).models || {}).filter(([k]) => TASKS[k]).map(([k, id]) => [k, currentId(id)])) },
    event_models: Object.fromEntries(Object.entries(settingsOf(me).event_models || {}).map(([k, id]) => [k, currentId(id)])),
    data_share: shareOf(settingsOf(me)),
    ai_tasks: settingsOf(me).ai_tasks || {},
    // What powers Kestrel AI on this account: the choice and which providers have a key saved (never the key).
    // (If migration 0013 hasn't been applied yet, sign-in still works and everyone is on the free default.)
    ai: await accountAi(db, me.id).catch((err) => { console.error('ai account', String(err)); return { provider: 'kestrel', tasks: {}, providers: {}, saved: false }; }),
    supporter: settingsOf(me).supporter ? { tier: settingsOf(me).supporter.tier, since: settingsOf(me).supporter.since } : null,
    appearance: settingsOf(me).appearance || { accent: 'kestrel' },
    teams,
  };
}

// The sign-up questionnaire. Stored in settings.profile; every field is optional and clipped.
const PROFILE_GOALS = ['race', 'faster', 'distance', 'fitness', 'comeback', 'weight', 'team'];
const PROFILE_DAYS = ['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const PROFILE_EXPERIENCE = ['new', 'under1', '1to3', '3plus'];
function cleanProfile(p) {
  const num = (v, lo, hi) => { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 10) / 10 : null; };
  const txt = (v, n) => String(v ?? '').trim().slice(0, n);
  const out = {
    height_cm: num(p.height_cm, 100, 230),
    weight_kg: num(p.weight_kg, 25, 220),
    birth_year: num(p.birth_year, 1930, new Date().getFullYear() - 8),
    units: p.units === 'km' ? 'km' : 'mi',
    experience: PROFILE_EXPERIENCE.includes(p.experience) ? p.experience : '',
    weekly_miles: num(p.weekly_miles, 0, 200),
    longest_run_mi: num(p.longest_run_mi, 0, 100),
    days_per_week: num(p.days_per_week, 1, 7),
    goal: PROFILE_GOALS.includes(p.goal) ? p.goal : '',
    goal_event: txt(p.goal_event, 20),
    goal_time: /^(\d{1,2}:)?\d{1,2}:\d{2}(\.\d)?$/.test(txt(p.goal_time, 12)) ? txt(p.goal_time, 12) : '',
    goal_date: /^\d{4}-\d{2}-\d{2}$/.test(txt(p.goal_date, 10)) ? txt(p.goal_date, 10) : '',
    injuries: txt(p.injuries, 300),
    resting_hr: num(p.resting_hr, 30, 120),
    max_hr: num(p.max_hr, 120, 230),
    watch: ['', 'garmin', 'coros', 'suunto', 'polar', 'wahoo', 'apple', 'strava', 'other', 'none'].includes(p.watch) ? p.watch : '',
    // The coaching intake: why, what got in the way, the long view, the week, and how they like to be coached.
    goal_race_name: txt(p.goal_race_name, 80),
    why: txt(p.why, 300),
    blockers: txt(p.blockers, 300),
    long_goal: txt(p.long_goal, 200),
    long_run_day: PROFILE_DAYS.includes(p.long_run_day) ? p.long_run_day : '',
    rest_day: PROFILE_DAYS.includes(p.rest_day) ? p.rest_day : '',
    run_time: ['', 'morning', 'midday', 'evening', 'varies'].includes(p.run_time) ? p.run_time : '',
    xtrain: Array.isArray(p.xtrain) ? p.xtrain.map((x) => txt(x, 30)).filter(Boolean).slice(0, 12) : [],
    likes: txt(p.likes, 200),
    coach_tone: ['', 'encouraging', 'direct', 'detailed'].includes(p.coach_tone) ? p.coach_tone : '',
    diet: ['', 'none', 'vegetarian', 'vegan', 'gluten_free', 'other'].includes(p.diet) ? p.diet : '',
    fuel_notes: txt(p.fuel_notes, 200),
    completed_at: Date.now(),
  };
  for (const k of Object.keys(out)) if (out[k] === null || out[k] === '' || (Array.isArray(out[k]) && !out[k].length)) delete out[k];
  out.units = p.units === 'km' ? 'km' : 'mi';
  return out;
}

async function updateMe(db, me, b) {
  const sets = [];
  const vals = [];
  const set = (col, v) => { sets.push(`${col} = ?`); vals.push(v); };
  if (b.name !== undefined) { const n = str(b.name, 60); if (!n) throw new BadRequest('Add your name.'); set('name', n); }
  if (b.color !== undefined && /^#[0-9a-f]{6}$/i.test(b.color)) set('color', b.color);
  if (b.sex !== undefined && ['', 'f', 'm'].includes(b.sex)) set('sex', b.sex);
  if (b.class_year !== undefined) set('class_year', ['', 'Middle school', 'Freshman', 'Sophomore', 'Junior', 'Senior', 'College', 'Adult'].includes(b.class_year) ? b.class_year : '');
  if (b.age_ok !== undefined) set('age_ok', b.age_ok ? 1 : 0);
  if (b.share_miles !== undefined) set('share_miles', b.share_miles ? 1 : 0);
  if (b.share_activities !== undefined) set('share_activities', b.share_activities ? 1 : 0);
  if (b.share_splits !== undefined) set('share_splits', b.share_splits ? 1 : 0);
  // Weekly miles now -> the plan level to start on (only before any level has been set).
  if (b.weekly_miles !== undefined && me.plan_rank == null) {
    const r = rankForMiles(Number(b.weekly_miles));
    set('plan_rank', r);
    set('coach_rank', r);
  }
  let settings = settingsOf(me);
  let settingsDirty = false;
  if (b.profile && typeof b.profile === 'object') {
    // Merged, so a form that edits part of the profile keeps the rest.
    settings = { ...settings, profile: cleanProfile({ ...(settings.profile || {}), ...b.profile }) };
    settingsDirty = true;
  }
  if (b.prs && typeof b.prs === 'object' && Object.keys(b.prs).length) await setPrs(db, me.id, b.prs);
  if ((b.models && typeof b.models === 'object') || (b.event_models && typeof b.event_models === 'object')) {
    const models = { ...(settings.models || {}) };
    for (const [task, id] of Object.entries(b.models || {})) {
      if (!TASKS[task]) throw new BadRequest(`Unknown task ${task}.`);
      // An empty pick, or the default itself, is not stored: the athlete follows the default when it changes.
      // (`course` has none, so empty puts every course back on its catalogue factor.)
      if (!id || currentId(id) === DEFAULTS[task]) { delete models[task]; continue; }
      const m = await findModel(db, me.id, String(id));
      if (!m) throw new BadRequest('That model does not exist or is private.');
      if (!fits(m, task)) throw new BadRequest(`${m.name} is a ${m.task} model, not ${task}.`);
      models[task] = m.id;
    }
    // Per-event picks, keyed `purpose:event` (see SLOT_EVENTS). An empty id clears the slot so it follows its purpose again.
    const eventModels = { ...(settings.event_models || {}) };
    for (const [slot, id] of Object.entries(b.event_models || {})) {
      const purpose = slotPurpose(slot);
      if (!purpose) throw new BadRequest(`Unknown slot ${slot}. Slots are purpose:event (race:5K) or course:<id>[:<metres>] (course:vc:5000).`);
      if (!id) { delete eventModels[slot]; continue; }
      if (purpose === 'course' && !(await getCourse(db, courseSlot(slot).id))) throw new BadRequest(`No course called ${courseSlot(slot).id}.`);
      const m = await findModel(db, me.id, String(id));
      if (!m) throw new BadRequest('That model does not exist or is private.');
      if (!fits(m, purpose)) throw new BadRequest(`${m.name} is a ${m.task} model, not ${purpose}.`);
      eventModels[slot] = m.id;
    }
    settings = { ...settings, models, event_models: eventModels };
    settingsDirty = true;
    // Fitness States are cached; the next read recomputes them with the new models.
    await db.prepare('UPDATE fitness_states SET computed_at = 0 WHERE person_id = ?').bind(me.id).run();
  }
  if (settingsDirty) set('settings', JSON.stringify(settings));
  if (!sets.length) return;
  await db.prepare(`UPDATE people SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, me.id).run();
}

// Shoe tracker. Shoes live in settings.shoes, each with the kinds of run it is for (uses). Every run counts toward one
// pair: the one picked by hand on the run (run_shoes), else the first active pair for that kind of run, else the first
// active pair with no kinds set (worn for anything). Runs no pair covers are "unassigned".
const shoeUseOf = (w, role) => (role === 'warmup' || role === 'cooldown' || w.category === 'shakeout' ? 'warmup' : { long: 'long', workout: 'workout', race: 'race' }[w.category] || 'easy');
// -> Map(workout id -> { shoe_id, auto, use, miles, date })
async function shoeAssignments(db, me, shoes, ids = null) {
  const from = shoes.reduce((m, sh) => (sh.since && sh.since < m ? sh.since : m), '9999-12-31');
  const { results: runs } = ids
    ? await db.prepare(`SELECT strava_id, date, category, distance_mi, start_local, elapsed_sec, moving_sec FROM workouts WHERE person_id = ? AND date IN (SELECT date FROM workouts WHERE person_id = ? AND strava_id IN (${ids.map(() => '?').join(',')}))`).bind(me.id, me.id, ...ids).all()
    : await db.prepare("SELECT strava_id, date, category, distance_mi, start_local, elapsed_sec, moving_sec FROM workouts WHERE person_id = ? AND sport = 'Run' AND date >= ?").bind(me.id, shoes.every((sh) => sh.since) ? from : '0000-00-00').all();
  const { results: picked } = await db.prepare('SELECT workout_id, shoe_id FROM run_shoes WHERE person_id = ?').bind(me.id).all();
  const hand = new Map(picked.map((r) => [r.workout_id, r.shoe_id]));
  const byDate = new Map();
  for (const w of runs) (byDate.get(w.date) || byDate.set(w.date, []).get(w.date)).push(w);
  const out = new Map();
  for (const [date, rs] of byDate) {
    const roles = rolesOf(rs);
    for (const w of rs) {
      if (w.category === 'crosstrain') continue;
      const use = shoeUseOf(w, roles.get(w.strava_id));
      const own = hand.has(w.strava_id) ? hand.get(w.strava_id) : undefined;
      const shoe = own !== undefined ? shoes.find((sh) => sh.id === own) || null : pickShoe(shoes, date, use);
      out.set(w.strava_id, { shoe_id: shoe?.id || '', auto: own === undefined, use, miles: w.distance_mi || 0, date });
    }
  }
  return out;
}
// The shoe each run counts toward, for the Strava push (strava.js).
setShoeResolver(async (db, person, ids) => {
  const shoes = Array.isArray(settingsOf(person).shoes) ? settingsOf(person).shoes : [];
  const out = new Map();
  if (!shoes.length) return out;
  for (const [id, a] of await shoeAssignments(db, person, shoes, ids)) if (a.shoe_id) out.set(id, a.shoe_id);
  return out;
});
async function shoesView(db, me) {
  const shoes = Array.isArray(settingsOf(me).shoes) ? settingsOf(me).shoes : [];
  const per = new Map(shoes.map((sh) => [sh.id, { mi: 0, runs: 0, last: '' }]));
  let unassigned = 0, unassignedRuns = 0;
  if (shoes.length) {
    for (const a of (await shoeAssignments(db, me, shoes)).values()) {
      const t = per.get(a.shoe_id);
      if (t) { t.mi += a.miles; t.runs++; if (a.date > t.last) t.last = a.date; }
      else if (a.date >= addDays(todayInTz(), -60)) { unassigned += a.miles; unassignedRuns++; }
    }
  }
  const list = shoes.map((sh) => {
    const t = per.get(sh.id);
    const miles = Math.round(((sh.start_mi || 0) + t.mi) * 10) / 10;
    return { ...sh, uses: sh.uses || [], miles, runs: t.runs, last_run: t.last || null, left: Math.max(0, Math.round((sh.limit_mi - miles) * 10) / 10), status: sh.retired ? 'retired' : miles >= sh.limit_mi ? 'replace' : miles >= sh.limit_mi * 0.85 ? 'soon' : 'ok' };
  });
  list.unassigned = { miles: Math.round(unassigned * 10) / 10, runs: unassignedRuns };
  return list;
}
async function saveShoes(db, me, list) {
  if (!Array.isArray(list)) throw new BadRequest('shoes must be a list.');
  const shoes = list.slice(0, 30).map((x) => {
    const name = str(x.name, 60);
    if (!name) throw new BadRequest('Name each pair of shoes.');
    const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
    const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
    const uses = Array.isArray(x.uses) ? [...new Set(x.uses.filter((u) => SHOE_USES.includes(u)))] : [];
    return { id: str(x.id, 40) || 's_' + crypto.randomUUID().slice(0, 8), name, since: date(x.since), start_mi: num(x.start_mi, 0, 3000, 0), limit_mi: num(x.limit_mi, 50, 1500, 400), retired: date(x.retired), uses };
  });
  await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...settingsOf(me), shoes }), me.id).run();
  return shoesView(db, { ...me, settings: JSON.stringify({ ...settingsOf(me), shoes }) });
}
// Which pair each of these runs counts toward (for a session's shoe picker).
async function shoesForRuns(db, me, ids) {
  const shoes = Array.isArray(settingsOf(me).shoes) ? settingsOf(me).shoes : [];
  const want = ids.map((x) => str(x, 80)).filter(Boolean).slice(0, 20);
  const runs = {};
  if (shoes.length && want.length) {
    const all = await shoeAssignments(db, me, shoes, want);
    for (const id of want) if (all.has(id)) runs[id] = all.get(id);
  }
  return { shoes: shoes.map(({ id, name, retired, uses }) => ({ id, name, retired, uses: uses || [] })), runs };
}
// shoe_id: a pair's id, '' for none, or null to go back to the automatic pick.
async function setRunShoe(db, me, workoutId, shoeId) {
  const id = str(workoutId, 80);
  if (!(await db.prepare('SELECT 1 FROM workouts WHERE person_id = ? AND strava_id = ?').bind(me.id, id).first())) throw new NotFound('That run is not in your log.');
  if (shoeId === null || shoeId === undefined) return db.prepare('DELETE FROM run_shoes WHERE person_id = ? AND workout_id = ?').bind(me.id, id).run();
  const sid = str(shoeId, 40);
  const shoes = Array.isArray(settingsOf(me).shoes) ? settingsOf(me).shoes : [];
  if (sid && !shoes.some((sh) => sh.id === sid)) throw new BadRequest('Those shoes are not in your list.');
  await db.prepare('INSERT INTO run_shoes (person_id, workout_id, shoe_id) VALUES (?, ?, ?) ON CONFLICT(person_id, workout_id) DO UPDATE SET shoe_id = excluded.shoe_id').bind(me.id, id, sid).run();
}

// Kestrel AI chats: kept per person so past conversations reopen on any device. Only text is kept (no photos).
const CHAT_KEEP = 100;
async function listChats(db, me) {
  const { results } = await db.prepare('SELECT id, title, updated_at, json_array_length(turns) AS n FROM kai_chats WHERE person_id = ? ORDER BY updated_at DESC LIMIT ?').bind(me.id, CHAT_KEEP).all();
  return results;
}
async function saveChat(db, me, id, b) {
  if (!/^c_[A-Za-z0-9-]{6,40}$/.test(id)) throw new BadRequest('Bad chat id.');
  const turns = (Array.isArray(b.turns) ? b.turns : []).slice(-200).map((t) => ({ role: t?.role === 'user' ? 'user' : 'kai', text: str(t?.text, 8000), ...(t?.model ? { model: str(t.model, 80) } : {}) })).filter((t) => t.text);
  if (!turns.some((t) => t.role === 'user')) return { id, skipped: true }; // an opener alone isn't a chat
  const title = str(b.title, 80) || str(turns.find((t) => t.role === 'user').text.replace(/\s+/g, ' '), 60);
  const now = Date.now();
  const r = await db.prepare('INSERT INTO kai_chats (id, person_id, title, turns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, turns = excluded.turns, updated_at = excluded.updated_at WHERE kai_chats.person_id = excluded.person_id')
    .bind(id, me.id, title, JSON.stringify(turns), now, now).run();
  if (!r.meta?.changes) throw new Forbidden('That chat belongs to someone else.');
  await db.prepare('DELETE FROM kai_chats WHERE person_id = ? AND id NOT IN (SELECT id FROM kai_chats WHERE person_id = ? ORDER BY updated_at DESC LIMIT ?)').bind(me.id, me.id, CHAT_KEEP).run();
  return { id, title };
}

// Everything about one person, removed. Teams they own pass to the longest-standing member.
async function deleteMe(db, me) {
  const { results } = await db.prepare('SELECT team_id FROM team_members WHERE person_id = ?').bind(me.id).all();
  for (const t of results) await removeMember(db, t.team_id, me.id);
  await db.prepare("UPDATE teams SET created_by = (SELECT person_id FROM team_members WHERE team_id = teams.id AND role = 'owner') WHERE created_by = ?").bind(me.id).run();
  await db.prepare('DELETE FROM api_keys WHERE person_id = ?').bind(me.id).run();
  await db.prepare('DELETE FROM ai_usage WHERE person_id IN (?, ?)').bind(me.id, `${me.id}#sync`).run();
  await removeAiAccount(db, me.id);
  for (const t of ['xtrain', 'food_log', 'goals', 'run_shoes', 'kai_chats']) await db.prepare(`DELETE FROM ${t} WHERE person_id = ?`).bind(me.id).run();
  await db.prepare('DELETE FROM people WHERE id = ?').bind(me.id).run();
}

// The facts about a session's activities, from the runner's own paces and heart rate (train/runfacts.js).

// A save of the runner's corrections, whichever page sent it (the day or session editor, the old splits card): rescore
// the runs (editRuns), bring the day's splits line along, write each changed session's report again on its own day,
// and drop PRs Kestrel found from the old numbers. Returns editRuns' record.
async function applyRunEdits(db, personId, person, edits) {
  const edited = await editRuns(db, person, edits);
  await followSplitsText(db, personId, edited.filter((r) => r.laps_before !== undefined), icuSplitsText);
  for (const d of new Set(edited.filter((r) => r.stale).map((r) => r.date))) await rewriteFromFacts(db, personId, d, edited.filter((r) => r.stale && r.date === d));
  for (const r of edited.filter((x) => x.remeasured)) await dropAutoPrsFrom(db, personId, r.strava_id);
  return edited;
}

// After an edit changes a run's type, distance or time, its session's report and the day's line were written from the
// old numbers ("Recovery run, 4.4 mi" over what is now a workout). Write them again from the new facts, the way a
// sync does when the model is unavailable; Kestrel AI can then write them in full (the reassess prompt).
async function rewriteFromFacts(db, personId, date, changed) {
  if (!changed.length || !isDate(date)) return;
  const ids = new Set(changed.map((r) => String(r.strava_id)));
  const day = (await getDays(db, personId, date, date))[0];
  const sessions = (day?.sessions || []).filter((s) => s.main_id && !s.manual);
  if (!sessions.some((s) => (s.activities || []).some((a) => ids.has(String(a.id))))) return;
  const all = [];
  for (const s of sessions) {
    const one = { main_id: String(s.main_id), facts: await sessionFacts(db, personId, s) };
    all.push(one);
    if (!(s.activities || []).some((a) => ids.has(String(a.id)))) continue;
    const report = templateReport(one);
    if (report) await db.prepare('UPDATE workouts SET summary = ? WHERE person_id = ? AND strava_id = ?').bind(report, personId, one.main_id).run();
  }
  const line = day.day_line ? templateDayLine(all) : '';
  if (line) await saveDay(db, personId, date, { day_line: line });
}


// ------------------------------------------------------------------ teams

async function roleIn(db, teamId, personId) {
  if (!teamId) return null;
  const row = await db.prepare('SELECT role, leader FROM team_members WHERE team_id = ? AND person_id = ?').bind(teamId, personId).first();
  if (!row) return null;
  return row.role === 'owner' ? 'owner' : row.leader ? 'captain' : 'member';
}
// The owner and captains run the team: calendar, roster details, posts, the training plan.
const isLead = (role) => role === 'owner' || role === 'captain';
async function requireMember(db, teamId, personId) {
  const role = await roleIn(db, teamId, personId);
  if (!role) throw new NotFound('Team not found.');
  return role;
}

async function teamView(db, teamId, role) {
  const team = await db.prepare('SELECT id, name, school, invite_code, created_at FROM teams WHERE id = ?').bind(teamId).first();
  const { results: members } = await db.prepare(
    "SELECT p.id, p.name, p.color, CASE WHEN m.role = 'owner' THEN 'owner' WHEN m.leader = 1 THEN 'captain' ELSE 'member' END AS role FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY m.role DESC, m.leader DESC, p.name"
  ).bind(teamId).all();
  const plan = await db.prepare('SELECT updated_at FROM team_plans WHERE team_id = ?').bind(teamId).first();
  return { ...team, role, members, has_plan: !!plan };
}

// Who is on which plan level, for the captain's Plan tab. Kestrel AI only recommends a move up (levelStatus.ready);
// the captain decides. Athletes on a plan of their own (or a different team's) are shown but not changeable here.
async function teamLevels(db, teamId, today) {
  const { results } = await db.prepare('SELECT m.person_id FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY p.name').bind(teamId).all();
  const rows = await Promise.all(results.map(async ({ person_id }) => {
    const person = await loadPerson(db, person_id);
    if (!person) return null;
    const mine = person.plan_source === 'team' && person.plan_team_id === teamId;
    const rank = rankOf(person);
    let rec = null;
    if (mine) {
      try {
        const st = await levelStatus(db, person, today, await healthSummary(db, person, today));
        if (st?.ready) rec = { to: rank + 1, miles: milesOfRank(person, rank + 1), why: 'Three steady weeks near their mileage, healthy and feeling good.' };
      } catch { /* a recommendation is optional */ }
    }
    return { id: person.id, name: person.name, class_year: person.class_year, level: rank, miles: milesOfRank(person, rank), locked: mine ? null : person.plan_source === 'own' ? 'Uses their own plan' : 'Follows another team’s plan', recommend: rec };
  }));
  return rows.filter(Boolean);
}

// Team plan edits, shared by Team → Plan, the coach chat and the /mcp tools. The role is checked on every call.
async function requireLead(db, teamId, personId) {
  const role = await roleIn(db, teamId, personId);
  if (!role) throw new NotFound('You are not on that team.');
  if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can change the team plan.');
  return role;
}
async function teamPlansOf(db, teamId) {
  const row = await db.prepare('SELECT data FROM team_plans WHERE team_id = ?').bind(teamId).first();
  if (!row) throw new BadRequest('This team has no plan yet. Build one in Team → Plan first.');
  return JSON.parse(row.data);
}
// spec null = a hand edit of the cells: the AI's brief is kept so it can still be refined.
// Levels are numbered 1..N from the lightest, so adding, removing or reordering them renumbers levels. Everyone who
// trains from this team's plan moves with their level, in the same write: `map` is { old level: new level } from the
// level editor (a removed level maps to wherever the captain sent its athletes). Without a map (Kestrel AI, the
// connector), a level that still exists keeps its number and one that is gone goes to the nearest by weekly miles.
async function saveTeamPlans(db, teamId, byId, plans, spec = null, map = null) {
  const clean = validateTeamPlans(plans);
  const row = await db.prepare('SELECT data FROM team_plans WHERE team_id = ?').bind(teamId).first();
  const moves = row ? levelMoves(JSON.parse(row.data), clean, map) : null;
  const stmts = [db.prepare('INSERT INTO team_plans (team_id, data, spec, updated_by, updated_at) VALUES (?, ?, COALESCE(?, \'\'), ?, ?) ON CONFLICT(team_id) DO UPDATE SET data = excluded.data, spec = COALESCE(?, team_plans.spec), updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .bind(teamId, JSON.stringify(clean), spec, byId, Date.now(), spec)];
  if (moves) {
    const to = (r) => (r == null ? r : moves.get(Number(r)) ?? r);
    for (const p of await teamPlanAthletes(db, teamId)) {
      if (to(p.plan_rank) !== p.plan_rank || to(p.coach_rank) !== p.coach_rank) {
        stmts.push(db.prepare('UPDATE people SET plan_rank = ?, coach_rank = ? WHERE id = ?').bind(to(p.plan_rank), to(p.coach_rank), p.id));
      }
      // Their level history names levels by number too; keep it pointing at the same weekly miles.
      const cases = [...moves].map(() => 'WHEN ? THEN ?').join(' ');
      const pairs = [...moves].flat();
      stmts.push(db.prepare(`UPDATE level_changes SET from_rank = CASE from_rank ${cases} ELSE from_rank END, to_rank = CASE to_rank ${cases} ELSE to_rank END WHERE person_id = ?`).bind(...pairs, ...pairs, p.id));
    }
  }
  await db.batch(stmts);
  // Runs already logged this week are graded against the plan as it now stands (renumbering levels alone changes nothing).
  // Only athletes with a run this week are touched, found in one query per 90.
  const today = todayInTz(), from = weekStartOf(today);
  const ids = (await teamPlanAthletes(db, teamId)).map((p) => p.id);
  const ran = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    ran.push(...(await db.prepare(`SELECT DISTINCT person_id FROM workouts WHERE date >= ? AND date <= ? AND person_id IN (${chunk.map(() => '?').join(',')})`)
      .bind(from, today, ...chunk).all()).results.map((r) => r.person_id));
  }
  await restampMany(db, ran, from, today, today);
}
// old level -> new level for every level whose number changes, or null when none does.
function levelMoves(old, next, map) {
  const nextKeys = Object.keys(next).map(Number);
  const miles = (plans, k) => Number(plans[k].weeks[0].miles);
  const nearest = (mi) => nextKeys.reduce((best, k) => (Math.abs(miles(next, k) - mi) < Math.abs(miles(next, best) - mi) ? k : best), nextKeys[0]);
  const out = new Map();
  for (const k of Object.keys(old).map(Number)) {
    const want = map ? Number(map[k]) : next[k] ? k : NaN;
    const to = next[want] ? want : nearest(miles(old, k));
    if (to !== k) out.set(k, to);
  }
  return out.size ? out : null;
}
// Who trains from this team's plan: members without a plan of their own whose first team with a plan is this one
// (the same rule withPlans uses to pick a person's levels).
async function teamPlanAthletes(db, teamId) {
  const { results } = await db.prepare(
    `SELECT p.id, p.plan_rank, p.coach_rank FROM team_members m JOIN people p ON p.id = m.person_id
     WHERE m.team_id = ?1 AND json_extract(p.settings, '$.personal_plan.plans') IS NULL
       AND NOT EXISTS (SELECT 1 FROM team_members o JOIN team_plans tp ON tp.team_id = o.team_id WHERE o.person_id = m.person_id AND o.team_id != ?1 AND o.joined_at < m.joined_at)`
  ).bind(teamId).all();
  return results;
}
// A captain puts an athlete on a level of the team plan. The AI's step limit (coach_rank) then counts from there.
async function setTeamLevel(db, teamId, me, personId, to, reason = '') {
  if (!(await roleIn(db, teamId, personId))) throw new NotFound('Not on this team.');
  const person = await loadPerson(db, personId);
  if (person.plan_source !== 'team' || person.plan_team_id !== teamId) throw new BadRequest(`${person.name || 'That athlete'} does not train from this team’s plan.`);
  if (!person.plans[to]) throw new BadRequest('That level is not in the plan.');
  const from = rankOf(person);
  if (to !== from) {
    await setRank(db, person, to, `Set by ${me.name || 'a captain'}.${reason ? ` ${str(reason, 200)}` : ''}`, 'captain');
    await db.prepare('UPDATE people SET coach_rank = ? WHERE id = ?').bind(to, person.id).run();
  }
  return { name: person.name, from_miles: milesOfRank(person, from), to_miles: milesOfRank(person, to) };
}

// Which team a lead means: the one named; else the team on screen (refused there if they don't lead it); else the only
// team with a plan that they lead.
async function leadTeamFor(db, personId, wanted, onScreen) {
  const id = str(wanted, 40);
  if (id) { await requireLead(db, id, personId); return id; }
  const { results } = await db.prepare(
    "SELECT m.team_id, (m.role = 'owner' OR m.leader = 1) AS lead, tp.team_id IS NOT NULL AS has_plan FROM team_members m LEFT JOIN team_plans tp ON tp.team_id = m.team_id WHERE m.person_id = ?"
  ).bind(personId).all();
  const forbidden = () => new Forbidden('Only the team owner or a captain can change the team plan.');
  const here = onScreen ? results.find((r) => r.team_id === onScreen) : null;
  if (here && !here.lead) throw forbidden();
  if (here?.has_plan) return here.team_id;
  const leads = results.filter((r) => r.lead && r.has_plan);
  if (leads.length === 1) return leads[0].team_id;
  if (leads.length > 1) throw new BadRequest('You lead more than one team. Open the team in Kestrel first, or say which team.');
  // They lead a team, but it has no plan: say so, unless they are only a member of a team that has one.
  if (here || (results.some((r) => r.lead) && !results.some((r) => !r.lead && r.has_plan))) throw new BadRequest('This team has no plan yet. Build one in Team → Plan first.');
  throw forbidden();
}
// One change to a team plan by a lead: a day of one level, or a level's weekly miles. Returns what was saved, in words.
async function teamPlanChange(db, me, teamId, c) {
  await requireLead(db, teamId, me.id);
  const plans = await teamPlansOf(db, teamId);
  const list = (p) => Object.keys(p).map((k) => p[k].weeks[0].miles).join(', ');
  if (c?.add_level_miles !== undefined && c?.add_level_miles !== null && c?.add_level_miles !== '') {
    const x = addLevel(plans, c.add_level_miles);
    await saveTeamPlans(db, teamId, me.id, x.plans, null, x.map);
    return `team plan: added a ${x.miles} mi level, its days copied from the ${x.from_miles} mi level and scaled. Levels now: ${list(x.plans)} mi`;
  }
  const level = levelByMiles(plans, c?.level_miles);
  const was = plans[level].weeks[0].miles;
  if (c?.remove_level) {
    const x = removeLevel(plans, level, c.move_to_level_miles);
    await saveTeamPlans(db, teamId, me.id, x.plans, null, x.map);
    return `team plan: removed the ${was} mi level; anyone on it is now on the ${x.to_miles} mi level. Levels now: ${list(x.plans)} mi`;
  }
  if (c?.new_level_miles !== undefined && c?.new_level_miles !== null && c?.new_level_miles !== '') {
    const next = scaleLevel(plans, level, c.new_level_miles);
    await saveTeamPlans(db, teamId, me.id, next);
    return `team plan: the ${was} mi level is now ${next[level].weeks[0].miles} mi a week`;
  }
  const x = setPlanCell(plans, level, c || {});
  await saveTeamPlans(db, teamId, me.id, x.plans);
  const t = x.cell.type === 'LR' ? 'Long run' : x.cell.type === 'Off' ? 'Rest' : x.cell.type;
  return `team plan, ${was} mi level: ${x.day} (${x.week}) is ${t}${x.cell.type !== 'Off' ? ` ${x.cell.miles} mi` : ''}${x.cell.notes ? `, ${x.cell.notes}` : ''}`;
}
// A lead moves a teammate to another level of the team plan, named by its weekly miles.
async function teamLevelChange(db, me, teamId, c) {
  await requireLead(db, teamId, me.id);
  const { results } = await db.prepare('SELECT p.id, p.name FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ?').bind(teamId).all();
  const want = str(c?.person_id, 80), name = str(c?.athlete, 80).toLowerCase().trim();
  let hit = results.filter((r) => r.id === want);
  if (!hit.length && (name || want)) {
    const q = name || want.toLowerCase();
    hit = results.filter((r) => (r.name || '').toLowerCase() === q);
    if (!hit.length) hit = results.filter((r) => (r.name || '').toLowerCase().split(/\s+/)[0] === q.split(/\s+/)[0]);
  }
  if (!hit.length) throw new NotFound('That athlete is not on this team.');
  if (hit.length > 1) throw new BadRequest(`More than one athlete matches: ${hit.map((r) => r.name).join(', ')}. Say which one.`);
  // Kestrel AI never moves a captain's own level: that would skip the gates every athlete's own level change passes.
  if (hit[0].id === me.id) throw new BadRequest('Your own level is not changed this way. Ask the owner or another captain, or set it in Team → Plan.');
  const to = levelByMiles(await teamPlansOf(db, teamId), c?.to_level_miles);
  const m = await setTeamLevel(db, teamId, me, hit[0].id, to, c?.reason);
  return m.from_miles === m.to_miles ? `${m.name} is already on the ${m.to_miles} mi level` : `${m.name}: ${m.from_miles} → ${m.to_miles} mi level`;
}
const teamRefusal = (err) => err instanceof Forbidden || err instanceof NotFound || err instanceof BadRequest || err instanceof PlanFormatError || err instanceof PlanError;

// What the coach sees of the teams this athlete leads (owner or captain) that have a plan: every level by weekly miles,
// day by day, and who is on which level. Names and levels only: never a teammate's training, health or log.
async function teamLeadContext(db, personId) {
  const { results: teams } = await db.prepare(
    "SELECT t.id, t.name, tp.data FROM team_members m JOIN teams t ON t.id = m.team_id JOIN team_plans tp ON tp.team_id = m.team_id WHERE m.person_id = ? AND (m.role = 'owner' OR m.leader = 1) ORDER BY m.joined_at LIMIT 3"
  ).bind(personId).all();
  if (!teams.length) return undefined;
  const cell = (c) => (c.type === 'Off' ? 'Rest' : `${c.type === 'LR' ? 'Long run' : c.type} ${c.miles}`) + (c.notes ? ` (${c.notes})` : '');
  return await Promise.all(teams.map(async (t) => {
    const plans = JSON.parse(t.data);
    const { results: roster } = await db.prepare(
      `SELECT p.id, p.name, p.plan_rank, json_extract(p.settings, '$.personal_plan.plans') IS NOT NULL AS own,
        (SELECT tm.team_id FROM team_members tm JOIN team_plans x ON x.team_id = tm.team_id WHERE tm.person_id = p.id ORDER BY tm.joined_at LIMIT 1) AS plan_team
       FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY p.name`
    ).bind(t.id).all();
    const keys = Object.keys(plans).map(Number).sort((a, b) => a - b);
    return {
      team_id: t.id, name: t.name,
      levels: keys.map((k) => ({
        weekly_miles: plans[k].weeks[0].miles, race_week_miles: plans[k].weeks[1].miles, taper_miles: plans[k].weeks[2].miles,
        days: Object.fromEntries(plans[k].days.map((d) => [d.day, `${cell(d.cells[0])} / race week: ${cell(d.cells[1])} / taper: ${cell(d.cells[2])}`])),
      })),
      athletes: roster.map((r) => {
        const onPlan = !r.own && r.plan_team === t.id;
        return { id: r.id, name: r.name, level_miles: onPlan ? (plans[r.plan_rank] || plans[keys[0]]).weeks[0].miles : null, ...(onPlan ? {} : { note: r.own ? 'Uses their own plan' : 'Follows another team’s plan' }) };
      }),
    };
  }));
}

// What kind of week each athlete is on, for the captain's Plan tab: this week and the next three. `auto` is what
// Kestrel would pick by itself (race week when a meet is on that week's calendar); `set` is the captain's choice, if any.
async function teamWeeks(db, teamId, today) {
  const weeks = Array.from({ length: 4 }, (_, i) => addDays(weekStartOf(today), i * 7));
  const { results } = await db.prepare('SELECT m.person_id FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY p.name').bind(teamId).all();
  const athletes = await Promise.all(results.map(async ({ person_id }) => {
    const person = await loadPerson(db, person_id);
    if (!person) return null;
    const meets = await meetDates(db, person_id, weeks[0], addDays(weeks[3], 6));
    const auto = [...meets]; // a copy without the captain's choices: what Kestrel would pick on its own
    const mine = person.plan_source === 'team' && person.plan_team_id === teamId;
    return {
      id: person.id, name: person.name, class_year: person.class_year,
      locked: mine ? null : person.plan_source === 'own' ? 'Uses their own plan' : 'Follows another team’s plan',
      weeks: weeks.map((w) => ({ week_of: w, kind: WEEK_KINDS[weekKindOf(meets, w)], auto: WEEK_KINDS[weekKindOf(auto, w)], set: meets.weekKinds.has(w) })),
    };
  }));
  return { weeks, athletes: athletes.filter(Boolean) };
}

// A captain sets (or clears, kind 'auto') the kind of week for some athletes on the team's plan.
async function setTeamWeek(db, teamId, me, today, b) {
  const week = str(b.week_of, 10);
  if (!isDate(week) || weekStartOf(week) !== week) throw new BadRequest('Pick a week (it starts on a Monday).');
  if (week < weekStartOf(today) || week > addDays(weekStartOf(today), 7 * 12)) throw new BadRequest('Pick this week or one up to 12 weeks ahead.');
  const kind = str(b.kind, 10);
  if (kind !== 'auto' && !WEEK_KINDS.includes(kind)) throw new BadRequest('Week type should be auto, normal, race or taper.');
  const { results } = await db.prepare('SELECT person_id FROM team_members WHERE team_id = ?').bind(teamId).all();
  const onTeam = new Set(results.map((r) => r.person_id));
  const ids = b.person_ids === 'all' ? [...onTeam] : (Array.isArray(b.person_ids) ? b.person_ids : [b.person_id]).map((x) => str(x, 80));
  if (!ids.length || ids.some((id) => !onTeam.has(id))) throw new NotFound('Not on this team.');
  const stmts = [];
  const skipped = [];
  for (const id of ids) {
    const person = await loadPerson(db, id);
    if (!person || person.plan_source !== 'team' || person.plan_team_id !== teamId) { skipped.push(id); continue; }
    stmts.push(kind === 'auto'
      ? db.prepare('DELETE FROM week_types WHERE person_id = ? AND week_of = ?').bind(id, week)
      : db.prepare('INSERT INTO week_types (person_id, week_of, kind, set_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(person_id, week_of) DO UPDATE SET kind = excluded.kind, set_by = excluded.set_by, created_at = excluded.created_at')
        .bind(id, week, kind, me.id, Date.now()));
  }
  if (!stmts.length && ids.length) throw new BadRequest(ids.length === 1 ? 'That athlete does not train from this team’s plan.' : 'None of those athletes train from this team’s plan.');
  if (stmts.length) await db.batch(stmts);
  return skipped;
}

// The roster: name, number, grade, events for the whole team; age only for that person and for leaders.
async function teamRoster(db, teamId, me, role) {
  const { results } = await db.prepare(
    `SELECT p.id, p.name, p.color, p.class_year, p.sex, CASE WHEN m.role = 'owner' THEN 'owner' WHEN m.leader = 1 THEN 'captain' ELSE 'member' END AS role,
            m.jersey, m.age, m.events, m.joined_at
     FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY m.role DESC, m.leader DESC, p.name`
  ).bind(teamId).all();
  return results.map((r) => ({ ...r, age: isLead(role) || r.id === me.id ? r.age : null }));
}

async function saveRosterEntry(db, teamId, me, role, personId, b) {
  if (personId !== me.id && !isLead(role)) throw new Forbidden('Only a captain or the team owner can edit someone else.');
  const target = await roleIn(db, teamId, personId);
  if (!target) throw new NotFound('Not on this team.');
  const sets = [];
  const vals = [];
  if (b.jersey !== undefined) { sets.push('jersey = ?'); vals.push(str(b.jersey, 6)); }
  if (b.events !== undefined) { sets.push('events = ?'); vals.push(str(b.events, 80)); }
  if (b.age !== undefined) {
    const n = b.age === '' || b.age === null ? null : Math.round(Number(b.age));
    if (n !== null && !(n >= 8 && n <= 99)) throw new BadRequest('Age should be between 8 and 99, or blank.');
    sets.push('age = ?'); vals.push(n);
  }
  if (b.leader !== undefined) {
    if (role !== 'owner') throw new Forbidden('Only the team owner can name captains.');
    if (target === 'owner') throw new BadRequest('The owner already leads the team.');
    sets.push('leader = ?'); vals.push(b.leader ? 1 : 0);
  }
  if (sets.length) await db.prepare(`UPDATE team_members SET ${sets.join(', ')} WHERE team_id = ? AND person_id = ?`).bind(...vals, teamId, personId).run();
}

async function createTeam(db, me, b) {
  const name = str(b.name, 80);
  if (!name) throw new BadRequest('Give the team a name.');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE person_id = ?').bind(me.id).first();
  if (n.n >= MAX_TEAMS) throw new BadRequest(`You can be on up to ${MAX_TEAMS} teams.`);
  const id = randomId('t_');
  const now = Date.now();
  await db.batch([
    db.prepare('INSERT INTO teams (id, name, school, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, name, str(b.school, 120), inviteCode(), me.id, now),
    db.prepare("INSERT INTO team_members (team_id, person_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, me.id, now),
  ]);
  return id;
}

async function joinTeam(db, me, code) {
  const c = str(code, 20).toUpperCase().replace(/[^0-9A-Z]/g, '');
  const team = c && await db.prepare('SELECT id FROM teams WHERE invite_code = ?').bind(c).first();
  if (!team) throw new BadRequest('No team has that invite code. Check it with whoever sent it.');
  const already = await roleIn(db, team.id, me.id);
  if (!already) {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE person_id = ?').bind(me.id).first();
    if (n.n >= MAX_TEAMS) throw new BadRequest(`You can be on up to ${MAX_TEAMS} teams.`);
    await db.prepare("INSERT INTO team_members (team_id, person_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(team.id, me.id, Date.now()).run();
  }
  return team.id;
}

// Leaving or being removed. The last member leaving deletes the team; an owner leaving hands it on.
async function removeMember(db, teamId, personId) {
  await db.prepare('DELETE FROM team_members WHERE team_id = ? AND person_id = ?').bind(teamId, personId).run();
  await db.prepare('DELETE FROM comments WHERE team_id = ? AND person_id = ?').bind(teamId, personId).run();
  await db.prepare('DELETE FROM rsvps WHERE person_id = ? AND event_id IN (SELECT id FROM events WHERE team_id = ?)').bind(personId, teamId).run();
  if (await db.prepare("SELECT 1 FROM team_members WHERE team_id = ? AND role = 'owner'").bind(teamId).first()) return;
  const next = await db.prepare('SELECT person_id FROM team_members WHERE team_id = ? ORDER BY joined_at LIMIT 1').bind(teamId).first();
  if (next) await db.prepare("UPDATE team_members SET role = 'owner' WHERE team_id = ? AND person_id = ?").bind(teamId, next.person_id).run();
  else await db.prepare('DELETE FROM teams WHERE id = ?').bind(teamId).run();
}

// The team calendar in the shape the Kestrel views read (/api/state). Members are name and colour only;
// availability and RSVPs are the team's; body marks and personal fields are the caller's own.
async function teamState(db, me, teamId) {
  const empty = { people: [], overrides: {}, comments: {}, events: {}, rsvps: {}, body: {}, posts: [], locations: [], travelEstimates: [] };
  const mine = {
    id: me.id, name: me.name, color: me.color, default_status: me.default_status, health_status: me.health_status,
    training_status: me.training_status, class_year: me.class_year, prs: me.prs, five_k_time: me.five_k_time,
  };
  const marks = await db.prepare('SELECT part, status FROM body_marks WHERE person_id = ?').bind(me.id).all();
  const body = { [me.id]: Object.fromEntries(marks.results.map((m) => [m.part, m.status])) };
  if (!teamId) return { ...empty, people: [mine], body, me: mine };
  const [people, overrides, comments, events, rsvps, posts, locations] = await Promise.all([
    db.prepare('SELECT p.id, p.name, p.color, p.default_status FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY p.name').bind(teamId).all(),
    db.prepare('SELECT a.person_id, a.date, a.status FROM availability_overrides a JOIN team_members m ON m.person_id = a.person_id AND m.team_id = ? WHERE a.date >= ?').bind(teamId, addDays(todayInTz(), -120)).all(),
    db.prepare('SELECT date, person_id, text FROM comments WHERE team_id = ?').bind(teamId).all(),
    db.prepare('SELECT id, date, title, time, end_time, description, type, kind, auto, location, location_id, checklist, results, created_by FROM events WHERE team_id = ?').bind(teamId).all(),
    db.prepare('SELECT r.event_id, r.person_id, r.status FROM rsvps r JOIN events e ON e.id = r.event_id WHERE e.team_id = ?').bind(teamId).all(),
    db.prepare('SELECT id, person_id, text, header, created_at FROM posts WHERE team_id = ? ORDER BY created_at DESC LIMIT 200').bind(teamId).all(),
    db.prepare('SELECT id, name, address, kind, lat, lng FROM locations WHERE team_id = ?').bind(teamId).all(),
  ]);
  const by = (rows, k1, k2, v) => { const o = {}; for (const r of rows) (o[r[k1]] ??= {})[r[k2]] = r[v]; return o; };
  const races = await meetRaces(db, teamId);
  const eventsMap = {};
  for (const e of events.results) {
    (eventsMap[e.date] ??= []).push({
      id: e.id, date: e.date, title: e.title, time: e.time, endTime: e.end_time || '', desc: e.description, type: e.type, kind: e.kind || '',
      auto: !!e.auto, location: e.location || '', locationId: e.location_id || '', checklist: e.checklist || '', results: e.results || '', createdBy: e.created_by,
      ...(e.type === 'meet' ? { races: races.get(e.id) || [] } : {}),
    });
  }
  return {
    people: people.results.map((p) => (p.id === me.id ? { ...p, ...mine } : p)),
    overrides: by(overrides.results, 'person_id', 'date', 'status'),
    comments: by(comments.results, 'date', 'person_id', 'text'),
    events: eventsMap,
    rsvps: by(rsvps.results, 'event_id', 'person_id', 'status'),
    body,
    posts: posts.results.map((r) => ({ id: r.id, personId: r.person_id, text: r.text, header: r.header || '', createdAt: r.created_at })),
    locations: locations.results,
    travelEstimates: [],
    me: mine,
  };
}

const EVENT_TYPES = ['practice', 'meet', 'other'];
const EVENT_KINDS = ['', 'easy', 'workout', 'long_run'];
const kindFor = (type, raw) => (type === 'practice' && EVENT_KINDS.includes(raw) ? raw : '');

async function eventIn(db, teamId, eventId) {
  const e = await db.prepare('SELECT * FROM events WHERE id = ? AND team_id = ?').bind(str(eventId, 100), teamId).first();
  if (!e) throw new NotFound('Event not found.');
  return e;
}
const canEdit = (e, me, role) => e.created_by === me.id || isLead(role);

const PLACE_KINDS = ['practice', 'meet'];

// A place on this team, by id or by name (names match without regard to case). null when there is none.
async function placeFor(db, teamId, id, name) {
  if (id) return (await db.prepare('SELECT id, name, address, kind, lat, lng FROM locations WHERE id = ? AND team_id = ?').bind(str(id, 100), teamId).first()) || null;
  const n = str(name, 200).toLowerCase();
  if (!n) return null;
  return (await db.prepare('SELECT id, name, address, kind, lat, lng FROM locations WHERE team_id = ? AND lower(name) = ?').bind(teamId, n).first()) || null;
}

// Coordinates for an address, so a meet shows its forecast. Best effort: any failure leaves the place without them.
async function geocode(query) {
  const q = str(query, 200);
  if (!q) return null;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': 'Kestrel/1.0 (https://github.com/jakecapmeil/kestrel)' },
      signal: AbortSignal.timeout(3000),
    });
    const hit = res.ok ? (await res.json())?.[0] : null;
    const lat = Number(hit?.lat), lng = Number(hit?.lon);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  } catch { return null; }
}

async function addPlaceNoGeo(db, teamId, b) { return addPlace(db, teamId, b, false); }
async function addPlace(db, teamId, b, geocodeIt = true) {
  const name = str(b.name, 120);
  if (!name) throw new BadRequest('Give the place a name.');
  const found = await placeFor(db, teamId, null, name);
  if (found) return found;
  const kind = PLACE_KINDS.includes(b.kind) ? b.kind : 'practice';
  const address = str(b.address, 200);
  // Only an address is looked up: a bare name like "Lincoln HS Track" can land in the wrong town and give the wrong forecast.
  const geo = geocodeIt && address ? await geocode(address) : null;
  const place = { id: 'loc_' + crypto.randomUUID(), name, address, kind, lat: geo?.lat ?? null, lng: geo?.lng ?? null };
  await db.prepare('INSERT INTO locations (id, team_id, name, address, kind, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(place.id, teamId, name, address, kind, place.lat, place.lng).run();
  return place;
}

// ---- Team schedule and team posts, shared by the app's routes and the /mcp tools.
// Any member adds an event; whoever added it, a captain or the owner changes or deletes it.
const eventOut = (e) => ({
  id: e.id, date: e.date, title: e.title, time: e.time || '', endTime: e.end_time || '', desc: e.description || '', type: e.type, kind: e.kind || '',
  auto: !!e.auto, location: e.location || '', locationId: e.location_id || '', checklist: e.checklist || '', results: e.results || '', createdBy: e.created_by,
});
// ---- What is run at a meet and who from the team is entered in what (migrations/0016).
// Whoever added the meet, a captain or the owner sets the list of events and enters anyone; an athlete can also enter or
// withdraw themself. Entries are names and events only, the same as the roster: no training or health.
// A full invitational (boys and girls, several divisions, field events) runs well past 40 events.
const MAX_MEET_EVENTS = 120;
// "9:30", "9:30 am", "10:05 PM" -> "9:30 AM" style; anything else (like "after the 1600m") is kept as typed, short.
function meetTime(v) {
  const t = str(v, 20).trim();
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m?\.?$/i) || t.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return t;
  const h = Number(m[1]), mm = m[2] || '00';
  if (h > 23 || Number(mm) > 59) return t;
  if (m[3]) return `${h === 0 ? 12 : h > 12 ? h - 12 : h}:${mm} ${m[3].toUpperCase()}M`;
  // 24-hour or bare times: 13:00 and later are afternoon; 7-11 morning; 12 noon; 1-6 a meet's afternoon.
  if (h >= 13) return `${h - 12}:${mm} PM`;
  if (h === 0) return `12:${mm} AM`;
  return `${h}:${mm} ${h === 12 || h <= 6 ? 'PM' : 'AM'}`;
}
async function meetRaces(db, teamId, meetId = null) {
  const [evs, ents] = await Promise.all([
    db.prepare(`SELECT id, meet_id, name, sort, start_time FROM meet_events WHERE team_id = ?${meetId ? ' AND meet_id = ?' : ''} ORDER BY sort, created_at`).bind(...(meetId ? [teamId, meetId] : [teamId])).all(),
    db.prepare(`SELECT x.meet_event_id, x.person_id, x.note, p.name FROM meet_entries x JOIN meet_events me ON me.id = x.meet_event_id JOIN people p ON p.id = x.person_id
                WHERE me.team_id = ?${meetId ? ' AND me.meet_id = ?' : ''} ORDER BY p.name`).bind(...(meetId ? [teamId, meetId] : [teamId])).all(),
  ]);
  const byMeet = new Map();
  for (const e of evs.results) {
    const list = byMeet.get(e.meet_id) || [];
    list.push({ id: e.id, name: e.name, time: e.start_time || '', order: list.length + 1, entries: ents.results.filter((x) => x.meet_event_id === e.id).map((x) => ({ personId: x.person_id, name: x.name, note: x.note || '' })) });
    byMeet.set(e.meet_id, list);
  }
  return byMeet;
}
async function meetIn(db, teamId, meetId) {
  const e = await eventIn(db, teamId, meetId);
  if (e.type !== 'meet') throw new BadRequest('That event is not a meet.');
  return e;
}
// Sets the meet's whole list of events, in running order. Each item is a name ("1600m") or { id, name, time }:
// an id keeps that event (and its entries) even when it is renamed; a name alone matches an event already there by
// name. Events left out are removed with their entries.
async function setMeetEvents(db, teamId, me, role, meetId, items) {
  const e = await meetIn(db, teamId, meetId);
  if (!canEdit(e, me, role)) throw new Forbidden('Only whoever added the meet, a captain or the team owner can change its events.');
  if (!Array.isArray(items)) throw new BadRequest('events is a list of names, like ["1600m", "800m", "4x400 relay"].');
  const { results: old } = await db.prepare('SELECT id, name, start_time FROM meet_events WHERE meet_id = ? AND team_id = ?').bind(e.id, teamId).all();
  const clean = [];
  const used = new Set();
  for (const raw of items) {
    const o = raw && typeof raw === 'object' ? raw : { name: raw };
    const name = str(o.name, 60).replace(/\s+/g, ' ');
    if (!name || clean.some((c) => c.name.toLowerCase() === name.toLowerCase())) continue;
    const id = str(o.id, 100);
    const had = (id && old.find((x) => x.id === id && !used.has(x.id))) || old.find((x) => !used.has(x.id) && x.name.toLowerCase() === name.toLowerCase());
    if (had) used.add(had.id);
    clean.push({ name, had, time: o.time === undefined ? (had?.start_time || '') : meetTime(o.time) });
  }
  if (clean.length > MAX_MEET_EVENTS) throw new BadRequest(`At most ${MAX_MEET_EVENTS} events at a meet.`);
  const stmts = [];
  const now = Date.now();
  for (const o of old) if (!used.has(o.id)) stmts.push(db.prepare('DELETE FROM meet_events WHERE id = ?').bind(o.id));
  clean.forEach((c, i) => {
    if (c.had) stmts.push(db.prepare('UPDATE meet_events SET name = ?, sort = ?, start_time = ? WHERE id = ?').bind(c.name, i, c.time, c.had.id));
    else stmts.push(db.prepare('INSERT INTO meet_events (id, meet_id, team_id, name, sort, start_time, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind('me_' + crypto.randomUUID(), e.id, teamId, c.name, i, c.time, me.id, now));
  });
  if (stmts.length) await db.batch(stmts);
  return (await meetRaces(db, teamId, e.id)).get(e.id) || [];
}
// Enters (entered: true) or withdraws one teammate from one event at a meet.
async function setMeetEntry(db, teamId, me, role, meetEventId, personId, entered, note) {
  const ev = await db.prepare('SELECT me.id, me.meet_id, e.created_by FROM meet_events me JOIN events e ON e.id = me.meet_id WHERE me.id = ? AND me.team_id = ?').bind(str(meetEventId, 100), teamId).first();
  if (!ev) throw new NotFound('That event is not on this meet any more.');
  const who = str(personId, 100) || me.id;
  if (who !== me.id && !canEdit(ev, me, role)) throw new Forbidden('Only whoever added the meet, a captain or the team owner can enter someone else. You can enter or withdraw yourself.');
  const member = await db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND person_id = ?').bind(teamId, who).first();
  if (!member) throw new NotFound('That athlete is not on this team.');
  if (entered) {
    await db.prepare('INSERT INTO meet_entries (meet_event_id, person_id, team_id, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(meet_event_id, person_id) DO UPDATE SET note = excluded.note')
      .bind(ev.id, who, teamId, str(note, 60), me.id, Date.now()).run();
  } else await db.prepare('DELETE FROM meet_entries WHERE meet_event_id = ? AND person_id = ?').bind(ev.id, who).run();
  return (await meetRaces(db, teamId, ev.meet_id)).get(ev.meet_id) || [];
}

async function createEvent(db, teamId, me, b, auto = false) {
  const date = str(b.date, 10);
  const title = str(b.title, 200);
  if (!isDate(date) || !title) throw new BadRequest('Missing date or title.');
  const type = EVENT_TYPES.includes(b.type) ? b.type : 'practice';
  const place = await placeFor(db, teamId, b.locationId, b.location);
  const ev = { id: 'e_' + crypto.randomUUID(), date, title, time: str(b.time, 40), endTime: str(b.endTime, 40), desc: str(b.desc, 2000), type, kind: kindFor(type, b.kind),
    location: str(b.location, 200) || place?.name || '', locationId: place?.id || '', checklist: str(b.checklist, 1000), results: '', auto, createdBy: me.id };
  await db.prepare('INSERT INTO events (id, team_id, date, title, time, end_time, description, type, kind, auto, location, location_id, checklist, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ev.id, teamId, date, title, ev.time, ev.endTime, ev.desc, type, ev.kind, auto ? 1 : 0, ev.location, place?.id || null, ev.checklist, me.id, Date.now()).run();
  return ev;
}
// merge: fields left out keep their value (the connector). Without it, left-out text fields are cleared (the app's form sends them all).
async function updateEvent(db, teamId, me, role, b, merge = false) {
  const e = await eventIn(db, teamId, b.eventId);
  if (!canEdit(e, me, role)) throw new Forbidden('Only whoever added the event, a captain or the team owner can change it.');
  const keep = (k, col) => (b[k] === undefined && merge ? e[col] : b[k]);
  const title = str(keep('title', 'title'), 200);
  if (!title) throw new BadRequest('Missing title.');
  const date = b.date === undefined || b.date === '' ? e.date : str(b.date, 10);
  if (!isDate(date)) throw new BadRequest('Dates are YYYY-MM-DD.');
  const type = EVENT_TYPES.includes(b.type) ? b.type : merge ? e.type : 'practice';
  // The venue link follows the location text: a known place links to it, new text unlinks, a blank field keeps what was there.
  let location = str(keep('location', 'location'), 200);
  const place = await placeFor(db, teamId, b.locationId, location);
  if (place && b.locationId && b.location === undefined) location = place.name;
  const locationId = place ? place.id : location && location !== e.location ? null : e.location_id;
  // An edited practice is no longer the week template's, so clearing the template leaves it alone.
  await db.prepare('UPDATE events SET date = ?, title = ?, time = ?, end_time = ?, description = ?, type = ?, kind = ?, auto = 0, location = ?, location_id = ?, checklist = ?, results = ? WHERE id = ?')
    .bind(date, title, str(keep('time', 'time'), 40), str(keep('endTime', 'end_time'), 40), str(keep('desc', 'description'), 2000), type, kindFor(type, b.kind === undefined && merge ? e.kind : b.kind),
      location, locationId, b.checklist !== undefined ? str(b.checklist, 1000) : e.checklist, b.results !== undefined ? str(b.results, 2000) : e.results, e.id).run();
  if (date !== e.date) await db.prepare('DELETE FROM rsvps WHERE event_id = ?').bind(e.id).run(); // a new day: people answer again
  return eventOut(await eventIn(db, teamId, e.id));
}
async function deleteEvent(db, teamId, me, role, eventId) {
  const e = await eventIn(db, teamId, eventId);
  if (!canEdit(e, me, role)) throw new Forbidden('Only whoever added the event, a captain or the team owner can delete it.');
  await db.prepare('DELETE FROM rsvps WHERE event_id = ?').bind(e.id).run();
  await db.prepare('DELETE FROM events WHERE id = ?').bind(e.id).run();
  return { deleted: e.title, date: e.date };
}

// The week template: a lead fills Monday to Friday with practices in one go (easy, workout, easy, workout, easy).
// They are marked auto, so clearing the week removes only these and never an event someone added or edited by hand.
const WEEK_TEMPLATE = ['easy', 'workout', 'easy', 'workout', 'easy'];
const KIND_TITLE = { easy: 'Easy practice', workout: 'Workout practice', long_run: 'Long run' };
function mondayOf(d) {
  const date = str(d, 10);
  if (!isDate(date)) throw new BadRequest('Give the week as a date, YYYY-MM-DD.');
  const dow = new Date(date + 'T12:00:00Z').getUTCDay();
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}
async function applyWeekTemplate(db, teamId, me, role, b) {
  if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can fill in a practice week.');
  const monday = mondayOf(b.weekStart);
  // 'off' leaves that day without a practice.
  const kinds = Array.isArray(b.kinds) && b.kinds.length === 5 ? b.kinds.map((k) => (k === 'off' || (k && EVENT_KINDS.includes(k)) ? k : 'easy')) : WEEK_TEMPLATE;
  const { results } = await db.prepare("SELECT date FROM events WHERE team_id = ? AND auto = 1 AND type = 'practice' AND date BETWEEN ? AND ?").bind(teamId, monday, addDays(monday, 4)).all();
  const had = new Set(results.map((r) => r.date));
  const added = [];
  for (let i = 0; i < 5; i++) {
    const date = addDays(monday, i);
    const kind = kinds[i] || 'easy';
    if (had.has(date) || kind === 'off') continue;
    added.push(await createEvent(db, teamId, me, { date, title: KIND_TITLE[kind] || 'Practice', type: 'practice', kind, time: str(b.time, 40) || '4:00 PM', endTime: b.endTime, location: b.location, locationId: b.locationId }, true));
  }
  return { week_of: monday, added: added.map((e) => ({ id: e.id, date: e.date, title: e.title, time: e.time })), already_there: had.size };
}
async function clearWeekTemplate(db, teamId, me, role, b) {
  if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can clear a practice week.');
  const monday = mondayOf(b.weekStart);
  const sunday = addDays(monday, 6);
  await db.prepare('DELETE FROM rsvps WHERE event_id IN (SELECT id FROM events WHERE team_id = ? AND auto = 1 AND date BETWEEN ? AND ?)').bind(teamId, monday, sunday).run();
  const r = await db.prepare('DELETE FROM events WHERE team_id = ? AND auto = 1 AND date BETWEEN ? AND ?').bind(teamId, monday, sunday).run();
  return { week_of: monday, removed: r.meta?.changes ?? 0 };
}

async function createPost(db, teamId, me, b) {
  const text = str(b.text, 2000);
  if (!text) throw new BadRequest('Write something first.');
  const post = { id: 'post_' + crypto.randomUUID(), personId: me.id, text, header: str(b.header, 80), createdAt: Date.now() };
  await db.prepare('INSERT INTO posts (id, team_id, person_id, text, header, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(post.id, teamId, me.id, text, post.header, post.createdAt).run();
  return post;
}
async function deletePost(db, teamId, me, role, postId) {
  const p = await db.prepare('SELECT person_id FROM posts WHERE id = ? AND team_id = ?').bind(str(postId, 100), teamId).first();
  if (!p) throw new NotFound('Post not found.');
  if (p.person_id !== me.id && !isLead(role)) throw new Forbidden('Only the author, a captain or the team owner can delete a post.');
  await db.prepare('DELETE FROM posts WHERE id = ?').bind(str(postId, 100)).run();
}
async function saveComment(db, teamId, me, b) {
  const date = str(b.date, 10);
  const text = str(b.text, 2000);
  if (!isDate(date)) throw new BadRequest('Missing date.');
  if (text) await db.prepare('INSERT INTO comments (team_id, date, person_id, text) VALUES (?, ?, ?, ?) ON CONFLICT(team_id, date, person_id) DO UPDATE SET text = excluded.text').bind(teamId, date, me.id, text).run();
  else await db.prepare('DELETE FROM comments WHERE team_id = ? AND date = ? AND person_id = ?').bind(teamId, date, me.id).run();
}
async function saveRsvp(db, teamId, me, eventId, status) {
  const e = await eventIn(db, teamId, eventId);
  if (['available', 'unavailable'].includes(status)) await db.prepare('INSERT INTO rsvps (event_id, person_id, status) VALUES (?, ?, ?) ON CONFLICT(event_id, person_id) DO UPDATE SET status = excluded.status').bind(e.id, me.id, status).run();
  else await db.prepare('DELETE FROM rsvps WHERE event_id = ? AND person_id = ?').bind(e.id, me.id).run();
  return { event: e.title, date: e.date, status: ['available', 'unavailable'].includes(status) ? status : 'unknown' };
}

// ---- plan builder helpers
function previewSpec(spec) {
  const { plans, spec: clean } = expandPlanSpec(spec);
  return { spec: clean, levels: Object.entries(plans).map(([r, p]) => ({ level: Number(r), miles: p.weeks[0].miles, weeks: Object.fromEntries(['normal', 'race', 'taper'].map((k, i) => [k, p.days.map((d) => ({ day: d.day, type: d.cells[i].type, miles: parseFloat(d.cells[i].miles) || 0, notes: d.cells[i].notes }))])) })) };
}

// Chat (server model) or the prompt for the browser to send to the person's own model. A plan in the reply is validated here.
async function planChatRoute(env, db, me, b, scope, promptOnly, today) {
  const history = Array.isArray(b.history) ? b.history : [];
  const documents = (Array.isArray(b.documents) ? b.documents : []).slice(0, 5)
    .map((d) => ({ name: str(d?.name, 80), text: String(d?.text || '').slice(0, 12000) })).filter((d) => d.text.trim());
  const sc = { ...scope, my_ethos: settingsOf(me).ethos || '', documents, current: b.current && typeof b.current === 'object' ? b.current : scope.current };
  if (promptOnly) return planChat(history, sc, today);
  const out = await askPlan(env, db, me, history, sc, today);
  return checkedPlanReply(out);
}
function checkedPlanReply(out) {
  const reply = { answer: String(out?.answer || '').slice(0, 2000) };
  // A half-finished plan next to a clarifying question is dropped quietly; a full attempt that fails the checks is reported.
  const attempted = Array.isArray(out?.plan?.normal_week) && Array.isArray(out?.plan?.race_week) && Array.isArray(out?.plan?.taper_week);
  if (out?.plan && attempted) {
    try { reply.preview = previewSpec(out.plan); reply.plan = reply.preview.spec; }
    catch (e) { if (!(e instanceof PlanFormatError)) throw e; reply.answer += `\n\n(I could not use that plan: ${e.message} Ask me to fix it.)`; }
  }
  return reply;
}
async function teamPlanScope(db, teamId) {
  const team = await db.prepare('SELECT name FROM teams WHERE id = ?').bind(teamId).first();
  const row = await db.prepare('SELECT spec, data FROM team_plans WHERE team_id = ?').bind(teamId).first();
  const { results } = await db.prepare('SELECT p.class_year, p.plan_rank FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ?').bind(teamId).all();
  const grades = {};
  for (const r of results) grades[r.class_year || 'Not set'] = (grades[r.class_year || 'Not set'] || 0) + 1;
  // Each athlete's level in miles, from the team's own levels (a captain may have added or removed some).
  let own = null;
  try { own = row?.data ? JSON.parse(row.data) : null; } catch { /* fall back to the built-in levels */ }
  const lv = own || PLANS;
  const levels = results.map((r) => (lv[r.plan_rank] || lv[1])?.weeks[0].miles).filter(Boolean).sort((a, b) => a - b);
  return { team: true, name: team?.name, roster: { athletes: results.length, grades, weekly_mile_levels: levels }, current: row?.spec ? JSON.parse(row.spec) : null };
}

// Team mileage: totals and weekly bars for everyone; per-athlete rows only for those who chose to share.
async function teamMileage(db, teamId) {
  const today = todayInTz();
  const dow = new Date(today + 'T12:00:00Z').getUTCDay();
  const weekStart = addDays(today, dow === 0 ? -6 : 1 - dow);
  const from = addDays(weekStart, -7 * 7);
  const [people, runs, manual] = await Promise.all([
    db.prepare("SELECT p.id, p.name, p.color, p.share_miles, p.icu_key_enc != '' AS watch FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ? ORDER BY p.name").bind(teamId).all(),
    db.prepare(`SELECT w.person_id, w.date, SUM(w.distance_mi) AS mi FROM workouts w JOIN team_members m ON m.person_id = w.person_id AND m.team_id = ?
                WHERE w.date >= ? AND w.category != 'crosstrain' GROUP BY w.person_id, w.date`).bind(teamId, from).all(),
    db.prepare(`SELECT d.person_id, d.date, d.manual_miles AS mi FROM training_days d JOIN team_members m ON m.person_id = d.person_id AND m.team_id = ?
                WHERE d.date >= ? AND d.manual_miles > 0`).bind(teamId, from).all(),
  ]);
  const byPerson = new Map();
  const put = (pid, date, mi, synced) => {
    if (!byPerson.has(pid)) byPerson.set(pid, new Map());
    const m = byPerson.get(pid);
    if (synced || !m.has(date)) m.set(date, { mi, synced });
  };
  runs.results.forEach((r) => put(r.person_id, r.date, r.mi || 0, true));
  manual.results.forEach((r) => { if (!byPerson.get(r.person_id)?.get(r.date)?.synced) put(r.person_id, r.date, r.mi, false); });
  const weekIdx = (date) => Math.floor((Date.parse(date + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / (7 * 86400000));
  const round = (n) => Math.round(n * 10) / 10;
  const weeks = Array.from({ length: 8 }, (_, i) => ({ week_of: addDays(from, i * 7), miles: 0, athletes: 0 }));
  const athletes = [];
  let logged = 0;
  for (const p of people.results) {
    const perWeek = Array(8).fill(0);
    let daysThisWeek = 0;
    for (const [date, d] of byPerson.get(p.id) || []) {
      const i = weekIdx(date);
      if (i < 0 || i > 7) continue;
      perWeek[i] += d.mi;
      if (i === 7 && d.mi > 0) daysThisWeek++;
    }
    perWeek.forEach((mi, i) => { weeks[i].miles += mi; if (mi > 0) weeks[i].athletes++; });
    if (perWeek[7] > 0) logged++;
    if (!p.share_miles) continue;
    athletes.push({
      id: p.id, name: p.name, color: p.color, watch: !!p.watch,
      this_week: round(perWeek[7]), last_week: round(perWeek[6]), avg4: round((perWeek[3] + perWeek[4] + perWeek[5] + perWeek[6]) / 4),
      days_this_week: daysThisWeek, weeks: perWeek.map(round),
    });
  }
  weeks.forEach((w) => { w.miles = round(w.miles); });
  return { today, week_of: weekStart, weeks, athletes, members: people.results.length, logged, this_week: weeks[7].miles, last_week: weeks[6].miles };
}

// ------------------------------------------------------------------ coaching

// What the coach reads: the athlete's own data plus their teams' meets (coach.js), the workout library,
// 16 weeks of totals, every workout session, and the plan as the Plan tab shows it.
async function coachContext(db, person) {
  const { rubric, already_logged, ethos, ...context } = await getCoachContext(db, person);
  context.my_ethos = person.settings !== undefined ? ethosOf(person) : ethosOf(await db.prepare('SELECT settings FROM people WHERE id = ?').bind(person.id).first());
  context.workout_library = WORKOUTS.map((w) => ({ id: w.id, name: w.name, type: w.type, races: w.races, min: w.total_min, level: w.level, main: w.main }));
  const past = await getLog(db, person.id, todayInTz(new Date(Date.now() - 112 * 86400000)), todayInTz());
  context.weekly_totals_16_weeks = past.weeks;
  const sessions = (await db.prepare(
    "SELECT date, library_id, splits, summary, difficulty FROM training_days WHERE person_id = ? AND (library_id != '' OR splits != '') ORDER BY date"
  ).bind(person.id).all()).results;
  context.all_workout_sessions = sessions.map((d) => ({ date: d.date, workout: d.library_id || null, splits: d.splits || null, summary: (d.summary || '').slice(0, 200), difficulty: d.difficulty }));
  // What Fitness States shows: every race estimate with its likely range and confidence, so the coach can quote them.
  const fit = await getFitness(db, person.id, todayInTz());
  if (fit?.vo2r) {
    context.fitness_projections = {
      race_estimates: [...fit.estimates, ...(fit.course_estimates || [])].map((e) => ({
        event: e.label, time: e.time, pace_per_mile: e.pace_mi, typical_race: e.typical || null, likely_range: e.range || null, confidence: e.confidence, current_pr: e.pr?.time || null,
      })),
      race_vo2max: fit.vo2r, vo2max_estimate: fit.vo2max, confidence: fit.confidence, profile: fit.profile,
      based_on: (fit.sources || []).map((s) => `${s.label}${s.date ? ` (${s.date})` : ''}`),
      pace_zones_per_mile: Object.fromEntries((fit.zones || []).map((z) => [z.label, z.per_mile])),
      fitness_fatigue_form: fit.fitness_score ? { fitness: fit.fitness_score.fitness, fatigue: fit.fitness_score.fatigue, form: fit.fitness_score.form, change_4wk: fit.fitness_score.change_4wk } : null,
      weekly_miles_last_4_weeks: fit.mpw, weekly_miles_prior_4_weeks: fit.mpw_prev,
    };
  }
  const state = await kaiState(db, person.id);
  context.plan = { today: state.today, tomorrow: state.tomorrow, week: state.week, level: state.level, changes: state.changes };
  context.health = state.health;
  const meets = await db.prepare(
    `SELECT e.date, e.title, e.time, e.location FROM events e JOIN team_members tm ON tm.team_id = e.team_id AND tm.person_id = ?
     WHERE e.type = 'meet' AND e.date >= ? AND e.date <= ? ORDER BY e.date LIMIT 12`
  ).bind(person.id, todayInTz(), addDays(todayInTz(), 60)).all();
  context.upcoming_meets = meets.results;
  const lead = await teamLeadContext(db, person.id);
  if (lead) context.team_lead = lead;
  return context;
}

// What the coach heard in the chat, checked and saved: a day's feel, sleep and a note; body map changes;
// health status; a plan day or level change through the plan's guardrails; for a team's owner or captain, changes to
// the team plan and who is on which level (role checked here: `out` can come from the browser). Refusals come back marked "!".
async function applyCoachSaves(db, personId, out, onScreenTeam = null) {
  const saved = [];
  const today = todayInTz();
  const log = out?.log;
  if (log && isDate(log.date) && log.date <= today && log.date >= addDays(today, -14)) {
    const fields = {};
    const feel = Math.round(Number(log.feel));
    if (feel >= 1 && feel <= 10) { fields.feel = feel; saved.push(`feel ${feel}/10`); }
    const sleep = Number(log.sleep_hours);
    if (sleep > 0 && sleep <= 16) { fields.sleep_hours = Math.round(sleep * 2) / 2; saved.push(`${fields.sleep_hours} h sleep`); }
    const note = str(log.note, 300);
    if (note) {
      const row = await db.prepare('SELECT notes FROM training_days WHERE person_id = ? AND date = ?').bind(personId, log.date).first();
      if (!(row?.notes || '').includes(note)) { fields.notes = str(row?.notes ? `${row.notes}\n${note}` : note, 2000); saved.push('a note'); }
    }
    if (Object.keys(fields).length) {
      await saveDay(db, personId, log.date, fields);
      const label = new Date(log.date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
      saved.splice(0, saved.length, `${saved.join(', ')} on ${label}`);
    }
  }
  for (const b of Array.isArray(out?.body) ? out.body.slice(0, 6) : []) {
    if (!BODY_PARTS[b?.part] || !['sore', 'pain', 'none'].includes(b?.status)) continue;
    if (b.status === 'none') await db.prepare('DELETE FROM body_marks WHERE person_id = ? AND part = ?').bind(personId, b.part).run();
    else await db.prepare('INSERT INTO body_marks (person_id, part, status, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(person_id, part) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at').bind(personId, b.part, b.status, Date.now()).run();
    saved.push(`${BODY_PARTS[b.part]}: ${b.status === 'none' ? 'cleared' : b.status}`);
  }
  if (['healthy', 'injured', 'sick'].includes(out?.health_status)) {
    await db.prepare('UPDATE people SET health_status = ?, health_updated_at = ? WHERE id = ?').bind(out.health_status, Date.now(), personId).run();
    saved.push(`status: ${out.health_status}`);
  }
  const person = (out?.plan_change || out?.level_change) ? await loadPerson(db, personId) : null;
  if (out?.plan_change && person) {
    try {
      // The in-app chat's change never overrides a guardrail (only an explicit override through the connector does).
      const c = await applyPlanChange(db, person, { ...out.plan_change, override: false }, 'kai');
      const label = new Date(c.date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
      saved.push(`plan for ${label}: ${c.type}${c.miles ? ` ${c.miles} mi` : ''}`);
    } catch (err) {
      if (!(err instanceof PlanError)) throw err;
      saved.push(`!${err.message}`);
    }
  }
  if (out?.level_change && person) {
    try {
      const m = await changeLevel(db, person, out.level_change.direction, out.level_change.reason, today, await healthSummary(db, person, today));
      saved.push(`plan level: ${m.from_miles} → ${m.to_miles} mi a week`);
    } catch (err) {
      if (!(err instanceof PlanError)) throw err;
      saved.push(`!${err.message}`);
    }
  }
  const many = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []).slice(0, 10);
  const teamPlan = many(out?.team_plan_change), teamLevel = many(out?.team_level_change);
  if (teamPlan.length || teamLevel.length) {
    const me = await db.prepare('SELECT id, name FROM people WHERE id = ?').bind(personId).first();
    for (const [list, fn] of [[teamPlan, teamPlanChange], [teamLevel, teamLevelChange]]) {
      for (const c of list) {
        try { saved.push(await fn(db, me, await leadTeamFor(db, personId, c?.team_id, onScreenTeam), c)); }
        catch (err) { if (!teamRefusal(err)) throw err; saved.push(`!${err.message}`); }
      }
    }
  }
  return { saved: saved.filter((x) => !x.startsWith('!')), refused: saved.filter((x) => x.startsWith('!')).map((x) => x.slice(1)) };
}

// The plan an athlete sees (or another level of their plan set, to browse), with their own rep targets.
async function planView(db, me, level) {
  const person = await loadPerson(db, me.id);
  const plans = plansOf(person);
  const rank = level && plans[level] ? Number(level) : rankOf(person);
  let plan = plans[rank];
  if (!plan) return null;
  const fitness = await getFitness(db, me.id, todayInTz());
  plan = JSON.parse(JSON.stringify(plan));
  if (fitness?.vo2r) for (const sec of plan.ref.sessions) sec.targets = sec.items.map((item) => workoutTargets({ main: item, paces: item, type: 'vo2' }, fitness));
  return { ...plan, level: rank, mine: rank === rankOf(person), levels: Object.keys(plans).map((r) => ({ level: Number(r), miles: plans[r].weeks[0].miles })), source: 'custom' };
}

// ------------------------------------------------------------------ Kestrel Lab

const pub = (m) => ({
  tasks: tasksOf(m),
  id: m.id, slug: m.slug || m.id, name: m.name, version: m.version || '', kind: m.kind, task: m.task, course: m.course || '', license: m.license || '',
  description: m.description || '', trained_on: m.trained_on || '', base_model: m.base_model || '', builtin: !!m.builtin,
  owner: m.owner || 'Kestrel', owner_id: m.builtin ? null : m.owner_id, visibility: m.visibility || 'public',
  size: m.size ?? JSON.stringify(m.weights).length, downloads: m.downloads || 0, created_at: m.created_at || null, source_url: m.source_url || '',
});

async function findModel(db, viewerId, id) {
  id = currentId(id);
  const b = BUILTIN.find((m) => m.id === id);
  if (b) return b;
  const row = await db.prepare('SELECT m.*, p.name AS owner FROM models m JOIN people p ON p.id = m.owner_id WHERE m.id = ?').bind(id).first();
  if (!row || (row.visibility !== 'public' && row.owner_id !== viewerId)) return null;
  const file = JSON.parse(row.body);
  return { ...file, ...row, weights: file.weights, owner: row.owner || 'someone' };
}

// Athletes who use this model: whose pick for its purpose is this model (an athlete who never picked uses the
// default), or who picked it for a single event or course (a slot). A purpose with no default, like `course`, counts only picks.
async function usedBy(db, id, task) {
  if (!TASKS[task]) return 0;
  const r = await db.prepare(
    `SELECT COUNT(*) AS n FROM people p WHERE p.age_ok = 1 AND (
       COALESCE(json_extract(p.settings, '$.models.${task}'), ?) = ?
       OR EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(p.settings, '$.event_models'), '{}')) j WHERE j.value IN (?, ?)))`
  ).bind(DEFAULTS[task] ?? '', id, id, formerId(id)).first();
  return r?.n || 0;
}

async function listModels(db, viewerId, { task = '', q = '' } = {}) {
  const where = ["(m.visibility = 'public' OR m.owner_id = ?)"];
  const vals = [viewerId || ''];
  // Language-model cards (task `coach`) stay out of the predictor directory unless asked for.
  if (task === 'marathon' || task === 'short') where.push(`(m.task = '${task}' OR m.kind = 'unified-curve')`);
  else if (PURPOSES[task]) { where.push('m.task = ?'); vals.push(task); } else where.push("m.task != 'coach'");
  if (q) { where.push('(m.name LIKE ? OR m.description LIKE ?)'); vals.push(`%${q}%`, `%${q}%`); }
  const { results } = await db.prepare(
    `SELECT m.id, m.slug, m.name, m.version, m.kind, m.task, m.license, m.description, m.base_model, m.visibility, m.size, m.downloads, m.owner_id, m.created_at, m.source_url, p.name AS owner
     FROM models m JOIN people p ON p.id = m.owner_id WHERE ${where.join(' AND ')} ORDER BY m.downloads DESC, m.created_at DESC LIMIT 200`
  ).bind(...vals).all();
  const ql = q.toLowerCase();
  const built = task === 'coach' ? [] : BUILTIN.filter((m) => (!PURPOSES[task] || fits(m, task)) && (!ql || `${m.name} ${m.description}`.toLowerCase().includes(ql)));
  const out = [...built.map(pub), ...results.map((r) => ({ ...pub(r), mine: r.owner_id === viewerId }))];
  for (const m of out) m.used_by = await usedBy(db, m.id, m.task);
  return out;
}

// huggingfaceProblem, with the weights of everyone else's models of the same kind published before this one.
async function hfProblem(db, personId, m) {
  if (m.builtin || m.owner_id !== personId) return huggingfaceProblem(m, personId);
  const { results } = await db.prepare('SELECT body FROM models WHERE owner_id != ? AND kind = ? AND created_at <= ?').bind(personId, m.kind, m.created_at).all();
  return huggingfaceProblem(m, personId, results.map((r) => JSON.parse(r.body).weights));
}

async function uploadModel(db, me, request) {
  const raw = await request.text();
  if (raw.length > MAX_MODEL_BYTES + 20000) throw new BadRequest('Model files can be up to 1 MB.');
  let b;
  try { b = JSON.parse(raw); } catch { throw new BadRequest('That is not valid JSON.'); }
  return insertModel(db, me, { file: validateModel(b.model ?? b), readme: b.readme, base_model: b.base_model, visibility: b.visibility });
}

// Stores a validated model as a new Lab model with its first version.
async function insertModel(db, me, { file, readme = '', base_model = '', visibility = 'public', source_url = '', note = 'First version' }) {
  const text = JSON.stringify(file);
  if (text.length > MAX_MODEL_BYTES) throw new BadRequest('Model files can be up to 1 MB.');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM models WHERE owner_id = ?').bind(me.id).first();
  if (n.n >= 20) throw new BadRequest('You can publish up to 20 models. Delete one first.');
  const id = randomId('m_', 6);
  const slug = `${(me.name || 'user').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'user'}/${file.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}`;
  const now = Date.now();
  await db.batch([
    db.prepare(
      'INSERT INTO models (id, owner_id, slug, name, version, kind, task, description, license, readme, base_model, visibility, body, size, created_at, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, me.id, slug, file.name, file.version, file.kind, file.task, file.description, file.license, str(readme, 20000), str(base_model, 80),
      visibility === 'private' ? 'private' : 'public', text, text.length, now, str(source_url, 300)),
    db.prepare('INSERT INTO model_versions (id, model_id, version, body, size, note, source_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(randomId('v_', 6), id, file.version, text, text.length, str(note, 200), str(source_url, 300), now),
  ]);
  return id;
}

// A new version of a model you own. The kind and task cannot change, since athletes may have picked it for that task.
async function addVersion(db, me, id, file, { note = '', source_url = '', readme } = {}) {
  const row = await db.prepare('SELECT id, kind, task FROM models WHERE id = ? AND owner_id = ?').bind(id, me.id).first();
  if (!row) throw new NotFound('Model not found.');
  if (row.kind !== file.kind || row.task !== file.task) throw new BadRequest(`A new version must stay a ${row.kind} model for ${row.task}. Publish a different kind as a new model.`);
  const text = JSON.stringify(file);
  if (text.length > MAX_MODEL_BYTES) throw new BadRequest('Model files can be up to 1 MB.');
  const count = await db.prepare('SELECT COUNT(*) AS n FROM model_versions WHERE model_id = ?').bind(id).first();
  if (count.n >= 50) throw new BadRequest('A model can have up to 50 versions.');
  const now = Date.now();
  await db.batch([
    db.prepare('INSERT INTO model_versions (id, model_id, version, body, size, note, source_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(randomId('v_', 6), id, file.version, text, text.length, str(note, 200), str(source_url, 300), now),
    db.prepare('UPDATE models SET body = ?, size = ?, version = ?, name = ?, description = ?, license = ?, source_url = COALESCE(NULLIF(?, \'\'), source_url), readme = COALESCE(?, readme) WHERE id = ?')
      .bind(text, text.length, file.version, file.name, file.description, file.license, str(source_url, 300), readme !== undefined ? str(readme, 20000) : null, id),
  ]);
}

// Imports and exports call other sites, so each person gets 30 a day.
async function syncBudget(db, me) {
  const use = await db.prepare('INSERT INTO api_usage (key_id, date, calls) VALUES (?, ?, 1) ON CONFLICT(key_id, date) DO UPDATE SET calls = calls + 1 RETURNING calls').bind(`sync:${me.id}`, todayInTz()).first();
  if (use.calls > 30) throw new BadRequest('That is today\'s 30 imports and exports. Try again tomorrow.');
}

// How many days ago a result was, or null for missing, invalid or future dates.
const ageOf = (date, today = todayInTz()) => { const n = isDate(date) ? Math.round((Date.parse(today) - Date.parse(date)) / 864e5) : -1; return n >= 0 ? n : null; };
// Only One spans both race and marathon tasks. Keep other predictors' event lists unchanged.
const ONE_EVENTS = [...EVENTS, { key: 'marathon', label: 'Marathon', m: 42195, surf: 'road' }];
const oneEvent = (key) => ONE_EVENTS.find((e) => e.key === key);

// PRs are stored under the app's names (5K, 2000 SC); the Lab's events use metres.
const PR_TO_EVENT = { '100': '100', '200': '200', '400': '400', '600': '600', '800': '800', '1000': '1000', '1600': '1600', '3200': '3200', '5K': '5000', '2000 SC': 'S2000', '3000 SC': 'S3000' };

// Leave-one-out on your own PRs: hide each result, ask the model for it from the others, compare. Nothing is saved.
async function workbench(db, me, ids) {
  const prs = await getPrs(db, me.id);
  const have = Object.entries(PR_TO_EVENT).filter(([k]) => prs[k]?.time).map(([k, key]) => {
    const e = EVENT.get(key);
    const days = ageOf(prs[k].date);
    return { key: e.key, m: e.m, surf: e.surf, steeple: !!e.steeple, best: true, sec: parseTime(prs[k].time), ev: e, ...(days === null ? {} : { days }) };
  }).filter((p) => p.sec > 0);
  const out = [];
  for (const id of ids.slice(0, 4)) {
    const model = await findModel(db, me.id, id);
    if (!model) throw new NotFound('Model not found.');
    if (model.task === 'coach') { out.push({ id: model.id, name: model.name, version: model.version, task: model.task, rows: [], note: 'Language models coach you; they do not predict race times, so the Workbench cannot test them. Use one as your coach in Providers.' }); continue; }
    if (model.task === 'route') { out.push({ id: model.id, name: model.name, version: model.version, task: model.task, rows: [], note: 'This model sorts chat questions, so there are no race times to test. Try it on its own page.' }); continue; }
    if (model.task === 'marathon') { out.push({ id: model.id, name: model.name, version: model.version, task: model.task, rows: [], note: 'Marathon models read training logs, not PRs, so the Workbench cannot test them here.' }); continue; }
    if (model.task === 'course') { out.push({ id: model.id, name: model.name, version: model.version, task: model.task, rows: [], note: 'Course models convert a flat-course time into a course time, so the Workbench cannot score them on PRs. Pick one for a course on the Purposes page to see it in Fitness.' }); continue; }
    const rows = [];
    for (const p of have) {
      if (!fits(model, p.ev.task)) continue;
      const r = predictEvent(model, have, p.ev, me.sex || '');
      if (!r) continue;
      rows.push({ event: p.key, label: p.ev.label, actual: p.sec, predicted: r.sec, lo: r.lo, hi: r.hi, err: (r.sec - p.sec) / p.sec, inside: p.sec >= r.lo && p.sec <= r.hi });
    }
    const mae = rows.length ? rows.reduce((a, r) => a + Math.abs(r.err), 0) / rows.length : null;
    out.push({ id: model.id, name: model.name, version: model.version, kind: model.kind, task: model.task, rows, mae, coverage: rows.length ? rows.filter((r) => r.inside).length / rows.length : null,
      note: rows.length ? undefined : 'Needs at least two PRs in this task to test.' });
  }
  return { results: out, prs: have.length };
}

// Public predict API: API keys are "kst_" + 32 hex characters; only their SHA-256 is stored.
const API_DAILY = 1000;
async function apiKeyUser(db, request) {
  const h = request.headers.get('Authorization') || '';
  const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!/^kst_[0-9a-f]{32}$/.test(key)) throw new AuthError(`Send your ${PLATFORM_NAME} API key as "Authorization: Bearer kst_...".`);
  const row = await db.prepare('SELECT id, person_id FROM api_keys WHERE key_hash = ?').bind(await sha256(key)).first();
  if (!row) throw new AuthError('Unknown API key.');
  const day = todayInTz();
  const use = await db.prepare('INSERT INTO api_usage (key_id, date, calls) VALUES (?, ?, 1) ON CONFLICT(key_id, date) DO UPDATE SET calls = calls + 1 RETURNING calls').bind(row.id, day).first();
  if (use.calls > API_DAILY) throw new BadRequest(`This key has used today's ${API_DAILY} calls.`);
  await db.prepare('UPDATE api_keys SET last_used = ? WHERE id = ?').bind(Date.now(), row.id).run();
  return row;
}

// { model, event, prs: [{ event, time }], sex } or { model, training: [{ date, miles, minutes }], today }
// Curve Hover also takes runs: [{ date, miles, minutes, elapsed_min?, hr?, max_hr? }], or my_log: true for the signed-in athlete's own log.
async function apiPredict(db, viewerId, b) {
  const task = Array.isArray(b.training) && (!b.event || b.event === 'marathon')
    ? 'marathon' : EVENT.get(str(b.event, 20))?.task || 'race';
  const model = await findModel(db, viewerId, str(b.model, 80) || DEFAULTS[task]);
  if (!model) throw new NotFound('Model not found.');
  // The chat router: which card answers this message, or why it goes to the coach. The text is not kept.
  if (model.task === 'route') {
    const text = str(b.text, 300);
    if (!text) throw new BadRequest('Send text: one message a runner might type, up to 300 characters.');
    return { model: model.id, decision: sortMessage(loadRouter(model), text) };
  }
  if (model.task === 'coach') throw new BadRequest('That is a language model, not a predictor. Run it with Ollama or LM Studio and choose it as your coach in the Lab under Providers.');
  // Kestrel Lift-1.0 asked only for the marathon from a training log answers like any marathon model.
  if (model.task === 'marathon' || (model.kind === 'unified-curve' && task === 'marathon' && !b.model && !b.my_log && !b.runs && !(b.prs || []).length)) {
    const days = (Array.isArray(b.training) ? b.training : []).slice(0, 400).map((d) => ({ date: str(d?.date, 10), miles: Number(d?.miles) || 0, minutes: Number(d?.minutes) || 0 }));
    const today = isDate(b.today) ? b.today : todayInTz();
    const r = marathonAny(model, days, today, ['f', 'm'].includes(b.sex) ? b.sex : '');
    return { model: model.id, event: 'marathon', prediction: r && { sec: r.sec, lo: r.lo, hi: r.hi }, note: r ? undefined : model.kind === 'tanda' ? 'Needs enough running days in the 8 weeks before today, and a predicted time between 2:47 and 3:36.' : 'Needs at least 15 running days in the 16 weeks before today.' };
  }
  if (model.task === 'course') {
    const flat = Number(b.flat_sec);
    if (!(flat > 30 && flat < 100000)) throw new BadRequest('Send flat_sec: the time in seconds the runner would run on a flat course in good weather.');
    const sex = ['f', 'm'].includes(b.sex) ? b.sex : '';
    return { model: model.id, course: model.course || null, flat_sec: flat, prediction: { sec: toCourse(model.weights, flat, sex) } };
  }
  const unified = model.kind === 'unified-curve';
  const key = str(b.event, 20);
  const ev = unified ? oneEvent(key) : EVENT.get(key);
  if (unified && !ev) throw new BadRequest('event must be one of: ' + ONE_EVENTS.map((e) => e.key).join(', '));
  if (!ev) throw new BadRequest('event must be one of: ' + [...EVENT.keys()].join(', '));
  const today = unified && !b.my_log && isDate(b.today) ? b.today : todayInTz();
  const prs = (Array.isArray(b.prs) ? b.prs : []).slice(0, 30).map((p) => {
    const e = unified ? oneEvent(str(p?.event, 20)) : EVENT.get(str(p?.event, 20));
    const sec = typeof p?.sec === 'number' ? p.sec : parseTime(p?.time);
    const days = ageOf(p?.date, today);
    if (unified && p?.date && !(days >= 1)) return null;
    return e && sec > 0 ? { key: e.key, m: e.m, surf: e.surf, steeple: !!e.steeple, best: true, sec, ...(days === null ? {} : { days }) } : null;
  }).filter(Boolean);
  if (unified || (model.kind === 'curve-hover' && (b.my_log === true || Array.isArray(b.runs)))) {
    return logPrediction(db, viewerId, model, ev, prs, b, today);
  }
  if (!prs.length) throw new BadRequest('Send at least one PR: { "event": "1600", "time": "5:05.3" }.');
  const sex = ['f', 'm'].includes(b.sex) ? b.sex : '';
  const r = predictEvent(model, prs, ev, sex);
  // A speed curve can also show itself: its numbers and the pace it gives at every distance.
  // Fitted to the same results as the prediction above it, which leaves out the event being predicted.
  const curve = model.kind === 'speed-curve' && sex ? modelSet({ race: model }, sex).curveNumbers(prs.filter((p) => !p.steeple && p.key !== ev.key), true) : null;
  return { model: model.id, event: ev.key, prediction: r && { sec: r.sec, lo: r.lo, hi: r.hi, range: '80%' }, ...(curve ? { curve } : {}), note: r ? undefined : 'This model cannot predict that event from those results.' };
}

// Fit from the viewer's own log or the supplied history. Earlier races at the requested distance still count.
async function logPrediction(db, viewerId, model, ev, prs, b, today) {
  const unified = model.kind === 'unified-curve';
  let sex = ['f', 'm'].includes(b.sex) ? b.sex : '', age = Number(b.age) >= 10 && Number(b.age) <= 95 ? Number(b.age) : null, log;
  let adult = age === null || age >= 18; // a caller who sends runs without an age gets them read
  if (b.my_log === true) {
    if (!viewerId) throw new AuthError('Sign in to use your own log.');
    const me = await db.prepare('SELECT sex, class_year, settings FROM people WHERE id = ?').bind(viewerId).first(), mine = await getPrs(db, viewerId);
    sex = me?.sex || sex;
    adult = adultRunner(me);
    const keys = unified ? { ...PR_TO_EVENT, '10K': 'road10k', half: 'half', marathon: 'marathon' } : PR_TO_EVENT;
    const dated = Object.entries(keys).map(([k, key]) => {
      const e = unified ? oneEvent(key) : EVENT.get(key), days = ageOf(mine[k]?.date, today), sec = parseTime(mine[k]?.time);
      return e && (unified || !e.steeple) && days >= 1 && sec > 0 ? { m: e.m, sec, surf: e.surf, days, best: true, ...(e.steeple ? { steeple: true } : {}) } : null;
    }).filter(Boolean);
    const { results } = await db.prepare("SELECT date, category, distance_mi, moving_sec, elapsed_sec, avg_hr, max_hr, laps, surface, course, course_id FROM workouts WHERE person_id = ? AND sport = 'Run' AND date >= date(?, '-730 days') ORDER BY date DESC LIMIT 900").bind(viewerId, today).all();
    log = hoverLog(results, dated, today);
  } else {
    const n = (x, k = 1) => (Number(x) > 0 ? Number(x) * k : undefined);
    const rows = Array.isArray(b.runs) ? b.runs : Array.isArray(b.training) ? b.training : [];
    log = { races: prs.filter((p) => unified || !p.steeple), runs: rows.slice(0, 500).map((r) => ({
      m: n(r?.miles, 1609.344), sec: n(r?.minutes, 60), days: ageOf(str(r?.date, 10), today), type: r?.type,
      elapsed: n(r?.elapsed_min, 60), hr: n(r?.hr), hr_max: n(r?.max_hr),
    })).filter((r) => r.m && r.sec && r.days >= 1) };
  }
  if (unified) {
    // A watch workout on a race day must not count the same performance again as training.
    const raceDays = new Set(log.races.map((r) => r.days));
    log.runs = adult || !log.races.length ? log.runs.filter((r) => !raceDays.has(r.days)) : [];
    // The filter also reads age and the time of year. The other One is left exactly as it was tested.
    if (model.weights.filter) log = { ...log, age, day: Math.round((Date.parse(today) - Date.parse(today.slice(0, 4) + '-01-01')) / 864e5) + 1 };
    const r = oneForecast(model.weights, log, ev, sex);
    const result = { model: model.id, event: ev.key };
    if (!r) return { ...result, prediction: null, note: 'Enter a prior result from the last two years or supply a log with at least 15 running days in the last 16 weeks and a usable run of 3 km or more.' };
    return { ...result, ...r, prediction: { ...r.prediction, range: '80%' },
      note: r.used.races ? (r.used.hover ? 'Read from your races and your runs.' : 'Read from your races.') : r.used.hover && ev.m < 42000 ? 'Read from your runs. With no race, distances other than the marathon rest on less testing.' : 'With training alone, only the marathon has been tested. Other distances are extrapolations.' };
  }
  const r = hoverPredict(model, { ...log, age }, ev, sex);
  return { model: model.id, event: ev.key, prediction: r && { sec: r.sec, lo: r.lo, hi: r.hi, range: '80%' }, ...(r ? { path: r.path, used: r.used, trusted: r.trusted } : {}), note: r ? undefined : 'There is no race or run here to go on.' };
}

// ------------------------------------------------------------------ calendar feed

function parseTimeToHM(text) {
  const m = String(text || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM|am|pm)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3] ? m[3].toUpperCase() : null;
  if (ap === 'PM' && h !== 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h > 23 || min > 59 ? null : { h, min };
}
const icsEscape = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function icsFold(line) {
  if (line.length <= 75) return line;
  let out = line.slice(0, 75);
  for (let rest = line.slice(75); rest.length; rest = rest.slice(74)) out += '\r\n ' + rest.slice(0, 74);
  return out;
}

// A private feed of the meets on every team the athlete is on, with their RSVP. The URL holds a random token.
async function icsFeed(db, token) {
  if (!/^[0-9a-f]{32,64}$/.test(token)) return null;
  const person = await db.prepare('SELECT id, name FROM people WHERE ics_token = ?').bind(token).first();
  if (!person) return null;
  // Meet times are the team's wall-clock times. They are pinned to the runner's own zone (the one their phone sends);
  // until Kestrel knows it they float, so a calendar shows them as written wherever it is.
  const tz = await storedTz(db, person.id);
  const [events, rsvps] = await Promise.all([
    db.prepare(`SELECT e.id, e.date, e.title, e.time, e.end_time, e.description, e.type, e.location, t.name AS team FROM events e
                JOIN team_members m ON m.team_id = e.team_id AND m.person_id = ? JOIN teams t ON t.id = e.team_id
                WHERE e.type = 'meet' ORDER BY e.date, e.time`).bind(person.id).all(),
    db.prepare('SELECT event_id, status FROM rsvps WHERE person_id = ?').bind(person.id).all(),
  ]);
  const rsvp = Object.fromEntries(rsvps.results.map((r) => [r.event_id, r.status]));
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'PRODID:-//Kestrel//EN', `X-WR-CALNAME:${icsEscape(person.name)}: meets (Kestrel)`, ...(tz ? [`X-WR-TIMEZONE:${tz}`] : [])];
  for (const ev of events.results) {
    const start = parseTimeToHM(ev.time);
    const end = parseTimeToHM(ev.end_time);
    const d = ev.date.replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${ev.id}@kestrel`, `DTSTAMP:${stamp}`);
    if (!start) lines.push(`DTSTART;VALUE=DATE:${d}`);
    else {
      const hm = (t) => `${String(t.h).padStart(2, '0')}${String(t.min).padStart(2, '0')}00`;
      const at = tz ? `;TZID=${tz}` : '';
      lines.push(`DTSTART${at}:${d}T${hm(start)}`);
      lines.push(`DTEND${at}:${d}T${hm(end || { h: (start.h + 1) % 24, min: start.min })}`);
    }
    lines.push(icsFold(`SUMMARY:${icsEscape(`Meet: ${ev.title}`)}`));
    if (ev.location) lines.push(icsFold(`LOCATION:${icsEscape(ev.location)}`));
    const desc = [ev.team, ev.description, `RSVP: ${rsvp[ev.id] === 'available' ? 'Coming' : rsvp[ev.id] === 'unavailable' ? 'Not coming' : 'No response yet'}`].filter(Boolean);
    lines.push(icsFold(`DESCRIPTION:${desc.map(icsEscape).join('\\n')}`), 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

// ------------------------------------------------------------------ MCP (the athlete's own AI)

// A structured session: zones, not paces, so the targets follow the athlete's fitness (Fitness States zones).
const SESSION_SCHEMA = {
  type: 'object', required: ['reps'], description: 'A structured workout, like { name: "3 x 1 mi threshold", reps: [{ count: 3, distance_m: 1609, zone: "Threshold", recovery: { type: "jog", duration_s: 90 } }], warmup_mi: 2, cooldown_mi: 2 }. Paces come from the athlete\'s current fitness when read.',
  properties: {
    name: { type: 'string' },
    reps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', required: ['zone'], properties: {
      count: { type: 'integer', minimum: 1, maximum: 50 }, distance_m: { type: 'number', minimum: 50, maximum: 42195 }, duration_s: { type: 'number', minimum: 5, maximum: 7200 },
      zone: { type: 'string', enum: SESSION_ZONES },
      recovery: { type: 'object', required: ['type'], properties: { type: { type: 'string', enum: ['jog', 'walk', 'stand'] }, distance_m: { type: 'number' }, duration_s: { type: 'number' } }, additionalProperties: false },
    }, additionalProperties: false } },
    warmup_mi: { type: 'number', minimum: 0, maximum: 6 }, cooldown_mi: { type: 'number', minimum: 0, maximum: 6 }, library_id: { type: 'string' },
  }, additionalProperties: false,
};
const ATHLETE_ARG = { type: 'string', description: "Leave out for the athlete's own plan. Owner or captain only: a teammate's name or id, if that teammate allows captains to edit their plan." };

const WATCH_TOOLS = [
  { name: 'watch_status', description: "Whether this athlete's watch (Garmin/COROS via intervals.icu) is connected to Kestrel, when it last synced, and whether their history has been imported.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'connect_watch', description: "Connect the athlete's intervals.icu account with the athlete id (like i12345) and API key from intervals.icu Settings > Developer Settings. Kestrel stores the key encrypted and syncs the last 4 weeks.", inputSchema: { type: 'object', required: ['athlete_id', 'api_key'], properties: { athlete_id: { type: 'string' }, api_key: { type: 'string' } }, additionalProperties: false } },
  { name: 'sync_watch', description: 'Pull new runs now. With full_history: true it imports about 3 months of older history per call; keep calling until done is true.', inputSchema: { type: 'object', properties: { full_history: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'get_plan_status', description: "Today's and tomorrow's session, this week day by day, readiness and health, and the plan level with whether they're ready to move up.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  {
    name: 'change_plan_day', description: "Change one day of the athlete's own plan (today to 26 weeks out); teammates are never affected. Kestrel enforces the limits (no big mileage jumps, no back-to-back hard days, week within 10% of the plan's week, no run over 110% of the longest in 30 days) and refuses with a rule id and reason; override: true with a reason goes ahead anyway and is logged. session gives a structured workout (zones, not paces). reset: true puts the day back to the plan.",
    inputSchema: { type: 'object', required: ['date'], properties: { date: { type: 'string' }, type: { type: 'string', enum: ['Easy', 'Recovery', 'Workout', 'Long run', 'Race', 'Shakeout', 'Cross-train', 'Off'] }, miles: { type: 'number' }, detail: { type: 'string' }, session: SESSION_SCHEMA, reason: { type: 'string' }, reset: { type: 'boolean' }, override: { type: 'boolean' }, athlete: ATHLETE_ARG }, additionalProperties: false },
  },
  { name: 'change_level', description: 'Move the athlete up a plan level (only when get_plan_status says ready; athletes on a team plan cannot be moved up, their captain decides) or down one (injury, illness, exhaustion).', inputSchema: { type: 'object', required: ['direction', 'reason'], properties: { direction: { type: 'string', enum: ['up', 'down'] }, reason: { type: 'string' } }, additionalProperties: false } },
  { name: 'get_profile', description: "The athlete's sign-up profile: height, weight, birth year, experience, weekly miles, goal (and why it matters, what has gotten in the way, a bigger goal), their week (long run day, a day they can't run), injuries, other training, fueling notes, how they like to be coached, resting and max heart rate, and PRs. Check it before asking the athlete anything you could already know.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  {
    name: 'set_profile', description: "Fill in or update the athlete's profile from what they tell you. Only send fields they actually said; others are kept. Height and weight are metric. The athlete still confirms their age in the app.",
    inputSchema: { type: 'object', properties: {
      name: { type: 'string' }, sex: { type: 'string', enum: ['f', 'm', ''] },
      height_cm: { type: 'number', minimum: 100, maximum: 230 }, weight_kg: { type: 'number', minimum: 25, maximum: 220 }, birth_year: { type: 'integer' },
      units: { type: 'string', enum: ['mi', 'km'] }, experience: { type: 'string', enum: ['new', 'under1', '1to3', '3plus'], description: 'just starting / under a year / 1-3 years / over 3 years' },
      weekly_miles: { type: 'number', minimum: 0, maximum: 150, description: 'Typical miles per week now. Only used to pick the starting plan level, and only before one is set.' },
      longest_run_mi: { type: 'number' }, days_per_week: { type: 'integer', minimum: 1, maximum: 7 },
      resting_hr: { type: 'integer' }, max_hr: { type: 'integer' }, watch: { type: 'string', enum: ['garmin', 'coros', 'suunto', 'polar', 'wahoo', 'apple', 'strava', 'other', 'none'] },
      injuries: { type: 'string' }, goal: { type: 'string', enum: PROFILE_GOALS }, goal_event: { type: 'string' }, goal_time: { type: 'string', description: 'm:ss or h:mm:ss' }, goal_date: { type: 'string', description: 'YYYY-MM-DD' },
      goal_race_name: { type: 'string' }, why: { type: 'string', description: 'Why the goal matters to them, in their words' }, blockers: { type: 'string', description: 'What has gotten in the way before' },
      long_goal: { type: 'string', description: 'A bigger goal a year or more away' },
      long_run_day: { type: 'string', enum: PROFILE_DAYS }, rest_day: { type: 'string', enum: PROFILE_DAYS, description: 'A day they can never run' },
      run_time: { type: 'string', enum: ['', 'morning', 'midday', 'evening', 'varies'] }, likes: { type: 'string', description: 'Workouts they love or hate' },
      xtrain: { type: 'array', items: { type: 'string' }, description: 'Other training they do: bike, swim, strength, mobility, elliptical, pool_run, row, sport' },
      coach_tone: { type: 'string', enum: ['', 'encouraging', 'direct', 'detailed'] }, diet: { type: 'string', enum: ['', 'none', 'vegetarian', 'vegan', 'gluten_free', 'other'] }, fuel_notes: { type: 'string' },
      allow_captain_plan_edits: { type: 'boolean', description: "Whether their team's owner and captains may change this athlete's own plan weeks and days (default false: only the athlete)" },
    }, additionalProperties: false },
  },
  { name: 'get_fitness_accuracy', description: "How Kestrel's race estimates compare with this athlete's actual PRs: each PR against the estimate made the day before the race (negative error = raced faster than estimated), whether it fell inside the 80% range, and per-event averages. Also the recent daily estimate history.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_fitness', description: "Fitness States: race estimates (time is what they could run on a good day, typical is an ordinary race), VO2max estimate, weekly mileage, pace zones and what they're based on, plus runner_type: the athlete's strongest PRs and what kind of runner they are (sprinter, middle distance, distance, long distance), each PR compared with what their other PRs predict.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
];

// For a team's owner and captains: the team plan and who is on which level. Kestrel checks the role on every call.
const PLAN_DAY_TYPES = ['Easy', 'Recovery', 'Workout', 'Long run', 'Race', 'Shakeout', 'Cross-train', 'Off'];
const TEAM_TOOLS = [
  { name: 'get_team_plan', description: "Only for a team owner or captain: each team they lead that has a plan, its levels by weekly miles with every day (normal week / race week / taper), and each athlete's level. Names and levels only; teammates' training and health are never shared.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  {
    name: 'change_team_plan', description: "Owner or captain only: change one day of one level of the team plan, or a level's weekly miles (new_level_miles: every day of the level scales with it, and levels stay in order), or add a level (add_level_miles) or remove one (level_miles + remove_level; its athletes move to move_to_level_miles or the nearest level). Levels are named by their weekly miles now (get_team_plan). Kestrel says why if it refuses.",
    inputSchema: { type: 'object', properties: {
      team_id: { type: 'string', description: 'From get_team_plan; may be left out if they lead one team' },
      level_miles: { type: 'number', description: 'Which level, by its weekly miles now (needed for everything but add_level_miles)' },
      day: { type: 'string', enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] },
      week: { type: 'string', enum: ['normal', 'race', 'taper'], description: 'Which week of the level (default normal)' },
      type: { type: 'string', enum: PLAN_DAY_TYPES }, miles: { type: 'string', description: 'Like "6" or "6 (3 WO)"' }, notes: { type: 'string' },
      new_level_miles: { type: 'number', minimum: 1, maximum: 150, description: "Instead of a day: the level's new weekly miles" },
      add_level_miles: { type: 'number', minimum: 1, maximum: 150, description: 'Instead: add a new level at these weekly miles (up to 15 levels). Its days are copied from the nearest level and scaled.' },
      remove_level: { type: 'boolean', description: 'Instead: remove the level at level_miles' },
      move_to_level_miles: { type: 'number', description: 'With remove_level: the level its athletes move to (default: the nearest)' },
    }, additionalProperties: false },
  },
  {
    name: 'change_team_level', description: "Owner or captain only: put an athlete on another level of the team plan, named by its weekly miles. Only athletes who train from this team's plan can be moved.",
    inputSchema: { type: 'object', required: ['to_level_miles'], properties: {
      team_id: { type: 'string' }, person_id: { type: 'string', description: 'From get_team_plan' }, athlete: { type: 'string', description: 'Or their name' },
      to_level_miles: { type: 'number' }, reason: { type: 'string' },
    }, additionalProperties: false },
  },
];
async function callTeamTool(db, person, name, args) {
  try {
    if (name === 'get_team_plan') return { teams: (await teamLeadContext(db, person.id)) || [], note: 'Only teams you own or captain, and only those with a plan, are listed.' };
    const me = { id: person.id, name: person.name };
    const teamId = await leadTeamFor(db, person.id, args?.team_id, null);
    if (name === 'change_team_plan') return { saved: await teamPlanChange(db, me, teamId, args) };
    if (name === 'change_team_level') return { saved: await teamLevelChange(db, me, teamId, args) };
  } catch (err) {
    if (teamRefusal(err)) throw new McpToolError(err.message);
    throw err;
  }
  throw new McpToolError(`Unknown tool: ${name}`);
}

class McpToolError extends Error {}

// The team side of the app for the athlete's own AI: the schedule, posts, the roster and their own status.
// Everyone acts as themselves: an athlete changes only their own RSVPs, availability, health and notes; the
// owner and captains also run the calendar and the roster. Teammates' training and health are never returned.
const TEAM_ID = { type: 'string', description: 'Which team, by id or name (get_my_teams). May be left out when they are on one team.' };
const EVENT_FIELDS = {
  title: { type: 'string' },
  date: { type: 'string', description: 'YYYY-MM-DD' },
  type: { type: 'string', enum: EVENT_TYPES, description: 'practice (default), meet or other' },
  kind: { type: 'string', enum: ['easy', 'workout', 'long_run'], description: 'Practices only' },
  time: { type: 'string', description: 'Start, like "4:00 PM"' },
  endTime: { type: 'string', description: 'Like "5:30 PM", optional' },
  location: { type: 'string', description: 'A saved place by name (get_team_state lists them), or any name or address' },
  locationId: { type: 'string', description: 'A saved place id, optional' },
  desc: { type: 'string', description: 'Details' },
  checklist: { type: 'string', description: 'What to bring, like "spikes, singlet"' },
};
const WEEK_ARGS = { team_id: TEAM_ID, weekStart: { type: 'string', description: 'Any date in the week (YYYY-MM-DD); the week runs Monday to Sunday' } };
const WHO = { person_id: { type: 'string', description: 'From get_roster' }, athlete: { type: 'string', description: 'Or their name' } };
const noArgs = (extra = {}) => ({ type: 'object', properties: { team_id: TEAM_ID, ...extra }, additionalProperties: false });
const SCHEDULE_TOOLS = [
  { name: 'get_my_teams', description: 'The teams this athlete is on, with their role on each (owner, captain or member) and how many are on it.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_events', description: "The team's calendar (practices, meets and other events) from today on, or between two dates, with who said they are coming. Meets list their events (races) and who from the team is entered in each. Each event says whether this athlete can edit it.",
    inputSchema: noArgs({ from: { type: 'string', description: 'YYYY-MM-DD, inclusive; default today (pass an earlier date for past events)' }, to: { type: 'string', description: 'YYYY-MM-DD, inclusive' } }) },
  { name: 'get_team_state', description: "One snapshot of the team: who is on it, the calendar from two weeks ago on, the latest posts, saved places (with ids), day notes, and this athlete's own statuses and body marks.", inputSchema: noArgs() },
  { name: 'create_event', description: 'Add a practice, meet or other event to the team calendar. Any member can add one.',
    inputSchema: { type: 'object', required: ['date', 'title'], properties: { team_id: TEAM_ID, ...EVENT_FIELDS }, additionalProperties: false } },
  { name: 'update_event', description: 'Change an event: only the fields you send change, the date included (moving it to another day clears its RSVPs). results logs how a meet went. Whoever added it, a captain or the owner can change it.',
    inputSchema: { type: 'object', required: ['eventId'], properties: { team_id: TEAM_ID, eventId: { type: 'string', description: 'From get_events' }, ...EVENT_FIELDS, results: { type: 'string', description: 'Results or placings after a meet' } }, additionalProperties: false } },
  { name: 'delete_event', description: 'Delete an event and its RSVPs for good. Whoever added it, a captain or the owner can. Confirm with the athlete first.',
    inputSchema: { type: 'object', required: ['eventId'], properties: { team_id: TEAM_ID, eventId: { type: 'string' } }, additionalProperties: false } },
  { name: 'set_meet_events', description: 'Set the whole list of events held at a meet, in running order (the meet\'s order of events), like ["55m", "300m", "1600m", "4x400 relay"] or with start times [{ "name": "1600m", "time": "10:30 AM" }]. Pass every event each time: events kept keep their entries (an item with the id from get_events keeps its entries even when renamed); events left out lose theirs. Whoever added the meet, a captain or the owner can.',
    inputSchema: { type: 'object', required: ['eventId', 'events'], properties: { team_id: TEAM_ID, eventId: { type: 'string', description: 'The meet, from get_events' }, events: { type: 'array', maxItems: 120, items: { anyOf: [{ type: 'string' }, { type: 'object', required: ['name'], properties: { id: { type: 'string', description: 'An event already at the meet, from get_events' }, name: { type: 'string' }, time: { type: 'string', description: 'Start time, like 10:30 AM' } }, additionalProperties: false }] } } }, additionalProperties: false } },
  { name: 'set_meet_entries', description: 'Enter teammates in events at a meet, or withdraw them. Each item names an event at the meet (set_meet_events lists them) and athletes by name or id. entered: false withdraws them. note is optional, like a seed time or relay leg. A captain, the owner or whoever added the meet enters anyone; an athlete can enter or withdraw only themself.',
    inputSchema: { type: 'object', required: ['eventId', 'entries'], properties: { team_id: TEAM_ID, eventId: { type: 'string', description: 'The meet' }, entries: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['event', 'athletes'], properties: { event: { type: 'string', description: 'Event name at the meet, like 1600m' }, athletes: { type: 'array', minItems: 1, items: { type: 'string' } }, entered: { type: 'boolean', description: 'false withdraws them (default true)' }, note: { type: 'string' } }, additionalProperties: false } } }, additionalProperties: false } },
  { name: 'apply_week_template', description: "Owner or captain: fill Monday to Friday of a week with practices (easy, workout, easy, workout, easy unless kinds says otherwise). Days that already have one of these practices are skipped; events added by hand are left alone.",
    inputSchema: { type: 'object', required: ['weekStart'], properties: { ...WEEK_ARGS, time: { type: 'string', description: 'Default "4:00 PM"' }, endTime: { type: 'string' }, location: { type: 'string' },
      kinds: { type: 'array', minItems: 5, maxItems: 5, items: { type: 'string', enum: ['easy', 'workout', 'long_run', 'off'] }, description: 'Monday to Friday; off skips that day' } }, additionalProperties: false } },
  { name: 'clear_week_template', description: 'Owner or captain: remove the practices apply_week_template added in a week. Practices someone edited and events added by hand stay.',
    inputSchema: { type: 'object', required: ['weekStart'], properties: WEEK_ARGS, additionalProperties: false } },
  { name: 'save_place', description: 'Save a place (a course, track or meet venue) so events can link to it for the map and forecast. With place_id, the owner or a captain edits that place.',
    inputSchema: { type: 'object', required: ['name'], properties: { team_id: TEAM_ID, place_id: { type: 'string' }, name: { type: 'string' }, address: { type: 'string' }, kind: { type: 'string', enum: PLACE_KINDS } }, additionalProperties: false } },
  { name: 'create_post', description: 'Post to the team feed as this athlete.',
    inputSchema: { type: 'object', required: ['text'], properties: { team_id: TEAM_ID, text: { type: 'string' }, header: { type: 'string', description: 'Optional short title' } }, additionalProperties: false } },
  { name: 'delete_post', description: 'Delete a post for good. The author, a captain or the owner can.',
    inputSchema: { type: 'object', required: ['postId'], properties: { team_id: TEAM_ID, postId: { type: 'string', description: 'From get_team_state' } }, additionalProperties: false } },
  { name: 'save_comment', description: "This athlete's note on a calendar day the team sees (like \"can only stay till 5\"). Empty text clears it.",
    inputSchema: { type: 'object', required: ['date', 'text'], properties: { team_id: TEAM_ID, date: { type: 'string' }, text: { type: 'string' } }, additionalProperties: false } },
  { name: 'save_rsvp', description: "This athlete's answer for an event: available = coming, unavailable = not coming, unknown clears it.",
    inputSchema: { type: 'object', required: ['eventId', 'status'], properties: { team_id: TEAM_ID, eventId: { type: 'string' }, status: { type: 'string', enum: ['available', 'unavailable', 'unknown'] } }, additionalProperties: false } },
  { name: 'set_availability', description: 'Whether this athlete can make it on one date, over their usual default. default clears the override.',
    inputSchema: { type: 'object', required: ['date', 'status'], properties: { date: { type: 'string' }, status: { type: 'string', enum: ['available', 'unavailable', 'default'] } }, additionalProperties: false } },
  { name: 'set_default_status', description: "This athlete's usual availability, used on days without an override.",
    inputSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['available', 'unavailable'] } }, additionalProperties: false } },
  { name: 'set_health_status', description: "This athlete's health: healthy, injured or sick. It stays private to them.",
    inputSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['healthy', 'injured', 'sick'] } }, additionalProperties: false } },
  { name: 'set_training_status', description: 'What this athlete is doing now: running, crosstraining or resting.',
    inputSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['resting', 'running', 'crosstraining'] } }, additionalProperties: false } },
  { name: 'set_body_mark', description: "Mark soreness or pain on one body part for this athlete (none clears it). Private to them.",
    inputSchema: { type: 'object', required: ['part', 'status'], properties: { part: { type: 'string', enum: Object.keys(BODY_PARTS) }, status: { type: 'string', enum: ['none', 'sore', 'pain'] } }, additionalProperties: false } },
  { name: 'get_roster', description: 'Everyone on the team: name, role, class year, jersey number and events. Ages only for the owner, captains and the athlete themself.', inputSchema: noArgs() },
  { name: 'update_roster_entry', description: "Change a roster entry: jersey, events, age. Athletes can change their own; the owner and captains anyone's. captain: true or false names or removes a captain (owner only).",
    inputSchema: { type: 'object', properties: { team_id: TEAM_ID, ...WHO, jersey: { type: 'string' }, events: { type: 'string', description: 'Like "800, 1600"' }, age: { type: ['integer', 'null'] }, captain: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'invite_athlete', description: "Everyone on a Kestrel team has their own account, so athletes are added by invitation: this returns the team's invite link and code to send them. new_code: true (owner only) makes a new code and the old one stops working.",
    inputSchema: noArgs({ new_code: { type: 'boolean' } }) },
  { name: 'remove_from_team', description: 'The owner removes someone from the team; anyone can remove themself (leave). Their RSVPs and notes on this team go too. Confirm with the athlete first.',
    inputSchema: { type: 'object', properties: { team_id: TEAM_ID, ...WHO }, additionalProperties: false } },
  { name: 'get_team_miles', description: 'Team mileage: this week and the last eight weeks, and each teammate who chose to share their weekly miles. Nobody else\'s runs, scores or health.', inputSchema: noArgs() },
  { name: 'get_team_changes', description: "Owner or captain: plan level moves in the last N days (default 30) for athletes on this team's plan, from what to what and who made them. The reason is shown only for moves a captain made.",
    inputSchema: noArgs({ days: { type: 'integer', minimum: 1, maximum: 120 } }) },
];

// The athlete's shoe tracker (Kestrel > You > Shoes). Personal: only this athlete's own pairs and miles.
const SHOE_FIELDS = {
  since: { type: 'string', description: 'YYYY-MM-DD: first day they wore them. Runs before this never count toward the pair. Leave out if unknown.' },
  start_mi: { type: 'number', minimum: 0, maximum: 3000, description: 'Miles already on the pair before Kestrel counts (default 0). Always in miles.' },
  limit_mi: { type: 'number', minimum: 50, maximum: 1500, description: 'Miles at which to replace them (default 400).' },
  uses: { type: 'array', items: { type: 'string', enum: SHOE_USES }, description: 'The kinds of run this pair is for. Runs of that kind count toward it automatically. Leave out or empty for a pair worn for anything.' },
};
const SHOE_TOOLS = [
  { name: 'get_shoes', description: "The athlete's shoes: each pair with its id, miles so far, runs, last run, miles left and status (ok, soon, replace or retired), plus recent runs no pair covers. Check it before add_shoe so the same pair isn't added twice.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'add_shoe', description: 'Add a pair of shoes to the athlete\'s tracker. Every run then counts toward a pair by the kind of run it is (uses) and the dates it was worn (since). Ask for the pair\'s name, and roughly how many miles are already on it, if you do not know.',
    inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string', description: 'Like "Nike Pegasus 41" or "Vaporfly (race day)"' }, ...SHOE_FIELDS }, additionalProperties: false } },
  { name: 'update_shoe', description: 'Change a pair of shoes, found by its id from get_shoes or by its name: only the fields you send change. retired sets the day they were retired (an empty string un-retires them); remove: true deletes the pair (its runs then count toward another pair or none, so confirm with the athlete first).',
    inputSchema: { type: 'object', properties: { shoe_id: { type: 'string' }, shoe: { type: 'string', description: 'Or the pair\'s name' }, name: { type: 'string' }, ...SHOE_FIELDS, retired: { type: 'string', description: 'YYYY-MM-DD, or empty to un-retire' }, remove: { type: 'boolean' } }, additionalProperties: false } },
];
const shoeList = (me) => (Array.isArray(settingsOf(me).shoes) ? settingsOf(me).shoes : []);
async function callShoeTool(db, person, name, args) {
  const me = await loadMe(db, person);
  const day = (v, what) => { if (v !== '' && !isDate(v)) throw new McpToolError(`${what} must be a date like 2026-03-14.`); return v; };
  try {
    if (name === 'get_shoes') { const list = await shoesView(db, me); return { shoes: list, unassigned_last_60_days: list.unassigned }; }
    const shoes = shoeList(me);
    if (name === 'add_shoe') {
      const nm = str(args.name, 60);
      if (!nm) throw new McpToolError('Name the pair of shoes.');
      if (shoes.length >= 30) throw new McpToolError('That is 30 pairs already. Remove one first.');
      if (shoes.some((s) => s.name.toLowerCase() === nm.toLowerCase() && !s.retired)) throw new McpToolError(`There is already a pair called "${nm}". Use update_shoe to change it, or give this one a different name.`);
      const added = { name: nm, since: day(str(args.since, 10), 'since'), start_mi: args.start_mi, limit_mi: args.limit_mi, retired: '', uses: args.uses };
      const list = await saveShoes(db, me, [...shoes, added]);
      const id = list.find((s) => !shoes.some((o) => o.id === s.id))?.id;
      return { added: list.find((s) => s.id === id), shoes: list, unassigned_last_60_days: list.unassigned };
    }
    if (name === 'update_shoe') {
      const key = str(args.shoe_id || args.shoe, 60);
      if (!key) throw new McpToolError('Say which pair: shoe_id (from get_shoes) or shoe (its name).');
      const byName = shoes.filter((s) => s.name.toLowerCase() === key.toLowerCase());
      const hit = shoes.find((s) => s.id === key) || (byName.length === 1 ? byName[0] : null);
      if (!hit) throw new McpToolError(byName.length > 1 ? `More than one pair is called "${key}". Use its shoe_id from get_shoes.` : `No pair of shoes matches "${key}". Pairs: ${shoes.map((s) => `${s.name} (${s.id})`).join(', ') || 'none yet'}.`);
      if (args.remove) { const list = await saveShoes(db, me, shoes.filter((s) => s.id !== hit.id)); return { removed: hit.name, shoes: list, unassigned_last_60_days: list.unassigned }; }
      const next = { ...hit };
      if (args.name !== undefined) next.name = str(args.name, 60);
      if (args.since !== undefined) next.since = day(str(args.since, 10), 'since');
      if (args.retired !== undefined) next.retired = day(str(args.retired, 10), 'retired');
      for (const k of ['start_mi', 'limit_mi', 'uses']) if (args[k] !== undefined) next[k] = args[k];
      if (Object.keys(args).every((k) => k === 'shoe_id' || k === 'shoe')) throw new McpToolError('Nothing to change. Send at least one field.');
      const list = await saveShoes(db, me, shoes.map((s) => (s.id === hit.id ? next : s)));
      return { saved: list.find((s) => s.id === hit.id), shoes: list, unassigned_last_60_days: list.unassigned };
    }
  } catch (err) {
    if (err instanceof BadRequest || err instanceof NotFound) throw new McpToolError(err.message);
    throw err;
  }
  throw new McpToolError(`Unknown tool: ${name}`);
}

// ------------------------------------------------------------------ the athlete's own plan, goals and phases

// One athlete's own plan on top of the team plan. Nothing here touches the team plan or any teammate's plan.
const PLAN_DAY = { type: 'object', required: ['date', 'type'], properties: { date: { type: 'string' }, type: { type: 'string', enum: PLAN_DAY_TYPES }, miles: { type: 'number', minimum: 0, maximum: 30 }, session: SESSION_SCHEMA, notes: { type: 'string' } }, additionalProperties: false };
const QUALITY = { type: 'array', maxItems: 4, items: { type: 'object', required: ['weekday'], properties: { weekday: { type: 'string', enum: PLAN_WEEKDAYS }, session: SESSION_SCHEMA }, additionalProperties: false }, description: 'The only workout days that week (the template\'s other workout days become easy). Leave out to keep the template\'s.' };
const OVERRIDE = { override: { type: 'boolean', description: 'Go ahead even though a guardrail refused (needs reason). The athlete themself, or a captain they allow. Logged.' }, reason: { type: 'string', description: 'Why: saved with the plan, and required for override' } };
const GOAL_ITEM = { type: 'object', required: ['title', 'kind', 'target'], properties: {
  id: { type: 'string', description: 'To change an existing goal (from get_coach_context goals)' }, title: { type: 'string' }, kind: { type: 'string', enum: ['race', 'mileage', 'other'] },
  event: { type: 'string', description: 'Race goals: 800, 1600 (the mile), 3200, 5K, 10K, half, marathon, or m:<metres>' },
  target: { type: ['string', 'number'], description: 'Race: a time like 4:37. Mileage: miles a week. Other: what it is.' }, target_date: { type: 'string', description: 'YYYY-MM-DD' },
  main: { type: 'boolean', description: 'Exactly one goal is the main one' }, why: { type: 'string' },
  milestones: { type: 'array', maxItems: 8, description: 'Replaces this goal\'s milestones', items: { type: 'object', required: ['target', 'by_date'], properties: { label: { type: 'string' }, target: { type: ['string', 'number'], description: 'A time (4:37), a range (4:36-4:38), or a number' }, by_date: { type: 'string', description: 'YYYY-MM-DD, or YYYY-MM for the end of that month' } }, additionalProperties: false } },
}, additionalProperties: false };
const PLAN_TOOLS = [
  { name: 'get_plan_weeks', description: "The athlete's weeks from `from` to `to` (default: 2 weeks back to 8 ahead): per week the target, planned and actual miles, week_type, phase, and source (athlete_week, team or plan), with each day and where it came from (plan_source: athlete_day > athlete_week > team > plan).",
    inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, athlete: ATHLETE_ARG }, additionalProperties: false } },
  { name: 'set_plan_week', description: "Plan one week of the athlete's own plan (this week up to 26 weeks out) without changing the team plan or anyone else's. Without days, Kestrel builds them from the team template's week scaled to target_miles: meets the athlete races become race days, workouts keep their days (or the quality weekdays given), never two hard days in a row, and the extra miles go on the easy days and the long run. days fixes particular days exactly. Guardrails compare target_miles with what the athlete has actually run (the larger of last week and the 4-week average): up to 10% over is fine, 15% warns, more is refused; a cutback week (20-30% lighter) at least every 4 build weeks; no run over 110% of the longest in the last 30 days. Refusals give a rule id and reason; override: true with a reason goes ahead and is logged.",
    inputSchema: { type: 'object', required: ['week_of', 'target_miles', 'week_type', 'reason'], properties: {
      week_of: { type: 'string', description: 'The Monday the week starts (YYYY-MM-DD)' }, target_miles: { type: 'number', minimum: 0, maximum: 150 }, week_type: { type: 'string', enum: WEEK_TYPES },
      long_run_mi: { type: 'number', minimum: 1, maximum: 30, description: 'On the long run day (Sunday unless their profile says otherwise); after a meet that day, the race plus easy miles to this total' },
      quality: QUALITY, days: { type: 'array', maxItems: 7, items: PLAN_DAY }, phase_id: { type: 'string' }, notes: { type: 'string' }, ...OVERRIDE, athlete: ATHLETE_ARG,
    }, additionalProperties: false } },
  { name: 'set_plan_block', description: 'Plan several weeks in a row in one call (all saved, or none if a guardrail refuses): weeks[0] starts at start_week, each next one a week later. Same rules as set_plan_week.',
    inputSchema: { type: 'object', required: ['start_week', 'weeks', 'reason'], properties: {
      start_week: { type: 'string', description: 'The Monday of the first week' }, phase_id: { type: 'string' },
      weeks: { type: 'array', minItems: 1, maxItems: 26, items: { type: 'object', required: ['target_miles', 'week_type'], properties: { target_miles: { type: 'number', minimum: 0, maximum: 150 }, week_type: { type: 'string', enum: WEEK_TYPES }, long_run_mi: { type: 'number', minimum: 1, maximum: 30 }, quality: QUALITY, days: { type: 'array', maxItems: 7, items: PLAN_DAY }, notes: { type: 'string' } }, additionalProperties: false } },
      ...OVERRIDE, athlete: ATHLETE_ARG,
    }, additionalProperties: false } },
  { name: 'clear_plan_week', description: "Put a week back to the team plan: removes the athlete's own week and day changes in it.", inputSchema: { type: 'object', required: ['week_of'], properties: { week_of: { type: 'string' }, athlete: ATHLETE_ARG }, additionalProperties: false } },
  { name: 'clear_plan_day', description: 'Put one day back to the plan (their own week if they have one, else the team plan).', inputSchema: { type: 'object', required: ['date'], properties: { date: { type: 'string' }, athlete: ATHLETE_ARG }, additionalProperties: false } },
  { name: 'get_phases', description: "The athlete's training phases (base, threshold, sharpen, taper, off): dates, focus, cutback rhythm, and which is current with weeks left.", inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'set_phase', description: 'Add or change one of the athlete\'s own training phases (id to change one; remove: true with id deletes it). Weeks are Mondays; end_week is the last Monday in it. Phases cannot overlap. cutback_every_n_weeks sets how often the plan needs a cutback week in it (default 4). Weeks already planned inside it join it.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string', enum: PHASE_KINDS }, start_week: { type: 'string' }, end_week: { type: 'string' }, focus: { type: 'string' }, cutback_every_n_weeks: { type: 'integer', minimum: 2, maximum: 6 }, remove: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'set_goals', description: "Add or change the athlete's goals (upsert by id). Exactly one goal is main: more than one main is refused, and so is a list that leaves none. replace: true first removes every active goal not in the list (confirm with the athlete). Each goal can carry milestones, like { label: \"Walk-on standard\", target: \"4:36-4:38\", by_date: \"2026-12-19\" }.",
    inputSchema: { type: 'object', required: ['goals'], properties: { goals: { type: 'array', minItems: 1, maxItems: 12, items: GOAL_ITEM }, replace: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'delete_goal', description: 'Delete one goal and its milestones for good (confirm with the athlete). If it was the main goal, the one with the soonest date becomes main.', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false } },
];

// Whose plan a call is about: the athlete themself, or (for an owner or captain) a teammate who allows captains to
// edit their plan (set_profile allow_captain_plan_edits). Goals and phases are always the athlete's own.
async function planTarget(db, person, who) {
  if (!who || who === person.id) return { athlete: await loadPerson(db, person.id), self: true };
  const { results } = await db.prepare(
    `SELECT p.id, p.name, p.settings FROM team_members me JOIN team_members them ON them.team_id = me.team_id JOIN people p ON p.id = them.person_id
     WHERE me.person_id = ? AND (me.role = 'owner' OR me.leader = 1) AND p.id != ?`
  ).bind(person.id, person.id).all();
  const n = String(who).trim().toLowerCase();
  const seen = new Map(results.map((r) => [r.id, r]));
  const all = [...seen.values()];
  let hits = all.filter((r) => r.id === who);
  if (!hits.length) hits = all.filter((r) => (r.name || '').toLowerCase() === n);
  if (!hits.length) hits = all.filter((r) => (r.name || '').toLowerCase().includes(n));
  if (!hits.length) {
    const any = await db.prepare('SELECT 1 FROM team_members me JOIN team_members them ON them.team_id = me.team_id JOIN people p ON p.id = them.person_id WHERE me.person_id = ? AND LOWER(p.name) LIKE ?').bind(person.id, `%${n}%`).first();
    throw new McpToolError(any ? 'Only the team owner or a captain can change a teammate\'s plan.' : `Nobody on a team you lead matches "${who}".`);
  }
  if (hits.length > 1) throw new McpToolError(`More than one teammate matches "${who}": ${hits.map((r) => r.name).join(', ')}.`);
  if (settingsOf(hits[0]).plan_edit !== 'captains') throw new McpToolError(`${hits[0].name} hasn't allowed captains to change their plan. They can turn it on (Kestrel AI: set_profile allow_captain_plan_edits), or change it themselves.`);
  return { athlete: await loadPerson(db, hits[0].id), self: false };
}

async function callPlanTool(db, person, name, args) {
  const today = todayInTz();
  try {
    if (name === 'get_phases') { const ph = await phasesOf(db, person.id); return { phases: ph.map((p) => phaseView(p, today)) }; }
    if (name === 'set_phase') return await setPhase(db, person.id, person.id, args);
    if (name === 'set_goals') return await setGoals(db, person.id, args.goals, { replace: args.replace === true, fitness: await getFitness(db, person.id, today) });
    if (name === 'delete_goal') return await deleteGoalForCoach(db, person.id, args.id);
    const { athlete, self } = await planTarget(db, person, args.athlete);
    const fitness = await getFitness(db, athlete.id, today);
    const forWhom = self ? {} : { athlete: athlete.name };
    if (name === 'get_plan_weeks') return { ...forWhom, ...(await planWeeksView(db, athlete, { from: args.from, to: args.to, today, fitness })) };
    if (name === 'set_plan_week') {
      const w = cleanWeek(args, today);
      return { ...forWhom, ...(await savePlanWeeks(db, athlete, person.id, [w], { override: args.override === true, reason: args.reason, fitness, today })) };
    }
    if (name === 'set_plan_block') {
      const weeks = blockWeeks(String(args.start_week || ''), args.weeks, args.phase_id).map((w, i) => cleanWeek(w, today, `weeks[${i}]`));
      return { ...forWhom, ...(await savePlanWeeks(db, athlete, person.id, weeks, { override: args.override === true, reason: args.reason, fitness, today })) };
    }
    if (name === 'clear_plan_week') return { ...forWhom, ...(await clearPlanWeek(db, athlete.id, String(args.week_of || ''))) };
    if (name === 'clear_plan_day') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(args.date || ''))) throw new McpToolError('date is YYYY-MM-DD.');
      await resetPlanDay(db, athlete.id, args.date, false);
      return { ...forWhom, reset: args.date };
    }
  } catch (err) {
    if (err instanceof TrackError || err instanceof BadRequest || err instanceof NotFound) throw new McpToolError(err.message);
    throw err;
  }
  throw new McpToolError(`Unknown tool: ${name}`);
}

// Which team a tool call means: the one named (id or name), else their only team.
async function mcpTeam(db, personId, wanted) {
  const { results } = await db.prepare(
    "SELECT t.id, t.name, t.invite_code, CASE WHEN m.role = 'owner' THEN 'owner' WHEN m.leader = 1 THEN 'captain' ELSE 'member' END AS role FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.person_id = ? ORDER BY m.joined_at"
  ).bind(personId).all();
  if (!results.length) throw new McpToolError('Not on a team yet. Join one in Kestrel > Team with an invite link or code.');
  const w = str(wanted, 120).toLowerCase();
  if (w) {
    const part = results.filter((r) => r.name.toLowerCase().includes(w));
    const t = results.find((r) => r.id === wanted || r.name.toLowerCase() === w) || (part.length === 1 ? part[0] : null);
    if (!t) throw new McpToolError(`Not on a team called "${wanted}". Teams: ${results.map((r) => r.name).join(', ')}.`);
    return t;
  }
  if (results.length === 1) return results[0];
  throw new McpToolError(`On more than one team (${results.map((r) => `${r.name} = ${r.id}`).join('; ')}). Say which with team_id.`);
}
// A teammate by id or by a unique part of their name.
async function teammate(db, teamId, a, me) {
  const { results } = await db.prepare('SELECT p.id, p.name FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ?').bind(teamId).all();
  if (!a?.person_id && !a?.athlete) return results.find((r) => r.id === me.id);
  const byId = results.find((r) => r.id === a.person_id);
  if (byId) return byId;
  const n = str(a.athlete || a.person_id, 80).toLowerCase();
  const hits = results.filter((r) => (r.name || '').toLowerCase() === n);
  const loose = hits.length ? hits : results.filter((r) => (r.name || '').toLowerCase().includes(n));
  if (loose.length === 1) return loose[0];
  throw new McpToolError(loose.length ? `More than one teammate matches "${n}": ${loose.map((r) => r.name).join(', ')}.` : `Nobody on the team matches "${n}".`);
}

async function callScheduleTool(db, person, name, args, origin) {
  const me = await loadMe(db, person);
  try {
    // Your own status: not about any one team.
    if (name === 'set_availability') {
      const date = str(args.date, 10);
      if (!isDate(date)) throw new BadRequest('Dates are YYYY-MM-DD.');
      if (args.status === 'default' || args.status === me.default_status) await db.prepare('DELETE FROM availability_overrides WHERE person_id = ? AND date = ?').bind(me.id, date).run();
      else await db.prepare('INSERT INTO availability_overrides (person_id, date, status) VALUES (?, ?, ?) ON CONFLICT(person_id, date) DO UPDATE SET status = excluded.status').bind(me.id, date, args.status).run();
      return { date, status: args.status === 'default' ? me.default_status : args.status };
    }
    if (name === 'set_default_status') { await db.prepare('UPDATE people SET default_status = ? WHERE id = ?').bind(args.status, me.id).run(); return { default_status: args.status }; }
    if (name === 'set_health_status') { await db.prepare('UPDATE people SET health_status = ?, health_updated_at = ? WHERE id = ?').bind(args.status, Date.now(), me.id).run(); return { health_status: args.status }; }
    if (name === 'set_training_status') { await db.prepare('UPDATE people SET training_status = ? WHERE id = ?').bind(args.status, me.id).run(); return { training_status: args.status }; }
    if (name === 'set_body_mark') {
      if (args.status === 'none') await db.prepare('DELETE FROM body_marks WHERE person_id = ? AND part = ?').bind(me.id, args.part).run();
      else await db.prepare('INSERT INTO body_marks (person_id, part, status, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(person_id, part) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at').bind(me.id, args.part, args.status, Date.now()).run();
      return { part: BODY_PARTS[args.part], status: args.status };
    }
    if (name === 'get_my_teams') {
      const { results } = await db.prepare(
        "SELECT t.id, t.name, t.school, CASE WHEN m.role = 'owner' THEN 'owner' WHEN m.leader = 1 THEN 'captain' ELSE 'member' END AS role, (SELECT COUNT(*) FROM team_members x WHERE x.team_id = t.id) AS members FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.person_id = ? ORDER BY m.joined_at"
      ).bind(me.id).all();
      return { teams: results };
    }

    const team = await mcpTeam(db, me.id, args.team_id);
    const teamId = team.id, role = team.role;
    const names = async () => Object.fromEntries((await db.prepare('SELECT p.id, p.name FROM team_members m JOIN people p ON p.id = m.person_id WHERE m.team_id = ?').bind(teamId).all()).results.map((r) => [r.id, r.name]));
    const withRsvps = (e, rsvps, who) => {
      const r = rsvps[e.id] || {};
      const by = (st) => Object.keys(r).filter((pid) => r[pid] === st).map((pid) => who[pid] || 'someone who left');
      return { ...e, coming: by('available'), not_coming: by('unavailable'), my_rsvp: r[me.id] || 'unknown', can_edit: e.createdBy === me.id || isLead(role), added_by: who[e.createdBy] || '' };
    };

    if (name === 'get_events' || name === 'get_team_state') {
      const st = await teamState(db, me, teamId);
      const who = Object.fromEntries(st.people.map((p) => [p.id, p.name]));
      const from = name === 'get_events' ? str(args.from, 10) || todayInTz() : addDays(todayInTz(), -14);
      const to = name === 'get_events' ? str(args.to, 10) : '';
      const events = Object.values(st.events).flat().filter((e) => (!from || e.date >= from) && (!to || e.date <= to))
        .sort((a, b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time))).slice(0, 200).map((e) => withRsvps(e, st.rsvps, who));
      if (name === 'get_events') return { team: team.name, your_role: role, today: todayInTz(), events };
      const soon = addDays(todayInTz(), -14);
      return {
        team: team.name, your_role: role, today: todayInTz(),
        people: st.people.map((p) => ({ id: p.id, name: p.name })),
        events,
        posts: st.posts.slice(0, 20).map((p) => ({ ...p, author: who[p.personId] || '', created: todayInTz(new Date(p.createdAt)) })),
        places: st.locations.map((l) => ({ id: l.id, name: l.name, address: l.address, kind: l.kind })),
        day_notes: Object.entries(st.comments).filter(([d]) => d >= soon).map(([date, byPerson]) => ({ date, notes: Object.entries(byPerson).map(([pid, text]) => ({ who: who[pid] || '', text })) })),
        unavailable_days: Object.entries(st.overrides).flatMap(([pid, days]) => Object.entries(days).filter(([d, s]) => d >= todayInTz() && s === 'unavailable').map(([d]) => ({ who: who[pid] || '', date: d }))),
        me: { ...st.me, body_marks: Object.entries(st.body[me.id] || {}).map(([part, status]) => ({ part, label: BODY_PARTS[part] || part, status })) },
      };
    }
    if (name === 'create_event') { const { team_id, ...b } = args; return { added: await createEvent(db, teamId, me, b) }; }
    if (name === 'update_event') { const { team_id, ...b } = args; return { saved: await updateEvent(db, teamId, me, role, b, true) }; }
    if (name === 'delete_event') return await deleteEvent(db, teamId, me, role, args.eventId);
    if (name === 'apply_week_template') return await applyWeekTemplate(db, teamId, me, role, args);
    if (name === 'set_meet_events') return { meet: (await meetIn(db, teamId, args.eventId)).title, events: await setMeetEvents(db, teamId, me, role, args.eventId, args.events) };
    if (name === 'set_meet_entries') {
      const meet = await meetIn(db, teamId, args.eventId);
      let races = (await meetRaces(db, teamId, meet.id)).get(meet.id) || [];
      if (!races.length) throw new McpToolError('This meet has no events listed yet. Use set_meet_events first.');
      for (const item of args.entries) {
        const race = races.find((r) => r.name.toLowerCase() === str(item.event, 40).toLowerCase()) || races.filter((r) => r.name.toLowerCase().includes(str(item.event, 40).toLowerCase())).reduce((a, r, _, l) => (l.length === 1 ? r : a), null);
        if (!race) throw new McpToolError(`No event "${item.event}" at ${meet.title}. Events: ${races.map((r) => r.name).join(', ')}.`);
        for (const a of item.athletes) {
          const who = await teammate(db, teamId, { athlete: a, person_id: a }, me);
          races = await setMeetEntry(db, teamId, me, role, race.id, who.id, item.entered !== false, item.note);
        }
      }
      return { meet: meet.title, date: meet.date, events: races };
    }
    if (name === 'clear_week_template') return await clearWeekTemplate(db, teamId, me, role, args);
    if (name === 'save_place') {
      if (!args.place_id) return { place: await addPlace(db, teamId, args) };
      if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can change a place.');
      const loc = await placeFor(db, teamId, args.place_id, null);
      if (!loc) throw new McpToolError('Place not found.');
      const nm = str(args.name, 120);
      const address = args.address === undefined ? loc.address : str(args.address, 200);
      const geo = address !== loc.address ? (address ? await geocode(address) : null) : { lat: loc.lat, lng: loc.lng };
      await db.prepare('UPDATE locations SET name = ?, address = ?, kind = ?, lat = ?, lng = ? WHERE id = ?').bind(nm, address, PLACE_KINDS.includes(args.kind) ? args.kind : loc.kind, geo?.lat ?? null, geo?.lng ?? null, loc.id).run();
      if (nm !== loc.name) await db.prepare('UPDATE events SET location = ? WHERE location_id = ?').bind(nm, loc.id).run();
      return { place: { id: loc.id, name: nm, address } };
    }
    if (name === 'create_post') return { post: await createPost(db, teamId, me, args) };
    if (name === 'delete_post') { await deletePost(db, teamId, me, role, args.postId); return { deleted: true }; }
    if (name === 'save_comment') { await saveComment(db, teamId, me, args); return { date: args.date, note: str(args.text, 2000) || null }; }
    if (name === 'save_rsvp') return await saveRsvp(db, teamId, me, args.eventId, args.status);
    if (name === 'get_roster') return { team: team.name, your_role: role, roster: await teamRoster(db, teamId, me, role) };
    if (name === 'update_roster_entry') {
      const who = await teammate(db, teamId, args, me);
      const { jersey, events, age, captain } = args;
      await saveRosterEntry(db, teamId, me, role, who.id, { jersey, events, age, leader: captain });
      return { saved: (await teamRoster(db, teamId, me, role)).find((r) => r.id === who.id) };
    }
    if (name === 'invite_athlete') {
      let code = team.invite_code;
      if (args.new_code) {
        if (role !== 'owner') throw new Forbidden('Only the team owner can make a new invite code.');
        code = inviteCode();
        await db.prepare('UPDATE teams SET invite_code = ? WHERE id = ?').bind(code, teamId).run();
      }
      return { team: team.name, code, link: `${origin}/join/${code}`, how: 'They open the link (or tap + Team in Kestrel and type the code), sign in or make an account, and join.' };
    }
    if (name === 'remove_from_team') {
      if (!args.person_id && !args.athlete) throw new McpToolError('Say who: person_id or athlete (their own name to leave the team).');
      const who = await teammate(db, teamId, args, me);
      if (who.id !== me.id && role !== 'owner') throw new Forbidden('Only the team owner can remove someone.');
      await removeMember(db, teamId, who.id);
      return { removed: who.name, left_yourself: who.id === me.id };
    }
    if (name === 'get_team_miles') return { team: team.name, ...(await teamMileage(db, teamId)) };
    if (name === 'get_team_changes') {
      if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can see plan level changes.');
      const since = Date.now() - (args.days || 30) * 86400000;
      const { results } = await db.prepare(
        `SELECT c.person_id, c.from_rank, c.to_rank, c.reason, c.source, c.created_at FROM level_changes c JOIN people p ON p.id = c.person_id
         JOIN team_members m ON m.person_id = p.id AND m.team_id = ? WHERE c.created_at >= ? ORDER BY c.created_at DESC LIMIT 100`
      ).bind(teamId, since).all();
      const people = new Map();
      const out = [];
      for (const c of results) {
        if (!people.has(c.person_id)) people.set(c.person_id, await loadPerson(db, c.person_id));
        const p = people.get(c.person_id);
        if (p?.plan_source !== 'team' || p.plan_team_id !== teamId) continue; // only athletes on this team's plan
        out.push({ athlete: p?.name || '', date: todayInTz(new Date(c.created_at)), from_miles: milesOfRank(p, c.from_rank), to_miles: milesOfRank(p, c.to_rank),
          by: c.source === 'captain' ? 'a captain or the owner' : c.source === 'auto' ? 'Kestrel AI' : 'the athlete, with Kestrel AI', reason: c.source === 'captain' ? c.reason : undefined });
      }
      return { team: team.name, days: args.days || 30, level_moves: out };
    }
  } catch (err) {
    if (err instanceof BadRequest || err instanceof Forbidden || err instanceof NotFound) throw new McpToolError(err.message);
    throw err;
  }
  throw new McpToolError(`Unknown tool: ${name}`);
}
async function callWatchTool(env, person, name, args) {
  try {
    if (name === 'watch_status') return await icuStatus(env.DB, person.id);
    if (name === 'connect_watch') return { ...(await icuConnect(env, person.id, args.athlete_id, args.api_key)), synced: await syncPerson(env, person.id), next: 'Call sync_watch with full_history: true until done.' };
    if (name === 'sync_watch') return args.full_history ? await importHistory(env, person.id) : await syncPerson(env, person.id);
    if (name === 'get_profile') { const me = await loadMe(env.DB, person); return { ...(await meView(env.DB, me)).user, profile: settingsOf(me).profile || {}, prs: await getPrs(env.DB, person.id), plan_level: me.plan_rank }; }
    if (name === 'set_profile') {
      const me = await loadMe(env.DB, person);
      const { name: nm, sex, weekly_miles, allow_captain_plan_edits: captains, ...fields } = args;
      const known = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null && v !== ''));
      if (!Object.keys(known).length && nm === undefined && sex === undefined && weekly_miles === undefined && captains === undefined) throw new McpToolError('Nothing to save. Send at least one field.');
      if (captains !== undefined) await env.DB.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...settingsOf(me), plan_edit: captains ? 'captains' : 'self' }), me.id).run();
      if (Object.keys(known).length || nm !== undefined || sex !== undefined || weekly_miles !== undefined) await updateMe(env.DB, await loadMe(env.DB, person), { name: nm, sex, weekly_miles, profile: { ...(settingsOf(me).profile || {}), ...known } });
      return { saved: true, profile: settingsOf(await loadMe(env.DB, person)).profile };
    }
    if (name === 'get_fitness_accuracy') return await calibrationFor(env.DB, person.id, 90);
    if (name === 'get_fitness') {
      const fitness = await recomputeFitness(env.DB, person.id, todayInTz());
      const r = await runnerAssessment(env.DB, person.id, fitness);
      return { ...compactFitness(fitness), runner_type: r.ready ? { title: r.title, why: r.why, strongest: r.strongest.map((x) => ({ event: x.label, time: x.time, beats_prediction_by_pct: x.edge_pct })), longer: r.longer?.text || null, basis: r.basis } : { note: r.note } };
    }
    if (name === 'get_plan_status') return await kaiState(env.DB, person.id);
    const full = await loadPerson(env.DB, person.id);
    if (name === 'change_level') return await changeLevel(env.DB, full, args.direction, args.reason, todayInTz(), await healthSummary(env.DB, full, todayInTz()));
    if (name === 'change_plan_day') {
      const { athlete, self } = await planTarget(env.DB, person, args.athlete);
      if (args.reset) { await resetPlanDay(env.DB, athlete.id, args.date, false); return { reset: args.date }; }
      const { athlete: _a, ...change } = args;
      const saved = await applyPlanChange(env.DB, athlete, change, 'kai', { actorId: person.id, fitness: await getFitness(env.DB, athlete.id, todayInTz()) });
      return self ? saved : { athlete: athlete.name, ...saved };
    }
  } catch (err) {
    if (err instanceof PlanError) throw err; // keeps its rule id (and refusals) for the structured reply
    if (err instanceof IntervalsError || err instanceof BadRequest) throw new McpToolError(err.message);
    throw err;
  }
  throw new McpToolError(`Unknown tool: ${name}`);
}

const MCP_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MCP_MAX_BODY = 512 * 1024;
const MCP_MAX_CALLS_PER_MIN = 90;
const mcpCalls = new Map(); // per-isolate, best effort: slows a runaway client, not a determined one

// Cheap argument check against a tool's inputSchema so a model gets a clear message instead of a stack trace.
function checkArgs(schema, args, at = '') {
  if (schema?.type === 'object') {
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return `${at || 'arguments'} must be an object`;
    for (const k of schema.required || []) if (args[k] === undefined || args[k] === null) return `Missing required field "${at}${k}"`;
    for (const [k, v] of Object.entries(args)) {
      const sub = schema.properties?.[k];
      if (!sub) { if (schema.additionalProperties === false) return `Unknown field "${at}${k}". Allowed: ${Object.keys(schema.properties || {}).join(', ') || 'none'}`; continue; }
      const bad = checkArgs(sub, v, `${at}${k}.`);
      if (bad) return bad;
    }
    return '';
  }
  const label = at.replace(/\.$/, '');
  if (schema?.type === 'array') {
    if (!Array.isArray(args)) return `"${label}" must be a list`;
    if (schema.minItems && args.length < schema.minItems) return `"${label}" needs at least ${schema.minItems} item${schema.minItems > 1 ? 's' : ''}`;
    if (schema.maxItems && args.length > schema.maxItems) return `"${label}" can have at most ${schema.maxItems} items`;
    for (let i = 0; i < args.length; i++) { const bad = checkArgs(schema.items, args[i], `${at}${i}.`); if (bad) return bad; }
    return '';
  }
  if (schema?.type === 'string' && typeof args !== 'string') return `"${label}" must be text`;
  if ((schema?.type === 'number' || schema?.type === 'integer')) {
    if (typeof args !== 'number' || !Number.isFinite(args)) return `"${label}" must be a number`;
    if (schema.type === 'integer' && !Number.isInteger(args)) return `"${label}" must be a whole number`;
    if (schema.minimum !== undefined && args < schema.minimum) return `"${label}" must be at least ${schema.minimum}`;
    if (schema.maximum !== undefined && args > schema.maximum) return `"${label}" must be at most ${schema.maximum}`;
  }
  if (schema?.type === 'boolean' && typeof args !== 'boolean') return `"${label}" must be true or false`;
  if (schema?.enum && !schema.enum.includes(args)) return `"${label}" must be one of: ${schema.enum.join(', ')}`;
  return '';
}

// Errors an athlete or their AI can act on. Anything else is logged here and reported generically.
const isUserError = (err) => err instanceof McpToolError || err instanceof BadRequest || err instanceof LogError || err instanceof IntervalsError
  || err instanceof PlanError || err instanceof CourseError || err instanceof CalcError || err instanceof AiError || err instanceof CoachError;

const readOnlyTool = (name) => /^(get_|find_|watch_status)/.test(name);

async function serveMcp(request, tools, call, key, authChallenge) {
  const reply = (status, body) => json(body, status);
  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (Number(request.headers.get('content-length')) > MCP_MAX_BODY) return reply(413, rpcError(null, -32600, 'Request too large'));
  const raw = await readBoundedBody(request, MCP_MAX_BODY);
  if (raw === null) return reply(413, rpcError(null, -32600, 'Request body missing or too large'));
  let rpc;
  try { rpc = JSON.parse(raw); } catch { return reply(400, rpcError(null, -32700, 'Parse error')); }

  let limited = false;
  if (key) {
    const now = Date.now();
    const recent = (mcpCalls.get(key) || []).filter((t) => now - t < 60000);
    limited = recent.length >= MCP_MAX_CALLS_PER_MIN;
    if (!limited) recent.push(now);
    mcpCalls.set(key, recent);
    if (mcpCalls.size > 500) for (const [k, v] of mcpCalls) if (!v.some((t) => now - t < 60000)) mcpCalls.delete(k);
  }

  const toolList = tools.map((t) => ({ ...t, annotations: { title: t.name.replace(/_/g, ' '), readOnlyHint: readOnlyTool(t.name), openWorldHint: false, ...(t.annotations || {}) } }));

  async function one(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Invalid request');
    const { id, method, params } = msg;
    const note = id === undefined || id === null && method.startsWith('notifications/');
    const ok = (result) => (note ? null : { jsonrpc: '2.0', id, result });
    if (method.startsWith('notifications/')) return null;
    if (limited && method === 'tools/call') return ok({ content: [{ type: 'text', text: 'Too many requests. Wait a minute and try again.' }], isError: true });
    if (method === 'initialize') {
      const asked = params?.protocolVersion;
      return ok({ protocolVersion: MCP_VERSIONS.includes(asked) ? asked : '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'kestrel', title: 'Kestrel AI', version: '1.5.0' },
        instructions: 'Kestrel is the athlete\'s running coach. Call get_coach_context first every time. Use get_profile before asking the athlete anything, and set_profile to save what they tell you. Plan changes are checked by fixed guardrails and may be refused with a reason; pass that reason on. '
          + 'Team owners and captains can also change their team\'s plan: call get_team_plan first, then change_team_plan to change one day of a level or a level\'s weekly miles, or to add or remove a level (confirm before removing one), or change_team_level to put a teammate on another level. Name levels by weekly miles (for example "the 35 mi level"). Kestrel refuses anyone who is not the owner or a captain and says why; pass that on. The team schedule works the same way: get_events or get_team_state first, then create_event, update_event or delete_event for practices and meets (anyone adds; whoever added it, a captain or the owner changes it), apply_week_template for a week of practices, set_meet_events for the events held at a meet and set_meet_entries for who from the team is entered in what (athletes can enter or withdraw only themselves), and create_post for the feed. A meet counts as a race day in an athlete\'s own plan only if they are entered in something there (when the meet lists entries) and haven\'t said they can\'t come. '
          + 'RSVPs, availability, day notes, health and body marks are always the athlete\'s own. Athletes join with their own account, so to add someone use invite_athlete and send them the link. Confirm before deleting anything. Never pass one teammate\'s training or health to another. '
          + 'Shoes: get_shoes first, then add_shoe (name, and if known the miles already on them, the day they started wearing them and which kinds of run they are for); update_shoe retires, renames or removes a pair (confirm before removing). Miles are always miles. '
          + 'Personal plans: an athlete can have their own plan on top of the team plan without changing it for anyone else. Each day comes from the first of: athlete_day (change_plan_day, or days given to set_plan_week) > athlete_week (set_plan_week / set_plan_block: the team template\'s week fitted to target_miles) > team (their level of the team plan) > plan (their own or the built-in plan); plan_source on each day says which. '
          + 'Use get_plan_weeks to see weeks with target, planned and actual miles; set_plan_week for one week, set_plan_block for several (all or nothing); clear_plan_week / clear_plan_day put weeks and days back to the team plan. change_plan_day reaches 26 weeks out and takes a structured session. '
          + 'Sessions use zones (Recovery, Easy, Steady, Tempo, Threshold, CV, 10K, 5K, 3200, Mile, 800, 400), never paces: Kestrel turns them into per-mile and per-rep targets from the athlete\'s current fitness. '
          + 'Guardrails compare weekly miles with what the athlete actually ran (the larger of last week and the 4-week average; for later weeks, the planned week before): up to 10% over is fine, 15% warns, more is refused; no back-to-back hard days; no run over 110% of the longest in 30 days; a cutback week 20-30% lighter at least every 4 build weeks (a phase can set its own rhythm). '
          + 'A refusal gives rule ids and reasons: tell the athlete. Pass override: true with a reason only when the athlete (or a captain they allow) decides to go ahead; every override is logged and shown in get_coach_context plan_overrides. '
          + 'Goals: get_coach_context goals has each with progress and milestones; set_goals upserts (exactly one main; replace: true removes the others, so confirm), delete_goal removes one. Phases: get_phases, set_phase. '
          + 'Captains can change a teammate\'s own plan (athlete: their name) only if that athlete allowed it (set_profile allow_captain_plan_edits); goals and phases are always the athlete\'s own.' });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: toolList });
    if (method === 'prompts/list') return ok({ prompts: [] });
    if (method === 'resources/list') return ok({ resources: [] });
    if (method === 'resources/templates/list') return ok({ resourceTemplates: [] });
    if (method === 'logging/setLevel') return ok({});
    if (method === 'tools/call') {
      if (note) return null;
      if (!call) return ok({
        isError: true, content: [{ type: 'text', text: 'Connect your Kestrel account to continue.' }],
        _meta: { 'mcp/www_authenticate': [authChallenge] },
      });
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
      const args = params?.arguments ?? {};
      const bad = checkArgs(tool.inputSchema, args);
      if (bad) return ok({ content: [{ type: 'text', text: `Invalid arguments: ${bad}.` }], isError: true });
      try {
        const out = await call(tool.name, args);
        return ok({ content: [{ type: 'text', text: JSON.stringify(out ?? { ok: true }) }] });
      } catch (err) {
        if (!isUserError(err)) console.error('kestrel mcp', tool.name, err?.stack || String(err));
        // A guardrail refusal is machine-readable too: the rule id(s), a reason for each, and whether override can be used.
        if (err?.refusals || err?.rule) {
          const refusal = { refused: true, rule: err.rule, reason: err.message, ...(err.refusals ? { refusals: err.refusals, can_override: !!err.can_override, how_to_override: 'Only if the athlete (or a captain they allow) decides to go ahead: call again with override: true and a reason. It is logged.' } : {}) };
          return ok({ content: [{ type: 'text', text: JSON.stringify(refusal) }], structuredContent: refusal, isError: true });
        }
        return ok({ content: [{ type: 'text', text: isUserError(err) ? err.message || 'Tool failed' : 'Kestrel hit an error on its side. Try again in a moment.' }], isError: true });
      }
    }
    return note ? null : rpcError(id, -32601, `Method not found: ${method}`);
  }

  if (Array.isArray(rpc)) {
    if (!rpc.length) return reply(400, rpcError(null, -32600, 'Empty batch'));
    if (rpc.length > 20) return reply(400, rpcError(null, -32600, 'Batch too large'));
    const out = (await Promise.all(rpc.map(one))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const out = await one(rpc);
  return out ? json(out, out.error?.code === -32600 ? 400 : 200) : new Response(null, { status: 202 });
}

const KESTREL_TOOLS = [...WATCH_TOOLS, ...PLAN_TOOLS, ...COACH_TOOLS, ...TEAM_TOOLS, ...SCHEDULE_TOOLS, ...SHOE_TOOLS];
const OPENAI_TOOLS = KESTREL_TOOLS.filter((tool) => tool.name !== 'connect_watch').map((tool) => {
  const securitySchemes = [{ type: 'oauth2', scopes: [OPENAI_SCOPE] }];
  return {
    ...tool,
    securitySchemes,
    _meta: { ...tool._meta, securitySchemes },
    annotations: {
      ...tool.annotations,
      destructiveHint: !readOnlyTool(tool.name) && !/^(add_shoe|create_event|create_post|invite_athlete|sync_watch)$/.test(tool.name),
      openWorldHint: tool.name === 'sync_watch',
    },
  };
});

function coachCaller(env, person, origin) {
  if (!person) return null;
  const db = env.DB;
  return (name, args) => {
    if (WATCH_TOOLS.some((t) => t.name === name)) return callWatchTool(env, person, name, args);
    if (PLAN_TOOLS.some((t) => t.name === name)) return callPlanTool(db, person, name, args);
    if (TEAM_TOOLS.some((t) => t.name === name)) return callTeamTool(db, person, name, args);
    if (SCHEDULE_TOOLS.some((t) => t.name === name)) return callScheduleTool(db, person, name, args, origin);
    if (SHOE_TOOLS.some((t) => t.name === name)) return callShoeTool(db, person, name, args);
    return callCoachTool(db, person, name, args);
  };
}

// ------------------------------------------------------------------ router

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

async function route(request, env, url) {
  const db = env.DB;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  const q = url.searchParams;

  // ---- public
  if (path === '/api/config') {
    return json({ supabaseUrl: env.SUPABASE_URL || '', supabaseKey: env.SUPABASE_KEY || '', platform: PLATFORM_NAME, purposes: PURPOSES, slotEvents: SLOT_EVENTS, tasks: TASKS, kinds: KINDS, defaults: DEFAULTS, labEvents: EVENTS, oneEvents: ONE_EVENTS, freeAi: aiEnabled(env), bodyParts: BODY_PARTS, levels: [],
      // Whether the free default can read photos here. Which model it runs on is never sent to the app.
      freeVision: !!env.GEMINI_API_KEY,
      // Where donations go (Support Kestrel). Unset links are hidden. See docs/funding.md.
      donate: { main: env.DONATE_URL || '', alt: env.DONATE_ALT_URL || '', campaign: env.CAMPAIGN_URL || '' }, accents: ACCENTS });
  }
  if ((path === '/api/calc/heat' || path === '/api/calc/taper') && method === 'GET') {
    const args = Object.fromEntries([...q.entries()].map(([k, v]) => [k, str(v, 40)]));
    return json(path === '/api/calc/heat' ? heatCalc(args) : taperCalc(args));
  }
  const ics = path.match(/^\/api\/calendar\/([0-9a-f]+)\.ics$/);
  if (ics && method === 'GET') {
    const feed = await icsFeed(db, ics[1]);
    return feed ? new Response(feed, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="kestrel-meets.ics"' } }) : new Response('Not found', { status: 404 });
  }
  // The public schedule: anyone with the team's share link sees events only (no people, RSVPs, notes, posts or training).
  const pubSched = path.match(/^\/api\/public\/schedule\/([0-9a-f]{20,64})$/);
  if (pubSched && method === 'GET') {
    const team = await db.prepare('SELECT id, name, school FROM teams WHERE share_token = ?').bind(pubSched[1]).first();
    if (!team) throw new NotFound('This schedule link is not active. Ask your team for a new one.');
    const { results } = await db.prepare('SELECT date, title, time, end_time, description, type, kind, location FROM events WHERE team_id = ? AND date >= ? ORDER BY date, time').bind(team.id, addDays(todayInTz(), -120)).all();
    return json({ team: { name: team.name, school: team.school }, today: todayInTz(), events: results.map((e) => ({ date: e.date, title: e.title, time: e.time || '', endTime: e.end_time || '', desc: e.description || '', type: e.type, kind: e.kind || '', location: e.location || '' })) }, 200, { 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' });
  }
  if (path === OPENAI_MCP) {
    const allow = { Allow: 'POST, OPTIONS' };
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: allow });
    const authorization = request.headers.get('Authorization');
    const personId = await openaiPerson(db, url, authorization);
    if (!personId && (authorization || method === 'GET')) {
      return json({ error: 'Connect your Kestrel account to continue.' }, 401, { 'WWW-Authenticate': openaiChallenge(url, !!authorization) });
    }
    if (method !== 'POST') return new Response(null, { status: 405, headers: allow });
    const person = personId ? await loadPerson(db, personId) : null;
    if (person) adoptTz(await storedTz(db, person.id));
    return serveMcp(request, OPENAI_TOOLS, coachCaller(env, person, url.origin), person ? `openai:${person.id}` : undefined, openaiChallenge(url, true));
  }
  const mcp = path.match(/^\/mcp\/coach\/([a-f0-9]{20,64})$/);
  if (mcp) {
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, 'Access-Control-Allow-Headers': 'Content-Type, Mcp-Protocol-Version, Mcp-Session-Id' } });
    if (method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST, OPTIONS', ...CORS } });
    const person = await personForToken(db, mcp[1]);
    // 404, not 401: a 401 makes connectors go looking for an OAuth sign-in service, which this link does not use.
    if (!person) return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unknown Kestrel AI link. Make a new one in Kestrel > You > Settings.' } }, 404);
    adoptTz(await storedTz(db, person.id));
    return await serveMcp(request, KESTREL_TOOLS, coachCaller(env, person, url.origin), mcp[1]);
  }

  // ---- Kestrel Lab: public reads, downloads and the developer API
  if (path.startsWith('/api/v1/')) {
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (path === '/api/v1/models' && method === 'GET') return json({ models: await listModels(db, null, { task: str(q.get('task'), 20), q: str(q.get('q'), 60) }) }, 200, CORS);
    if (path === '/api/v1/predict' && method === 'POST') {
      const key = await apiKeyUser(db, request);
      return json(await apiPredict(db, key.person_id, await readJson(request)), 200, CORS);
    }
    // The anonymized dataset, for Kestrel's maintainers (a Worker secret, DATASET_TOKEN). scope=open: open-dataset consent only.
    if (path === '/api/v1/dataset' && method === 'GET') {
      const tok = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (!env.DATASET_TOKEN || tok.length < 20 || !sameText(tok, env.DATASET_TOKEN)) throw new AuthError('A dataset token is needed.');
      return new Response(await exportDataset(env, q.get('scope') === 'open' ? 'open' : 'all'), { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' } });
    }
    throw new NotFound('No such API route. See /lab/docs.');
  }
  let viewer = null;
  try { viewer = await authUser(request, env); } catch { /* signed out: public Lab pages only */ }
  // Try a model from its Lab page without an account: 60 predictions a day per visitor (by a hash of the IP).
  if (path === '/api/lab/try' && method === 'POST') {
    const who = viewer ? `p:${viewer.id}` : `ip:${(await sha256(request.headers.get('CF-Connecting-IP') || 'local')).slice(0, 16)}`;
    const use = await db.prepare('INSERT INTO api_usage (key_id, date, calls) VALUES (?, ?, 1) ON CONFLICT(key_id, date) DO UPDATE SET calls = calls + 1 RETURNING calls').bind(who, todayInTz()).first();
    if (use.calls > 60) throw new BadRequest('That is today\'s 60 free tries. Sign in and make an API key for more.');
    return json(await apiPredict(db, viewer?.id || null, await readJson(request)));
  }
  if (path === '/api/lab/stats' && method === 'GET') {
    const r = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(downloads), 0) AS d, COUNT(DISTINCT owner_id) AS o FROM models WHERE visibility = 'public'").first();
    return json({ models: r.n + BUILTIN.length, downloads: r.d, publishers: r.o + 1 });
  }
  // Versions and lineage take the model id as ?id= (built-in ids contain a slash, so they cannot sit in the path).
  if (path === '/api/lab/versions' && method === 'GET') {
    const m = await findModel(db, viewer?.id, str(q.get('id'), 80));
    if (!m) throw new NotFound('Model not found.');
    if (m.builtin) return json({ versions: [{ id: 'current', version: m.version || '', size: pub(m).size, note: 'Ships with Kestrel', created_at: null, current: true }] });
    const { results } = await db.prepare('SELECT id, version, size, note, source_url, created_at FROM model_versions WHERE model_id = ? ORDER BY created_at DESC').bind(m.id).all();
    return json({ versions: results.map((v, i) => ({ ...v, current: i === 0 })) });
  }
  if (path === '/api/lab/lineage' && method === 'GET') {
    const m = await findModel(db, viewer?.id, str(q.get('id'), 80));
    if (!m) throw new NotFound('Model not found.');
    const parent = m.base_model ? await findModel(db, viewer?.id, m.base_model) : null;
    const { results } = await db.prepare(
      `SELECT m.id, m.slug, m.name, m.version, m.kind, m.task, m.license, m.description, m.base_model, m.visibility, m.size, m.downloads, m.owner_id, m.created_at, m.source_url, p.name AS owner
       FROM models m JOIN people p ON p.id = m.owner_id WHERE m.base_model IN (?, ?) AND (m.visibility = 'public' OR m.owner_id = ?) ORDER BY m.created_at DESC LIMIT 50`
    ).bind(m.id, formerId(m.id), viewer?.id || '').all();
    return json({ parent: parent ? pub(parent) : null, external_parent: !parent && m.base_model ? m.base_model : '', children: results.map(pub) });
  }
  if (path === '/api/lab/models' && method === 'GET') return json({ models: await listModels(db, viewer?.id, { task: str(q.get('task'), 20), q: str(q.get('q'), 60) }) });
  const labModel = path.match(/^\/api\/lab\/models\/(.+)$/);
  if (labModel && method === 'GET') {
    const m = await findModel(db, viewer?.id, decodeURIComponent(labModel[1]));
    if (!m) throw new NotFound('Model not found.');
    if (q.get('download') === '1') {
      if (!m.builtin) await db.prepare('UPDATE models SET downloads = downloads + 1 WHERE id = ?').bind(m.id).run();
      const file = { kestrel: 1, name: m.name, version: m.version, kind: m.kind, task: m.task, license: m.license, description: m.description, trained_on: m.trained_on, weights: m.weights };
      return new Response(JSON.stringify(file), { headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${`${m.name}-${m.version || 'model'}`.replace(/[^\w.-]+/g, '_')}.json"` } });
    }
    return json({ model: { ...pub(m), readme: m.readme || '', mine: !!viewer && m.owner_id === viewer.id, hf_problem: await hfProblem(db, viewer?.id, m), used_by: await usedBy(db, m.id, m.task), weights_summary: weightsSummary(m) } });
  }

  // ---- everything below needs a signed-in, onboarded person
  if (!viewer) await authUser(request, env);
  const me = await loadMe(db, viewer);
  await keepTz(db, me, request);
  const today = todayInTz();

  if (path === '/api/me') {
    if (method === 'GET') return json(await meView(db, me));
    if (method === 'PUT') { await updateMe(db, me, await readJson(request)); return json(await meView(db, await loadMe(db, viewer))); }
    if (method === 'DELETE') { await deleteMe(db, me); return json({ ok: true }); }
  }
  // Sign-up by description (before the age check: it is part of sign-up).
  if (path === '/api/me/parse' && method === 'POST') {
    const out = await parseProfileText(env, db, me, (await readJson(request)).text, today);
    return json({ fields: out });
  }
  if (!me.age_ok) throw new Forbidden('Finish setting up your profile first.');

  if (path === '/api/coach/openai/consent' && method === 'POST') {
    return openaiConsent(db, url, me.id, (await readJson(request)) || {});
  }
  if (path === '/api/coach/openai') {
    if (method === 'GET') return json({ connected: !!(await openaiConnections(db, me.id)) });
    if (method === 'DELETE') {
      await disconnectOpenai(db, me.id);
      return json({ connected: false });
    }
  }

  // A training plan built with Kestrel AI for yourself (used when you have no team plan, or instead of it).
  if (path === '/api/me/plan') {
    const own = settingsOf(me).personal_plan || null;
    if (method === 'GET') return json({ custom: !!own, spec: own?.spec || null, plans: own?.plans || null, team_plan: !!(await db.prepare('SELECT 1 FROM team_plans tp JOIN team_members tm ON tm.team_id = tp.team_id WHERE tm.person_id = ?').bind(me.id).first()) });
    if (method === 'PUT') {
      const x = expandPlanSpec((await readJson(request)).plan);
      await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...settingsOf(me), personal_plan: { spec: x.spec, plans: x.plans, updated_at: Date.now() } }), me.id).run();
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      const { personal_plan, ...rest } = settingsOf(me);
      await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify(rest), me.id).run();
      return json({ ok: true });
    }
  }
  if ((path === '/api/me/plan/chat' || path === '/api/me/plan/prompt') && method === 'POST') {
    const own = settingsOf(me).personal_plan?.spec || null;
    const athlete = { class_year: me.class_year, sex: me.sex, prs: me.prs, five_k_time: me.five_k_time, profile: settingsOf(me).profile || {} };
    return json(await planChatRoute(env, db, me, await readJson(request), { team: false, current: own, athlete }, path.endsWith('prompt'), today));
  }
  if (path === '/api/me/plan/preview' && method === 'POST') return json(previewSpec((await readJson(request)).plan));

  // Supporter perks: redeem a code from a donation, then pick an app colour. Cosmetic only.
  if (path === '/api/me/supporter' && method === 'POST') {
    const st = settingsOf(me), got = await redeemCode(env.SUPPORTER_SECRET, (await readJson(request)).code);
    // Single use: the first account to redeem a code keeps it.
    await db.prepare('INSERT INTO supporter_codes (code, person_id, tier, redeemed_at) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO NOTHING').bind(got.code, me.id, got.tier, Date.now()).run();
    const owner = await db.prepare('SELECT person_id FROM supporter_codes WHERE code = ?').bind(got.code).first();
    if (owner?.person_id !== me.id) throw new SupportError('That code has already been used. Each code is for one account; reply to your thank-you email for another.');
    // Keep the earlier date, and never step a champion down to supporter.
    const supporter = st.supporter && (st.supporter.tier === got.tier || st.supporter.tier === 'champion') ? st.supporter : got;
    await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...st, supporter }), me.id).run();
    return json({ supporter: { tier: supporter.tier, since: supporter.since } });
  }
  if (path === '/api/me/appearance' && method === 'PUT') {
    const st = settingsOf(me), appearance = cleanAppearance(await readJson(request), !!st.supporter);
    await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...st, appearance }), me.id).run();
    return json({ appearance });
  }
  // The Kestrel ethos every AI follows, and the runner's own on top of it.
  if (path === '/api/ethos') {
    if (method === 'GET') return json({ version: ETHOS_VERSION, sections: ETHOS_SECTIONS, mine: settingsOf(me).ethos || '' });
    if (method === 'PUT') {
      const st = settingsOf(me), ethos = cleanEthos((await readJson(request)).mine);
      await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...st, ethos }), me.id).run();
      return json({ mine: ethos });
    }
  }
  // Whether the runner shares anonymized training to improve Kestrel's models (off by default). See train/dataset.js.
  if (path === '/api/me/data-sharing' && method === 'PUT') {
    const st = settingsOf(me);
    const data_share = cleanShare(str((await readJson(request)).choice, 10), st.profile);
    await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...st, data_share }), me.id).run();
    return json({ data_share });
  }
  // What powers Kestrel AI. The choice and the API keys live on the account (keys encrypted, never sent back), so they
  // follow the runner to every browser and app, and the server runs every job on them, run summaries after a sync included.
  if (path === '/api/me/ai' && method === 'GET') return json(await accountAi(db, me.id));
  const aiProv = path.match(/^\/api\/me\/ai\/provider\/([a-z]{3,12})$/);
  if (aiProv && method === 'PUT') {
    const b = await readJson(request);
    await saveProvider(env, db, me.id, aiProv[1], { model: b.model, key: b.key });
    return json(await accountAi(db, me.id));
  }
  if (aiProv && method === 'DELETE') { await removeProvider(db, me.id, aiProv[1]); return json(await accountAi(db, me.id)); }
  // The model the chat uses on one provider, picked from the menu above the chat.
  if (path === '/api/me/ai/chat-model' && method === 'PUT') {
    const b = await readJson(request);
    await setChatModel(db, me.id, str(b.provider, 20), b.model);
    return json(await accountAi(db, me.id));
  }
  if (path === '/api/me/ai/choice' && method === 'PUT') {
    const b = await readJson(request);
    await setChoice(db, me.id, { provider: b.provider, tasks: b.tasks });
    return json(await accountAi(db, me.id));
  }
  // A small call on the saved key, so a wrong key or model shows up here and not in the middle of a chat.
  if (path === '/api/me/ai/test' && method === 'POST') return json({ text: String(await testOwn(env, db, me, str((await readJson(request)).provider, 20))).slice(0, 200) });
  // The provider's models: a reviewed list, and with a key (saved, or one being typed) the provider's own live list.
  if (path === '/api/me/ai/models' && method === 'POST') {
    const b = await readJson(request), id = str(b.provider, 20);
    return json(await modelList(env, id, str(b.key, 400).replace(/\s+/g, '') || await aiKeyFor(env, db, me.id, id).catch(() => '')));
  }
  // Which AI writes run summaries: Kestrel's free default on the server, or the runner's own model in their browser
  // (their key never leaves it, so the app writes those reports and the server's sync leaves them to it).
  if (path === '/api/me/ai-tasks' && method === 'PUT') {
    const b = await readJson(request), st = settingsOf(me);
    const ai_tasks = { ...(st.ai_tasks || {}), summary: b.summary === 'own' ? 'own' : 'kestrel' };
    await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...st, ai_tasks }), me.id).run();
    return json({ ai_tasks });
  }

  // Which Train tabs to show and in what order, custom cross-training, fueling display and targets.
  if (path === '/api/me/prefs') {
    const cur = prefsOf(settingsOf(me));
    if (method === 'GET') return json({ prefs: cur, ...trackMeta(cur), modules: modulesFor(me, await myTeams(db, me.id)) });
    if (method === 'PUT') {
      const next = cleanPrefs(await readJson(request), cur);
      await db.prepare('UPDATE people SET settings = ? WHERE id = ?').bind(JSON.stringify({ ...settingsOf(me), prefs: next }), me.id).run();
      return json({ prefs: next, ...trackMeta(next), modules: modulesFor(me, await myTeams(db, me.id)) });
    }
  }
  // The onboarding race goal becomes a tracked goal (once, if there are no goals yet).
  if (path === '/api/me/goal-from-profile' && method === 'POST') {
    const goal = await goalFromProfile(db, me.id, settingsOf(me).profile, await getFitness(db, me.id, today).catch(() => null));
    // A new race goal searches every run for the fastest at its distance.
    const fitness = goal ? await recomputeFitness(db, me.id, today).catch(() => null) : null;
    return json({ goal, new_prs: fitness?.new_prs || [] });
  }

  if (path === '/api/chats' && method === 'GET') return json({ chats: await listChats(db, me) });
  const cm = path.match(/^\/api\/chats\/([^/]+)$/);
  if (cm) {
    if (method === 'GET') {
      const row = await db.prepare('SELECT id, title, turns, updated_at FROM kai_chats WHERE id = ? AND person_id = ?').bind(cm[1], me.id).first();
      if (!row) throw new NotFound('That chat is gone.');
      return json({ ...row, turns: JSON.parse(row.turns || '[]') });
    }
    if (method === 'PUT') return json(await saveChat(db, me, cm[1], await readJson(request)));
    if (method === 'DELETE') { await db.prepare('DELETE FROM kai_chats WHERE id = ? AND person_id = ?').bind(cm[1], me.id).run(); return json({ ok: true }); }
  }
  if (path === '/api/shoes/runs' && method === 'GET') return json(await shoesForRuns(db, me, (url.searchParams.get('ids') || '').split(',')));
  if (path === '/api/shoes/run' && method === 'PUT') {
    const b = await readJson(request);
    await setRunShoe(db, me, b.workout_id, b.shoe_id);
    return json({ ok: true, shoes: await shoesView(db, me) });
  }
  if (path === '/api/shoes') {
    if (method === 'GET') { const list = await shoesView(db, me); return json({ shoes: list, unassigned: list.unassigned }); }
    if (method === 'PUT') { const list = await saveShoes(db, me, (await readJson(request)).shoes); return json({ shoes: list, unassigned: list.unassigned }); }
  }

  // Kestrel Lab, signed in
  if (path === '/api/lab/models' && method === 'POST') return json({ id: await uploadModel(db, me, request) });
  if (path === '/api/lab/fork' && method === 'POST') {
    const m = await findModel(db, me.id, str((await readJson(request)).id, 80));
    if (!m) throw new NotFound('Model not found.');
    const id = await insertModel(db, me, { file: validateModel(modelFile(m)), readme: m.readme || '', base_model: m.id, visibility: 'private', note: `Forked from ${m.name} ${m.version || ''}`.trim() });
    return json({ id });
  }
  if (path === '/api/lab/versions' && method === 'POST') {
    const b = await readJson(request);
    const id = str(b.id, 80);
    await addVersion(db, me, id, validateModel(b.model), { note: b.note, readme: b.readme });
    return json({ ok: true });
  }
  if (path === '/api/lab/import' && method === 'POST') {
    const b = await readJson(request);
    if (!SOURCES.includes(b.source)) throw new BadRequest('source must be github or huggingface.');
    await syncBudget(db, me);
    const got = await importModel({ source: b.source, repo: str(b.repo, 300), token: str(b.token, 300) });
    const mine = got.source_url ? await db.prepare('SELECT id, version FROM models WHERE owner_id = ? AND source_url = ?').bind(me.id, got.source_url).first() : null;
    const preview = { model: { name: got.model.name, version: got.model.version, kind: got.model.kind, task: got.model.task, license: got.model.license, description: got.model.description, size: JSON.stringify(got.model).length },
      readme: got.readme, base_model: got.base_model, source_url: got.source_url, files: got.files, update_of: mine ? { id: mine.id, version: mine.version } : null };
    if (b.dry !== false) return json({ dry: true, ...preview });
    if (mine) { await addVersion(db, me, mine.id, got.model, { note: `Updated from ${got.source === 'github' ? 'GitHub' : 'Hugging Face'}`, source_url: got.source_url, readme: got.readme }); return json({ id: mine.id, updated: true }); }
    return json({ id: await insertModel(db, me, { file: got.model, readme: got.readme, base_model: got.base_model, visibility: b.visibility === 'private' ? 'private' : 'public', source_url: got.source_url, note: `Imported from ${got.source === 'github' ? 'GitHub' : 'Hugging Face'}` }) });
  }
  if (path === '/api/lab/export' && method === 'POST') {
    const b = await readJson(request);
    if (!SOURCES.includes(b.target)) throw new BadRequest('target must be github or huggingface.');
    const m = await findModel(db, me.id, str(b.id, 80));
    if (!m) throw new NotFound('Model not found.');
    if (b.target === 'huggingface') {
      const problem = await hfProblem(db, me.id, m);
      if (problem) throw new Forbidden(problem);
    }
    await syncBudget(db, me);
    const args = { repo: str(b.repo, 300), token: str(b.token, 300), model: m, readme: m.readme || (m.builtin ? `${m.description}\n\nTrained on: ${m.trained_on || ''}` : ''), message: str(b.message, 200), visibility: m.visibility, origin: new URL(request.url).origin };
    const out = b.target === 'github' ? await exportToGithub(args) : await exportToHuggingface(args);
    return json(out);
  }
  if (path === '/api/lab/workbench' && method === 'POST') {
    const b = await readJson(request);
    const ids = (Array.isArray(b.models) ? b.models : []).map((x) => str(x, 80)).filter(Boolean);
    if (!ids.length) throw new BadRequest('Pick at least one model to test.');
    return json(await workbench(db, me, ids));
  }

  if (labModel && (method === 'PUT' || method === 'DELETE')) {
    const id = decodeURIComponent(labModel[1]);
    const row = await db.prepare('SELECT id FROM models WHERE id = ? AND owner_id = ?').bind(id, me.id).first();
    if (!row) throw new NotFound('Model not found.');
    if (method === 'DELETE') { await db.prepare('DELETE FROM models WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    const b = await readJson(request);
    await db.prepare('UPDATE models SET readme = COALESCE(?, readme), description = COALESCE(?, description), visibility = COALESCE(?, visibility) WHERE id = ?')
      .bind(b.readme !== undefined ? str(b.readme, 20000) : null, b.description !== undefined ? str(b.description, 2000) : null,
        ['public', 'private'].includes(b.visibility) ? b.visibility : null, id).run();
    return json({ ok: true });
  }
  if (path === '/api/lab/keys') {
    if (method === 'GET') return json({ keys: (await db.prepare('SELECT id, name, prefix, created_at, last_used FROM api_keys WHERE person_id = ? ORDER BY created_at DESC').bind(me.id).all()).results });
    if (method === 'POST') {
      const n = await db.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE person_id = ?').bind(me.id).first();
      if (n.n >= 5) throw new BadRequest('You can have up to 5 API keys. Delete one first.');
      const key = 'kst_' + [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const id = randomId('k_', 6);
      await db.prepare('INSERT INTO api_keys (id, person_id, name, key_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, me.id, str((await readJson(request)).name, 40), await sha256(key), key.slice(0, 8), Date.now()).run();
      return json({ id, key });
    }
  }
  const keyDel = path.match(/^\/api\/lab\/keys\/(k_[0-9a-f]+)$/);
  if (keyDel && method === 'DELETE') { await db.prepare('DELETE FROM api_keys WHERE id = ? AND person_id = ?').bind(keyDel[1], me.id).run(); return json({ ok: true }); }
  if (path === '/api/lab/predict' && method === 'POST') return json(await apiPredict(db, me.id, await readJson(request)));

  // Teams
  if (path === '/api/teams' && method === 'POST') return json({ id: await createTeam(db, me, await readJson(request)) });
  if (path === '/api/teams/join' && method === 'POST') return json({ id: await joinTeam(db, me, (await readJson(request)).code) });
  const tm = path.match(/^\/api\/teams\/(t_[0-9a-f]+)(?:\/(.+))?$/);
  if (tm) {
    const [, teamId, sub = ''] = tm;
    const role = await requireMember(db, teamId, me.id);
    const owner = role === 'owner';
    if (!sub && method === 'GET') return json(await teamView(db, teamId, role));
    if (!sub && method === 'PUT') {
      if (!owner) throw new Forbidden('Only the team owner can rename the team.');
      const b = await readJson(request);
      if (!str(b.name, 80)) throw new BadRequest('Give the team a name.');
      await db.prepare('UPDATE teams SET name = ?, school = ? WHERE id = ?').bind(str(b.name, 80), str(b.school, 120), teamId).run();
      return json(await teamView(db, teamId, role));
    }
    if (sub === 'code' && method === 'POST') {
      if (!owner) throw new Forbidden('Only the team owner can make a new invite code.');
      await db.prepare('UPDATE teams SET invite_code = ? WHERE id = ?').bind(inviteCode(), teamId).run();
      return json(await teamView(db, teamId, role));
    }
    if (sub === 'share' && (method === 'GET' || method === 'POST')) {
      const cur = await db.prepare('SELECT share_token FROM teams WHERE id = ?').bind(teamId).first();
      let token = cur?.share_token || null;
      if (method === 'POST') {
        if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can change the schedule link.');
        const act = (await readJson(request)).action;
        if (act === 'off') token = null;
        else if (act === 'on' || act === 'new') { if (act === 'new' || !token) token = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join(''); }
        else throw new BadRequest('action must be on, off or new.');
        await db.prepare('UPDATE teams SET share_token = ? WHERE id = ?').bind(token, teamId).run();
      }
      return json({ token, canEdit: isLead(role) });
    }
    const mm = sub.match(/^members\/(.+)$/);
    if (mm && method === 'DELETE') {
      if (mm[1] !== me.id && !owner) throw new Forbidden('Only the team owner can remove someone.');
      await removeMember(db, teamId, mm[1]);
      return json({ ok: true });
    }
    if (sub === 'roster' && method === 'GET') return json({ role, members: await teamRoster(db, teamId, me, role) });
    if (mm && method === 'PUT') {
      await saveRosterEntry(db, teamId, me, role, mm[1], await readJson(request));
      return json({ members: await teamRoster(db, teamId, me, role) });
    }
    if (sub.startsWith('plan')) {
      if (sub === 'plan' && method === 'GET') {
        const row = await db.prepare('SELECT data, spec, updated_at FROM team_plans WHERE team_id = ?').bind(teamId).first();
        return json({ plans: row ? JSON.parse(row.data) : null, custom: !!row, spec: row?.spec ? JSON.parse(row.spec) : null, updated_at: row?.updated_at || null, can_edit: isLead(role) });
      }
      if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can change the team plan.');
      if (sub === 'plan/chat' || sub === 'plan/prompt') return json(await planChatRoute(env, db, me, await readJson(request), await teamPlanScope(db, teamId), sub.endsWith('prompt'), today));
      if (sub === 'plan/preview' && method === 'POST') return json(previewSpec((await readJson(request)).plan));
      if (sub === 'plan/levels' && method === 'GET') {
        const row = await db.prepare('SELECT data FROM team_plans WHERE team_id = ?').bind(teamId).first();
        const plans = row ? JSON.parse(row.data) : {};
        return json({ levels: Object.keys(plans).map((r) => ({ level: Number(r), miles: plans[r].weeks[0].miles })), athletes: row ? await teamLevels(db, teamId, today) : [] });
      }
      if (sub === 'plan/weeks' && method === 'GET') return json(await teamWeeks(db, teamId, today));
      if (sub === 'plan/weeks' && method === 'PUT') {
        const skipped = await setTeamWeek(db, teamId, me, today, await readJson(request));
        return json({ ...(await teamWeeks(db, teamId, today)), skipped });
      }
      const lm = sub.match(/^plan\/levels\/(.+)$/);
      if (lm && method === 'PUT') {
        await setTeamLevel(db, teamId, me, lm[1], Number((await readJson(request)).level));
        return json({ athletes: await teamLevels(db, teamId, today) });
      }
      if (sub === 'plan' && method === 'PUT') {
        const b = await readJson(request);
        let plans, spec = null; // null = a hand edit of the cells: keep the AI's brief so it can still be refined
        if (b.plan) { const x = expandPlanSpec(b.plan); plans = x.plans; spec = JSON.stringify(x.spec); }
        else plans = b.plans;
        await saveTeamPlans(db, teamId, me.id, plans, spec, b.plan ? null : (b.level_map && typeof b.level_map === 'object' ? b.level_map : null));
        return json({ ok: true });
      }
      if (sub === 'plan' && method === 'DELETE') { await db.prepare('DELETE FROM team_plans WHERE team_id = ?').bind(teamId).run(); return json({ ok: true }); }
    }
  }

  // The team the request is about (calendar, posts, mileage). Checked here, once.
  const teamId = str(request.headers.get('X-Kestrel-Team'), 40) || null;
  const role = teamId ? await roleIn(db, teamId, me.id) : null;
  if (teamId && !role) throw new NotFound('Team not found.');
  const needTeam = () => { if (!role) throw new BadRequest('Pick or join a team first.'); };

  if (method === 'GET') {
    if (path === '/api/state') return json(await teamState(db, me, role ? teamId : null));
    if (path === '/api/team') { needTeam(); return json(await teamMileage(db, teamId)); }
    if (path === '/api/team/activities') { needTeam(); return json(await feedActivities(db, { team: teamId }, me, str(q.get('before'), 80))); }
    if (path === '/api/strava') return json(await stravaView(env, db, me.id));
    if (path === '/api/strava/connect') return json({ url: await stravaAuthorizeUrl(env, new URL(request.url), me.id) });
    if (path === '/api/friends') return json(await friendsView(db, me));
    if (path === '/api/friends/activities') return json(await feedActivities(db, { friends: true }, me, str(q.get('before'), 80)));
    if (path === '/api/team/board') { needTeam(); return json(await boardView(db, teamId)); }
    if (path === '/api/cohort') { const rep = await cohortReport(db, me.id, str(q.get('goal'), 12)); return json(rep, rep.error ? 400 : 200); }
    if (path === '/api/plan/export') {
      const fitness = await getFitness(db, me.id, today);
      if (!fitness?.zones?.length) throw new BadRequest('Add a race or PR first so Kestrel can set your paces.');
      const days = Math.min(Math.max(Number(q.get('days')) || 14, 1), 28);
      return json({ workouts: await planWorkouts(db, await loadPerson(db, me.id), fitness, today, days) });
    }
    if (path === '/api/plan') { const p = await planView(db, me, Number(q.get('level')) || null); return p ? json(p) : json({ error: 'no_plan' }, 404); }
    if (path === '/api/distance') return json({ configured: false, available: false });
    // Finds any new PR (a stale Fitness State recomputes) before the day shows which run set it.
    if (path === '/api/log') { await getFitness(db, me.id, today).catch(() => null); return json({ ...(await getLog(db, me.id, str(q.get('from'), 10), str(q.get('to'), 10))), five_k_time: await fiveKFor(db, me.id) }); }
    if (path === '/api/intervals/status') return json({ ...(await icuStatus(db, me.id)), ai: aiEnabled(env) });
    if (path === '/api/library') {
      const person = await loadPerson(db, me.id);
      const fitness = await getFitness(db, me.id, today);
      return json({
        ...libraryMeta(), groups: WORKOUT_GROUPS,
        workouts: WORKOUTS.map((w) => ({ ...w, group: workoutGroup(w), personal: personalWorkout(w, fitness?.vo2r ? fitness : null, libraryRank(rankOf(person))) })),
        fitness, five_k_time: await fiveKFor(db, me.id), prs: await getPrs(db, me.id),
      });
    }
    if (path === '/api/courses') {
      const courses = await listCourses(db, me.id);
      return json({ courses, tracked: trackedOf(settingsOf(me), await getPrs(db, me.id)), stats: await courseStats(db, courses.map((c) => c.id)), distances: COURSE_DISTANCES });
    }
    // Records: fitness is recomputed first when it is stale, so any PR a new run set is already in the list.
    if (path === '/api/records') {
      const fitness = await getFitness(db, me.id, today);
      const prs = await getPrs(db, me.id);
      const courses = await coursesById(db, [...Object.keys(prs).map((k) => parseCourseKey(k)?.id).filter(Boolean), ...trackedOf(settingsOf(me), prs).map((t) => t.course)]);
      return json({ prs, tracked: trackedOf(settingsOf(me), prs), courses: Object.fromEntries([...courses].map(([id, c]) => [id, { id, name: c.name, place: c.place }])), runner: await runnerAssessment(db, me.id, fitness) });
    }
    if (path === '/api/runs/track') {
      const r = await getTrack(env, me.id, str(q.get('id'), 80));
      return json(r, r.error === 'not_found' ? 404 : 200);
    }
    if (path === '/api/fitness/calibration') return json(await calibrationFor(db, me.id, Math.min(Number(q.get('days')) || 120, 365)));
    if (path === '/api/fitness') return json({ fitness: await getFitness(db, me.id, today), history: await fitnessHistory(db, me.id) });
    if (path === '/api/predict') { try { return json(await racePredictions(env, me.id, today)); } catch (e) { return json({ enabled: false, error: String(e?.message || e) }); } }
    if (path === '/api/kai') return json(await kaiState(db, me.id));
    if (path === '/api/kai/ahead') return json(await planAhead(db, me.id, Number(q.get('weeks')) || 3));
    if (path === '/api/xtrain') return json(await xtrainView(db, me.id, today, prefsOf(settingsOf(me))));
    if (path === '/api/food') return json(await foodView(db, me.id, str(q.get('date'), 10) || today, settingsOf(me).profile, prefsOf(settingsOf(me)), str(q.get('tier'), 12)));
    if (path === '/api/food/recent') return json({ foods: await recentFoods(db, me.id) });
    if (path === '/api/goals') return json(await goalsView(db, me.id, today, await getFitness(db, me.id, today).catch(() => null)));
    if (path === '/api/workouts') return json(await workoutsForApp(db, me.id));
    if (path === '/api/models') return json({ models: await listModels(db, me.id, { task: str(q.get('task'), 20) }) });
    if (path === '/api/calendar-link') {
      let token = me.ics_token;
      if (!token) {
        token = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('');
        await db.prepare('UPDATE people SET ics_token = ? WHERE id = ?').bind(token, me.id).run();
      }
      return json({ url: `${url.origin}/api/calendar/${token}.ics` });
    }
  }

  if (method !== 'POST') throw new NotFound('No such API route.');
  const b = await readJson(request);

  // Your own profile and status (Kestrel paths; any personId in the body is ignored)
  if (path === '/api/people') { await updateMe(db, me, { name: b.name, color: b.color }); return json({ ok: true }); }
  if (path === '/api/people/personal') { await updateMe(db, me, { class_year: b.classYear }); return json({ ok: true }); }
  if (path === '/api/people/delete') { await deleteMe(db, me); return json({ ok: true }); }
  if (path === '/api/people/default-status') {
    if (!['available', 'unavailable'].includes(b.status)) throw new BadRequest('Invalid status.');
    await db.prepare('UPDATE people SET default_status = ? WHERE id = ?').bind(b.status, me.id).run();
    return json({ ok: true });
  }
  if (path === '/api/people/health-status') {
    if (!['healthy', 'injured', 'sick'].includes(b.status)) throw new BadRequest('Invalid status.');
    await db.prepare('UPDATE people SET health_status = ?, health_updated_at = ? WHERE id = ?').bind(b.status, Date.now(), me.id).run();
    return json({ ok: true });
  }
  if (path === '/api/people/training-status') {
    if (!['resting', 'running', 'crosstraining'].includes(b.status)) throw new BadRequest('Invalid status.');
    await db.prepare('UPDATE people SET training_status = ? WHERE id = ?').bind(b.status, me.id).run();
    return json({ ok: true });
  }
  if (path === '/api/availability/toggle') {
    const date = str(b.date, 10);
    if (!isDate(date)) throw new BadRequest('Missing date.');
    const existing = await db.prepare('SELECT status FROM availability_overrides WHERE person_id = ? AND date = ?').bind(me.id, date).first();
    const next = (existing ? existing.status : me.default_status) === 'available' ? 'unavailable' : 'available';
    if (next === me.default_status) await db.prepare('DELETE FROM availability_overrides WHERE person_id = ? AND date = ?').bind(me.id, date).run();
    else await db.prepare('INSERT INTO availability_overrides (person_id, date, status) VALUES (?, ?, ?) ON CONFLICT(person_id, date) DO UPDATE SET status = excluded.status').bind(me.id, date, next).run();
    return json({ status: next });
  }
  if (path === '/api/body/toggle') {
    const part = str(b.part, 40);
    if (!BODY_PARTS[part]) throw new BadRequest('Unknown body part.');
    const cur = (await db.prepare('SELECT status FROM body_marks WHERE person_id = ? AND part = ?').bind(me.id, part).first())?.status || 'none';
    const next = { none: 'sore', sore: 'pain', pain: 'none' }[cur];
    if (next === 'none') await db.prepare('DELETE FROM body_marks WHERE person_id = ? AND part = ?').bind(me.id, part).run();
    else await db.prepare('INSERT INTO body_marks (person_id, part, status, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(person_id, part) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at').bind(me.id, part, next, Date.now()).run();
    return json({ status: next });
  }

  // Team calendar (Kestrel paths, scoped to the X-Kestrel-Team team)
  if (path === '/api/comment') { needTeam(); await saveComment(db, teamId, me, b); return json({ ok: true }); }
  if (path === '/api/events') { needTeam(); return json({ event: await createEvent(db, teamId, me, b) }); }
  if (path === '/api/events/update') { needTeam(); return json({ ok: true, event: await updateEvent(db, teamId, me, role, b) }); }
  if (path === '/api/events/delete') { needTeam(); await deleteEvent(db, teamId, me, role, b.eventId); return json({ ok: true }); }
  if (path === '/api/meets/events') { needTeam(); return json({ races: await setMeetEvents(db, teamId, me, role, b.eventId, b.events) }); }
  // Kestrel AI reads a meet's order of events from pasted text or an attached file, into a list the person checks
  // before anything is saved. The server's model answers here; a model in the browser gets the prompt (/prompt).
  if (path === '/api/meets/read' || path === '/api/meets/read/prompt') {
    needTeam();
    const meet = await meetIn(db, teamId, b.eventId);
    const documents = (Array.isArray(b.documents) ? b.documents : []).slice(0, 5)
      .map((d) => ({ name: str(d?.name, 80), text: String(d?.text || '').slice(0, 30000) })).filter((d) => d.text.trim());
    const input = { text: String(b.text || '').slice(0, 6000), documents };
    const team = await db.prepare('SELECT name FROM teams WHERE id = ?').bind(teamId).first();
    const scope = { team: team?.name, meet: `${meet.title} on ${meet.date}` };
    if (path.endsWith('/prompt')) return json(meetEventsChat(input, scope));
    const out = await askMeetEvents(env, db, me, input, scope, today);
    const events = (Array.isArray(out?.events) ? out.events : []).map((x) => ({ name: str(x?.name, 60), time: meetTime(x?.time) })).filter((x) => x.name).slice(0, MAX_MEET_EVENTS);
    return json({ answer: str(out?.answer, 400), events });
  }
  if (path === '/api/meets/entry') { needTeam(); return json({ races: await setMeetEntry(db, teamId, me, role, b.meetEventId, b.personId, b.entered !== false, b.note) }); }
  if (path === '/api/schedule/week') { needTeam(); return json(b.clear ? await clearWeekTemplate(db, teamId, me, role, b) : await applyWeekTemplate(db, teamId, me, role, b)); }
  if (path === '/api/locations') {
    needTeam();
    return json({ place: await addPlace(db, teamId, b) });
  }
  if (path === '/api/locations/update' || path === '/api/locations/delete') {
    needTeam();
    if (!isLead(role)) throw new Forbidden('Only the team owner or a captain can change a place.');
    const loc = await placeFor(db, teamId, b.locationId, null);
    if (!loc) throw new NotFound('Place not found.');
    if (path.endsWith('/delete')) { await db.prepare('DELETE FROM locations WHERE id = ?').bind(loc.id).run(); return json({ ok: true }); }
    const name = str(b.name, 120);
    if (!name) throw new BadRequest('Give the place a name.');
    const address = str(b.address, 200);
    const kind = PLACE_KINDS.includes(b.kind) ? b.kind : loc.kind;
    // New coordinates only when the address changed; events keep their link, and their text follows the new name.
    const geo = address !== loc.address ? (address ? await geocode(address) : null) : { lat: loc.lat, lng: loc.lng };
    await db.prepare('UPDATE locations SET name = ?, address = ?, kind = ?, lat = ?, lng = ? WHERE id = ?').bind(name, address, kind, geo?.lat ?? null, geo?.lng ?? null, loc.id).run();
    if (name !== loc.name) await db.prepare('UPDATE events SET location = ? WHERE location_id = ?').bind(name, loc.id).run();
    return json({ ok: true });
  }
  // Kestrel AI reads a pasted or uploaded schedule into a list to confirm; the free model answers here, any other runs in the browser.
  if (path === '/api/schedule/import' || path === '/api/schedule/import/prompt') {
    needTeam();
    const documents = (Array.isArray(b.documents) ? b.documents : []).slice(0, 5)
      .map((d) => ({ name: str(d?.name, 80), text: String(d?.text || '').slice(0, 20000) })).filter((d) => d.text.trim());
    const input = { text: str(b.text, 4000), documents };
    const team = await db.prepare('SELECT name FROM teams WHERE id = ?').bind(teamId).first();
    const { results: places } = await db.prepare('SELECT name, address, kind FROM locations WHERE team_id = ?').bind(teamId).all();
    const scope = { team: team?.name, places };
    if (path.endsWith('/prompt')) return json(scheduleChat(input, scope, today));
    return json(await askSchedule(env, db, me, input, scope, today));
  }
  // Save what the person confirmed from an import: places first, then the events linked to them. Repeats are skipped.
  if (path === '/api/schedule/bulk') {
    needTeam();
    const places = (Array.isArray(b.places) ? b.places : []).slice(0, 30);
    const evs = (Array.isArray(b.events) ? b.events : []).slice(0, 80);
    let addedPlaces = 0, addedEvents = 0, skipped = 0, geocoded = 0;
    for (const p of places) {
      if (!str(p?.name, 120)) continue;
      const had = await placeFor(db, teamId, null, p.name);
      if (had) continue;
      // Looking up coordinates is a free service with a one-a-second limit: only the first few places get one.
      const withGeo = geocoded < 6 && !(Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)));
      if (withGeo) geocoded++;
      const place = withGeo ? await addPlace(db, teamId, p) : await addPlaceNoGeo(db, teamId, p);
      if (place) addedPlaces++;
    }
    for (const x of evs) {
      const date = str(x?.date, 10), title = str(x?.title, 200);
      if (!isDate(date) || !title) { skipped++; continue; }
      const dup = await db.prepare('SELECT 1 FROM events WHERE team_id = ? AND date = ? AND lower(title) = ?').bind(teamId, date, title.toLowerCase()).first();
      if (dup) { skipped++; continue; }
      const type = EVENT_TYPES.includes(x.type) ? x.type : 'practice';
      const place = await placeFor(db, teamId, null, x.location);
      await db.prepare('INSERT INTO events (id, team_id, date, title, time, end_time, description, type, kind, location, location_id, checklist, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('e_' + crypto.randomUUID(), teamId, date, title, str(x.time, 40), str(x.endTime, 40), str(x.desc, 2000), type, kindFor(type, x.kind), str(x.location, 200) || place?.name || '', place?.id || null, str(x.checklist, 1000), me.id, Date.now()).run();
      addedEvents++;
    }
    return json({ addedPlaces, addedEvents, skipped });
  }
  if (path === '/api/rsvp') { needTeam(); await saveRsvp(db, teamId, me, b.eventId, b.status); return json({ ok: true }); }
  if (path === '/api/strava/settings') return json(await stravaSave(db, me.id, b));
  if (path === '/api/strava/disconnect') return json(await stravaDisconnect(env, db, me.id));
  if (path === '/api/strava/sync') return json(await stravaPush(env, me.id) || { updated: 0 });
  if (path === '/api/friends/request') return json(await requestFriend(db, me, b));
  if (path === '/api/friends/respond') return json(await respondFriend(db, me, b.personId, b.accept === true));
  if (path === '/api/friends/remove') return json(await removeFriend(db, me, b.personId));
  if (path === '/api/activity/privacy') return json(await setActivityPrivacy(db, me.id, { ids: b.ids, date: str(b.date, 10), hidden: b.hidden === true }));
  // The billboard: owners and captains pin links and qualifying times for the team.
  if (path.startsWith('/api/team/board/')) {
    needTeam();
    if (!isLead(role)) throw new Forbidden('Only the owner or a captain can change the billboard.');
    if (path === '/api/team/board/link') return json({ link: await addBoardLink(db, teamId, me, b) });
    if (path === '/api/team/board/link/delete') return json(await deleteBoardLink(db, teamId, b.id));
    if (path === '/api/team/board/standard') return json({ standard: await addStandard(db, teamId, me, b) });
    if (path === '/api/team/board/standard/delete') return json(await deleteStandard(db, teamId, b.id));
  }
  if (path === '/api/posts') { needTeam(); return json({ post: await createPost(db, teamId, me, b) }); }
  if (path === '/api/posts/delete') { needTeam(); await deletePost(db, teamId, me, role, b.postId); return json({ ok: true }); }
  // Your own training (Kestrel paths)
  if (path === '/api/plan/reset') { await resetPlanDay(db, me.id, str(b.date, 10), b.keep === true); return json(await kaiState(db, me.id)); }
  // The old day card's split builder on a watch session: the same save as the day editor's, so the run is scored
  // again (category, difficulty, load) and the day's splits line follows.
  if (path === '/api/log/session-splits') {
    const id = str(b.strava_id, 60);
    if (!(await db.prepare('SELECT 1 FROM workouts WHERE person_id = ? AND strava_id = ?').bind(me.id, id).first())) throw new NotFound('Unknown session.');
    // An empty list clears the splits; anything that isn't a list is a mistake, not a request to clear them.
    if (!Array.isArray(b.reps)) throw new BadRequest('reps must be a list of splits');
    await applyRunEdits(db, me.id, await loadPerson(db, me.id), [{ strava_id: id, laps: b.reps }]);
    return json({ ok: true, reps: handLaps(b.reps) });
  }
  if (path === '/api/log/tag') {
    await setRunTag(db, me.id, str(b.strava_id, 80), b.tag);
    const fitness = await recomputeFitness(db, me.id, today).catch(() => null);
    return json({ ok: true, new_prs: fitness?.new_prs || [] });
  }
  if (path === '/api/log/custom-tag') return json({ custom: b.remove ? await removeCustomTag(db, me.id, b.name) : await addCustomTag(db, me.id, b.name, b.base) });
  if (path === '/api/log/track') {
    const day = await setDayTrack(db, me.id, str(b.date, 10), b.track === true);
    await db.prepare('UPDATE fitness_states SET computed_at = 0 WHERE person_id = ?').bind(me.id).run();
    return json(day);
  }
  if (path === '/api/xtrain') return json(await saveXtrain(db, me.id, b, prefsOf(settingsOf(me))));
  if (path === '/api/xtrain/delete') return json(await deleteXtrain(db, me.id, b.id));
  if (path === '/api/food') return json(await saveFood(db, me.id, b));
  if (path === '/api/food/delete') return json(await deleteFood(db, me.id, b.id));
  if (path === '/api/goals') {
    const saved = await saveGoal(db, me.id, b, await getFitness(db, me.id, today).catch(() => null));
    // A race goal searches every run for the fastest at its distance; each new run is checked by the recompute after it.
    const fitness = b.kind === 'race' ? await recomputeFitness(db, me.id, today).catch(() => null) : null;
    return json({ ...saved, new_prs: fitness?.new_prs || [] });
  }
  if (path === '/api/goals/delete') return json(await deleteGoal(db, me.id, b.id));
  if (path === '/api/fitness/refresh') return json({ fitness: await recomputeFitness(db, me.id, today) });
  if (path === '/api/people/prs') return json({ ...(await setPrs(db, me.id, b.prs)), fitness: await recomputeFitness(db, me.id, today) });
  if (path === '/api/courses') return json(await createCourse(db, me.id, { name: b.name, place: b.place, distances: b.distances }));
  if (path === '/api/courses/track') {
    const tracked = await setTracked(db, me.id, b.tracked);
    return json({ tracked, fitness: await recomputeFitness(db, me.id, today) });
  }
  // Pick (or clear) the course a run was on. Its PRs are searched again straight away.
  if (path === '/api/runs/course') {
    const id = str(b.course_id, 40);
    // '' goes back to Kestrel's own guess; 'none' says it was on no known course.
    if (id && id !== 'none' && !(await getCourse(db, id))) throw new BadRequest('That course is not in the list.');
    const run = str(b.strava_id, 80);
    const res = await db.prepare('UPDATE workouts SET course_id = ? WHERE person_id = ? AND strava_id = ?').bind(id, me.id, run).run();
    if (!res.meta.changes) throw new NotFound('Unknown run.');
    await dropAutoPrsFrom(db, me.id, run);
    const fitness = await recomputeFitness(db, me.id, today);
    return json({ ok: true, course_id: id, new_prs: fitness?.new_prs || [], prs: await getPrs(db, me.id), fitness });
  }
  if (path === '/api/people/5k') return json({ ...(await setFiveK(db, me.id, b.time)), fitness: await recomputeFitness(db, me.id, today) });
  // The day page's editor: corrections to synced runs (distance, time, laps), their run types, and the day's own
  // fields, saved together. A hand-logged day's miles and minutes go in fields as on /api/log/day.
  if (path === '/api/log/edit') {
    const date = str(b.date, 10);
    // Checked before anything is written, so a bad request changes nothing.
    if (!isDate(date)) throw new BadRequest('date must be YYYY-MM-DD');
    for (const t of (Array.isArray(b.tags) ? b.tags : []).slice(0, 20)) await setRunTag(db, me.id, str(t?.strava_id, 80), t?.tag);
    const person = await loadPerson(db, me.id);
    const edited = await applyRunEdits(db, me.id, person, (Array.isArray(b.runs) ? b.runs : []).filter((e) => e && typeof e === 'object'));
    const runs = edited.map(({ laps_before, laps_after, track, stale, remeasured, ...r }) => r);
    const fields = { ...(b.fields && typeof b.fields === 'object' ? b.fields : {}) };
    if (await db.prepare('SELECT 1 FROM workouts WHERE person_id = ? AND date = ? LIMIT 1').bind(me.id, date).first()) ['manual_miles', 'minutes', 'runs', 'difficulty'].forEach((k) => delete fields[k]);
    if (Object.keys(fields).length) {
      await saveDay(db, me.id, date, fields);
      if ('split_reps' in fields || 'manual_miles' in fields) await db.prepare('UPDATE fitness_states SET computed_at = 0 WHERE person_id = ?').bind(me.id).run();
    }
    // New distances, times and laps feed the race estimates (and can find a PR): those count too.
    const remeasured = edited.some((r) => r.remeasured);
    const lapped = edited.some((r) => r.laps_before !== undefined);
    const fitness = remeasured || lapped || (Array.isArray(b.tags) && b.tags.length) ? await recomputeFitness(db, me.id, today).catch(() => null) : null;
    return json({ ok: true, runs, new_prs: fitness?.new_prs || [] });
  }
  if (path === '/api/log/day') {
    // Watch days are locked: their miles, minutes, runs and difficulty come from the synced activities.
    const date = str(b.date, 10);
    const fields = { ...(b.fields || {}) };
    if (await db.prepare('SELECT 1 FROM workouts WHERE person_id = ? AND date = ? LIMIT 1').bind(me.id, date).first()) ['manual_miles', 'minutes', 'runs', 'difficulty'].forEach((k) => delete fields[k]);
    const day = await saveDay(db, me.id, date, fields);
    if ('split_reps' in fields || 'manual_miles' in fields) await db.prepare('UPDATE fitness_states SET computed_at = 0 WHERE person_id = ?').bind(me.id).run();
    return json(day);
  }
  // Add a run by hand, on any day up to today: one with no watch, or one the watch missed beside its other runs.
  if (path === '/api/log/run') {
    const run = await addHandRun(db, await loadPerson(db, me.id), b, today);
    // The run is saved by now: a route that fails to store must not read as a failed save (a retry would add it twice).
    if (b.track) await saveRecordedTrack(db, me.id, run.id, b.track).catch((err) => console.error('recorded track', err?.message || err));
    await refreshDayLine(db, me.id, run.date);
    const fitness = await recomputeFitness(db, me.id, today).catch(() => null);
    return json({ ok: true, ...run, new_prs: fitness?.new_prs || [] });
  }
  if (path === '/api/log/run/delete') {
    const id = str(b.strava_id, 40);
    const { date } = await deleteHandRun(db, me.id, id);
    await refreshDayLine(db, me.id, date);
    await dropAutoPrsFrom(db, me.id, id);
    await recomputeFitness(db, me.id, today).catch(() => null);
    return json({ ok: true });
  }
  if (path === '/api/intervals/connect') return json(await icuConnect(env, me.id, b.athleteId, b.apiKey));
  if (path === '/api/intervals/disconnect') return json(await icuDisconnect(env, me.id));
  if (path === '/api/intervals/push-plan') return json(await pushPlan(env, me.id, { days: b.days }));
  if (path === '/api/intervals/sync') return json(await syncPerson(env, me.id, { days: b.days === 60 ? 60 : undefined, backfill: true }));
  if (path === '/api/intervals/import') return json(await importHistory(env, me.id));

  // Kestrel AI. ask: the free default answers on the server. prompt + apply: any other model, called from the
  // browser with the same prompt and schema, then its answer is checked and saved the same way.
  // Quick cards, when turned on: a card with the runner's own numbers, or cards to look at while the coach writes.
  if (path === '/api/coach/quick') {
    // The whole chat, and lines the coach never got to answer: earlier pain or bad news changes what may be shown.
    const turns = (a, n) => (Array.isArray(a) ? a : []).slice(-n).map((t) => ({ role: t?.role === 'user' ? 'user' : 'kai', text: str(t?.text, 1000) }));
    const history = turns(b.history, 200), text = history.at(-1)?.text;
    if (!prefsOf(settingsOf(me)).quick_answers || !text) return json({ hints: [] });
    const r = quickRoute(text, history.slice(0, -1));
    if (r.act !== 'answer' && !r.hints.length) return json({ hints: [] });
    return json(quickCards(r, await coachContext(db, await loadPerson(db, me.id))));
  }
  if (path === '/api/coach/ask') {
    const person = await loadPerson(db, me.id);
    const history = Array.isArray(b.history) ? b.history : [{ role: 'user', text: b.question }];
    const out = await askCoach(env, db, person, history, await coachContext(db, person), today, BODY_PARTS);
    return json({ answer: String(out?.answer || ''), ...(await applyCoachSaves(db, me.id, out, role ? teamId : null)) });
  }
  if (path === '/api/coach/prompt') {
    const person = await loadPerson(db, me.id);
    return json(coachChat(Array.isArray(b.history) ? b.history : [], await coachContext(db, person), today, BODY_PARTS));
  }
  if (path === '/api/coach/apply') return json(await applyCoachSaves(db, me.id, b.out || {}, role ? teamId : null));
  // Food estimates. Free default: the photo goes to Gemini here. Own model: the browser asks for the prompt, calls the
  // model itself, then sends the answer back to be checked. Nothing is saved: the runner edits and adds it in Fuel.
  if (path === '/api/ai/food' || path === '/api/ai/food/prompt' || path === '/api/ai/food/check') {
    if (path.endsWith('check')) return json(cleanFoodEstimate(b.out || {}));
    const st = settingsOf(me);
    if (path.endsWith('prompt')) return json(foodChat({ text: b.text, meal: b.meal, photos: Math.min(3, Number(b.photos) || 0) }, st.profile, st.ethos));
    const images = cleanImages(b.images);
    const chat = foodChat({ text: b.text, meal: b.meal, photos: images.length }, st.profile, st.ethos);
    return json(cleanFoodEstimate(await askFood(env, db, me, chat, images, today)));
  }
  // A session's report from the runner's own model: the prompt to send, then the report to keep (on its main activity).
  if (path === '/api/ai/session/prompt' || path === '/api/ai/session/save') {
    const key = str(b.key, 20), date = key.split('#')[0];
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? (await getDays(db, me.id, date, date))[0] : null;
    const sess = day?.sessions?.find((x) => x.key === key);
    if (!sess) throw new NotFound('That session is gone.');
    const facts = await sessionFacts(db, me.id, sess);
    if (path.endsWith('prompt')) return json({ ...sessionReportChat({ ...(await loadPerson(db, me.id)), settings: me.settings }, day, sess, SUMMARY_RUBRIC, facts), main_id: sess.main_id });
    // A sync between the prompt and the save can renumber the day's sessions: only save onto the session the prompt was for.
    if (str(b.main_id, 80) !== String(sess.main_id)) throw new BadRequest('That day changed while the report was being written. Open the session and try again.');
    let report = str(b.report, 1200).trim();
    if (report.length < 20) throw new BadRequest('The model returned too little to keep.');
    // A note with a number that isn't in the facts is replaced by the written one, as on the server's own summaries.
    if (ungroundedNumbers(report, allowedNumbers(facts)).length) report = templateReport({ main_id: sess.main_id, facts });
    await db.prepare('UPDATE workouts SET summary = ? WHERE person_id = ? AND strava_id = ?').bind(report, me.id, sess.main_id).run();
    return json({ ok: true, report });
  }
  // Kestrel AI looks at a session again (after its splits were edited), on the server's model for run summaries: the
  // free default or a key saved on the account. A model that runs in the browser uses /api/ai/session/prompt instead.
  if (path === '/api/ai/session/reassess') {
    const key = str(b.key, 20), date = key.split('#')[0];
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? (await getDays(db, me.id, date, date))[0] : null;
    const sess = day?.sessions?.find((x) => x.key === key);
    if (!sess) throw new NotFound('That session is gone.');
    if (!sess.main_id || sess.manual) throw new BadRequest('Kestrel AI reviews sessions from your watch. Ask about this one in chat.');
    const person = await loadPerson(db, me.id);
    const facts = await sessionFacts(db, me.id, sess);
    const one = { key, date, main_id: String(sess.main_id), activities: facts };
    let out = null, note = '';
    try {
      out = await reportSessions(env, db, person, [one], { rubric: SUMMARY_RUBRIC, maxHr: await maxHrFor(db, me.id), today, body: await bodyStatus(db, me.id) });
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      note = err.message;
    }
    let report = String(out?.sessions?.find((x) => x?.key === key)?.report || '').trim();
    // A number that isn't in the facts means the model made it up: the written note stands in, as on a sync.
    if (report && ungroundedNumbers(report, allowedNumbers(facts)).length) report = '';
    const wrote = !report;
    if (!report) report = templateReport({ main_id: one.main_id, facts });
    await db.prepare('UPDATE workouts SET summary = ? WHERE person_id = ? AND strava_id = ?').bind(report, me.id, sess.main_id).run();
    // The day's one line too, when this is the day's only session (otherwise it would leave the others out).
    const line = String(out?.days?.find((x) => x?.date === date)?.line || '').trim();
    if ((day.sessions || []).length === 1 && line && !ungroundedNumbers(line, allowedNumbers(facts)).length) await saveDay(db, me.id, date, { day_line: line });
    return json({ ok: true, report, wrote, note: note || undefined });
  }
  if (path === '/api/coach/link') {
    const token = await issueCoachToken(db, me.id, b.regenerate === true);
    return json({ url: `${url.origin}/mcp/coach/${token}` });
  }

  throw new NotFound('No such API route.');
}

function weightsSummary(m) {
  const w = m.weights || {};
  if (m.kind === 'lite-trees' || m.kind === 'marathon-trees') return { trees: w.trees?.length || 0, nodes: (w.trees || []).reduce((a, t) => a + t.f.length, 0), features: w.feats?.length || 0 };
  if (m.kind === 'short-pairs') return { pairs: w.pairs?.length || 0, events: Object.keys(w.events || {}).length };
  if (m.kind === 'speed-curve') return { 'curve numbers': w.mu[0].length, 'encoder size': w.enc?.tok?.[1]?.b.length || 0 };
  if (m.kind === 'curve-hover') return { 'curve numbers': w.fit.mu[0].length, trees: Object.values(w.trees).reduce((a, t) => a + t.trees.length, 0), 'weeks of log': 40 };
  if (m.kind === 'load-curve') return { 'curve numbers': w.mu[0].length, 'weeks of load': 26, 'recurrent size': w.inp.b.length };
  if (m.kind === 'unified-curve' && w.filter) return { numbers: filterSize(w.filter), rounds: 3, surfaces: 5, distances: 12 };
  if (m.kind === 'unified-curve') return { 'curve numbers': 4, 'weeks of load': 26, 'adjustment networks': w.heads.length, ...(w.races ? { 'race network width': w.races.att.inp.b.length } : {}) };
  if (m.kind === 'router') return { 'phrase length': '1 to 4 words', cards: w.cards.length, answers: w.answers.length, threshold: Math.round(w.threshold * 1000) / 1000 };
  if (m.kind === 'riegel') return { exponent: w.exponent, sd: w.sd };
  // A language-model card is small and already validated, so the page gets all of it.
  if (m.kind === 'llm') return w;
  return {};
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === SYNC_CRON) {
      ctx.waitUntil(syncDue(env).catch((err) => console.error('intervals sync failed', err)));
      // A daily Fitness State snapshot for athletes who have not opened the app (see calibration.js).
      // Each runner's snapshot is dated by their own calendar day.
      ctx.waitUntil(snapshotDue(env, null, (db, id) => inPersonTz(db, id, () => recomputeFitness(db, id, todayInTz()))).catch((err) => console.error('fitness snapshot failed', err)));
      ctx.waitUntil(expireOpenai(env.DB).catch((err) => console.error('connector cleanup failed', err)));
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/mcp/') && !url.pathname.startsWith('/.well-known/')) return env.ASSETS.fetch(request);
    // The whole call runs in the runner's time zone: the phone's (X-Kestrel-TZ), else the one kept for them (route).
    const res = await withTz(request.headers.get('X-Kestrel-TZ'), () => handle(request, env, url));
    // The same basics the static pages get (public/_headers), on what the Worker answers.
    try {
      res.headers.set('X-Content-Type-Options', 'nosniff');
      res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      if (!res.headers.has('Content-Security-Policy')) res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    } catch { /* a response with fixed headers */ }
    return res;
  },
};

async function handle(request, env, url) {
  // Strava sends the runner's browser back here with no sign-in header; the state it carries says who it is.
  if (url.pathname === '/api/strava/callback') return stravaCallback(env, url);
  try {
    const oauth = openaiOAuth(request, env, url);
    if (oauth) return await oauth;
    if (url.pathname.startsWith('/.well-known/')) return json({ error: 'Not found.' }, 404);
    return await route(request, env, url);
  } catch (err) {
    const cors = url.pathname.startsWith('/api/v1/') ? CORS : {};
    if (err instanceof AuthError) return json({ error: err.message, auth: true }, 401, cors);
    if (err instanceof Forbidden) return json({ error: err.message }, 403, cors);
    if (err instanceof NotFound) return json({ error: err.message }, 404, cors);
    if (err instanceof BadRequest || err instanceof SocialError || err instanceof StravaError || err instanceof ModelError || err instanceof AiError || err instanceof AiConfigError || err instanceof LogError
      || err instanceof IntervalsError || err instanceof CourseError || err instanceof PlanError || err instanceof CalcError || err instanceof PlanFormatError || err instanceof TrackError || err instanceof ShareError || err instanceof FoodError || err instanceof SupportError || err instanceof CoachError) return json({ error: err.message }, 400, cors);
    console.error('kestrel', err?.stack || String(err));
    return json({ error: 'Something went wrong on our side.' }, 500, cors);
  }
}
