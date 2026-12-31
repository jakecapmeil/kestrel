// Kestrel Curve: a runner's speed-duration curve from their races, and from their training load for the marathon.
// It finds four numbers, top speed, critical speed (CS), D' and an endurance fade E, each with an error, and reads every
// race time off one curve, so a longer race can never come out at a faster pace. Trained in research/curve; the curve is the
// omni-domain power-duration model (Puchowicz et al. 2020) moved to running speed. The numbers describe the curve that
// fits, they are not lab measurements. Every clue (a race, a training day, weeks of load) adds a Gaussian factor to the
// same estimate: with no training data it is the race estimate, with no races it is the average runner and a wide range.
const TSTAR = 1800, EMAX = 0.2, KN = 8, L2PI = Math.log(2 * Math.PI);
export const sp = (x) => (x > 30 ? x : Math.log1p(Math.exp(x)));
export const sig = (x) => 1 / (1 + Math.exp(-x));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---- the race likelihood: fitness plus noise plus a slowdown that is never negative ----
export function lnNdtr(u) { // ln of the normal CDF (Numerical Recipes erfc in log form: no underflow)
  const z = Math.abs(u) / Math.SQRT2, t = 1 / (1 + 0.5 * z);
  const le = Math.log(t) - z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
  return u < 0 ? le - Math.LN2 : Math.log1p(-0.5 * Math.exp(le));
}
export const mills = (u) => Math.exp(-0.5 * u * u - 0.5 * L2PI - lnNdtr(u));
const emgCdf = (r, s, lam) => Math.exp(lnNdtr(r / s)) - Math.exp(0.5 * (lam * s) ** 2 - lam * r + lnNdtr(r / s - lam * s));
export function emgQuantile(q, s, lam) {
  let lo = -8 * s, hi = 8 * s + 12 / lam;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (emgCdf(m, s, lam) < q) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

// ---- the curve: metres covered in t seconds, its slope in t and its gradient in z ----
function dist(t, z) {
  const cs = Math.exp(z[0]), dv = cs * Math.exp(z[1]), dp = Math.exp(z[2]), ex = Math.exp(-t * dv / dp);
  let D = cs * t + dp * (1 - ex), Dt = cs + dv * ex;
  const g = [cs * t + t * ex * dv, t * ex * dv, dp * (1 - ex) - t * dv * ex];
  if (z.length > 3) {
    const s = sig(z[3]), e = cs * EMAX * s, u = KN * Math.log(t / TSTAR), on = sig(u), lg = sp(u) / KN; // the fade starts smoothly around 30 min
    D -= e * t * lg; Dt -= e * (lg + on); g[0] -= e * t * lg; g.push(-e * (1 - s) * t * lg);
  }
  return [D, Dt, g];
}
/** ln seconds for ln metres on curve z, and its gradient in z. */
export function logTime(logd, z, lt0) {
  const c = logd - z[0], d = Math.exp(logd); let lo = c - 3, hi = c + 1.5, lt = lt0 ?? c;
  for (let i = 0; i < 40; i++) { // Newton, kept inside a shrinking bracket
    const t = Math.exp(lt), [D, Dt] = dist(t, z), e = Math.log(Math.max(D, 1e-9)) - logd;
    if (e > 0) hi = lt; else lo = lt;
    let n = lt - e * D / (t * Dt); if (!(n >= lo && n <= hi)) n = (lo + hi) / 2;
    const step = Math.abs(n - lt); lt = n; if (step < 1e-9) break;
  }
  let t = Math.exp(lt), [D, Dt, g] = dist(t, z); lt -= (D - d) / (t * Dt); t = Math.exp(lt); [D, Dt, g] = dist(t, z);
  return [lt, g.map((x) => -x / (t * Dt))];
}

// ---- small linear algebra (p is 3 or 4) ----
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = i + 1; j < n; j++) { const f = M[j][i] / M[i][i]; for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k]; }
  }
  const x = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k]; x[i] = s / M[i][i]; }
  return x;
}
const inverse = (A) => { const n = A.length, c = A.map((_, j) => solve(A, A.map((__, i) => (i === j ? 1 : 0)))); return A.map((_, i) => Array.from({ length: n }, (__, j) => c[j][i])); };
const quad = (P, J) => { const x = solve(P, J); return J.reduce((a, v, i) => a + v * x[i], 0); };

/**
 * Add up the evidence: prior (mu, P0), one factor for each result {d, y, s, lam, bias}, and an optional factor {P, h} from another encoder.
 * Newton steps to the best-fitting curve, each kept only if the fit improves (halved otherwise). Past `reach` prior spreads the average
 * runner's pull stops growing. A slow race's pull is capped too, so without this every 5K slower than about 41 minutes read the same.
 */
function fit(mu, P0, rs, extra, iters = 25, reach = Infinity) {
  const p = mu.length;
  const parts = (z, lt0) => {
    const P = P0.map((r) => [...r]), dz = z.map((v, i) => v - mu[i]), g = P0.map((r) => -r.reduce((a, v, j) => a + v * dz[j], 0)), lt = [];
    let o = -0.5 * g.reduce((a, v, i) => a + v * dz[i], 0);
    const far = Math.sqrt(Math.max(0, 2 * o));
    if (far > reach) {
      const w = reach / far; o = reach * far - 0.5 * reach ** 2;
      for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) P[i][j] = w * P0[i][j] - 0.98 * w / far ** 2 * g[i] * g[j];
      for (let i = 0; i < p; i++) g[i] *= w;
    }
    rs.forEach((q, k) => {
      const [l, J] = logTime(q.d, z, lt0?.[k]); lt.push(l);
      const r = q.y - q.bias - l, u = r / q.s - q.lam * q.s, M = mills(u), sc = q.lam - M / q.s, h = Math.max(0, M * (u + M) / q.s ** 2);
      o -= Math.log(q.lam) + 0.5 * (q.lam * q.s) ** 2 - q.lam * r + lnNdtr(u);
      for (let i = 0; i < p; i++) { g[i] += sc * J[i]; for (let j = 0; j < p; j++) P[i][j] += h * J[i] * J[j]; }
    });
    if (extra) for (let i = 0; i < p; i++) {
      let e = 0; for (let j = 0; j < p; j++) { P[i][j] += extra.P[i][j]; e += extra.P[i][j] * dz[j]; }
      g[i] += extra.h[i] - e; o += dz[i] * (0.5 * e - extra.h[i]);
    }
    return { z, P, g, o, lt };
  };
  let c = parts([...mu]);
  for (let it = 0; it < iters; it++) {
    const st = solve(c.P, c.g), big = Math.max(...st.map(Math.abs)), k = Math.max(1, big / 0.5); let a = 1, n = null;
    for (let h = 0; h < 10; h++, a /= 2) { const q = parts(c.z.map((v, i) => v + a * st[i] / k), c.lt); if (q.o <= c.o + 1e-10) { n = q; break; } }
    if (!n) break;
    c = n; if (big < 1e-7) break;
  }
  return { z: c.z, P: c.P };
}

// ---- small networks, weights as { w: [[...]], b: [...] } ----
const lin = (l, x) => l.w.map((r, i) => { let s = l.b[i]; for (let j = 0; j < x.length; j++) s += r[j] * x[j]; return s; });
const silu = (x) => x.map((v) => v * sig(v));
const mlp = (ls, x, lastAct = false) => ls.reduce((a, l, i) => { const y = lin(l, a); return i < ls.length - 1 || lastAct ? silu(y) : y; }, x);
function gru(c, xs, h) { // PyTorch's GRU; rows of ih and hh are reset, update, new
  const H = [], n = h.length;
  for (const x of xs) {
    const a = lin(c.ih, x), b = lin(c.hh, h);
    h = h.map((v, i) => { const r = sig(a[i] + b[i]), u = sig(a[n + i] + b[n + i]), w = Math.tanh(a[2 * n + i] + r * b[2 * n + i]); return (1 - u) * w + u * v; });
    H.push(h);
  }
  return H;
}
const pool = (H) => [...H[0].map((_, i) => H.reduce((a, h) => a + h[i], 0) / H.length), ...H[0].map((_, i) => Math.max(...H.map((h) => h[i])))];

/** The curve as numbers a runner can read, each with one standard error. */
export function describe(z, P) {
  const V = inverse(P), sd = z.map((_, i) => Math.sqrt(V[i][i])), cs = Math.exp(z[0]), ex = Math.exp(z[1]);
  const lv = [1, ex / (1 + ex)], sv = Math.sqrt(V[0][0] + 2 * lv[1] * V[0][1] + lv[1] ** 2 * V[1][1]), vmax = cs * (1 + ex);
  return { cs, cs_sd: cs * sd[0], vmax, vmax_sd: vmax * sv, dprime: Math.exp(z[2]), dprime_sd: Math.exp(z[2]) * sd[2], ...(z.length > 3 ? { e: cs * EMAX * sig(z[3]) } : {}) };
}
/** Predicted 5K speed as a share of world-record speed (12:35.36 men, 13:58.06 women), 0 to 100. */
export const speedScore = (sec5k, male) => Math.round(1000 * ((male ? 755.36 : 838.06) / sec5k)) / 10;

const answer = (m, s, lam) => ({ sec: Math.exp(m + emgQuantile(0.5, s, lam)), lo: Math.exp(m + emgQuantile(0.1, s, lam)), hi: Math.exp(m + emgQuantile(0.9, s, lam)) });
const SURF = { xc: 0, track: 1, indoor: 2, road: 3 };

// The networks were fitted on college runners (race curve) and World Marathon Major runners (load curve). For anyone far from their
// average the plain curve answers alone: this is 1 up to `gate[0]` prior spreads of critical speed away and falls to 0 beyond.
const inside = (z0, mu, w) => { const u = Math.abs(z0[0] - mu[0]) / Math.sqrt(w.cov[0][0]); return Math.exp(-0.5 * (Math.max(0, u - w.gate[0]) / w.gate[1]) ** 2); };

/** Fit one runner's curve from results [{ m, sec, surf, days }] (days before today). null with no usable result. */
export function fitCurve(w, results, male) {
  let rs = results.filter((r) => r.m > 0 && r.sec > 0 && (r.days ?? 365) <= 730).map((r) => ({ m: r.m, sec: r.sec, surf: SURF[r.surf] ?? 1, days: Math.max(1, r.days ?? 365) }));
  if (!rs.length) return null;
  if (rs.length > 24) { // as in training: the 12 fastest for their distance, then the most recent
    const q = [...rs].sort((a, b) => a.sec / a.m ** 1.06 - b.sec / b.m ** 1.06), keep = new Set(q.slice(0, 12));
    for (const r of [...rs].sort((a, b) => a.days - b.days)) { if (keep.size >= 24) break; keep.add(r); }
    rs = [...keep];
  }
  const g = male ? 1 : 0, mu = w.mu[g], P0 = inverse(w.cov), x5 = Math.log(5000);
  const off = (s, d) => (s === 1 ? 0 : w.off[s] + w.offd[s] * (d - x5));
  let o = rs.map((r) => { const d = Math.log(r.m), a = r.days / 365; return { d, a, surf: r.surf, y: Math.log(r.sec), s: Math.sqrt(w.s[r.surf] ** 2 + w.q ** 2 * a), lam: 1 / w.tau[r.surf], bias: off(r.surf, d) + w.trend[g] * a }; });
  let extra = null;
  if (w.enc) {
    const { z } = fit(mu, P0, o, null, 15, w.reach), n = Math.log(o.length), on = inside(z, mu, w);
    const H = o.map((r) => { const e = clamp((r.y - r.bias - logTime(r.d, z)[0]) * 20, -4, 4); return mlp(w.enc.tok, [r.d - 8.5, ...[0, 1, 2, 3].map((k) => (k === r.surf ? 1 : 0)), r.a, Math.sqrt(r.a), e, Math.abs(e), g, r.a < 0.17 ? 1 : 0, n, (z[0] - mu[0]) * 5], true); });
    const c = pool(H), gl = mlp(w.enc.glob, c), p = mu.length;
    o = o.map((r, i) => { const v = mlp(w.enc.out, [...H[i], ...c]); return { ...r, s: r.s * Math.exp(on * clamp(v[0], -2, 2)), lam: r.lam * Math.exp(on * clamp(v[1], -2, 2)), bias: r.bias + 0.05 * on * Math.tanh(v[2]) }; });
    const d = mu.map((_, i) => on * P0[i][i] * sp(gl[i]) * Math.abs(Math.tanh(gl[p + i])));
    extra = { P: d.map((v, i) => d.map((_, j) => (i === j ? v : 0))), h: d.map((v, i) => v * Math.tanh(gl[p + i]) * Math.sqrt(w.cov[i][i])) };
  }
  const f = fit(mu, P0, o, extra, 25, w.reach);
  return { ...f, male: g, predict: (m, surf = 'track') => { const d = Math.log(m), k = SURF[surf] ?? 1, [lt, J] = logTime(d, f.z); return answer(lt + off(k, d), Math.sqrt(w.s[k] ** 2 + quad(f.P, J)), 1 / w.tau[k]); } };
}

const BANDS = [[3, 6], [6, 9], [9, 12], [12, 16], [16, 20.5], [20.5, 23], [23, 30], [30, 45]], NW = 26;
/**
 * Marathon time from training. days: [{ ago, km, min }], one row per day run, ago = days before the race. age: 0 (18-34), 1 (35-54), 2 (55+), 3 unknown.
 * Training days are one-sided clues (nobody trains flat out), 26 weeks of load go through a GRU that adds its own factor.
 */
export function loadCurve(w, days, male, age = 3, span = 7 * NW) {
  const ok = days.map((d) => ({ ...d, v: d.km / d.min * 1000 / 60 })).filter((d) => d.ago >= 1 && d.ago <= 7 * NW && d.km >= 1 && d.min > 0 && d.v > 1.4 && d.v < 6.6);
  // The top three efforts in a band can tie on rounded watch data. Prefer the
  // most recent day consistently, independent of the order of the import.
  ok.sort((a, b) => a.ago - b.ago);
  if (days.filter((d) => d.ago >= 1 && d.ago <= 112 && d.km >= 1).length < 15) return null;
  const W = Array.from({ length: NW }, () => [0, 0, 0, 0, 0, 0, 0, 0]);
  for (const d of ok) { const r = W[Math.floor((d.ago - 1) / 7)]; r[0] += d.km; r[1] += 1; r[2] += d.min; r[3] = Math.max(r[3], d.km); r[4] = Math.max(r[4], d.v); r[5] += d.km * d.v; if (d.km >= 16) r[6] += 1; }
  W.forEach((r, i) => { r[5] /= Math.max(r[0], 1); r[7] = i * 7 + 7 <= span ? 1 : 0; });
  const g = male ? 1 : 0, mu = w.mu[g].map((v, i) => v + w.age[age][i]), P0 = inverse(w.cov), p = mu.length; let o = [];
  for (const [lo, hi] of BANDS) for (const d of ok.filter((r) => r.km >= lo && r.km < hi).sort((a, b) => a.min / a.km ** 1.06 - b.min / b.km ** 1.06).slice(0, 3)) {
    const l = Math.log(d.km * 1000), x = l - 9.4, a = d.ago / 365; o.push({ d: l, x, a, y: Math.log(d.min * 60), s: Math.sqrt(w.sg ** 2 + w.q ** 2 * a), lam: 100 / sp(w.t[0] + w.t[1] * x), bias: w.b[0] + w.b[1] * x });
  }
  if (!o.length) return null;
  const z0 = fit(mu, P0, o, null, 8).z, on = inside(z0, mu, w);
  const H = o.map((r) => { const e = clamp((r.y - r.bias - logTime(r.d, z0)[0]) * 10, -4, 4); return mlp(w.tok, [r.x, r.a * 2, e, Math.abs(e), r.a < 0.12 ? 1 : 0, g, (z0[0] - mu[0]) * 5], true); }), c = pool(H);
  o = o.map((r, i) => { const v = mlp(w.out, [...H[i], ...c]); return { ...r, s: r.s * Math.exp(on * clamp(v[0], -2, 2)), lam: r.lam * Math.exp(on * clamp(v[1], -2, 2)), bias: r.bias + 0.1 * on * Math.tanh(v[2]) }; });
  const xs = W.map((r) => [r[0] / 50, r[1] / 5, r[2] / 300, r[3] / 20, r[4] > 0 ? r[4] - 3.4 : 0, r[5] > 0 ? r[5] - 3.1 : 0, r[6], r[7]]).reverse().map((x) => lin(w.inp, x).map(Math.tanh));
  const G = gru(w.gru, xs, Array(w.inp.w.length).fill(0)), hd = mlp(w.head, [...G.at(-1), ...G[0].map((_, i) => G.reduce((a, h) => a + h[i], 0) / G.length), ...z0.map((v, i) => (v - mu[i]) * 3)]);
  const seen = W.filter((r) => r[1] > 0).length / NW; // share of the 26 weeks with any running: no log, no evidence
  const d = mu.map((_, i) => 3 * on * seen * P0[i][i] * sp(hd[i])), extra = { P: d.map((v, i) => d.map((_, j) => (i === j ? v : 0))), h: d.map((v, i) => v * 2 * Math.tanh(hd[p + i]) * Math.sqrt(w.cov[i][i])) };
  const f = fit(mu, P0, o, extra), [lt, J] = logTime(Math.log(42195), f.z);
  return { ...answer(lt, Math.sqrt(w.sm ** 2 + quad(f.P, J)), 1 / w.tm), z: f.z, P: f.P };
}

// ---- checking an uploaded file: every number present, finite and the right shape, so nothing here can loop or read past an array ----
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const vec = (v, n, ok = fin) => Array.isArray(v) && v.length === n && v.every(ok);
const mat = (m, r, c) => Array.isArray(m) && m.length === r && m.every((x) => vec(x, c));
const pos = (x) => fin(x) && x > 0;
const layer = (l, i, o) => !!l && mat(l.w, o, i) && vec(l.b, o);
const net = (n, i, o) => { const h = Array.isArray(n) && n.length === 2 && n[0]?.b?.length; return h > 0 && h <= 128 && layer(n[0], i, h) && layer(n[1], h, o); };
function covariance(C, p) { // symmetric and positive definite (a Cholesky factor exists)
  if (!mat(C, p, p)) return false;
  const L = Array.from({ length: p }, () => Array(p).fill(0));
  for (let i = 0; i < p; i++) for (let j = 0; j <= i; j++) {
    if (Math.abs(C[i][j] - C[j][i]) > 1e-9) return false;
    let s = C[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    if (i === j) { if (!(s > 1e-12)) return false; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
  }
  return true;
}
/** What is wrong with the weights of a `speed-curve` or `load-curve` file, or null. */
export function curveProblem(kind, w) {
  const p = w.mu?.[0]?.length;
  if (!((p === 3 || p === 4) && mat(w.mu, 2, p))) return 'weights.mu: 2 rows (women, men) of 3 or 4 curve numbers';
  if (w.mu.some((r) => Math.exp(r[0]) < 1 || Math.exp(r[0]) > 9 || Math.abs(r[1]) > 4 || Math.exp(r[2]) < 1 || Math.exp(r[2]) > 5000)) return 'weights.mu: not a running curve (ln critical speed in m/s, ln of the top-speed reserve, ln D\' in metres, endurance)';
  if (!covariance(w.cov, p)) return `weights.cov: a ${p} x ${p} covariance matrix`;
  // Limits a running model never comes near, so a hostile file cannot make a chart or a range with no end.
  const small = (v, max) => [v].flat().every((x) => fin(x) && Math.abs(x) <= max);
  if (w.cov.some((r, i) => r[i] > 4)) return 'weights.cov: a spread over 2 (log units) is not a running curve';
  if (!(small(w.q, 0.5) && w.q >= 0)) return 'weights.q must be between 0 and 0.5';
  if (w.reach !== undefined && !(kind === 'speed-curve' && fin(w.reach) && w.reach >= 1 && w.reach <= 10)) return 'weights.reach: prior spreads after which the average runner stops pulling harder, 1 to 10';
  if ((kind === 'load-curve' || w.enc) && !(vec(w.gate, 2) && w.gate[0] >= 0 && w.gate[1] > 0)) return 'weights.gate: how many prior spreads from average the networks stay on, and how fast they fade (2 numbers)';
  if (kind === 'speed-curve') {
    if (!vec(w.off, 4) || !vec(w.offd, 4) || !vec(w.trend, 2)) return 'weights.off and offd need 4 numbers (cross country, track, indoor, road), weights.trend 2';
    if (!small(w.off, 0.5) || !small(w.offd, 0.5) || !small(w.trend, 0.5)) return 'weights.off, offd and trend must be within 0.5';
    if (w.offd.some((v) => v < 0)) return 'weights.offd must not be negative: a longer race would come out at a faster pace';
    if (!vec(w.s, 4, pos) || !vec(w.tau, 4, pos) || !small(w.s, 0.5) || !small(w.tau, 0.5)) return 'weights.s and tau: 4 numbers above 0 and at most 0.5';
    if (w.enc) { const h = w.enc.tok?.[1]?.b?.length; if (!(net(w.enc.tok, 13, h) && net(w.enc.out, 3 * h, 3) && net(w.enc.glob, 2 * h, 2 * p))) return 'weights.enc: tok (13 in), out (3 out) and glob networks with matching sizes'; }
    return null;
  }
  if (!mat(w.age, 4, p) || !vec(w.b, 2) || !vec(w.t, 2)) return 'weights.age (4 rows), b and t (2 numbers each) are required';
  if (!small(w.b, 1) || !small(w.t, 50) || w.age.some((r) => !small(r, 3))) return 'weights.b, t or age is out of range';
  if (![w.sg, w.sm, w.tm].every(pos) || !small([w.sg, w.sm, w.tm], 0.5)) return 'weights.sg, sm and tm must be above 0 and at most 0.5';
  const h = w.tok?.[1]?.b?.length, g = w.inp?.b?.length;
  if (!(net(w.tok, 7, h) && net(w.out, 3 * h, 3))) return 'weights.tok (7 in) and out (3 out) networks with matching sizes';
  if (!(g > 0 && g <= 128 && layer(w.inp, 8, g) && layer(w.gru?.ih, g, 3 * g) && layer(w.gru?.hh, g, 3 * g) && net(w.head, 2 * g + p, 2 * p))) return 'weights.inp (8 in), gru and head networks with matching sizes';
  return null;
}
