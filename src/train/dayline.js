// The day's one-line summary, written again from the runs now on the day. Shared by the worker (a run added, deleted or
// edited by hand) and the sync (runs that arrive on a day that already had some: its line was written from fewer runs,
// "Recovery run, 1.6 mi" over a day that is now a workout with its warm-up and cool-down).
import { getDays, saveDay } from './log.js';
import { maxHrFor, vo2rFor } from './coach.js';
import { activityFacts, templateDayLine } from './runfacts.js';
import { paceStructure } from './grade.js';

// One session's facts (the same ones a sync works out), from its runs as stored.
export async function sessionFacts(db, personId, sess) {
  const ctx = { maxHr: await maxHrFor(db, personId), vo2r: await vo2rFor(db, personId) };
  return (sess.activities || []).map((a) => activityFacts({
    id: a.id, name: a.name, type: a.category === 'crosstrain' ? '' : 'Run', category: a.category, miles: a.miles, sec: a.moving_sec,
    avg_hr: a.avg_hr, max_hr: a.max_hr, elev_ft: a.elev_ft, laps: a.laps, track: a.track,
    paceInfo: paceStructure({ distance_mi: a.miles, moving_sec: a.moving_sec, avg_hr: a.avg_hr, laps: a.laps, elev_gain_ft: a.elev_ft, name: a.name }, ctx),
  }, ctx));
}

// Only a day that has a line gets a new one (a day without one is left for Kestrel AI or the runner to write).
// Returns the line written, or null when nothing changed.
export async function refreshDayLine(db, personId, date) {
  const day = (await getDays(db, personId, date, date))[0];
  if (!day?.day_line) return null;
  const all = [];
  for (const s of (day.sessions || []).filter((x) => x.main_id && !x.manual)) all.push({ main_id: String(s.main_id), facts: await sessionFacts(db, personId, s) });
  const line = (all.length && templateDayLine(all)) || '';
  if (line === day.day_line) return null;
  await saveDay(db, personId, date, { day_line: line });
  return line;
}
