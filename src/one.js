// Kestrel One. The encoder never receives a query distance, finish time or target event.
// Two frozen encoders supply evidence. One bounded update changes the runner's level
// and endurance, and the same state answers every distance on a given surface.
import { fitCurve, loadCurve, logTime, curveProblem, describe } from './curve.js';

const clip = (x, lo = -3, hi = 3) => Math.max(lo, Math.min(x, hi));
const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
const time = (z, m) => logTime(Math.log(m), z)[0];
const usable = (r) => Number.isFinite(r?.m) && Number.isFinite(r.sec) && r.m >= 400 && r.m <= 100000 && r.m / r.sec >= 1 && r.m / r.sec < 10;
const compare = (a, b) => a.days - b.days || a.m - b.m || a.sec - b.sec;

// Frozen reference knots in metres and seconds. A score of 900
// matches the reference speed at that duration. A pace measurement, not perceived effort.
const knots = [[800,100.91],[1500,206],[3000,437.55],[5000,755.36],[10000,1571],[21097.5,3402],[42195,7235]]
  .map(([d,t]) => [Math.log(t), Math.log(d / t)]);
export function demand(m, sec, climb = 0) {
  if (!(m > 0 && sec > 0 && Number.isFinite(m + sec + climb))) return null;
  const t = Math.log(sec);
  let i = 1;
  while (i < knots.length - 1 && t > knots[i][0]) i++;
  const [a, v] = knots[i - 1], [b, w] = knots[i];
  const ref = v + (w - v) * clip((t - a) / (b - a), 0, 1);
  return 900 * (m / sec) * (1 + 1.7 * clip(climb / m, 0, .08)) / Math.exp(ref);
}

function daily(runs) {
  const days = new Map();
  for (const r of runs) {
    if (r.days > 182) continue;
    const day = days.get(r.days) || { ago: r.days, km: 0, min: 0 };
    day.km += r.m / 1000;
    day.min += r.sec / 60;
    days.set(r.days, day);
  }
  return [...days.values()];
}

// Keep inference and feature extraction for training on exactly the same code path.
export function encodeOne(w, { races = [], runs = [], male, ageGroup = 3 }) {
  if (![0,1].includes(male)) throw new TypeError('Use fitOne for an unspecified sex');
  const rs = races.filter((r) => usable(r) && !r.steeple && (r.days == null || Number.isInteger(r.days) && r.days >= 1 && r.days <= 730))
    .map((r) => ({ ...r, days: r.days ?? 365 })).sort(compare);
  const logged = runs.filter((r) => Number.isFinite(r?.m) && r.m > 0 && Number.isFinite(r.sec) && r.sec > 0
    && r.type !== 'cross-train' && Number.isInteger(r.days) && r.days >= 1 && r.days <= 280)
    .sort(compare);
  const history = logged.filter((r) => usable(r) && r.m / r.sec < 6.6);
  // A load-only forecast must combine doubles before filtering pace, just like the app.
  const days = daily(rs.length ? history : logged);
  const age = [0,1,2,3].includes(ageGroup) ? ageGroup : 3;
  const load = loadCurve(w.load, days, male, age, Math.max(112, ...days.map((d) => d.ago)));
  const race = fitCurve(w.race, rs, male);
  if (!race && !load) return null;
  const base = race || load;
  const z = base.z;
  const used = { races: rs.length, runs: race ? history.length : logged.filter((r) => r.days <= 182).length, load: !!load };
  // No race: the load posterior supplies all four coordinates. Keep its race-day
  // adjustment fixed in log time, so the marathon reproduces the frozen GRU estimate.
  if (!race) return { base, used, z, shift: Math.log(load.sec) - time(z, 42195), load };
  const shift = Math.log(race.predict(5000, 'road').sec) - time(z, 5000);
  const gap = rs[0].days, pace = time(z, 5000) + shift;
  const residual = (r) => time(z, r.m) + shift - Math.log(r.sec);
  const recent = history.filter((r) => r.days <= 90);
  const support = Math.min(1, new Set(recent.map((r) => r.days)).size / 12);
  const efforts = history.map((r) => {
    const split = usable(r.best) && r.best.m >= 1000 && r.best.m < .8 * r.m && r.best.sec < r.sec && r.best.m / r.best.sec <= 7;
    const score = (a) => Math.log(demand(a.m, a.sec) / demand(5000, Math.exp(pace)));
    return { days: r.days, whole: residual(r), best: Math.max(score(r), split ? score(r.best) : -Infinity) };
  });
  const window = (start, width) => efforts.filter((q) => q.days > start && q.days <= start + width);
  const top = (set, key, n = 1, fill = -.12) => set.length ? mean(set.map((q) => q[key]).sort((a, b) => b - a).slice(0, n)) : fill;
  const last = window(0,42), earlier = window(gap,42), before = window(42,48);
  const best = top(last,'best'), best3 = top(last,'best',3);
  const volume = (start, width) => Math.log(1 + history.reduce((s, r) =>
    s + (r.days > start ? r.m / 1000 * Math.exp(-(r.days - start) / width) : 0), 0) * 7 / width);
  const v = volume(0,42);
  const raceGaps = rs.map(residual);
  // The logged evidence enters gradually. A single jog cannot turn on a full-strength
  // correction. Race history is represented separately so an empty log means "unknown".
  const context = [
    (pace - Math.log(1300)) * 4, z[3] + 1, Math.log(rs.length), Math.log1p(gap / 30) - 1,
    Math.log(Math.min(...rs.map((r) => r.m)) / 5000), Math.log(Math.max(...rs.map((r) => r.m)) / 10000),
    Math.max(...raceGaps) * 15, mean(raceGaps) * 15, raceGaps[0] * 15, male,
  ];
  const training = [
    1, (best + .06) * 10, (best3 + .08) * 10, (top(last,'whole') + .1) * 10,
    (top(window(0,14),'best',1,best) - best) * 10, (top(before,'best',3,best3) - best3) * 10,
    (top(earlier,'best',3,best3) - best3) * 10, (top(last,'whole',42,-.2) + .2) * 8,
    v - 3.6, v - volume(gap,42), volume(0,7) - v, Math.max(0,...recent.map((r) => r.m)) / 15000 - 1,
    Number(!!load), load ? (load.z[0] - z[0]) * 8 : 0, load ? (load.z[3] - z[3]) : 0,
    load ? (time(z,42195) + shift - Math.log(load.sec)) * 8 : 0,
  ];
  const features = [...context.map((x) => clip(x)), ...training.map((x) => support * clip(x))];
  const road = rs.filter((r) => r.surf === 'road').length / rs.length;
  return { base, z, used, shift, features, gate: Math.max(road, support), load };
}

export function oneState(input, heads) {
  const { z, features, gate } = input;
  if (!gate) return z;
  const out = heads.map((net) => net.reduce((x,layer) => layer.w.map((row,i) =>
    Math.tanh(row.reduce((sum,v,j) => sum + v * x[j], layer.b[i]))), features));
  const state = [...z];
  state[0] += gate * .12 * mean(out.map((x) => x[0]));
  state[3] += gate * 1.6 * mean(out.map((x) => x[1]));
  return state;
}

// The race-day multiplier is held constant across distance. Ranges use the frozen
// posterior's relative widths and are provisional until checked on new athletes.
export function fitOne(w, log = {}) {
  if (![0,1].includes(log.male)) {
    const a = fitOne(w, { ...log, male: 0 }), b = fitOne(w, { ...log, male: 1 });
    if (!a || !b) return null;
    return { used: a.used, predict(m, surf) {
      const x = a.predict(m, surf), y = b.predict(m, surf);
      return x && y ? { sec: Math.sqrt(x.sec * y.sec), lo: Math.min(x.lo, y.lo), hi: Math.max(x.hi, y.hi) } : null;
    } };
  }
  const input = encodeOne(w, log);
  if (!input) return null;
  const z = oneState(input, w.heads), { base, used } = input;
  const shifts = new Map([['road', input.shift]]);
  const predict = (m, surf = 'road') => {
    if (!Number.isFinite(m) || !(m >= 400 && m <= 45000) || !['road','track','indoor','xc'].includes(surf)) return null;
    const ref = base.predict ? base.predict(m, surf) : base;
    if (base.predict && !shifts.has(surf)) shifts.set(surf, Math.log(base.predict(5000, surf).sec) - time(base.z,5000));
    const shift = shifts.get(surf) ?? input.shift;
    const sec = Math.exp(time(z,m) + shift);
    const lo = sec * ref.lo / ref.sec, hi = sec * ref.hi / ref.sec;
    if (!(lo > 0 && lo <= sec && sec <= 86400 && hi >= sec && Number.isFinite(hi))) return null;
    return { sec, lo, hi };
  };
  return { z, P: base.P, used, predict };
}

// Fit once, then read the requested event and the whole curve on the same surface.
export function oneForecast(weights, log, event, sex) {
  const male = sex === 'm' ? 1 : sex === 'f' ? 0 : undefined;
  const fit = fitOne(weights, { ...log, male });
  const prediction = fit?.predict(event.m, event.surf);
  if (!prediction) return null;
  const distances = [...new Set([800, 1000, 1500, 1609.344, 3000, 5000, 10000, 21097.5, 42195, event.m])];
  const line = [];
  for (const m of distances.sort((a, b) => a - b)) {
    const r = m === event.m ? prediction : fit.predict(m, event.surf);
    if (r) line.push([m, r.sec, r.lo, r.hi]);
  }
  const curve = { line, surface: event.surf, provisional: true };
  if (fit.z) {
    const { cs, vmax, dprime, e } = describe(fit.z, fit.P);
    if ([cs, vmax, dprime, e].every(Number.isFinite)) Object.assign(curve, { cs, vmax, dprime, e });
  }
  return { prediction, curve, used: fit.used };
}

// Validate both embedded encoders and the exact shapes consumed by oneState.
export function oneProblem(w) {
  for (const [key, kind] of [['race', 'speed-curve'], ['load', 'load-curve']]) {
    const enc = w?.[key];
    if (enc?.mu?.[0]?.length !== 4) return `weights.${key} needs four curve coordinates`;
    const problem = curveProblem(kind, enc);
    if (problem) return `${key}: ${problem}`;
  }
  const vector = (a, n) => Array.isArray(a) && a.length === n && a.every((v) => Number.isFinite(v) && Math.abs(v) <= 100);
  const layer = (l, n, m) => vector(l?.b, m) && Array.isArray(l.w) && l.w.length === m && l.w.every((r) => vector(r, n));
  if (!Array.isArray(w.heads) || w.heads.length !== 3 || !w.heads.every((h) =>
    Array.isArray(h) && h.length === 2 && layer(h[0], 26, 24) && layer(h[1], 24, 2))) {
    return 'weights.heads needs three 26 → 24 → 2 networks with finite weights and biases from −100 to 100';
  }
  return null;
}
