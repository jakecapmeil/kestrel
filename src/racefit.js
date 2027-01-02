// Kestrel Lift-1.0's reading of race results: one curve per runner from 55 m to the marathon, whose level moves through time.
// Trained in research/one/races (model.py is the same calculation in PyTorch; parity.mjs holds the two together). On top of the Kestrel Curve (curve.js):
//   shared drift   results that are old together are wrong together, so last season's races cannot outvote last month's by number alone
//   a start        ln t = ln(T(d) + t0): getting up to speed costs a fixed time, which is what separates 60 m from 200 m
//   strengths      a runner can be better at the mile, or lose more on grass, than four numbers allow
//   attention      results are compared with each other before each one is given its weight. It never sees the distance asked about.
// It answers two questions about a distance: `fit`, what the runner could run with nothing going wrong, and `sec`, the middle of the
// races they would actually run. Races go wrong more often than they go surprisingly right, so `sec` is a little slower.
import { sp, sig, mills, lnNdtr, emgQuantile, logTime } from './curve.js';

const NS = 5, P = 4, XM = Math.log(1609.344), X4 = Math.log(400), X5 = Math.log(5000), KEEP = 24;
export const RACE_SURF = { xc: 0, track: 1, indoor: 2, road: 3, steeple: 4 };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---- linear algebra on flat arrays ----
function cholesky(A, n) { // lower factor, in place
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * n + j]; for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k];
    A[i * n + j] = i === j ? Math.sqrt(Math.max(s, 1e-300)) : s / A[j * n + j];
  }
  return A;
}
function cholSolve(L, n, b) {
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i++) { let s = x[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * x[k]; x[i] = s / L[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = x[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
  return x;
}
const inverse4 = (C) => { const L = cholesky(Float64Array.from(C.flat()), P), c = [0, 1, 2, 3].map((j) => cholSolve(L, P, [0, 1, 2, 3].map((i) => +(i === j)))); return C.map((_, i) => c.map((v) => v[i])); };

// ---- the curve with its start ----
function timeAt(logd, z, t0, lt0) { const [raw, J] = logTime(logd, z, lt0), t = Math.exp(raw), k = t / (t + t0); return [Math.log(t + t0), J.map((v) => v * k), raw]; }

// ---- covariance of drift and strengths between two results ----
const kernel = (w) => {
  const rate = (a) => w.rate * (1 - Math.exp(-a / w.rate));
  return (p, q) => { const x = p.d - XM, y = q.d - XM, mn = Math.min(p.a, q.a); return w.drift[0] ** 2 * mn + w.drift[1] ** 2 * mn * x * y + w.drift[2] ** 2 * rate(p.a) * rate(q.a) + w.near[0] ** 2 * Math.exp(-0.5 * ((x - y) / w.near[1]) ** 2) + (p.f === q.f ? w.ground[p.f] ** 2 : 0); };
};

/** Joint mode of the curve today (z) and every result's drift (K a): Newton steps kept only when the fit improves. */
function solve(w, mu, P0, wide, rs, K, t0, extra, iters) {
  const n = rs.length, eye = [0, 1, 2, 3];
  const parts = (z, a, lt0, full) => {
    const dl = new Float64Array(n), sc = new Float64Array(n), q = new Float64Array(n), Js = [], raw = []; let o = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += K[i * n + j] * a[j]; dl[i] = s; o += 0.5 * a[i] * s; }
    rs.forEach((r, i) => {
      const [lt, J, rw] = timeAt(r.d, z, t0, lt0?.[i]), e = r.y - r.bias - lt - dl[i], u = e / r.s - r.lam * r.s, M = mills(u);
      Js.push(J); raw.push(rw); sc[i] = r.lam - M / r.s; q[i] = Math.sqrt(Math.max(0, M * (u + M) / r.s ** 2) + 1e-12); o -= Math.log(r.lam) + 0.5 * (r.lam * r.s) ** 2 - r.lam * e + lnNdtr(u);
    });
    const dz = eye.map((i) => z[i] - mu[i]), Pd = eye.map((i) => eye.reduce((s, j) => s + P0[i][j] * dz[j], 0)), two = eye.reduce((s, i) => s + dz[i] * Pd[i], 0), u = Math.sqrt(Math.max(two, 1e-12)), far = u > w.reach, k = far ? w.reach / u : 1;
    o += far ? w.reach * u - 0.5 * w.reach ** 2 : 0.5 * two; // past `reach` prior spreads the average runner stops pulling harder
    if (extra) for (const i of eye) o += (0.5 * extra.P[i] * dz[i] - extra.h[i]) * dz[i];
    if (!full) return { o, raw };
    const A = eye.map((i) => eye.map((j) => k * P0[i][j] - (far ? 0.98 * k / u ** 2 * Pd[i] * Pd[j] : 0) + (extra && i === j ? extra.P[i] : 0))), g = eye.map((i) => -k * Pd[i] + (extra ? extra.h[i] - extra.P[i] * dz[i] : 0));
    const B = new Float64Array(n * n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) B[i * n + j] = q[i] * K[i * n + j] * q[j] + (i === j ? 1 : 0);
    cholesky(B, n);
    const c = sc.map((s, i) => s + (q[i] ** 2 - 1e-12) * dl[i]), Kc = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += K[i * n + j] * c[j]; Kc[i] = q[i] * s; }
    const X = eye.map((p) => cholSolve(B, n, q.map((v, i) => v * Js[i][p])).map((v, i) => v * q[i])), y = cholSolve(B, n, Kc); // X[p] = R J_p
    for (let i = 0; i < n; i++) c[i] -= q[i] * y[i];
    for (const i of eye) for (let r = 0; r < n; r++) { g[i] += Js[r][i] * c[r]; for (const j of eye) A[i][j] += Js[r][i] * X[j][r]; }
    const L = cholesky(Float64Array.from(A.flat()), P), st = cholSolve(L, P, g);
    return { o, raw, L, st, an: c.map((v, r) => v - eye.reduce((s, j) => s + X[j][r] * st[j], 0)), q, B, X };
  };
  let z = [...mu], a = new Float64Array(n), c = parts(z, a, null, true);
  const move = (k) => [z.map((v, i) => v + k * c.st[i]), a.map((v, i) => v + k * (c.an[i] - v))];
  for (let it = 0; it < iters; it++) {
    let k = 1 / Math.max(1, Math.max(...c.st.map(Math.abs)) / 0.5), ok = false, nz = z, na = a;
    for (let h = 0; h < 12 && !ok; h++, k /= 2) { [nz, na] = move(k); ok = nz.every((v, i) => Math.abs(v - mu[i]) < wide[i]) && parts(nz, na, c.raw, false).o <= c.o + 1e-10; }
    if (!ok) break;
    const step = Math.max(...nz.map((v, i) => Math.abs(v - z[i]))); z = nz; a = na; c = parts(z, a, c.raw, true);
    if (step < 1e-7) break;
  }
  if (extra !== undefined) for (let i = 0; i < 2; i++) { const [nz, na] = move(Math.min(1, 0.05 / Math.max(1e-12, ...c.st.map(Math.abs)))); z = nz; a = na; if (i === 0) c = parts(z, a, c.raw, true); }
  return { ...c, z, a };
}

// ---- the attention network. Weights are stored as integers in units of `u`. ----
const ready = new WeakMap();
function layers(w) {
  if (ready.has(w)) return ready.get(w);
  const flat = (m) => Float64Array.from(m.flat(), (v) => v * w.att.u), lin = (l) => ({ w: flat(l.w), b: flat(l.b), n: l.b.length, m: l.w[0].length }), ln = (l) => ({ w: flat(l.w), b: flat(l.b) }), t = w.att;
  const out = { inp: lin(t.inp), blocks: t.blocks.map((b) => ({ n1: ln(b.n1), qkv: lin(b.qkv), o: lin(b.o), n2: ln(b.n2), a: lin(b.a), b: lin(b.b) })), norm: ln(t.norm), out: lin(t.out), glob: lin(t.glob), heads: t.heads };
  ready.set(w, out); return out;
}
const apply = (l, x) => { const y = new Float64Array(l.n); for (let i = 0; i < l.n; i++) { let s = l.b[i]; const o = i * l.m; for (let j = 0; j < l.m; j++) s += l.w[o + j] * x[j]; y[i] = s; } return y; };
const layerNorm = (l, x) => { let m = 0, v = 0; for (const a of x) m += a; m /= x.length; for (const a of x) v += (a - m) ** 2; const s = Math.sqrt(v / x.length + 1e-5); return x.map((a, i) => (a - m) / s * l.w[i] + l.b[i]); };
function attend(w, xs) {
  const net = layers(w), n = xs.length, H = net.inp.n, k = net.heads, dk = H / k; let h = xs.map((x) => apply(net.inp, x));
  for (const b of net.blocks) {
    const f = h.map((x) => apply(b.qkv, layerNorm(b.n1, x)));
    h = h.map((x, i) => {
      const y = new Float64Array(H);
      for (let c = 0; c < k; c++) {
        const s = new Float64Array(n); let top = -Infinity, sum = 0;
        for (let j = 0; j < n; j++) { let d = 0; for (let e = c * dk; e < (c + 1) * dk; e++) d += f[i][e] * f[j][H + e]; s[j] = d / Math.sqrt(dk); top = Math.max(top, s[j]); }
        for (let j = 0; j < n; j++) sum += s[j] = Math.exp(s[j] - top);
        for (let j = 0; j < n; j++) for (let e = c * dk; e < (c + 1) * dk; e++) y[e] += s[j] / sum * f[j][2 * H + e];
      }
      const o = apply(b.o, y); return x.map((v, e) => v + o[e]);
    }).map((x) => { const o = apply(b.b, apply(b.a, layerNorm(b.n2, x)).map((v) => v * sig(v))); return x.map((v, e) => v + o[e]); });
  }
  h = h.map((x) => layerNorm(net.norm, x)); const c = new Float64Array(H); for (const x of h) for (let e = 0; e < H; e++) c[e] += x[e] / n;
  return [h.map((x) => apply(net.out, [...x, ...c])), apply(net.glob, c)];
}

/**
 * One runner's curve from results [{ m, sec, surf, days, steeple?, best? }] (days before today). null with no usable result.
 * best: this is a PR with the other races behind it unknown. It was already a good day, so it carries only w.best of the usual slowdown.
 */
export function fitRaces(w, results, male) {
  return solveRaces(w, results, male, true);
}

// Research control. Keep the population curve and covariance, with no learned attention reweighting.
export function fitRacePrior(w, results, male) {
  return solveRaces(w, results, male, false);
}

function solveRaces(w, results, male, reweight) {
  const day = (r) => Math.max(1, Math.round(r.days ?? 365)), v = (r) => r.m / r.sec;
  let rs = (results || []).filter((r) => r && r.m >= 50 && r.m <= 45000 && r.sec > 0 && v(r) < 10.6 && v(r) > 0.8 && day(r) <= 730);
  if (!rs.length) return null;
  if (rs.length > KEEP) { // as in training: the 12 fastest for their distance, then the most recent
    const keep = new Set([...rs].sort((a, b) => Math.log(a.sec / b.sec) - 1.06 * Math.log(a.m / b.m)).slice(0, KEEP / 2));
    for (const r of [...rs].sort((a, b) => day(a) - day(b))) { if (keep.size >= KEEP) break; keep.add(r); }
    rs = [...keep];
  }
  const g = male ? 1 : 0, mid = w.mu[g], t0 = w.t0[g], P0 = inverse4(w.cov), wide = w.cov.map((r, i) => (i ? 6 : 15) * Math.sqrt(r[i])), cov = kernel(w); // no curve is further out than this, so the solver cannot run away
  const off = (f, d) => w.off[f] + (f === 2 ? w.bend * Math.max(0, X4 - d) : 0), noise = (f, d) => { const x = clamp(d - XM, -3.4, 0); return [w.s[f] * Math.exp(w.ss[0] * x), 1 / (w.tau[f] * Math.exp(w.ss[1] * x))]; };
  let o = rs.map((r) => { const d = Math.log(r.m), f = r.steeple ? 4 : RACE_SURF[r.surf] ?? 1, a = day(r) / 365, [s, lam] = noise(f, d); return { d, f, a, s, best: !!r.best, lam: r.best ? lam / w.best : lam, y: Math.log(r.sec), bias: off(f, d) + w.trend[g] * a }; });
  const n = o.length; let K = new Float64Array(n * n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) K[i * n + j] = cov(o[i], o[j]) + (i === j ? 1e-9 : 0);
  // It was trained on college runners. Someone slower than nearly all of them, even in their best result, is compared with runners of their
  // own level instead: the whole curve starts slower, top speed included, where the college pattern would call them sprinters (w.slower: spreads allowed, share of the gap, effect on top speed).
  const under = Math.max(0, Math.min(...o.map((r) => { const [lt, J] = timeAt(r.d, mid, t0); return r.y - r.bias - lt - w.slower[0] * Math.sqrt(J.reduce((a, v, i) => a + v * J.reduce((b, u, j) => b + w.cov[i][j] * u, 0), 0)); })));
  const mu = [mid[0] - w.slower[1] * under, mid[1] + w.slower[2] * under, mid[2], mid[3]];
  // Pass one: every result at face value. The network sees how each one compares, then sets how much it counts.
  const p = solve(w, mu, P0, wide, o, K, t0, undefined, 15), gap = Math.abs(p.z[0] - mid[0]) / Math.sqrt(w.cov[0][0]), on = Math.exp(-0.5 * (Math.max(0, gap - w.gate[0]) / w.gate[1]) ** 2);
  let m = p, kk = 1;
  if (reweight) {
    const z3 = [0, 1, 2].map((i) => clamp((p.z[i] - mid[i]) / Math.sqrt(w.cov[i][i]), -3, 3));
    const [each, all] = attend(w, o.map((r, i) => {
      const e = clamp((r.y - r.bias - timeAt(r.d, p.z, t0)[0]) * 20, -4, 4); let dl = 0; for (let j = 0; j < n; j++) dl += K[i * n + j] * p.a[j];
      return [r.d - 7.6, ...[0, 1, 2, 3, 4].map((f) => +(f === r.f)), r.a, Math.sqrt(r.a), e, Math.abs(e), clamp(dl * 20, -4, 4), g, +(r.a < 0.17), +(r.a < 0.08), Math.log(n), ...z3];
    }));
    // The network may doubt a slow race, never a recent fast one: nobody runs faster than they can, so a result ahead of the curve keeps its full say.
    const real = o.map((r) => r.a * 365 <= w.trust && r.y - r.bias < timeAt(r.d, p.z, t0)[0]);
    o = o.map((r, i) => ({ ...r, s: r.s * Math.exp(on * clamp(each[i][0], -2, real[i] ? 0 : 2)), lam: r.lam * Math.exp(on * clamp(each[i][1], -2, 2)), bias: r.bias + 0.05 * on * Math.tanh(each[i][2]) }));
    kk = Math.exp(on * clamp(all[8], -1.5, 1.5)); K = K.map((x) => x * kk);
    const pull = [0, 1, 2, 3].map((i) => on * P0[i][i] * sp(all[i]) * Math.abs(Math.tanh(all[4 + i]))), extra = { P: pull, h: pull.map((x, i) => x * Math.tanh(all[4 + i]) * Math.sqrt(w.cov[i][i])) };
    m = solve(w, mu, P0, wide, o, K, t0, extra, 30);
  }

  const known = new Map();
  const at = (d, f) => { // [location, spread, 1 / slowdown] in ln seconds
    const key = `${d}|${f}`; if (known.has(key)) return known.get(key);
    const [lt, J] = timeAt(d, m.z, t0), [s, lam] = noise(f, d), me = { d, f, a: 0 }, k = o.map((r) => cov(me, r) * kk), qk = m.q.map((v, i) => v * k[i]), Bv = cholSolve(m.B, n, qk);
    const Jt = J.map((v, i) => v - m.X[i].reduce((a, x, r) => a + x * k[r], 0)), Vj = cholSolve(m.L, P, Jt), left = Math.max(0, cov(me, me) * kk - qk.reduce((a, v, i) => a + v * Bv[i], 0));
    const r = [lt + off(f, d) + k.reduce((a, v, i) => a + v * m.a[i], 0), Math.sqrt(s * s + Jt.reduce((a, v, i) => a + v * Vj[i], 0) + left), lam]; known.set(key, r); return r;
  };
  // A race from the last few weeks is proof the runner can run it. Where the curve still sits over `grace` slower than one, it is moved up to it,
  // fading with distance. Touches fewer than one runner in a hundred.
  const proof = o.filter((r) => r.a * 365 <= w.trust).map((r) => ({ d: r.d, up: at(r.d, r.f)[0] - r.y - w.grace })).filter((r) => r.up > 0);
  const up = (d) => Math.max(0, ...proof.map((r) => r.up * Math.exp(-0.5 * ((d - r.d) / 0.5) ** 2)));
  // And a recent PR is close to the best the runner can do there: the curve is never more than `room` faster than one, unless a race proves it. Every other result loosens this: they say more about the runner than the limit does.
  const room = w.room ? o.filter((r) => r.best && r.a * 365 <= w.room[1]).map((r) => ({ d: r.d, down: r.y - w.room[0] * n - at(r.d, r.f)[0] + up(r.d) })).filter((r) => r.down > 0) : [];
  const down = (d) => up(d) > 0 ? 0 : Math.max(0, ...room.map((r) => r.down * Math.exp(-0.5 * ((d - r.d) / w.room[2]) ** 2)));
  const L = m.L, PP = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => { let v = 0; for (let k = 0; k <= Math.min(i, j); k++) v += L[i * P + k] * L[j * P + k]; return v; }));
  return {
    z: m.z, P: PP, used: n, // the four numbers and their precision, for describe() in curve.js
    predict(meters, surf = 'track', steeple = false) {
      if (!(meters >= 50 && meters <= 45000)) return null;
      const d = Math.log(meters), f = steeple ? 4 : RACE_SURF[surf] ?? 1, [l0, s, lam] = at(d, f), l = l0 - up(d) + down(d), e = (q) => Math.exp(l + emgQuantile(q, s, lam));
      return { sec: e(0.5), lo: e(0.1), hi: e(0.9), fit: Math.exp(l) };
    },
  };
}

// ---- checking an uploaded file ----
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const vec = (v, n, lo, hi) => Array.isArray(v) && v.length === n && v.every((x) => fin(x) && x >= lo && x <= hi);
const layer = (l, i, o) => !!l && vec(l.b, o, -1e6, 1e6) && Array.isArray(l.w) && l.w.length === o && l.w.every((r) => vec(r, i, -1e6, 1e6));
/** What is wrong with the weights, or null. prior: only the curve and its spread are needed, as fitRacePrior reads them. */
export function racesProblem(w, prior = false) {
  if (!w || !Array.isArray(w.mu) || w.mu.length !== 2 || !w.mu.every((r) => vec(r, P, -4, 9) && r[0] > 0 && r[0] < 2.3)) return 'mu: 2 rows (women, men) of 4 curve numbers';
  if (!(Array.isArray(w.cov) && w.cov.length === P && w.cov.every((r, i) => vec(r, P, -4, 4) && r[i] > 1e-6 && r.every((x, j) => Math.abs(x - w.cov[j]?.[i]) < 1e-9)))) return 'cov: a symmetric 4 x 4 covariance matrix';
  const L = cholesky(Float64Array.from(w.cov.flat()), P); if ([0, 1, 2, 3].some((i) => !(L[i * P + i] > 1e-6))) return 'cov must be positive definite';
  for (const [k, n, lo, hi] of [['off', NS, -0.5, 0.5], ['s', NS, 1e-4, 0.5], ['tau', NS, 1e-4, 0.5], ['ss', 2, -1, 1], ['trend', 2, -0.5, 0.5], ['drift', 3, 0, 0.5], ['slower', 3, -5, 99], ['ground', NS, 0, 0.5], ['t0', 2, 0, 3]]) if (!vec(w[k], n, lo, hi)) return `${k}: ${n} numbers from ${lo} to ${hi}`;
  if (!vec(w.near, 2, 0, 5) || w.near[0] > 0.5 || w.near[1] < 0.05) return 'near: the size (at most 0.5) and width (at least 0.05) of a strength';
  if (!(fin(w.rate) && w.rate >= 0.1 && w.rate <= 50) || !(fin(w.bend) && Math.abs(w.bend) <= 0.2) || !(fin(w.best) && w.best > 0 && w.best <= 1) || !(fin(w.trust) && w.trust >= 0 && w.trust <= 731) || !(fin(w.grace) && w.grace >= 0 && w.grace <= 0.1) || !(fin(w.reach) && w.reach >= 1 && w.reach <= 10) || !(vec(w.gate, 2, 0, 10) && w.gate[1] > 0)) return 'rate, bend, best, trust, grace, reach or gate is out of range';
  if (w.room !== undefined && !(vec(w.room, 3, 0, 731) && w.room[0] <= 1 && w.room[2] >= 0.1)) return 'room: how much faster than a lone PR, for how many days, and how far along the curve';
  if (prior) return null;
  const t = w.att, h = t?.inp?.b?.length;
  if (!(t && fin(t.u) && t.u > 0 && t.u <= 1 && h > 0 && h <= 128 && Number.isInteger(t.heads) && t.heads > 0 && h % t.heads === 0 && Array.isArray(t.blocks) && t.blocks.length >= 1 && t.blocks.length <= 4)) return 'att: 1 to 4 attention blocks up to 128 wide';
  const norm = (l) => vec(l?.w, h, -1e6, 1e6) && vec(l?.b, h, -1e6, 1e6);
  if (!(layer(t.inp, 18, h) && t.blocks.every((b) => norm(b?.n1) && layer(b.qkv, h, 3 * h) && layer(b.o, h, h) && norm(b.n2) && layer(b.a, h, 2 * h) && layer(b.b, 2 * h, h)) && norm(t.norm) && layer(t.out, 2 * h, 3) && layer(t.glob, h, 10))) return 'att: layers with matching sizes (18 in, 3 and 10 out)';
  return null;
}
