// Curve Hover: one front door for whatever a runner has, from a single race time to a watch log with heart rate.
//   races only               the Kestrel Curve (src/curve.js), untouched
//   any runs                 half way between two answers: one curve fitted to every race and run together, and the set of trees that fits what this
//                            runner has (race or no race, heart rate or none)
//   a race and 1 or 2 runs   a fixed ramp from the race curve to that, so one jog cannot make the answer jump
// Heart rate reaches the curve only when there are few runs and no race, the one place it helped; the trees read it whenever it is there.
// Cadence, climb and weekly load are not used: on runners never seen, neither the trees nor the curve gained from them over what they do without (paper, 8.3). Weight is never asked for.
// Trained in research/curve (sense.py, hover.py); scripts/check-hover.mjs holds this file to Python's answers.
import { fitCurve, logTime, emgQuantile, lnNdtr, mills, sp, sig } from './curve.js';

const W = 20, HMAX = 170, CURVE_HR = 5, READ = [5000, 10000, 21097.5], L5 = Math.log(5000), HALF_YEAR = 0.309;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), num = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : NaN), has = (x) => !Number.isNaN(x);
const SURF = { xc: 0, track: 1, indoor: 2, road: 3 };
const ageOf = (r) => Math.max(1, r.days ?? 365), between = (x, a, b) => (x >= a && x <= b ? x : NaN); // days since a race; a reading outside what a heart can do is no reading
const min = (v) => (v.length ? Math.min(...v) : NaN), sorted = (v) => [...v].sort((a, b) => a - b);
function quantile(v, p) { if (!v.length) return NaN; const s = sorted(v), k = (s.length - 1) * p, i = Math.floor(k); return s[i] + (k - i) * ((s[i + 1] ?? s[i]) - s[i]); }
const median = (v) => quantile(v, 0.5);

/** Max heart rate from some runs: near the highest minute, never above what five minutes or the age (e) can support, since a strap that slips reads high. */
function topHr(runs, e) {
  const hi = (v) => (v.length >= 8 ? quantile(v, 0.98) : v.length ? Math.max(...v) : Infinity), a = runs.map((r) => between(num(r.hr_max) - 2, 90, 222)).filter(has), b = runs.map((r) => between(num(r.hr_5min), 90, 222)).filter(has);
  const v = Math.min(hi(a), 1.04 * hi(b));
  return v === Infinity ? e : Math.min(Math.max(v, a.length >= 8 ? 0.9 * e : e), e + 20);
}

/** Every race and run as clues { d, y (ln m, ln s), week, ago (years), race, f, hr }. Two for a run: its best stretch, and all of it when it was steady. */
function clues(races, runs, road, age) {
  const e = 208 - 0.7 * (35 + 10 * age), top = topHr(runs, e), out = [];
  const one = (days, m, sec, h, race, whole, run) => { const f = h / top, ok = has(h) && f > 0.5 && f < 1.05; out.push({ d: Math.log(m), y: Math.log(sec), week: Math.min(Math.floor((days + 7) / 14), W), ago: days / 365, race, hr: ok ? 1 : 0, f: ok ? f : 0, whole, run }); };
  races.forEach((r, i) => { const days = Math.min(ageOf(r), 14 * W) - 0.6 - 0.001 * i; if (ageOf(r) <= 730) one(days, r.m, r.sec * Math.exp(road('road', r.m) - road(r.surf, r.m)), NaN, 1, 1, -1); });
  runs.forEach((r, i) => {
    const days = r.days - 0.3 - 0.001 * (i % 100), el = num(r.elapsed), moving = has(el) ? r.sec / el : 1, whole = r.m >= 2500 && moving > 0.9;
    let b = r.best, bm = num(b?.m), bs = num(b?.sec), best = bm <= r.m * 1.02 && bm / bs >= 1.6 && bm / bs <= (bm < 3000 ? 7.1 : 6.5);
    if (!best && !whole) { b = r; bm = r.m; bs = r.sec; best = true; } // a short or stop-start run is its own best stretch
    if (days > 14 * W) return;
    if (best) one(days, bm, bs, between(num(b.hr), 80, 225), 0, 0, i);
    if (whole && (!best || r.m > 1.25 * bm)) one(days, r.m, r.sec, between(num(r.hr), 80, 215), 0, 1, i);
  });
  return out.sort((a, b) => a.ago - b.ago || a.whole - b.whole).sort((a, b) => b.race - a.race).slice(0, HMAX);
}

// ---- the trees: what they are told (research/curve/trees_gc.py feats), then the sum of their leaves. Four sets, one for each kind of runner; the one that fits answers ----
const FROM_BASE = [4, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 21, 23, 24, 25, 26, 27, 30, 31, 32];
function treesSay(w, cl, target, male, age) {
  const td = Math.log(target), q = (c) => c.y + 1.06 * (td - c.d), R = cl.filter((c) => c.race).map((c) => ({ q: q(c), at: c.ago * 365, d: c.d })).sort((a, b) => a.at - b.at), T = cl.filter((c) => !c.race).map((c) => ({ q: q(c), at: c.ago * 365, d: c.d, hr: c.hr, f: c.f }));
  const near = R.length ? R.reduce((a, b) => (Math.abs(b.d - td) < Math.abs(a.d - td) ? b : a)) : null, N = NaN, qs = (v) => v.map((x) => x.q), within = (v, k) => v.filter((x) => x.at <= k);
  const E = T.filter((x) => x.hr).map((x) => ({ q: x.q - 0.9 * (1 - x.f) - 0.02, at: x.at, f: x.f })), hard = within(E, 90).filter((x) => x.f > 0.84), then = R.length ? E.filter((x) => Math.abs(x.at - R[0].at) <= 35) : [], now = within(E, 35), r3 = qs(R.slice(0, 3));
  const F = [td, male, age, R.length, R[0]?.q ?? N, R[0]?.at ?? N, min(qs(R)), r3.length ? r3.reduce((a, b) => a + b, 0) / r3.length : N, near?.q ?? N, near ? Math.abs(near.d - td) : N,
    ...[21, 45, 90, 180, 280].map((k) => min(qs(within(T, k)))), quantile(qs(within(T, 90)), 0.1), median(qs(within(T, 45))), median(qs(within(T, 180))), T.length, T.length ? within(T, 28).length : N, T.length ? Math.max(...T.map((x) => x.d)) : N, min(qs(within(T, 90).filter((x) => x.d > Math.log(7500)))),
    T.length ? E.length : N, median(qs(within(E, 21))), median(qs(within(E, 45))), median(qs(within(E, 120))), median(qs(E)), E.length > 4 ? quantile(qs(E), 0.2) : N, median(within(E, 45).map((x) => x.f)), E.length ? Math.max(...E.map((x) => x.f)) : N,
    min(qs(hard)), median(qs(hard)), then.length && now.length ? R[0].q + median(qs(now)) - median(qs(then)) : N];
  const recent = min([...qs(R), ...qs(within(T, 90))]), all = min([...qs(R), ...qs(T)]), base = has(recent) ? recent : has(all) ? all : Math.log(0.33) + td;
  for (const k of FROM_BASE) F[k] -= base;
  while (F.length < w.features - 1) F.push(N); // the load and form columns the front door never fills
  F.push(base - td);
  let s = w.start;
  for (const t of w.trees) { let i = 0; while (t[i][0] >= 0) { const [k, at, missingLeft, l, r] = t[i], x = F[k]; i = (Number.isNaN(x) ? missingLeft : x <= at) ? l : r; } s += t[i][1]; }
  return base + s;
}

// ---- one fit for everything ----
function solve(A, b) { // symmetric positive definite: Cholesky
  const n = b.length, L = A.map((r) => Float64Array.from(r)), x = Float64Array.from(b);
  for (let j = 0; j < n; j++) { for (let k = 0; k < j; k++) for (let i = j; i < n; i++) L[i][j] -= L[i][k] * L[j][k]; const d = Math.sqrt(L[j][j]); for (let i = j; i < n; i++) L[i][j] /= d; }
  for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) x[i] -= L[i][k] * x[k]; x[i] /= L[i][i]; }
  for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) x[i] -= L[k][i] * x[k]; x[i] /= L[i][i]; }
  return x;
}
const layer = (l, x) => l.w.map((r, i) => r.reduce((s, v, j) => s + v * x[j], l.b[i])), silu = (v) => v.map((x) => x * sig(x));

/** The unknowns: the four curve numbers, how hard this runner trains, their heart rate offset and slope, and 20 two-week steps of fitness back from today. */
function fitAll(w, cl, male, age) {
  const Q = 7 + W, runs = cl.filter((c) => !c.race), lvl = (c) => c.y - 1.06 * (c.d - L5) - 7.2, v = sorted(runs.map(lvl)), med = v.length ? v[(v.length - 1) >> 1] : 0, fresh = runs.filter((c) => c.ago < 0.25).map(lvl), best = fresh.length ? Math.min(...fresh) : v[0];
  const mu = [...w.mu[male]]; mu[0] += w.age[0] * age + w.age[1] * age * age; while (mu.length < Q) mu.push(0);
  const o = cl.map((c) => {
    if (c.race) return { d: c.d, y: c.y, s: w.race[0], lam: 1 / w.race[1], shift: 0, k: 1, eps: 1e-12, F: c.week ? [[6 + c.week, 1]] : [] };
    const l = lvl(c), x = [c.f, c.hr, c.hr ? 5 * clamp(1 - c.f, 0, 0.5) : 0, c.d - L5, c.whole, 0, 0, 0, 0, 0, 0, 0, 0, clamp((l - med) * 5, -2, 2), clamp((l - best) * 5, -1, 3), med * 3, Math.log(runs.length + 1) / 4, Math.sqrt(c.ago)];
    const n = layer(w.net[2], silu(layer(w.net[1], silu(layer(w.net[0], x))))), h = c.hr, F = [[4, h ? w.both : 1]]; if (h) F.push([5, 1], [6, 0.8 - c.f]); if (c.week) F.push([6 + c.week, 1]);
    return { d: c.d, y: c.y, s: w.noise[h][0] * Math.exp(clamp(n[1], -2, 2)), lam: 1 / (w.noise[h][1] * Math.exp(clamp(n[2], -2, 2))), shift: (h ? w.gap[1] + w.gap[2] * (1 - c.f) : w.gap[0]) + 0.1 * Math.tanh(n[0]), k: w.weight[h], eps: runs.length > 2 ? w.wrong[h] : 1e-12, F }; // one or two clues cannot be outvoted
  });
  const P0 = Array.from({ length: Q }, () => new Float64Array(Q)); w.prec.forEach((r, i) => r.forEach((x, j) => { P0[i][j] = x; })); w.habits.forEach((s, i) => { P0[4 + i][4 + i] = 1 / s ** 2; });
  for (let i = 0; i < W; i++) { const iv = 1 / (w.walk[0] + (i ? 0 : w.walk[1])); P0[7 + i][7 + i] += iv; if (i) { P0[6 + i][6 + i] += iv; P0[6 + i][7 + i] -= iv; P0[7 + i][6 + i] -= iv; } }
  const parts = (x, lt0, fade) => {
    const P = P0.map((r) => Float64Array.from(r)), g = new Float64Array(Q), z = Array.from(x.slice(0, 4)), lt = [], hs = [], Fs = []; let cost = 0;
    for (let i = 0; i < Q; i++) { let e = 0; for (let j = 0; j < Q; j++) e += P0[i][j] * (x[j] - mu[j]); g[i] = -e; cost += 0.5 * (x[i] - mu[i]) * e; }
    o.forEach((c, n) => {
      const [l, J] = logTime(c.d, z, lt0?.[n]), F = [[0, J[0]], [1, J[1]], [2, J[2]], [3, J[3]], ...c.F]; let r = c.y - c.shift - l; for (const [i, a] of c.F) r -= a * x[i];
      const u = r / c.s - c.lam * c.s, M = mills(u); let sc = c.lam - M / c.s, h = Math.max(0, M * (u + M) / c.s ** 2);
      const nll = -(Math.log(c.lam) + 0.5 * (c.lam * c.s) ** 2 - c.lam * r + lnNdtr(u)); let use = c.k, tot = -nll;
      if (fade) { const good = Math.log1p(-c.eps) - Math.min(nll, 60), le = Math.log(c.eps), a = Math.max(good, le); tot = a + Math.log(Math.exp(good - a) + Math.exp(le - a)); use *= Math.exp(good - tot); }
      sc *= use; h *= use; cost -= tot * c.k; lt.push(l); hs.push(h); Fs.push(F);
      for (const [i, a] of F) { g[i] += sc * a; for (const [j, b] of F) P[i][j] += h * a * b; }
    });
    return { x, P, g, cost, lt, hs, Fs };
  };
  let c = { x: Float64Array.from(mu), lt: null };
  for (const fade of [false, true]) { // first everything is believed, so the answer does not depend on where the search starts; then a clue the others contradict loses its say
    c = parts(c.x, c.lt, fade);
    for (let it = 0; it < 60; it++) {
      const st = solve(c.P, c.g), big = Math.max(...st.map(Math.abs)), k = Math.max(1, big / 0.5); let a = 1, n = null, moved = 0;
      for (let h = 0; h < 8; h++, a /= 2) { const q = parts(c.x.map((v, i) => v + a * st[i] / k), c.lt, fade); if (q.cost <= c.cost + 1e-10) { n = q; moved = big / k; break; } }
      if (!n) break;
      c = n; if (moved < 1e-6) break;
    }
  }
  const st = solve(c.P, c.g); return { x: c.x.map((v, i) => v + st[i]), P: c.P, P0, o, hs: c.hs, Fs: c.Fs };
}

/**
 * Fit one runner. races: [{ m, sec, surf, days }]; runs: [{ m, sec, days, elapsed?, hr?, hr_max?, hr_5min?, best?: { m, sec, hr? } }], days before today.
 * race: the weights of the Kestrel Curve. null with nothing usable, else { predict(m, surf) -> { sec, lo, hi }, path, used, trusted(m) }.
 */
export function hover(w, race, { races = [], runs = [], male = 1, age = null }) {
  const g = male ? 1 : 0, road = (surf, m) => { const k = SURF[surf] ?? 1; return k === 1 ? 0 : race.off[k] + race.offd[k] * (Math.log(m) - L5); };
  const good = runs.filter((r) => r.m >= 800 && r.sec >= 180 && r.m / r.sec >= 1.6 && r.m / r.sec <= 6.4 && r.days >= 1), old = age ? clamp((age + HALF_YEAR - 35) / 10, -2.5, 3.5) : 0;
  const alone = fitCurve(race, races, male), cl = clues(races.filter((r) => r.m > 0 && r.sec > 0), good, road, old), n = new Set(cl.filter((c) => !c.race).map((c) => c.run)).size, raced = races.filter((r) => ageOf(r) <= 730).length;
  if (!n) return alone && { predict: (m, surf = 'track') => alone.predict(m, surf), path: 'race curve', used: { races: raced, runs: 0 }, trusted: () => null };
  const near = cl.some((c) => c.race), withHr = new Set(cl.filter((c) => c.hr).map((c) => c.run)).size, inCurve = withHr > 0 && !near && n <= CURVE_HR, part = alone ? Math.min(1, n / 3) : 1;
  const f = fitAll(w.fit, inCurve ? cl : cl.map((c) => ({ ...c, hr: 0, f: 0 })), g, old), z = Array.from(f.x.slice(0, 4)), noise = (s2, p) => emgQuantile(p, Math.sqrt(w.fit.target[0] ** 2 + s2), 1 / w.fit.target[1]);
  const at = (m) => { const [lt, J] = logTime(Math.log(m), z), j = new Float64Array(7 + W); j.set(J); const v = solve(f.P, j); return { lt, v, var: J.reduce((a, x, i) => a + x * v[i], 0) }; };
  const trees = w.trees[(near ? 'race' : 'no race') + (withHr ? ', heart rate' : '')], steps = READ.map((m) => { const c = at(m); return treesSay(trees, cl, m, g, old) - c.lt - noise(c.var, 0.5); });
  // from the curve to the trees at this distance: read off between 5 km, 10 km and the half, level outside, so the curve keeps its shape where the trees were never taught
  const step = (m) => { const k = m <= READ[0] ? 0 : m >= READ[2] ? 2 : m < READ[1] ? 0 : 1; if (m <= READ[0] || m >= READ[2]) return steps[k]; const u = Math.log(m / READ[k]) / Math.log(READ[k + 1] / READ[k]); return steps[k] + u * (steps[k + 1] - steps[k]); };
  return {
    predict: (m, surf = 'track') => {
      const c = at(m), move = c.lt + road(surf, m) - road('road', m) + 0.5 * step(m), a = part < 1 ? alone.predict(m, surf) : null;
      const [sec, lo, hi] = [0.5, 0.1, 0.9].map((p, i) => { const x = move + noise(c.var, p); return Math.exp(a ? part * x + (1 - part) * Math.log([a.sec, a.lo, a.hi][i]) : x); }); return { sec, lo, hi };
    },
    path: (near ? 'runs and races' : 'runs') + (part < 1 ? ` (${Math.round(part * 100)}%), the rest race curve` : ''),
    used: { races: raced, runs: n, runs_with_heart_rate: withHr, heart_rate_read_by: !withHr ? 'nothing' : inCurve ? 'the curve and the trees' : 'the trees' },
    /** How hard each source pulls on the answer at m: how far it moves when that source's times move by 1%, as shares that add up to 1. */
    trusted: (m) => {
      const { v } = at(m), t = { races: 0, runs: 0, average: 0 };
      f.o.forEach((c, i) => { let e = 0; for (const [k, a] of f.Fs[i]) e += a * v[k]; t[c.F.some(([k]) => k === 4) ? 'runs' : 'races'] += Math.abs(f.hs[i] * e); });
      for (let k = 0; k < v.length; k++) t.average += f.P0[0][k] * v[k];
      t.average = Math.abs(t.average);
      const sum = t.races + t.runs + t.average, h = part / 2 / sum; return { curve: 1 - part, races: h * t.races, runs: h * t.runs, trees: part / 2, average: h * t.average };
    },
  };
}

// ---- checking a file: every number present, finite and the right shape, and trees that can only be walked downwards ----
const fin = (x) => typeof x === 'number' && Number.isFinite(x), vec = (v, n, ok = fin) => Array.isArray(v) && v.length === n && v.every(ok), mat = (m, r, c) => Array.isArray(m) && m.length === r && m.every((x) => vec(x, c)), pos = (x) => fin(x) && x > 0, part = (x) => fin(x) && x > 0 && x < 1;
const KINDS = ['no race', 'no race, heart rate', 'race', 'race, heart rate'];
/** What is wrong with the weights of a `curve-hover` file, or null. */
export function hoverProblem(w) {
  const f = w.fit;
  if (!f || !mat(f.mu, 2, 4) || !vec(f.age, 2) || !mat(f.prec, 4, 4)) return 'weights.fit: mu (2 x 4), age (2) and prec (4 x 4)';
  if (f.mu.some((r) => r[0] < 0 || r[0] > 2.2 || Math.abs(r[1]) > 4 || r[2] < 0 || r[2] > 8.5) || f.age.some((x) => Math.abs(x) > 1)) return 'weights.fit.mu or age: not a running curve';
  if (f.prec.some((r, i) => !(r[i] > 0) || r.some((x, j) => Math.abs(x - f.prec[j][i]) > 1e-5 || Math.abs(x) > 1e6))) return 'weights.fit.prec must be symmetric with a positive diagonal';
  if (!vec(f.habits, 3, pos) || !vec(f.walk, 2, pos) || !vec(f.gap, 3, pos) || !mat(f.noise, 2, 2) || !f.noise.flat().every(pos)) return 'weights.fit: habits, walk, gap and noise must be above 0';
  if (![f.race, f.target].every((v) => vec(v, 2, pos) && v.every((x) => x <= 0.5)) || !vec(f.weight, 2, part) || !vec(f.wrong, 2, part) || !part(f.both)) return 'weights.fit: race, target, weight, wrong or both is out of range';
  if (!(Array.isArray(f.net) && f.net.length === 3 && [[18, 24], [24, 24], [24, 3]].every(([i, o], k) => mat(f.net[k]?.w, o, i) && vec(f.net[k].b, o)))) return 'weights.fit.net: layers of 18 to 24, 24 to 24 and 24 to 3';
  if (!w.trees || Object.keys(w.trees).sort().join() !== [...KINDS].sort().join()) return `weights.trees: one set each for ${KINDS.join('; ')}`;
  for (const t of Object.values(w.trees)) {
    if (!t || t.features !== 58 || !fin(t.start) || !Array.isArray(t.trees) || !t.trees.length || t.trees.length > 1000) return 'weights.trees: 1 to 1000 trees over 58 features in each set';
    for (const q of t.trees) if (!Array.isArray(q) || !q.length || q.length > 255 || !q.every((n, i) => (vec(n, 2) && n[0] === -1) || (vec(n, 5) && Number.isInteger(n[0]) && n[0] >= 0 && n[0] < 58 && [n[3], n[4]].every((k) => Number.isInteger(k) && k > i && k < q.length)))) return 'weights.trees: every node is [-1, value] or [feature, threshold, missing left, left, right], and points to later nodes';
  }
  return null;
}
