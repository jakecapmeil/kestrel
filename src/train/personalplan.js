// One athlete's own plan, layered on top of the team plan without touching anyone else's (migrations/0015).
//
// How a day is planned, first match wins:
//   1. athlete_day   a day override: athlete_plan_days, or the older plan_changes (latest uncleared row for the date)
//   2. athlete_week  athlete_plan_weeks: the template's week (race / taper / normal column by week_type) with the
//                    athlete's meets, quality days and long run, and the rest of target_miles spread over easy days
//   3. team          the team plan's level the athlete is on
//   4. plan          their own plan, or Kestrel's built-in plans
// The readiness auto-adjust (kai.js) still only ever eases today and tomorrow, and only on days with no day override.
//
// Guardrails for weeks compare against what the athlete actually ran: the larger of the last completed week and the
// 4-week average (so one missed week doesn't lock them out of their normal volume). For weeks after the first coming
// one, the reference is the planned week before (a cutback or taper week is skipped over). Each refusal carries a rule
// id; `override: true` with a reason goes ahead anyway and is logged in plan_override_log.
import { addDays, weekStartOf, planFor, plannedFor, meetDates, todayInTz, weekKindOf, restampPlanned } from './coach.js';
import { PLANS, rankForMiles } from './plans.js';

export const WEEK_TYPES = ['build', 'cutback', 'race', 'taper', 'base'];
export const PHASE_KINDS = ['base', 'threshold', 'sharpen', 'taper', 'off'];
export const DAY_TYPES = ['Easy', 'Recovery', 'Workout', 'Long run', 'Race', 'Shakeout', 'Cross-train', 'Off'];
export const SESSION_ZONES = ['Recovery', 'Easy', 'Steady', 'Tempo', 'Threshold', 'CV', '10K', '5K', '3200', 'Mile', '800', '400'];
export const HORIZON_DAYS = 182; // 26 weeks
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HARD = new Set(['Workout', 'Race']);
const MILE_M = 1609.344;

// Rules a coach can override (with a reason). Anything else (bad input, out of range, no permission) is not a guardrail.
export const RULES = {
  weekly_jump: 'Weekly miles more than 15% over what the athlete has actually been running',
  back_to_back_hard: 'Two hard days (workout or race) in a row',
  single_run_cap: 'A run longer than 110% of the longest run in the last 30 days',
  cutback_required: 'More build weeks in a row than the phase allows without a cutback week',
  cutback_depth: 'A cutback week that is less than 20% below the build weeks around it',
  day_growth: 'A day more than 20% (or 2 mi) over what the plan had',
  rest_day: 'A rest day turned into more than an easy jog of 4 mi',
  week_cap: "A day change that puts the week more than 10% over the plan's week",
};

const round1 = (n) => Math.round(n * 10) / 10;
const half = (n) => Math.round(n * 2) / 2;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'));
export const dayName = (date) => DOW[new Date(date + 'T12:00:00Z').getUTCDay()];
const newId = (p) => p + crypto.randomUUID();
const parseJson = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };

export class PlanError extends Error {
  constructor(message, rule = '') { super(message); this.rule = rule; }
}
// One or more guardrails said no. `refusals`: [{ rule, reason, week_of?, date? }]. can_override: the caller may pass
// override: true with a reason.
export class PlanRefusal extends PlanError {
  constructor(refusals) {
    // The reasons only: how to override is said by whoever passes the refusal on (the MCP reply adds it).
    super(refusals.map((r) => `${r.reason}${r.week_of ? ` (week of ${r.week_of})` : r.date ? ` (${r.date})` : ''}`).join(' '), refusals[0]?.rule || '');
    this.refusals = refusals;
    this.can_override = true;
  }
}

export function normType(t) {
  const s = String(t || '').trim().toLowerCase();
  if (s === 'lr' || s.startsWith('long')) return 'Long run';
  if (s.startsWith('work')) return 'Workout';
  if (s.startsWith('race')) return 'Race';
  if (s.startsWith('shake')) return 'Shakeout';
  if (s.startsWith('cross')) return 'Cross-train';
  if (s.startsWith('recov')) return 'Recovery';
  if (s === 'off' || s === 'rest') return 'Off';
  return 'Easy';
}

// ------------------------------------------------------------------ structured sessions

const ZONE_KEY = { recovery: 'recovery', easy: 'easy', steady: 'steady', tempo: 'tempo', threshold: 'threshold', cv: 'cv', '10k': '10k', '5k': '5k', '3200': '3200', mile: 'mile', '1600': 'mile', '800': '800', '400': '400' };
const zoneKeyOf = (z) => ZONE_KEY[String(z || '').trim().toLowerCase()] || null;
const ZONE_LABEL = Object.fromEntries(SESSION_ZONES.map((z) => [zoneKeyOf(z), z]));

// A session as sent ({ name, reps: [{ count, distance_m?, duration_s?, zone, recovery: { type, distance_m?, duration_s? } }],
// warmup_mi, cooldown_mi, library_id? }), checked and cleaned. Zones are stored, never paces, so targets follow fitness.
export function cleanSession(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new PlanError('session must be an object: { name, reps: [...], warmup_mi, cooldown_mi }.');
  const reps = Array.isArray(raw.reps) ? raw.reps : [];
  if (!reps.length || reps.length > 12) throw new PlanError('session.reps needs 1 to 12 sets, like { count: 3, distance_m: 1609, zone: "Threshold", recovery: { type: "jog", duration_s: 90 } }.');
  const num = (v, lo, hi, what) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new PlanError(`${what} must be between ${lo} and ${hi}.`);
    return n;
  };
  const out = {
    name: String(raw.name || '').slice(0, 80),
    reps: reps.map((r, i) => {
      const zone = zoneKeyOf(r?.zone);
      if (!zone) throw new PlanError(`session.reps[${i}].zone must be one of: ${SESSION_ZONES.join(', ')}.`);
      const distance_m = num(r.distance_m, 50, 42195, `session.reps[${i}].distance_m`);
      const duration_s = num(r.duration_s, 5, 7200, `session.reps[${i}].duration_s`);
      if (!distance_m === !duration_s) throw new PlanError(`session.reps[${i}] needs distance_m or duration_s (one of them).`);
      const rec = r.recovery || null;
      let recovery = null;
      if (rec) {
        if (!['jog', 'walk', 'stand'].includes(rec.type)) throw new PlanError(`session.reps[${i}].recovery.type must be jog, walk or stand.`);
        recovery = { type: rec.type, distance_m: num(rec.distance_m, 10, 5000, 'recovery.distance_m'), duration_s: num(rec.duration_s, 5, 1800, 'recovery.duration_s') };
        if (!recovery.distance_m && !recovery.duration_s) throw new PlanError(`session.reps[${i}].recovery needs distance_m or duration_s.`);
      }
      return { count: Math.round(num(r.count ?? 1, 1, 50, `session.reps[${i}].count`)), distance_m, duration_s, zone, recovery };
    }),
    warmup_mi: num(raw.warmup_mi, 0, 6, 'session.warmup_mi') ?? 1.5,
    cooldown_mi: num(raw.cooldown_mi, 0, 6, 'session.cooldown_mi') ?? 1.5,
    library_id: raw.library_id ? String(raw.library_id).slice(0, 60) : null,
  };
  return out;
}

const distText = (m) => {
  const mi = m / MILE_M;
  if (Math.abs(mi - Math.round(mi)) < 0.01 && mi >= 0.99) return Math.round(mi) === 1 ? '1 mi' : `${Math.round(mi)} mi`;
  if (m >= 1000 && m % 1000 === 0) return `${m / 1000}K`;
  return `${Math.round(m)}m`;
};
const durText = (s) => (s >= 60 && s % 60 === 0 ? `${s / 60} min` : s >= 120 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)}s`);
const fmtSec = (s) => {
  if (s < 120) { const r = Math.round(s * 10) / 10; const m = Math.floor(r / 60); const ss = r - m * 60; return m ? `${m}:${ss.toFixed(1).padStart(4, '0')}` : r.toFixed(1); }
  const r = Math.round(s); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
};

// Seconds per mile for a zone from the athlete's current Fitness States ({ zones: [{ key, sec }] }), or null.
// Ranges (easy, recovery) give [fast, slow]. CV sits between threshold and 10K pace: when Fitness States has no CV, or
// its CV is not faster than threshold (a critical-speed fit thrown off by too few or uneven efforts), the halfway point
// between threshold and 10K is used instead.
export function zoneSec(fitness, key) {
  const zones = fitness?.zones || [];
  const z = zones.find((x) => x.key === key);
  const thr = zones.find((x) => x.key === 'threshold')?.sec, tenk = zones.find((x) => x.key === '10k')?.sec;
  if (key === 'cv' && (!z || (thr && z.sec >= thr))) return thr && tenk ? (thr + tenk) / 2 : z?.sec ?? null;
  return z ? z.sec : null;
}
const mid = (s) => (Array.isArray(s) ? (s[0] + s[1]) / 2 : s);

export function sessionText(s) {
  const parts = s.reps.map((r) => {
    const what = r.distance_m ? distText(r.distance_m) : durText(r.duration_s);
    const rec = r.recovery ? `, ${r.recovery.distance_m ? distText(r.recovery.distance_m) : durText(r.recovery.duration_s)} ${r.recovery.type === 'stand' ? 'standing rest' : r.recovery.type}` : '';
    return `${r.count > 1 ? `${r.count} x ` : ''}${what} @ ${ZONE_LABEL[r.zone] || r.zone}${rec}`;
  });
  return parts.join('; ');
}

// Miles a session covers: warm-up + reps + recoveries + cool-down. Time-based reps use the zone's pace (or 7:00/mi
// without fitness); jog recoveries by time are counted at an easy jog (9:00/mi), walks and standing rest as nothing.
export function sessionMiles(s, fitness) {
  let m = 0;
  for (const r of s.reps) {
    const pace = mid(zoneSec(fitness, r.zone)) || 420;
    m += r.count * (r.distance_m ? r.distance_m / MILE_M : r.duration_s / pace);
    if (r.recovery && r.count > 1) {
      const recMi = r.recovery.distance_m ? r.recovery.distance_m / MILE_M : r.recovery.type === 'jog' ? r.recovery.duration_s / 540 : 0;
      m += (r.count - 1) * (r.recovery.type === 'jog' ? recMi : 0);
    }
  }
  return round1(m + s.warmup_mi + s.cooldown_mi);
}

// The session as every plan day shows it: { text, targets: [{ text, zone, per_mile, per_rep }], name, structured }.
// text and targets are what the app, Kestrel AI and the watch push already read; they come from the current fitness.
export function renderSession(s, fitness) {
  const targets = [];
  for (const r of s.reps) {
    const sec = zoneSec(fitness, r.zone);
    if (!sec) continue;
    const what = r.distance_m ? distText(r.distance_m) : durText(r.duration_s);
    const perMile = Array.isArray(sec) ? `${fmtSec(sec[0])}-${fmtSec(sec[1])}` : fmtSec(sec);
    let perRep;
    if (r.distance_m) perRep = Array.isArray(sec) ? `${fmtSec((sec[0] / MILE_M) * r.distance_m)}-${fmtSec((sec[1] / MILE_M) * r.distance_m)}` : fmtSec((sec / MILE_M) * r.distance_m);
    else perRep = `~${Math.round(((r.duration_s / mid(sec)) * MILE_M) / 10) * 10}m`;
    targets.push({ text: r.count > 1 ? `${r.count} x ${what}` : what, zone: ZONE_LABEL[r.zone] || r.zone, per_mile: perMile, per_rep: perRep });
  }
  return { text: sessionText(s), name: s.name || '', targets, warmup_mi: s.warmup_mi, cooldown_mi: s.cooldown_mi, library_id: s.library_id || undefined, structured: s };
}

// ------------------------------------------------------------------ generating a week

// The template week for an athlete with a week override: their plan's level, or with no plan, the built-in level
// closest to the target.
export function templateFor(person, targetMiles) {
  return planFor(person) || PLANS[rankForMiles(targetMiles)] || PLANS[1];
}
const WEEK_COLUMN = { race: 1, taper: 2 };

// A week of days from a template and an override row. Pure: everything it needs is passed in.
//   row: { target_miles, week_type, long_run_mi?, quality?: [{ weekday, session? }] }
//   raceDays: dates this week the athlete races (meets); fixed: Map date -> day the coach gave exactly (set_plan_week days)
//   longRunDay: the athlete's long run day (default Sunday); neighbors: { before, after } types of the days around the week
// Returns { days: [{ date, day, type, miles, session, notes, detail, shoes }], notes: [what moved and why], warnings }.
export function generateWeek({ template, weekOf, row, raceDays = [], fixed = new Map(), longRunDay = 'Sunday', fitness = null, neighbors = {} }) {
  const col = WEEK_COLUMN[row.week_type] ?? 0;
  const notes = [];
  const warnings = [];
  const races = new Set(raceDays);
  const days = DAY_NAMES.map((name, i) => {
    const date = addDays(weekOf, i);
    const cell = template?.days?.find((d) => d.day === name)?.cells?.[col] || null;
    let type = cell ? normType(cell.type) : 'Easy';
    const miles = parseFloat(cell?.miles) || 0;
    if (miles === 0 && type !== 'Cross-train') type = 'Off';
    return { date, day: name, type, miles: type === 'Off' ? 0 : miles, tmpl: miles, session: null, notes: cell?.notes || '', shoes: cell?.shoes || '', fixed: false };
  });
  const raceTemplateMiles = days.find((d) => d.type === 'Race')?.miles
    || parseFloat(template?.days?.flatMap((d) => d.cells || []).find((c) => normType(c.type) === 'Race')?.miles) || 5;
  // Meets: the athlete races on meet days; the template's own race day (which assumes a Saturday race) becomes easy.
  if (races.size) {
    for (const d of days) {
      if (races.has(d.date)) { d.type = 'Race'; d.miles = raceTemplateMiles; d.notes = 'Meet'; d.session = null; d.fixed = true; }
      else if (d.type === 'Race') { d.type = 'Easy'; d.notes = ''; }
    }
  }
  // Quality days: when asked for, those weekdays are the only workouts.
  const workoutMiles = (() => { const w = days.filter((d) => d.type === 'Workout'); return w.length ? w.reduce((a, d) => a + d.miles, 0) / w.length : 6; })();
  if (Array.isArray(row.quality) && row.quality.length) {
    const want = new Map(row.quality.map((q) => [q.weekday, q]));
    for (const d of days) {
      if (d.type === 'Workout' && !want.has(d.day)) { d.type = 'Easy'; d.notes = ''; }
    }
    for (const d of days) {
      const q = want.get(d.day);
      if (!q) continue;
      if (d.type === 'Race') { notes.push(`${d.day} is a meet, so its quality session is not added.`); continue; }
      d.type = 'Workout';
      d.session = q.session || null;
      d.miles = q.session ? half(sessionMiles(q.session, fitness)) : (d.tmpl > 0 && d.type === 'Workout' ? d.tmpl : workoutMiles);
      d.notes = q.session ? `${q.session.warmup_mi} WU ${q.session.cooldown_mi} CD` : d.notes;
      d.fixed = true;
    }
  }
  // Long run: on the long run day; after a meet that day it is the race plus easy miles to the same total.
  const lrIdx = days.findIndex((d) => d.type === 'Long run');
  if (row.long_run_mi > 0) {
    const at = lrIdx >= 0 ? lrIdx : DAY_NAMES.indexOf(DAY_NAMES.includes(longRunDay) ? longRunDay : 'Sunday');
    const d = days[at];
    if (d.type === 'Race') {
      d.miles = Math.max(d.miles, row.long_run_mi);
      d.notes = `Meet, then easy miles after racing to make ${d.miles} mi (post-meet long run)`;
    } else {
      if (d.type === 'Workout') notes.push(`${d.day} was a workout; it is the long run now.`);
      if (lrIdx >= 0 && lrIdx !== at) { days[lrIdx].type = 'Easy'; }
      d.type = 'Long run'; d.miles = row.long_run_mi; d.notes = d.notes && !/WU|CD/.test(d.notes) ? d.notes : ''; d.session = null;
    }
    d.fixed = true;
  }
  // Days the coach gave exactly.
  for (const d of days) {
    const f = fixed.get(d.date);
    if (!f) continue;
    Object.assign(d, { type: f.type, miles: f.type === 'Off' || f.type === 'Cross-train' ? 0 : f.miles, session: f.session || null, notes: f.notes || d.notes, fixed: true, given: true });
  }
  // No back-to-back hard days: a workout next to a meet or another workout moves to the nearest day that is free
  // (not hard, not the long run, not next to a hard day). Days the coach gave exactly never move.
  const hardAt = (i) => (i < 0 ? HARD.has(neighbors.before) : i > 6 ? HARD.has(neighbors.after) : HARD.has(days[i].type));
  for (let i = 0; i < 7; i++) {
    const d = days[i];
    if (d.type !== 'Workout' || d.given || !(hardAt(i - 1) || hardAt(i + 1))) continue;
    const free = (j) => j !== i && days[j].type !== 'Long run' && !HARD.has(days[j].type) && days[j].type !== 'Off' && !days[j].given
      && !(j - 1 !== i && hardAt(j - 1)) && !(j + 1 !== i && hardAt(j + 1));
    const order = [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].map((k) => i + k).filter((j) => j >= 0 && j < 7);
    const j = order.find(free);
    if (j === undefined) {
      if (row.quality?.length) continue; // asked for: left for the guardrail to refuse (or the coach to override)
      d.type = 'Easy'; d.session = null;
      warnings.push({ rule: 'back_to_back_hard', reason: `${d.day}'s workout is next to another hard day and there was nowhere to move it, so it is an easy run.` });
      continue;
    }
    const moved = days[j];
    notes.push(`${d.day}'s workout moved to ${moved.day}: ${d.day} is next to ${hardAt(i - 1) ? (i === 0 ? 'the day before' : days[i - 1].day) : (i === 6 ? 'the day after' : days[i + 1].day)}, a hard day.`);
    [moved.type, moved.session, moved.fixed, d.type, d.session, d.fixed] = ['Workout', d.session, true, 'Easy', null, false];
    const wm = d.miles; d.miles = moved.miles; moved.miles = wm;
    const wn = d.notes; d.notes = moved.notes; moved.notes = wn;
  }
  // The rest of the target goes on the easy days (and the long run when its length wasn't given), in proportion to the
  // template's own easy miles, to the half mile.
  const flex = days.filter((d) => !d.fixed && (d.type === 'Easy' || d.type === 'Recovery' || d.type === 'Shakeout' || d.type === 'Long run'));
  const fixedSum = days.filter((d) => !flex.includes(d)).reduce((a, d) => a + d.miles, 0);
  const remaining = row.target_miles - fixedSum;
  if (flex.length) {
    // Off days stay off; a template easy day with no miles gets a share like the others.
    const weights = flex.map((d) => d.tmpl > 0 ? d.tmpl : 4);
    const wsum = weights.reduce((a, b) => a + b, 0);
    const longest = Math.max(row.long_run_mi || 0, ...days.filter((d) => d.type === 'Long run').map((d) => d.miles));
    flex.forEach((d, k) => {
      let m = Math.max(remaining > 0 ? 2 : 0, half((remaining * weights[k]) / wsum));
      if (d.type !== 'Long run' && longest > 0) m = Math.min(m, Math.max(2, longest - 1));
      d.miles = m;
    });
    let diff = half(row.target_miles - days.reduce((a, d) => a + d.miles, 0));
    // Spread any rounding left over (or what the easy-day cap held back) a half mile at a time over the easy days.
    for (let guard = 0; Math.abs(diff) >= 0.5 && guard < 200; guard++) {
      const pool = flex.filter((d) => (diff > 0 ? d.type === 'Long run' || longest <= 0 || d.miles < Math.max(2, longest - 1) : d.miles > 2));
      if (!pool.length) break;
      pool.sort((a, b) => (diff > 0 ? a.miles - b.miles : b.miles - a.miles));
      pool[0].miles += diff > 0 ? 0.5 : -0.5;
      diff += diff > 0 ? -0.5 : 0.5;
    }
  }
  const total = round1(days.reduce((a, d) => a + d.miles, 0));
  if (Math.abs(total - row.target_miles) >= 1) {
    warnings.push({ rule: 'target_miles', reason: `The week comes to ${total} mi, not ${row.target_miles}: ${total > row.target_miles ? 'the meets, workouts and long run alone are more than the target' : 'the easy days are already as long as the long run allows'}. Give the days exactly, or change the target or long run.` });
  }
  return {
    days: days.map((d) => ({ date: d.date, day: d.day, type: d.type, miles: round1(d.miles), session: d.session, notes: d.notes, shoes: d.shoes, detail: String(round1(d.miles)) })),
    notes, warnings, total,
  };
}

// ------------------------------------------------------------------ reading the layers

export async function weekOverrides(db, personId, from, to) {
  const { results } = await db.prepare('SELECT * FROM athlete_plan_weeks WHERE athlete_id = ? AND week_of >= ? AND week_of <= ? ORDER BY week_of').bind(personId, from, to).all();
  return new Map(results.map((r) => [r.week_of, { ...r, quality: parseJson(r.quality, null) }]));
}

// Day overrides from both tables, the latest uncleared one per date.
export async function dayOverrides(db, personId, from, to) {
  const [a, b] = await Promise.all([
    db.prepare('SELECT * FROM athlete_plan_days WHERE athlete_id = ? AND date >= ? AND date <= ? AND cleared = 0 ORDER BY created_at').bind(personId, from, to).all(),
    db.prepare('SELECT * FROM plan_changes WHERE person_id = ? AND date >= ? AND date <= ? AND cleared = 0 ORDER BY created_at').bind(personId, from, to).all(),
  ]);
  const rows = [
    ...a.results.map((r) => ({ id: r.id, date: r.date, type: r.type, miles: r.miles, session: parseJson(r.session, null), detail: r.notes || '', reason: r.reason || '', source: r.source, created_at: r.created_at, table: 'athlete_plan_days' })),
    ...b.results.map((r) => ({ id: r.id, date: r.date, type: r.type, miles: r.miles, session: null, detail: r.detail || '', reason: r.reason || '', source: r.source, created_at: r.created_at, table: 'plan_changes' })),
  ].sort((x, y) => x.created_at - y.created_at);
  const byDate = new Map();
  rows.forEach((r) => byDate.set(r.date, r));
  return byDate;
}

// Meet days in a range the athlete races: a meet on one of their teams that they haven't said they'll miss, and, when
// the meet lists who is entered in what, only if they're entered in something.
export async function racingDays(db, personId, from, to) {
  const { results } = await db.prepare(
    `SELECT e.id, e.date,
       (SELECT status FROM rsvps r WHERE r.event_id = e.id AND r.person_id = ?1) AS rsvp,
       (SELECT COUNT(*) FROM meet_entries x JOIN meet_events me ON me.id = x.meet_event_id WHERE me.meet_id = e.id) AS entries,
       (SELECT COUNT(*) FROM meet_entries x JOIN meet_events me ON me.id = x.meet_event_id WHERE me.meet_id = e.id AND x.person_id = ?1) AS mine
     FROM events e JOIN team_members tm ON tm.team_id = e.team_id AND tm.person_id = ?1
     WHERE e.type = 'meet' AND e.date >= ?2 AND e.date <= ?3`
  ).bind(personId, from, to).all();
  return [...new Set(results.filter((r) => r.rsvp !== 'unavailable' && (!r.entries || r.mine > 0)).map((r) => r.date))];
}

async function longRunDayOf(db, personId) {
  const row = await db.prepare('SELECT settings FROM people WHERE id = ?').bind(personId).first();
  // The profile stores "sun" (or the full name); anything else means Sunday.
  const day = String(parseJson(row?.settings, {})?.profile?.long_run_day || '').toLowerCase();
  return DAY_NAMES.find((d) => day && d.toLowerCase().startsWith(day.slice(0, 3))) || 'Sunday';
}

// What the generator knows about the days either side of a week: only whether they are meets. (Workouts planned next
// door are left to the back-to-back guardrail when the week is saved, so reading a week never depends on its neighbors' plans.)
const meetNeighbors = (raceDays, weekStart) => ({ before: raceDays.includes(addDays(weekStart, -1)) ? 'Race' : null, after: raceDays.includes(addDays(weekStart, 7)) ? 'Race' : null });

const sourceOf = (person) => (person?.plan_source === 'team' ? 'team' : 'plan');

// The planned base of every day of one Monday-Sunday week, before day overrides:
// { days: [base], plan_source, week_type, target_miles, phase_id, notes, warnings } or null when there is no plan.
// A base day: { type, miles, detail, notes, shoes, week, session?, plan_source }.
export async function baseWeek(db, person, weekStart, { meets, row, fitness, ctx = {} } = {}) {
  const wkRow = row !== undefined ? row : (await weekOverrides(db, person.id, weekStart, weekStart)).get(weekStart) || null;
  const plan = planFor(person);
  meets = meets || await meetDates(db, person.id, weekStart, addDays(weekStart, 13));
  if (!wkRow) {
    if (!plan) return null;
    const src = sourceOf(person);
    const days = DAY_NAMES.map((_, i) => {
      const date = addDays(weekStart, i);
      const p = plannedFor(plan, date, meets);
      if (!p) return null;
      const type = normType(p.type);
      return { type, miles: type === 'Off' ? 0 : p.miles, detail: p.detail, notes: p.notes || '', shoes: p.shoes || '', week: p.week, plan_source: src };
    });
    return { days, plan_source: src, week_type: plannedFor(plan, weekStart, meets)?.week || '', target_miles: null, phase_id: null, notes: [], warnings: [] };
  }
  const fixedRows = ctx.fixed || await (async () => {
    const { results } = await db.prepare("SELECT * FROM athlete_plan_days WHERE athlete_id = ? AND date >= ? AND date <= ? AND cleared = 0 AND source = 'week' ORDER BY created_at").bind(person.id, weekStart, addDays(weekStart, 6)).all();
    return new Map(results.map((r) => [r.date, { type: r.type, miles: r.miles, session: parseJson(r.session, null), notes: r.notes }]));
  })();
  const raceAround = ctx.raceAround || await racingDays(db, person.id, addDays(weekStart, -1), addDays(weekStart, 7));
  const gen = generateWeek({
    template: templateFor(person, wkRow.target_miles), weekOf: weekStart, row: wkRow, raceDays: raceAround.filter((d) => weekStartOf(d) === weekStart), fixed: fixedRows,
    longRunDay: ctx.longRunDay || await longRunDayOf(db, person.id), fitness, neighbors: meetNeighbors(raceAround, weekStart),
  });
  const label = { build: 'Build week', cutback: 'Cutback week', race: 'Race week', taper: 'Taper', base: 'Base week' }[wkRow.week_type];
  return {
    days: gen.days.map((d) => ({ type: d.type, miles: d.miles, detail: d.detail, notes: d.notes, shoes: d.shoes, week: label, session: d.session || null, plan_source: 'athlete_week' })),
    plan_source: 'athlete_week', week_type: wkRow.week_type, target_miles: wkRow.target_miles, phase_id: wkRow.phase_id || null,
    notes: gen.notes, warnings: gen.warnings,
  };
}

// Every planned day from `from` to `to` with day overrides applied (no readiness adjustment): Map date -> { type, miles,
// detail, notes, plan_source }. For scoring runs against the plan.
export async function plannedDays(db, person, from, to) {
  const out = new Map();
  if (!from || !to) return out;
  const [weeks, changes] = await Promise.all([weekOverrides(db, person.id, weekStartOf(from), to), dayOverrides(db, person.id, from, to)]);
  for (let ws = weekStartOf(from); ws <= to; ws = addDays(ws, 7)) {
    const base = await baseWeek(db, person, ws, { row: weeks.get(ws) || null });
    for (let i = 0; i < 7; i++) {
      const date = addDays(ws, i);
      if (date < from || date > to) continue;
      const c = changes.get(date);
      const b = base?.days[i];
      if (c && c.source !== 'athlete') out.set(date, { type: c.type, miles: c.miles ?? 0, detail: String(c.miles ?? 0), notes: c.detail || '', plan_source: 'athlete_day' });
      else if (b) out.set(date, { type: b.type, miles: b.miles, detail: b.detail, notes: b.notes, plan_source: b.plan_source });
    }
  }
  return out;
}

// ------------------------------------------------------------------ what was actually run

export async function weekMilesDone(db, personId, weekStart) {
  const end = addDays(weekStart, 6);
  const [runs, manual] = await Promise.all([
    db.prepare("SELECT date, SUM(distance_mi) AS mi FROM workouts WHERE person_id = ? AND date >= ? AND date <= ? AND category != 'crosstrain' GROUP BY date").bind(personId, weekStart, end).all(),
    db.prepare('SELECT date, manual_miles AS mi FROM training_days WHERE person_id = ? AND date >= ? AND date <= ? AND manual_miles > 0').bind(personId, weekStart, end).all(),
  ]);
  const byDate = new Map(manual.results.map((r) => [r.date, r.mi]));
  runs.results.forEach((r) => byDate.set(r.date, r.mi));
  return round1([...byDate.values()].reduce((a, b) => a + (b || 0), 0));
}

// What the weekly guardrail measures against: the larger of the last completed week and the last 4 weeks' average.
export async function actualReference(db, personId, today = todayInTz()) {
  const thisWeek = weekStartOf(today);
  const weeks = [];
  for (let i = 1; i <= 4; i++) weeks.push(await weekMilesDone(db, personId, addDays(thisWeek, -7 * i)));
  const last = weeks[0];
  const avg4 = round1(weeks.reduce((a, b) => a + b, 0) / 4);
  const ran = weeks.filter((w) => w > 0).length;
  return { last_week: last, avg_4wk: avg4, reference: ran >= 2 ? Math.max(last, avg4) : null, weeks_with_runs: ran };
}

export async function longestRecent(db, personId, today = todayInTz()) {
  const row = await db.prepare("SELECT MAX(distance_mi) AS mi FROM workouts WHERE person_id = ? AND date >= ? AND date <= ? AND category != 'crosstrain'").bind(personId, addDays(today, -30), today).first();
  return row?.mi > 0 ? round1(row.mi) : null;
}

// ------------------------------------------------------------------ phases

export async function phasesOf(db, personId) {
  const { results } = await db.prepare('SELECT * FROM athlete_phases WHERE athlete_id = ? ORDER BY start_week').bind(personId).all();
  return results;
}
export const phaseAt = (phases, weekOf) => phases.find((p) => p.start_week <= weekOf && p.end_week >= weekOf) || null;

export function phaseView(p, today = todayInTz()) {
  if (!p) return null;
  const ws = weekStartOf(today);
  const total = Math.round((Date.parse(p.end_week) - Date.parse(p.start_week)) / (7 * 86400000)) + 1;
  const current = ws >= p.start_week && ws <= p.end_week;
  return {
    id: p.id, name: p.name, kind: p.kind, start_week: p.start_week, end_week: p.end_week, focus: p.focus || '', cutback_every_n_weeks: p.cutback_every_n_weeks ?? null, weeks: total,
    ...(current ? { week_n: Math.round((Date.parse(ws) - Date.parse(p.start_week)) / (7 * 86400000)) + 1, weeks_left: Math.round((Date.parse(p.end_week) - Date.parse(ws)) / (7 * 86400000)) + 1 } : {}),
    status: current ? 'current' : ws < p.start_week ? 'upcoming' : 'done',
  };
}

export async function setPhase(db, personId, actorId, a) {
  if (a.remove) {
    if (!a.id) throw new PlanError('Say which phase to remove (id from get_phases).');
    const r = await db.prepare('DELETE FROM athlete_phases WHERE id = ? AND athlete_id = ?').bind(String(a.id), personId).run();
    await db.prepare('UPDATE athlete_plan_weeks SET phase_id = NULL WHERE athlete_id = ? AND phase_id = ?').bind(personId, String(a.id)).run();
    return { removed: a.id, changed: r?.meta?.changes ?? undefined };
  }
  const name = String(a.name || '').trim().slice(0, 60);
  if (!name) throw new PlanError('Name the phase, like "Indoor build".');
  if (!PHASE_KINDS.includes(a.kind)) throw new PlanError(`kind must be one of: ${PHASE_KINDS.join(', ')}.`);
  if (!isDate(a.start_week) || !isDate(a.end_week)) throw new PlanError('start_week and end_week are dates (YYYY-MM-DD).');
  const start = weekStartOf(a.start_week), end = weekStartOf(a.end_week);
  if (end < start) throw new PlanError('end_week is before start_week.');
  if (end > addDays(start, 7 * 52)) throw new PlanError('A phase can be at most a year long.');
  const every = a.cutback_every_n_weeks === undefined || a.cutback_every_n_weeks === null ? null : Number(a.cutback_every_n_weeks);
  if (every !== null && !(Number.isInteger(every) && every >= 2 && every <= 6)) throw new PlanError('cutback_every_n_weeks is 2 to 6.');
  const others = (await phasesOf(db, personId)).filter((p) => p.id !== a.id);
  const clash = others.find((p) => p.start_week <= end && p.end_week >= start);
  if (clash) throw new PlanError(`That overlaps "${clash.name}" (${clash.start_week} to ${clash.end_week}). Change or remove that phase first.`);
  const id = a.id || newId('ph_');
  if (a.id) {
    const old = await db.prepare('SELECT id FROM athlete_phases WHERE id = ? AND athlete_id = ?').bind(id, personId).first();
    if (!old) throw new PlanError('No phase with that id. get_phases lists them.');
    await db.prepare('UPDATE athlete_phases SET name = ?, kind = ?, start_week = ?, end_week = ?, focus = ?, cutback_every_n_weeks = ? WHERE id = ? AND athlete_id = ?')
      .bind(name, a.kind, start, end, String(a.focus || '').slice(0, 300), every, id, personId).run();
  } else {
    await db.prepare('INSERT INTO athlete_phases (id, athlete_id, name, kind, start_week, end_week, focus, cutback_every_n_weeks, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, personId, name, a.kind, start, end, String(a.focus || '').slice(0, 300), every, actorId, Date.now()).run();
  }
  // Weeks already planned inside the phase belong to it.
  await db.prepare('UPDATE athlete_plan_weeks SET phase_id = ? WHERE athlete_id = ? AND week_of >= ? AND week_of <= ?').bind(id, personId, start, end).run();
  return { phase: phaseView({ id, name, kind: a.kind, start_week: start, end_week: end, focus: a.focus || '', cutback_every_n_weeks: every }) };
}

// ------------------------------------------------------------------ guardrails for weeks

// The proposed weeks (sorted), each { week_of, target_miles, week_type, days: [{ date, type, miles, meet? }] }, checked
// against what the athlete actually ran and the weeks around them. Returns { refusals, warnings, reference }.
export async function checkWeeks(db, person, proposals, { today = todayInTz(), phases } = {}) {
  const refusals = [], warnings = [];
  const ref = await actualReference(db, person.id, today);
  const longest = await longestRecent(db, person.id, today);
  phases = phases || await phasesOf(db, person.id);
  const thisWeek = weekStartOf(today);
  const first = proposals[0].week_of, last = proposals[proposals.length - 1].week_of;
  const existing = await weekOverrides(db, person.id, addDays(first, -7 * 8), addDays(last, 7 * 8));
  const proposed = new Map(proposals.map((p) => [p.week_of, p]));
  // A week's planned total and type, whatever layer it comes from.
  const planOf = async (ws) => {
    if (proposed.has(ws)) return { miles: proposed.get(ws).target_miles, type: proposed.get(ws).week_type };
    if (existing.has(ws)) return { miles: existing.get(ws).target_miles, type: existing.get(ws).week_type };
    const b = await baseWeek(db, person, ws, { row: null });
    return b ? { miles: round1(b.days.reduce((a, d) => a + (d?.miles || 0), 0)), type: /taper/i.test(b.week_type) ? 'taper' : /race/i.test(b.week_type) ? 'race' : null } : null;
  };
  const fallback = ref.reference ?? (await planOf(thisWeek))?.miles ?? null;
  // The reference for week ws: actual running for the first week to come, then the planned week before (cutback and
  // taper weeks skipped), never below what the athlete has actually been running.
  const referenceFor = async (ws) => {
    let prev = addDays(ws, -7);
    while (prev >= thisWeek) {
      const p = await planOf(prev);
      if (p && p.type !== 'cutback' && p.type !== 'taper') return Math.max(p.miles || 0, fallback || 0);
      prev = addDays(prev, -7);
    }
    return fallback;
  };
  // The longest single run planned in a week (proposed, or as planned now), for chaining the 110% cap.
  const longestPlanned = async (ws) => {
    if (proposed.has(ws)) return Math.max(0, ...(proposed.get(ws).days || []).map((d) => d.miles || 0));
    const b = await baseWeek(db, person, ws, { row: existing.get(ws) || null });
    return b ? Math.max(0, ...b.days.map((d) => d?.miles || 0)) : 0;
  };
  // The cap for runs in week ws: 110% of the longest run in the last 30 days, or of the longest run planned in the
  // weeks before it that haven't happened yet (up to four back), so a long run can build a little each week.
  const runCapFor = async (ws) => {
    let base = longest || 0;
    for (let prev = addDays(ws, -7), k = 0; prev >= thisWeek && k < 4; prev = addDays(prev, -7), k++) base = Math.max(base, await longestPlanned(prev));
    return base > 0 ? base : null;
  };
  for (const p of proposals) {
    const r = await referenceFor(p.week_of);
    if (r && p.week_type !== 'cutback' && p.week_type !== 'taper') {
      const over = p.target_miles / r - 1;
      const pct = Math.round(over * 100);
      if (over > 0.15 + 1e-9) refusals.push({ rule: 'weekly_jump', week_of: p.week_of, reason: `${p.target_miles} mi is ${pct}% over ${round1(r)} mi (${p.week_of <= addDays(thisWeek, 7) && r === fallback ? `what they've actually run: last week ${ref.last_week}, 4-week average ${ref.avg_4wk}` : 'the week before'}). Up to 10% is fine, 15% with a warning.` });
      else if (over > 0.10 + 1e-9) warnings.push({ rule: 'weekly_jump', week_of: p.week_of, reason: `${p.target_miles} mi is ${pct}% over ${round1(r)} mi. Allowed, but more than the usual 10%.` });
    }
    if (p.week_type === 'cutback') {
      // Measured against the build week it follows (or actual running when it's the next week).
      const r2 = await referenceFor(p.week_of);
      if (r2) {
        const drop = 1 - p.target_miles / r2;
        if (drop < 0.2 - 1e-9) refusals.push({ rule: 'cutback_depth', week_of: p.week_of, reason: `A cutback week should be 20-30% under the build (${round1(r2)} mi): ${round1(r2 * 0.7)}-${round1(r2 * 0.8)} mi, not ${p.target_miles}.` });
        else if (drop > 0.3 + 1e-9) warnings.push({ rule: 'cutback_depth', week_of: p.week_of, reason: `${p.target_miles} mi is ${Math.round(drop * 100)}% under the build: deeper than the usual 20-30%.` });
      }
    }
    // Build weeks in a row (build and base count; a cutback, taper or any week 20% lighter breaks the run).
    if (p.week_type === 'build' || p.week_type === 'base') {
      const every = phaseAt(phases, p.week_of)?.cutback_every_n_weeks || 4;
      let n = 1;
      for (let ws = addDays(p.week_of, -7); n <= every; ws = addDays(ws, -7)) {
        const w = proposed.get(ws) || existing.get(ws);
        if (!w || (w.week_type !== 'build' && w.week_type !== 'base')) break;
        n++;
      }
      if (n > every) refusals.push({ rule: 'cutback_required', week_of: p.week_of, reason: `That's ${n} build weeks in a row; plan a cutback week (20-30% lighter) at least every ${every}.` });
    }
    const cap = await runCapFor(p.week_of);
    for (const d of p.days || []) {
      if (cap && d.miles > cap * 1.1 + 0.05 && d.type !== 'Off') {
        const from = cap === longest ? `the longest run in the last 30 days (${cap} mi)` : `the longest run planned in the weeks before (${cap} mi)`;
        refusals.push({ rule: 'single_run_cap', week_of: p.week_of, date: d.date, reason: `${d.miles} mi on ${dayName(d.date)} is more than 110% of ${from}: ${round1(cap * 1.1)} at most.` });
      }
    }
    if (!longest && (p.days || []).some((d) => d.miles > 0)) warnings.push({ rule: 'single_run_cap', week_of: p.week_of, reason: 'No runs logged in the last 30 days, so single runs could not be checked against the longest recent run.' });
    // No back-to-back hard days, including across the weeks either side. Two meets in a row only warn: the
    // calendar has them already.
    const around = [];
    const prevWeek = proposed.get(addDays(p.week_of, -7));
    const before = prevWeek?.days?.[6] || (p.neighbors?.before ? { date: addDays(p.week_of, -1), type: p.neighbors.before, meet: p.neighbors.beforeMeet } : null);
    const nextWeek = proposed.get(addDays(p.week_of, 7));
    const after = nextWeek?.days?.[0] || (p.neighbors?.after ? { date: addDays(p.week_of, 7), type: p.neighbors.after, meet: p.neighbors.afterMeet } : null);
    if (before) around.push(before);
    around.push(...(p.days || []));
    if (after && !nextWeek) around.push(after);
    for (let i = 1; i < around.length; i++) {
      const a = around[i - 1], b = around[i];
      if (!HARD.has(a.type) || !HARD.has(b.type)) continue;
      if (a.date < p.week_of && prevWeek) continue; // that pair is the previous proposal's to report
      const msg = `${dayName(a.date)} ${a.date} (${a.type}) and ${dayName(b.date)} ${b.date} (${b.type}) are back to back.`;
      if (a.meet && b.meet) warnings.push({ rule: 'back_to_back_hard', week_of: p.week_of, reason: `Meets on ${a.date} and ${b.date}: race both only if the coach wants it.` });
      else refusals.push({ rule: 'back_to_back_hard', week_of: p.week_of, date: b.date, reason: `No hard days back to back: ${msg}` });
    }
  }
  return { refusals, warnings, reference: { ...ref, longest_30d: longest } };
}

export async function logOverrides(db, athleteId, actorId, reason, refusals) {
  if (!refusals.length) return [];
  const now = Date.now();
  await db.batch(refusals.map((r) => db.prepare('INSERT INTO plan_override_log (id, athlete_id, actor_id, rule, reason, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId('po_'), athleteId, actorId, r.rule, String(reason).slice(0, 300), r.week_of || r.date || '', String(r.reason).slice(0, 400), now)));
  return refusals.map((r) => ({ rule: r.rule, target: r.week_of || r.date || '', guardrail_said: r.reason }));
}

export async function recentOverrides(db, athleteId, days = 90) {
  const { results } = await db.prepare(
    `SELECT o.rule, o.reason, o.target, o.detail, o.created_at, o.actor_id, p.name AS actor FROM plan_override_log o LEFT JOIN people p ON p.id = o.actor_id
     WHERE o.athlete_id = ? AND o.created_at >= ? ORDER BY o.created_at DESC LIMIT 50`
  ).bind(athleteId, Date.now() - days * 86400000).all();
  return results.map((r) => ({ when: new Date(r.created_at).toISOString().slice(0, 10), by: r.actor_id === athleteId ? 'the athlete' : r.actor || 'a captain', rule: r.rule, for: r.target, reason: r.reason, guardrail_said: r.detail }));
}

// ------------------------------------------------------------------ setting weeks

// A week as sent (set_plan_week, or one of set_plan_block's weeks), checked. Throws PlanError on bad input.
export function cleanWeek(raw, today, label = 'week') {
  const week_of = String(raw.week_of || '');
  if (!isDate(week_of)) throw new PlanError(`${label}: week_of is a date (YYYY-MM-DD), the Monday the week starts.`);
  if (weekStartOf(week_of) !== week_of) throw new PlanError(`${label}: ${week_of} is a ${dayName(week_of)}; weeks start on Monday (${weekStartOf(week_of)}).`);
  if (week_of < weekStartOf(today)) throw new PlanError(`${label}: ${week_of} is in the past. Plan this week or later.`);
  if (week_of > addDays(today, HORIZON_DAYS)) throw new PlanError(`${label}: plans go up to 26 weeks out (${weekStartOf(addDays(today, HORIZON_DAYS))}).`);
  const target = Number(raw.target_miles);
  if (!(target >= 0 && target <= 150)) throw new PlanError(`${label}: target_miles is 0 to 150.`);
  if (!WEEK_TYPES.includes(raw.week_type)) throw new PlanError(`${label}: week_type is one of ${WEEK_TYPES.join(', ')}.`);
  const long_run_mi = raw.long_run_mi === undefined || raw.long_run_mi === null ? null : Number(raw.long_run_mi);
  if (long_run_mi !== null && !(long_run_mi > 0 && long_run_mi <= 30)) throw new PlanError(`${label}: long_run_mi is up to 30.`);
  const quality = raw.quality === undefined || raw.quality === null ? null : (Array.isArray(raw.quality) ? raw.quality : []).map((q, i) => {
    if (!DAY_NAMES.includes(q?.weekday)) throw new PlanError(`${label}: quality[${i}].weekday is a day name, like Thursday.`);
    return { weekday: q.weekday, session: q.session ? cleanSession(q.session) : null };
  });
  if (quality && new Set(quality.map((q) => q.weekday)).size !== quality.length) throw new PlanError(`${label}: a weekday is in quality twice.`);
  const days = raw.days === undefined || raw.days === null ? [] : (Array.isArray(raw.days) ? raw.days : []).map((d, i) => {
    const date = String(d?.date || '');
    if (!isDate(date) || weekStartOf(date) !== week_of) throw new PlanError(`${label}: days[${i}].date must be a date in the week of ${week_of}.`);
    if (!DAY_TYPES.includes(d.type) && !DAY_TYPES.includes(normType(d.type))) throw new PlanError(`${label}: days[${i}].type is one of ${DAY_TYPES.join(', ')}.`);
    const type = normType(d.type);
    const miles = type === 'Off' || type === 'Cross-train' ? 0 : Number(d.miles);
    if (type !== 'Off' && type !== 'Cross-train' && !(miles > 0 && miles <= 30)) throw new PlanError(`${label}: days[${i}] (${date}) needs miles, up to 30.`);
    return { date, type, miles: round1(miles), session: d.session ? cleanSession(d.session) : null, notes: String(d.notes || '').slice(0, 300) };
  });
  if (new Set(days.map((d) => d.date)).size !== days.length) throw new PlanError(`${label}: a date is in days twice.`);
  return { week_of, target_miles: round1(target), week_type: raw.week_type, long_run_mi, quality, days, phase_id: raw.phase_id ? String(raw.phase_id) : null, notes: String(raw.notes || '').slice(0, 300) };
}

// Plans weeks for one athlete: builds each week, checks the guardrails across all of them, and saves all or nothing.
//   weeks: cleaned weeks (cleanWeek); actorId: who is asking; opts: { override, reason, fitness, today }
// Returns { weeks: [{ week_of, target_miles, planned_miles, week_type, phase, days, notes }], warnings, overridden, reference }.
export async function savePlanWeeks(db, person, actorId, weeks, { override = false, reason = '', fitness = null, today = todayInTz() } = {}) {
  if (!reason || !String(reason).trim()) throw new PlanError('Give a reason for the change (it is saved with the plan).');
  weeks = [...weeks].sort((a, b) => a.week_of.localeCompare(b.week_of));
  for (let i = 1; i < weeks.length; i++) if (weeks[i].week_of === weeks[i - 1].week_of) throw new PlanError(`The week of ${weeks[i].week_of} is in the list twice.`);
  const phases = await phasesOf(db, person.id);
  for (const w of weeks) {
    if (w.phase_id && !phases.some((p) => p.id === w.phase_id)) throw new PlanError(`No phase with id ${w.phase_id}. set_phase makes one; get_phases lists them.`);
    if (!w.phase_id) w.phase_id = phaseAt(phases, w.week_of)?.id || null;
  }
  const longRunDay = await longRunDayOf(db, person.id);
  const first = weeks[0].week_of, last = addDays(weeks[weeks.length - 1].week_of, 6);
  const allMeets = await meetDates(db, person.id, addDays(first, -1), addDays(last, 7));
  const raceAll = new Set(await racingDays(db, person.id, addDays(first, -1), addDays(last, 1)));
  // The days on either side of the block, as planned now (for the back-to-back check).
  const neighborDay = async (date) => {
    const ws = weekStartOf(date);
    if (weeks.some((w) => w.week_of === ws)) return null;
    const b = await baseWeek(db, person, ws, { meets: allMeets });
    const ch = (await dayOverrides(db, person.id, date, date)).get(date);
    const t = ch && ch.source !== 'athlete' ? ch.type : b?.days[(new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7]?.type;
    return t || null;
  };
  const built = [];
  for (const w of weeks) {
    const fixed = new Map(w.days.map((d) => [d.date, d]));
    const raceDays = [...raceAll].filter((d) => weekStartOf(d) === w.week_of);
    const gen = generateWeek({ template: templateFor(person, w.target_miles), weekOf: w.week_of, row: w, raceDays, fixed, longRunDay, fitness, neighbors: meetNeighbors([...raceAll], w.week_of) });
    // For the guardrail: the days either side as they are planned now.
    const neighbors = { before: await neighborDay(addDays(w.week_of, -1)), after: await neighborDay(addDays(w.week_of, 7)) };
    neighbors.beforeMeet = raceAll.has(addDays(w.week_of, -1));
    neighbors.afterMeet = raceAll.has(addDays(w.week_of, 7));
    built.push({ ...w, neighbors, gen, check: { week_of: w.week_of, target_miles: w.target_miles, week_type: w.week_type, neighbors, days: gen.days.map((d) => ({ date: d.date, type: d.type, miles: d.miles, meet: raceDays.includes(d.date) })) } });
  }
  const { refusals, warnings, reference } = await checkWeeks(db, person, built.map((b) => b.check), { today, phases });
  if (refusals.length && !override) throw new PlanRefusal(refusals);
  const overridden = override ? await logOverrides(db, person.id, actorId, reason, refusals) : [];
  const now = Date.now();
  const stmts = [];
  for (const b of built) {
    stmts.push(db.prepare(
      `INSERT INTO athlete_plan_weeks (athlete_id, week_of, target_miles, week_type, phase_id, long_run_mi, quality, notes, created_by, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(athlete_id, week_of) DO UPDATE SET target_miles = excluded.target_miles, week_type = excluded.week_type, phase_id = excluded.phase_id,
         long_run_mi = excluded.long_run_mi, quality = excluded.quality, notes = excluded.notes, created_by = excluded.created_by, reason = excluded.reason, created_at = excluded.created_at`
    ).bind(person.id, b.week_of, b.target_miles, b.week_type, b.phase_id, b.long_run_mi, b.quality ? JSON.stringify(b.quality) : null, b.notes, actorId, String(reason).slice(0, 300), now));
    // A new week replaces the days given with the week before (other day changes stay on top).
    stmts.push(db.prepare("UPDATE athlete_plan_days SET cleared = 1 WHERE athlete_id = ? AND date >= ? AND date <= ? AND source = 'week' AND cleared = 0").bind(person.id, b.week_of, addDays(b.week_of, 6)));
    for (const d of b.days) {
      stmts.push(db.prepare("INSERT INTO athlete_plan_days (id, athlete_id, date, type, miles, session, notes, reason, source, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'week', ?, ?)")
        .bind(newId('pd_'), person.id, d.date, d.type, d.miles, d.session ? JSON.stringify(d.session) : null, d.notes, String(reason).slice(0, 300), actorId, now));
    }
  }
  await db.batch(stmts);
  // The current week can be set after some of its runs synced: grade those against the week as it is now.
  const firstWeek = built.map((b) => b.week_of).sort()[0];
  if (firstWeek && firstWeek <= today) await restampPlanned(db, person, firstWeek, addDays(built.map((b) => b.week_of).sort().pop(), 6), today);
  return {
    weeks: built.map((b) => ({
      week_of: b.week_of, target_miles: b.target_miles, planned_miles: b.gen.total, week_type: b.week_type,
      phase: phases.find((p) => p.id === b.phase_id)?.name || null, source: 'athlete_week',
      days: b.gen.days.map((d) => ({ date: d.date, day: d.day, type: d.type, miles: d.miles, ...(d.session ? { session: renderSession(d.session, fitness).text } : {}), ...(d.notes ? { notes: d.notes } : {}) })),
      ...(b.gen.notes.length ? { notes: b.gen.notes } : {}),
    })),
    warnings: [...warnings, ...built.flatMap((b) => b.gen.warnings.map((x) => ({ ...x, week_of: b.week_of })))],
    overridden,
    reference: { last_week_miles: reference.last_week, avg_4wk_miles: reference.avg_4wk, longest_run_30d: reference.longest_30d },
  };
}

// set_plan_block: consecutive weeks from start_week, each { target_miles, week_type, long_run_mi?, quality? }.
export function blockWeeks(startWeek, list, phaseId) {
  if (!Array.isArray(list) || !list.length || list.length > 26) throw new PlanError('weeks needs 1 to 26 weeks.');
  return list.map((w, i) => ({ ...w, week_of: addDays(startWeek, 7 * i), phase_id: w.phase_id || phaseId || null, days: w.days }));
}

export async function clearPlanWeek(db, personId, weekOf) {
  if (!isDate(weekOf)) throw new PlanError('week_of is a date (YYYY-MM-DD).');
  const ws = weekStartOf(weekOf), end = addDays(ws, 6);
  const had = await db.prepare('SELECT 1 FROM athlete_plan_weeks WHERE athlete_id = ? AND week_of = ?').bind(personId, ws).first();
  await db.batch([
    db.prepare('DELETE FROM athlete_plan_weeks WHERE athlete_id = ? AND week_of = ?').bind(personId, ws),
    db.prepare('UPDATE athlete_plan_days SET cleared = 1 WHERE athlete_id = ? AND date >= ? AND date <= ? AND cleared = 0').bind(personId, ws, end),
    db.prepare('UPDATE plan_changes SET cleared = 1 WHERE person_id = ? AND date >= ? AND date <= ? AND cleared = 0').bind(personId, ws, end),
  ]);
  await restampPlanned(db, personId, ws, end);
  return { cleared: ws, had_week_override: !!had };
}

// ------------------------------------------------------------------ reading weeks

// get_plan_weeks: per week, the target, what is planned, what was run (past and this week), type, phase and source.
export async function planWeeksView(db, person, { from, to, today = todayInTz(), fitness = null } = {}) {
  const ws0 = weekStartOf(from && isDate(from) ? from : addDays(today, -14));
  let ws1 = weekStartOf(to && isDate(to) ? to : addDays(today, 7 * 8));
  if (ws1 < ws0) throw new PlanError('to is before from.');
  if (ws1 > addDays(ws0, 7 * 30)) ws1 = addDays(ws0, 7 * 30);
  const [weeks, phases, changes] = await Promise.all([weekOverrides(db, person.id, ws0, ws1), phasesOf(db, person.id), dayOverrides(db, person.id, ws0, addDays(ws1, 6))]);
  // When no "to" was given, run on to the last planned week.
  const out = [];
  for (let ws = ws0; ws <= ws1; ws = addDays(ws, 7)) {
    const b = await baseWeek(db, person, ws, { row: weeks.get(ws) || null, fitness });
    const days = [];
    for (let i = 0; i < 7; i++) {
      const date = addDays(ws, i);
      const base = b?.days[i];
      const c = changes.get(date);
      if (c && c.source !== 'athlete') days.push({ date, type: c.type, miles: c.miles ?? 0, plan_source: 'athlete_day', ...(c.session ? { session: renderSession(c.session, fitness).text } : {}) });
      else if (base) days.push({ date, type: base.type, miles: base.miles, plan_source: base.plan_source, ...(base.session ? { session: renderSession(base.session, fitness).text } : {}), ...(base.notes && base.plan_source === 'athlete_week' ? { notes: base.notes } : {}) });
    }
    const phase = phaseAt(phases, ws);
    out.push({
      week_of: ws,
      target_miles: b?.target_miles ?? null,
      planned_miles: round1(days.reduce((a, d) => a + (d.miles || 0), 0)),
      actual_miles: ws <= weekStartOf(today) ? await weekMilesDone(db, person.id, ws) : null,
      week_type: b ? b.week_type : null,
      phase: phase ? phase.name : null,
      source: b ? b.plan_source : null,
      days_overridden: days.filter((d) => d.plan_source === 'athlete_day').length,
      days,
    });
  }
  return { weeks: out, order: 'athlete_day > athlete_week > team > plan' };
}
