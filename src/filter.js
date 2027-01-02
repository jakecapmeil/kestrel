// The runner filter: one small network for races and training together, with no attention. It starts from the race curve (racefit.js,
// without its network), holds an estimate of the runner, and argues with it. In each of three rounds it asks what the estimate would
// have run in every race and workout, looks at the surprise, and lets each one propose a change with a stated confidence. Confidence
// fades with age and repeats stop adding up. Out come five surfaces by twelve distances, for a typical day and for a good one.
// research/one/unified/joint trains it; scripts/check-filter.mjs holds this file to the Python answers.
import { fitRacePrior, racesProblem } from './racefit.js';

const SURF = ['xc', 'track', 'indoor', 'road', 'steeple'];
const KNOTS = [55, 100, 200, 400, 800, 1609, 3000, 5000, 8000, 10000, 21097.5, 42195], PROFILE = [8.5, 14, 29, 65, 144, 320, 640, 1110, 1840, 2330, 5220, 11050];
const LOGK = KNOTS.map(Math.log), LOGP = PROFILE.map(Math.log), PACE = LOGP.map((p, i) => p - LOGK[i]), FIVE = Math.log(1110);
const F = 46, IN = F + 2, H = 79, PACED = 121, K = 32, KN = 12, SIZE = 64, MOST = 24, LOG5000 = 8.517193;

const clip = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => sum(a) / a.length;
const asc = (a) => [...a].sort((x, y) => x - y);
const order = (a) => a.map((_, i) => i).sort((i, j) => a[i] - a[j]);
const quantile = (a, q) => { const s = asc(a), at = (s.length - 1) * q, i = Math.floor(at); return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (at - i) : s[i]; };
const median = (a) => quantile(a, 0.5);
const interp = (x, xs, ys) => {
  if (x <= xs[0]) return ys[0];
  let i = 1; while (i < xs.length && x > xs[i]) i++;
  return i === xs.length ? ys[i - 1] : ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
};
const equiv = (m, sec) => Math.log(sec) - interp(Math.log(m), LOGK, LOGP) + FIVE;
const beat = (hr) => hr > 70 && hr < 225;
const valid = (r, days = r.days) => r.sec > 0 && r.m > 0 && r.m / r.sec > 0.8 && r.m / r.sec < 10.6 && days >= 1 && days <= 730;

// ---- what each workout asked of the runner ----
function holdTime(v, ref) { // log seconds they could hold speed v, read off the reference curve at their level
  const p = -Math.log(v), pace = PACE.slice(2).map((x) => x + ref - FIVE), t = LOGP.slice(2).map((x) => x + ref - FIVE), n = pace.length - 1;
  return p > pace[n] ? t[n] + (p - pace[n]) * (t[n] - t[n - 1]) / (pace[n] - pace[n - 1]) : interp(p, pace, t);
}
function reserve(v, sec, cs) { // how deep a steady run at v digs into six reserves that empty at different speeds
  return [30, 90, 240, 600, 1800, 5400].map((t) => {
    const extra = cs * 0.85, fade = cs * 0.052, p = Math.exp(-t * extra / 210), u = (t / 1800) ** 8, l = Math.log1p(u) / 8;
    const rate = cs + extra * p - fade * (l + u / (1 + u)), budget = Math.max(cs * t + 210 * (1 - p) - fade * t * l - t * rate, 1);
    return Math.log1p(Math.max(0, v - rate) * sec / budget);
  });
}

// ---- the log in summary ----
function header(log, races, runs, base, ref, runRef, hrRef) {
  const a = 2 * Math.PI * (log.day || 0) / 365.25, z = base?.z, h = [log.male, ((log.age || 35) - 35) / 20, +!!log.age, (ref - 7) * 3, Math.log1p(races.length) / 3, Math.log1p(runs.length) / 4, +!!log.day];
  for (const i of [1, 2, 4]) h.push(...(log.day ? [Math.sin(i * a), Math.cos(i * a)] : [0, 0]));
  h.push(...(z ? [(z[0] - 1.5) * 7, z[1] * 3, (z[2] - 5.4) * 2, z[3] + 1, 1] : [0, 0, 0, 0, 0]));
  h.push(races.length ? Math.log(Math.min(...races.map((r) => r.days)) / 30) : 0);
  h.push(...(runRef === null ? [0, 0] : [(runRef - ref) * 5, 1]), ...(hrRef === null ? [0, 0] : [(hrRef - ref) * 5, 1]));
  for (const span of [7, 28, 84, 182]) {
    const k = runs.filter((r) => r.days <= span);
    h.push(...(k.length ? [sum(k.map((r) => r.m)) / span / 6500, Math.max(...k.map((r) => r.m)) / 20000, k.length / span, median(k.map((r) => r.m / r.sec)) / 3.5] : [0, 0, 0, 0]));
  }
  for (const span of [14, 42, 84, 182]) {
    const k = runs.filter((r) => r.days <= span);
    if (!k.length) { h.push(...Array(10).fill(0)); continue; }
    const v = k.map((r) => r.m / r.sec), on = k.filter((r) => r.hr > 75 && r.hr < 215);
    h.push(...[...[0.2, 0.5, 0.8, 0.95].map((q) => quantile(v, q) - 3.5), Math.log1p(Math.max(...k.map((r) => r.m)) / 5000), Math.log1p(Math.max(...k.map((r) => r.sec)) / 900),
      sum(k.map((r) => r.m)) / (span * 6500), on.length / k.length, on.length ? (median(on.map((r) => r.hr)) - 145) / 25 : 0, on.length ? median(on.map((r) => r.m / r.sec / r.hr)) * 140 - 3.5 : 0].map((x) => clip(x, -5, 5)));
  }
  return h.map((x) => clip(x, -6, 6));
}

// The fastest the runner has gone for each length of time, over several look-backs, and what it cost in heartbeats.
function frontier(runs, age, male) {
  const stat = (x, f = median) => (x.length ? f(x) : 0), low = (x) => Math.min(...x), usual = 208 - 0.7 * (age || 35);
  const ceiling = (x) => { const s = x.filter((v) => v > 90 && v < 223); return s.length ? (s.length > 7 ? quantile(s, 0.98) : Math.max(...s)) : 240; };
  let top = Math.min(ceiling(runs.map((r) => (r.hr_max || 0) - 2)), 1.04 * ceiling(runs.map((r) => r.hr_5min || 0)));
  top = top >= 240 ? usual : clip(top, 0.9 * usual, usual + 20);
  const rs = runs.map((r) => {
    const b = r.best || {}, bd = b.m || 0, bt = b.sec || 0, q = Math.log(r.sec) - 1.06 * Math.log(r.m / 5000);
    const ok = bd >= 1000 && bd <= 1.02 * r.m && bt > 0 && bt < 1.02 * r.sec && bd < bt * 7.1 && bd > bt * 1.6, split = ok ? Math.log(Math.max(bt, 1)) - 1.06 * Math.log(Math.max(bd, 1) / 5000) : q;
    return { d: r.days, m: r.m, sec: r.sec, h: r.hr || 0, bd, bt, bh: b.hr || 0, q, ok, b: split, best: Math.min(q, split), use: r.m >= 2500 && (r.elapsed || r.sec) <= r.sec * 1.1 };
  });
  const ref = median(order(rs.map((r) => r.best + 0.00055 * r.d)).slice(0, 3).map((i) => rs[i].best));
  const f = [ref - 7.2, male, ((age || 35) - 35) / 20, Math.log1p(rs.length), mean(rs.map((r) => +r.ok)), mean(rs.map((r) => +r.use))];
  for (const span of [21, 42, 90, 180, 280]) {
    const k = rs.filter((r) => r.d <= span), b = asc(k.map((r) => r.best - ref)), a = asc(k.filter((r) => r.use).map((r) => r.q - ref));
    f.push(Math.log1p(k.length), sum(k.map((r) => r.m)) / span / 5000, stat(k.map((r) => r.m), (x) => Math.max(...x)) / 20000, stat(b, low), stat(b.slice(0, 3), mean), stat(b.slice(0, 8), mean), stat(b), stat(a, low), stat(a.slice(0, 3), mean), stat(a));
  }
  for (const span of [35, 120]) for (const t of [1800, 3600, 5400, 7200]) {
    const k = rs.filter((r) => r.d <= span);
    f.push(stat(k.filter((r) => r.use && r.sec >= t).map((r) => r.q - ref), low), stat(k.filter((r) => r.ok && r.bt >= t).map((r) => r.best - ref), low));
  }
  for (const t of [0.0002, 0.0008, 0.002]) {
    const k = order(rs.map((r) => r.best + t * r.d)).map((i) => rs[i]), a = k[0];
    f.push(a.best - ref, mean(k.slice(0, 3).map((r) => r.best)) - ref, a.d / 90, Math.log((a.ok ? a.bd : a.m) / 5000));
  }
  for (const [score, hr, on] of [['q', 'h', 'use'], ['b', 'bh', 'ok']]) for (const span of [35, 120, 280]) {
    const k = rs.filter((r) => r[on] && r[hr] > top * 0.5 && r[hr] < top * 1.05 && r.d <= span), cost = (r) => r[score] - ref - 0.9 * (1 - r[hr] / top), all = k.map(cost), hard = k.filter((r) => r[hr] > 0.84 * top).map(cost);
    f.push(Math.log1p(k.length), stat(all), stat(all, low), stat(hard), stat(hard, low), stat(k.map((r) => r[hr] / top)));
  }
  return [ref, ...f];
}

/** One log as the network reads it: a row per race or workout, the summary, and the pace history. */
export function evidence(log, races, runs, base) {
  runs = [...runs].sort((a, b) => a.days - b.days);
  const q = runs.map((r) => equiv(r.m, r.sec)), speed = runs.map((r) => r.m / r.sec), split = (r) => !!r.best && valid(r.best, r.days);
  let runRef = null;
  if (runs.length) {
    const near = q.filter((_, i) => runs[i].days <= 90), best = asc(runs.filter((r) => r.days <= 90 && split(r)).map((r) => equiv(r.best.m, r.best.sec)));
    runRef = Math.min(median(asc(near.length ? near : q).slice(0, 3)) - 0.12, best.length ? median(best.slice(0, 3)) - 0.08 : 20);
  }
  const ref = base ? base.five : runRef, peaks = runs.map((r) => r.hr_max || 0).filter((x) => x > 90 && x < 225);
  const top = clip(peaks.length > 2 ? quantile(peaks, 0.96) : 208 - 0.7 * (log.age || 35), 140, 215);
  const fromHr = (v, hr) => { const share = (hr / top - 0.37) / 0.64; return share > 0.25 ? Math.log(5000 / (0.95 * v / share)) : null; }; // the 5K a heart rate implies (Swain's line)
  const implied = runs.filter((r) => r.days <= 84 && r.sec >= 900 && beat(r.hr)).map((r) => fromHr(r.m / r.sec, r.hr)).filter((e) => e !== null), hrRef = implied.length >= 3 ? median(implied) : null;
  const h = header(log, races, runs, base, ref, runRef, hrRef);

  const near = order(races.map((r) => r.days)).slice(0, MOST), size = (runs.length ? SIZE : MOST) - near.length;
  let picks = runs.map((_, i) => i);
  if (runs.length > size) { // the fastest, the most recent, and an even spread of the rest
    const third = Math.floor(size / 3), fastest = order(q.map((x, i) => x + 0.00065 * runs[i].days)).slice(0, third), rest = picks.filter((i) => !fastest.includes(i)), recent = rest.splice(0, third), n = size - fastest.length - recent.length;
    picks = asc([...fastest, ...recent, ...Array.from({ length: n }, (_, j) => rest[j && j === n - 1 ? rest.length - 1 : Math.floor(j * ((rest.length - 1) / Math.max(1, n - 1)))])]);
  }
  const rows = [...near.map((i) => [races[i], i, false]), ...picks.map((i) => [runs[i], i, true])], x = new Float64Array(rows.length * F);
  rows.forEach(([r, i, run], j) => {
    const { m, sec: s, days: d } = r, v = m / s, hr = run && beat(r.hr) ? r.hr : null, b = run && split(r) ? r.best : null;
    const f = [run ? (equiv(m, s) - ref) * 5 : base.res[i] * 20, Math.log(m / 5000), Math.log(s / 1200), v / 4, d / 180, Math.log(d / 30), +run, ...SURF.map((k) => +((run ? 'road' : r.surf) === k)),
      +(hr !== null), hr === null ? 0 : (hr / top - 0.77) * 6, Math.log((run && r.elapsed || s) / s), +!!b, b ? (equiv(b.m, b.sec) - ref) * 5 : 0, b ? Math.log(b.sec / 1200) : 0];
    if (run) {
      const past = runs.map((_, k) => k).filter((k) => runs[k].days > d && runs[k].days <= d + 84), fast = asc(past.map((k) => q[k])).slice(0, 3), known = fast.length >= 3, seen = past.map((k) => speed[k]);
      const local = clip(4700 / Math.exp(known ? median(fast) - 0.12 : ref), 1.55, 7), peers = hr === null ? [] : past.filter((k) => beat(runs[k].hr) && Math.abs(speed[k] - v) < 0.3).map((k) => runs[k].hr);
      const can = holdTime(v, ref), e = hr === null ? null : fromHr(v, hr), ls = Math.log(s);
      f.push(Math.log(v / local) * 5, known ? Math.log(v / median(seen)) * 5 : 0, known ? Math.log(v / Math.max(quantile(seen, 0.8), 0.5)) * 5 : 0, +known, peers.length >= 3 ? (hr - median(peers)) / 20 : 0, +(peers.length >= 3),
        Math.log1p(s / 60) / 4, +(v < local * 0.77), +(local * 0.77 <= v && v < local * 0.93),
        (can - Math.log(3600)) / 2, (ls - can) / 2, Math.exp(Math.min(ls - can, 1)), e === null ? 0 : (e - ref) * 5, e === null || hrRef === null ? 0 : (e - hrRef) * 8, +(e !== null), ...reserve(v, s, local));
    }
    f.forEach((u, k) => { x[j * F + k] = clip(u, -6, 6); });
  });
  const sensed = rows.some((_, j) => x[j * F + 12] > 0 || x[j * F + 15] > 0);
  return { x, n: rows.length, h, ref, paced: sensed ? frontier(runs, log.age, log.male) : null };
}

// ---- the network ----
// Every layer in the order the weights are packed: [name, rows, columns]. Three optional ones have another reading of logs with no split.
const LAYOUT = (w) => [['in1', w, IN], ['in1b', w, 1], ['in2', w, w], ['in2b', w, 1], ['hd1', w, H + 2], ['hd1b', w, 1], ['hd2', w, w], ['hd2b', w, 1], ['prior', 2 * K, w], ['priorb', 2 * K, 1],
  ['jn', w + K + 3, 1], ['jnb', w + K + 3, 1], ['j1', w, w + K + 3], ['j1b', w, 1], ['j2', 2 * K, w], ['j2b', 2 * K, 1], ['fade', K, 1], ['again', 2, K], ['curve', 5 * (KN + 1), K], ['curveb', 5 * (KN + 1), 1],
  ['season', 5 * (KN + 1), w], ['seasonb', 5 * (KN + 1), 1], ['sp1', w / 2, w + K], ['sp1b', w / 2, 1], ['sp2', 2 * KN, w / 2], ['sp2b', 2 * KN, 1], ['lo1', 48, 2 * K + 3], ['lo1b', 48, 1], ['lo2', 3, 48], ['lo2b', 3, 1],
  ['pace1', 48, PACED], ['pace2', 3, 48], ['day1', 16, H], ['day1b', 16, 1], ['day2', 3, 16], ['day2b', 3, 1]];
const PLAIN = [['plain1', 48, PACED], ['plain2', 3, 48]];
const layout = (w) => [...LAYOUT(w.width), ...(w.plain ? PLAIN : [])];
const count = (w) => layout(w).reduce((n, [, r, c]) => n + r * c, 0);
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const half = (u) => { const s = u >> 15 ? -1 : 1, e = (u >> 10) & 31, f = u & 1023; return s * (e ? 2 ** (e - 15) * (1 + f / 1024) : 2 ** -14 * (f / 1024)); };

const ready = new WeakMap();
function open(w) { // half-precision numbers, unpacked once
  if (ready.has(w)) return ready.get(w);
  const raw = bytes(w.packed), net = { width: w.width }; let at = 0;
  for (const [name, r, c] of layout(w)) { const a = net[name] = new Float64Array(r * c); for (let i = 0; i < a.length; i++, at += 2) a[i] = half(raw[at] | raw[at + 1] << 8); }
  ready.set(w, net); return net;
}
const silu = (x) => x / (1 + Math.exp(-x)), plus = (x) => (x > 30 ? x : Math.log1p(Math.exp(x))), sig = (x) => 1 / (1 + Math.exp(-x));
function linear(w, b, x) { // one row of numbers through one layer
  const n = x.length, out = new Float64Array(b ? b.length : w.length / n);
  for (let i = 0, k = 0; i < out.length; i++) { let s = b ? b[i] : 0, j = 0; for (; j + 3 < n; j += 4, k += 4) s += w[k] * x[j] + w[k + 1] * x[j + 1] + w[k + 2] * x[j + 2] + w[k + 3] * x[j + 3]; for (; j < n; j++) s += w[k++] * x[j]; out[i] = s; }
  return out;
}
const bend = (a) => { for (let i = 0; i < a.length; i++) a[i] = silu(a[i]); return a; };
const mlp = (a, ab, b, bb, x) => linear(b, bb, bend(linear(a, ab, Float64Array.from(x))));
const nearby = (d) => { const w = LOGK.map((k) => Math.exp(-0.5 * ((d - k) / 0.46) ** 2)), s = sum(w); return w.map((v) => v / s); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < b.length; i++) s += a[i] * b[i]; return s; };
const table = (o) => SURF.map((_, s) => Array.from({ length: KN }, (_, k) => 0.16 * o[KN] + 0.1 * Math.tanh(o[s * (KN + 1) + k])));

/** Everything the log says, as changes to the starting curve: log time and range per surface and distance, and the good day's part. */
export function readRunner(w, { x, n, h, ref, paced }) {
  const net = open(w), W = w.width, [J, L] = [W + K + 3, 2 * K], h3 = h[3];
  const c = mlp(net.hd1, net.hd1b, net.hd2, net.hd2b, [...h, 2 * h[11] * h[12], h[12] ** 2 - h[11] ** 2]);
  const pr = linear(net.prior, net.priorb, c), start = pr.slice(0, K), trust = pr.slice(K).map((v) => plus(v) + 0.1), season = linear(net.season, net.seasonb, c);
  // The judge's first layer, split so the part that never changes between rounds is worked out once.
  const scaled = net.j1scaled ??= net.j1.map((v, i) => v * net.jn[i % J]), total1 = net.j1total ??= Float64Array.from({ length: W }, (_, i) => { let s = 0; for (let j = 0; j < J; j++) s += scaled[i * J + j]; return s; });
  const bias1 = net.j1bias ??= net.j1b.map((b, i) => { let s = b; for (let j = 0; j < J; j++) s += net.j1[i * J + j] * net.jnb[j]; return s; });
  const first = net.j1first ??= Float64Array.from({ length: W * W }, (_, i) => scaled[Math.floor(i / W) * J + i % W]), last = net.j1last ??= Float64Array.from({ length: W * (K + 3) }, (_, i) => scaled[Math.floor(i / (K + 3)) * J + W + i % (K + 3)]);
  const fade = net.fade.map((v) => Math.exp(-v)), again = net.again.map(plus);
  const items = Array.from({ length: n }, (_, i) => {
    const f = x.slice(i * F, (i + 1) * F); for (let k = 39; k < F; k++) f[k] = 0;
    const body = mlp(net.in1, net.in1b, net.in2, net.in2b, [...f, Math.abs(f[0]), Math.exp(-Math.exp(f[5]))]).map((v, k) => v + c[k]), kept = linear(first, null, body);
    const old = fade.map((v) => Math.exp(-Math.max(0, f[4]) * v));
    return { f, kept, sum: sum(body), sq: dot(body, body), run: f[6], surf: f.slice(7, 12), at: nearby(f[1] + LOG5000), seen: f[0] / (f[6] ? 5 : 20), old };
  });
  const rest = new Float64Array(K + 3), u = new Float64Array(W), curveOf = (z) => table(linear(net.curve, net.curveb, z).map((v, i) => v + season[i]));
  let z = start, total;
  for (let round = 0; round < 3; round++) {
    const now = curveOf(z), sure = [new Float64Array(K), new Float64Array(K)], move = [new Float64Array(K), new Float64Array(K)];
    for (const it of items) {
      let shift = 0; for (let s = 0; s < 5; s++) if (it.surf[s]) shift += it.surf[s] * dot(now[s], it.at);
      const odd = (it.seen - shift) * 10; rest.set(z); rest.set([odd, Math.abs(odd), shift * 10], K);
      const mu = (it.sum + sum(rest)) / J, sd = Math.sqrt(Math.max(0, (it.sq + dot(rest, rest)) / J - mu * mu) + 1e-5);
      const more = linear(last, null, rest); for (let r = 0; r < W; r++) u[r] = silu((it.kept[r] + more[r] - mu * total1[r]) / sd + bias1[r]);
      it.say = linear(net.j2, net.j2b, u); it.odd = odd;
      const g = it.run ? 1 : 0; for (let k = 0; k < K; k++) { const v = plus(it.say[K + k]) * it.old[k]; sure[g][k] += v; move[g][k] += v * it.say[k]; }
    }
    total = new Float64Array(K); const next = new Float64Array(K);
    for (let k = 0; k < K; k++) {
      let num = trust[k] * start[k];
      for (const g of [0, 1]) { const t = sure[g][k], m = move[g][k] / Math.max(t, 1e-4), kept = t / (1 + again[g * K + k] * t); total[k] += kept; num += kept * (z[k] + m); }
      next[k] = num / (trust[k] + total[k]);
    }
    z = next;
  }
  const shift = curveOf(z), num = SURF.map(() => new Float64Array(KN)), den = SURF.map(() => new Float64Array(KN));
  // A particular strength: each item also moves the distances near its own, most on its own surface.
  for (const it of items) {
    const [delta, sure, cross] = mlp(net.lo1, net.lo1b, net.lo2, net.lo2b, [...it.say, it.odd, it.run, it.f[4]]), near = nearby(it.f[1] + LOG5000 + it.run * clip(it.f[0] / 5, -0.4, 0.7)), much = plus(sure) * Math.exp(-it.f[4]), over = sig(cross), by = 0.08 * Math.tanh(delta);
    for (let s = 0; s < 5; s++) { const a = it.surf[s] + (1 - it.surf[s]) * over; for (let k = 0; k < KN; k++) { const v = a * near[k] * much; num[s][k] += v * by; den[s][k] += v; } }
  }
  const paceOf = (a, b) => { const v = paced.map((p, i) => clip(((i === 0 ? p - h3 / 3 - 7 : i === 1 ? p - h3 / 3 - 0.2 : p) - w.stats[0][i]) / w.stats[1][i], -3, 3)); return linear(b, null, linear(a, null, v).map(silu)); };
  const split = items.some((it) => it.f[15] > 0), pace = paced ? (w.plain && !split ? paceOf(net.plain1, net.plain2) : paceOf(net.pace1, net.pace2)) : [0, 0, 0];
  for (let k = 0; k < KN; k++) {
    const e = clip(LOGK[k] - Math.log(5000), -2, 2.2), fix = 0.07 * Math.tanh(pace[0] + pace[1] * e / 2 + pace[2] * Math.max(0, e) ** 2 / 4);
    for (let s = 0; s < 5; s++) shift[s][k] += num[s][k] / (1 + den[s][k]) + fix;
  }
  const wide = mlp(net.sp1, net.sp1b, net.sp2, net.sp2b, [...c, ...z.map((_, k) => Math.log(trust[k] + total[k]))]).map((v) => 0.05 * plus(v + 0.5));
  const [a, b, d] = mlp(net.day1, net.day1b, net.day2, net.day2b, h);
  return { shift, wide: [wide.slice(0, KN), wide.slice(KN)], good: (m) => 0.1 * Math.tanh(a) + 0.03 * Math.tanh(b) * (Math.log(m) - Math.log(1e4)), goodWide: Math.exp(0.5 * Math.tanh(d)), ref };
}

// How much wider or narrower each side of the 80% range should be, from what is known before the race: the distance, how far it is from
// the nearest and the longest race, how many races and how old, and whether there are runs, heart rate and splits. reach.py fits the weights.
const KNOWN = 15;
function known({ x, n }, m) {
  const lm = Math.log(m / 5000), at = Array.from({ length: n }, (_, i) => i * F), race = at.filter((i) => !x[i + 6]), run = at.filter((i) => x[i + 6]), any = race.length > 0;
  const gap = any ? Math.min(...race.map((i) => Math.abs(x[i + 1] - lm))) : 0, far = any ? lm - Math.max(...race.map((i) => x[i + 1])) : 0, share = (j) => run.filter((i) => x[i + j] > 0).length / Math.max(1, run.length);
  return [1, lm / 2, Math.max(0, lm - 1) ** 2, Math.max(0, -lm - 1), +(gap > 0.03), clip(gap, 0, 1.5), clip(far, 0, 1.5), +!any, any ? 0 : lm / 2, +(!any && lm > 1.9), +(run.length > 0), Math.log1p(race.length) / 3,
    any ? clip(Math.min(...race.map((i) => x[i + 5])), -4, 3.2) / 2 : 0, share(12), share(15)];
}
const scales = (w, seen, m) => { if (!w.ranges) return [1, 1]; const f = known(seen, m); return w.ranges.typical.map((a) => Math.exp(dot(a, f))); };

// Races and runs the network can read, from a log in the app's own shape. An undated PR counts as a year old, as in the race curve.
export function usable({ races = [], runs = [] }) {
  const rs = races.filter((r) => r && r.m >= 50 && r.m <= 45000).map((r) => ({ ...r, days: Math.round(r.days ?? 365), surf: r.steeple ? 'steeple' : SURF.includes(r.surf) ? r.surf : 'road' })).filter((r) => valid(r));
  return { races: rs, runs: runs.filter((r) => r && r.type !== 'cross-train' && valid(r) && r.m >= 600 && r.m / r.sec < 7.1) };
}

const dayOfYear = (d) => Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5);

/** log: { races, runs, male (0 or 1), age, day (day of the year, today if missing) }. Null when there is nothing to go on. */
export function fitFilter(w, log) {
  log = { ...log, day: log.day ?? dayOfYear(new Date()) };
  const { races, runs } = usable(log), c = races.length ? fitRacePrior(w.races, races, log.male) : null;
  // With no race: some running to go on, and past the half marathon 15 days of it in the last 16 weeks, as the marathon model always asked.
  const days = new Set(runs.filter((r) => r.days <= 112).map((r) => r.days)).size;
  if (!c && !runs.length) return null;
  const read = (m, surf) => c.predict(m, surf).sec, base = c && { z: c.z, five: Math.log(read(5000, 'road')), res: races.map((r) => Math.log(r.sec / read(r.m, r.surf))) };
  const seen = evidence(log, races, runs, base), r = readRunner(w.filter, seen), from = seen.ref - FIVE;
  const plain = (m, surf) => (c ? Math.log(read(m, surf)) : from + interp(Math.log(m), LOGK, LOGP)), floors = new Map();
  const level = (m, s, good) => plain(m, SURF[s]) + dot(r.shift[s], nearby(Math.log(m))) + (good ? r.good(m) : 0);
  const at = (m, s, good) => { // no longer race at a faster pace than a shorter one, from 400 m up
    const key = `${s}|${good}`; if (!floors.has(key)) floors.set(key, KNOTS.map((k) => (k >= 400 ? level(k, s, good) - Math.log(k) : -Infinity)));
    return Math.max(level(m, s, good), ...floors.get(key).filter((_, i) => KNOTS[i] < m).map((v) => v + Math.log(m)));
  };
  const predict = (m, surf = 'road', steeple = false) => {
    if (!(m >= (c ? 50 : 400) && m <= (c || days >= 15 ? 45000 : 21097.5))) return null;
    const s = steeple ? 4 : SURF.indexOf(surf); if (s < 0) return null;
    // Past the marathon, carry on at the pace of the last stretch.
    const d = Math.min(m, 42195), more = 1.07 * Math.log(m / d), t = at(d, s, false) + more, near = nearby(Math.log(d)), [lo, hi] = scales(w.filter, seen, d);
    // The network learned good days from watch logs only. With races alone the race curve says how far a good day is ahead, and 15 recent running days hand over to the network.
    const u = c ? Math.min(1, days / 15) : 1, b = u < 1 ? c.predict(d, SURF[s]) : null, ahead = u * Math.max(0, t - at(d, s, true) - more) + (b ? (1 - u) * Math.max(0, Math.log(b.sec / b.fit)) : 0);
    const sec = Math.exp(t), fit = sec * Math.exp(-ahead);
    if (!(sec > 0 && sec <= 86400)) return null;
    return { sec, lo: sec * Math.exp(-dot(r.wide[0], near) * lo), hi: sec * Math.exp(dot(r.wide[1], near) * hi), fit };
  };
  return { used: { races: races.length, runs: runs.length, load: false, ...(runs.length ? { hover: true } : {}) }, ...(c ? { shape: { z: c.z, P: c.P } } : {}), ...(c && !runs.length ? { z: c.z, P: c.P } : {}), predict };
}

/** What is wrong with the weights, or null. */
export function filterProblem(w) {
  const f = w?.filter, rows = (a, n, m) => Array.isArray(a) && a.length === n && a.every((r) => Array.isArray(r) && r.length === m && r.every((x) => Number.isFinite(x) && Math.abs(x) <= 100));
  if (!w?.races) return 'weights.races: the starting curve is missing';
  const problem = racesProblem(w.races, true); if (problem) return `races: ${problem}`;
  if (!f || !(Number.isInteger(f.width) && f.width >= 16 && f.width <= 256 && f.width % 2 === 0)) return 'weights.filter.width: an even number from 16 to 256';
  if (!rows(f.stats, 2, PACED) || !f.stats[1].every((x) => x > 0)) return `weights.filter.stats: a mean and a spread for ${PACED} pace features`;
  if (f.ranges !== undefined && !(rows(f.ranges?.typical, 2, KNOWN) && (f.ranges.good === undefined || rows(f.ranges.good, 2, KNOWN)))) return `weights.filter.ranges: a low and a high row of ${KNOWN} numbers`;
  if (typeof f.packed !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.packed) || f.packed.length % 4) return 'weights.filter.packed: base64 text';
  const raw = bytes(f.packed); if (raw.length !== 2 * count(f)) return `weights.filter.packed: ${count(f)} half-precision numbers`;
  for (let i = 1; i < raw.length; i += 2) if ((raw[i] & 124) === 124) return 'weights.filter.packed: every number must be finite';
  return null;
}
export const filterSize = (f) => count(f);
