// A runner's own log in the shape Curve Hover reads (src/hover.js): races { m, sec, surf, days } and runs { m, sec, days, elapsed, hr, hr_max, hr_5min, best }.
const MILE = 1609.344, DAYS = 330;
const daysAgo = (date, today) => Math.round((Date.parse(today) - Date.parse(date)) / 864e5);
const lapsOf = (w) => { try { const l = JSON.parse(w.laps || '[]'); return Array.isArray(l) ? l.filter((x) => x?.m > 0 && x?.s > 0).slice(0, 60) : []; } catch { return []; } };

/** The fastest stretch of whole laps of 1 km or more, on a common scale, with its heart rate when every lap has one. */
export function bestStretch(laps) {
  let best = null, score = Infinity;
  for (let i = 0; i < laps.length; i++) for (let j = i, m = 0, s = 0, h = 0; j < laps.length; j++) {
    m += laps[j].m; s += laps[j].s; h += laps[j].hr > 0 ? laps[j].hr * laps[j].s : NaN;
    if (m < 1000 || m / s > 7) continue;
    const q = Math.log(s) - 1.06 * Math.log(m); if (q < score) { score = q; best = { m, sec: s, ...(h > 0 ? { hr: h / s } : {}) }; }
  }
  return best;
}

/** workouts: rows of the workouts table. prs: [{ m, sec, surf, days }] with a date. A race that is also a PR counts once. */
export function hoverLog(workouts, prs, today) {
  const races = [...prs], runs = [];
  for (const w of workouts) {
    const m = w.distance_mi * MILE, sec = w.moving_sec, days = daysAgo(w.date, today);
    if (!(m > 0 && sec > 0) || w.category === 'crosstrain') continue;
    if (w.category === 'race') { // gun to finish, unless the watch was left running
      const t = w.elapsed_sec && w.elapsed_sec <= sec * 1.05 ? w.elapsed_sec : sec, surf = w.surface === 'track' ? 'track' : w.course || w.course_id ? 'xc' : 'road';
      if (days >= 1 && m >= 400 && !prs.some((p) => p.days === days && Math.abs(p.m / m - 1) < 0.05)) races.push({ m, sec: t, surf, days });
      continue;
    }
    if (days < 1 || days > DAYS) continue;
    const laps = lapsOf(w), long = laps.filter((l) => l.s >= 240 && l.hr > 0).map((l) => l.hr);
    runs.push({ m, sec, days, elapsed: w.elapsed_sec || undefined, hr: w.avg_hr || undefined, hr_max: w.max_hr || undefined, hr_5min: long.length ? Math.max(...long) : undefined, best: bestStretch(laps) || undefined });
  }
  return { races, runs };
}
