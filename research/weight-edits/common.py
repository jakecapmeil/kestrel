"""Shared pieces of the weight-editing study: Kestrel's evaluators ported to numpy (checked against src/models.js to
~1e-15 by lite.py and formulas.py), the KestrelPredict-Lite features (from hawks research/hawkspredict/scripts/lite.py),
nearest-PR inputs for Riegel and VDOT, and the metrics. No gradients, optimisers or fitted learners anywhere."""
import json, os, subprocess
import numpy as np, pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
Z80 = 1.2816


def load_model(path):
    """A model file: a path, or a built-in slug such as 'kestrelpredict-lite'."""
    if not path.endswith('.json'): path = f'{REPO}/models/{path}.json'
    return json.load(open(path))


def run_js(model, cases_file, out_file):
    """Predict every case with src/models.js predictEvent (model: a file path or built-in slug)."""
    subprocess.run(['node', f'{HERE}/run_model.mjs', model, cases_file, out_file], check=True)
    return pd.DataFrame(json.load(open(out_file)))


# ---------- KestrelPredict-Lite ----------

K = 1.06
REFS = [400.0, 800.0, 1500.0, 3000.0, 5000.0, 6000.0, 8000.0, 21097.5]
LREFS = np.log(np.array(REFS))
SURF = {'xc': 0, 'track': 1, 'indoor': 2, 'road': 3}
LITE_FEATS = ['log_d', 'surf', 'male', 'n_results', 'p400', 'p800', 'p1500', 'p3000', 'p5000', 'p6000', 'p8000', 'p21097',
              'base', 'base_near', 'base_best', 'n_buckets', 'k_ind', 'base_slope', 'span', 'best_samesurf', 'n_samesurf']


def lite_feats(ms, secs, surfs, target_m, tsurf, male):
    """The 21 Lite features, as liteFeatures in src/models.js. ms, secs, surfs: prior results."""
    lt = np.log(target_m); nan = float('nan')
    f = {k: nan for k in LITE_FEATS}
    f['log_d'] = lt; f['surf'] = float(SURF[tsurf]); f['male'] = float(male); f['n_results'] = float(len(ms))
    if len(ms) == 0: return f
    ms = np.asarray(ms, float); secs = np.asarray(secs, float)
    bk = np.array([int(np.argmin(np.abs(LREFS - np.log(m)))) for m in ms])
    preds, ws = [], []
    for b in sorted(set(bk)):
        sel = bk == b; ref = REFS[b]
        p = np.log((secs[sel] * (ref / ms[sel]) ** K).min() * (target_m / ref) ** K)
        f[f'p{int(ref)}'] = p; preds.append(p); ws.append(1.0 / (0.15 + abs(np.log(target_m / ref))))
    preds = np.array(preds); ws = np.array(ws)
    f['base'] = float((preds * ws).sum() / ws.sum()); f['base_near'] = float(preds[int(np.argmax(ws))]); f['base_best'] = float(preds.min())
    xs, ys = [], []
    for b in sorted(set(bk)):
        idx = np.where(bk == b)[0]; j = idx[int(np.argmin(secs[idx]))]; xs.append(np.log(ms[j])); ys.append(np.log(secs[j]))
    xs = np.array(xs); ys = np.array(ys); f['n_buckets'] = float(len(xs))
    if len(xs) >= 2:
        span = xs.max() - xs.min(); f['span'] = float(span)
        if span >= 0.4:
            xm, ym = xs.mean(), ys.mean(); k = float(((xs - xm) * (ys - ym)).sum() / ((xs - xm) ** 2).sum())
            k = min(max(k, 0.95), 1.25); f['k_ind'] = k
            i = int(np.argmin(np.abs(xs - lt))); f['base_slope'] = float(ys[i] + k * (lt - xs[i]))
    ss = np.array([s == tsurf for s in surfs]); f['n_samesurf'] = float(ss.sum())
    if ss.any(): f['best_samesurf'] = float((np.log(secs[ss]) + K * (lt - np.log(ms[ss]))).min())
    return f


def tree_leaves(t, X):
    """The leaf every row of X reaches in tree t (treesSum's walk in src/models.js, vectorised)."""
    f = np.asarray(t['f']); th = np.asarray(t['t'], float); l = np.asarray(t['l']); r = np.asarray(t['r']); mgl = np.asarray(t['mgl'])
    n = np.zeros(len(X), int); idx = np.arange(len(X))
    while True:
        act = f[n] >= 0
        if not act.any(): return n
        a = idx[act]; nn = n[a]; x = X[a, f[nn]]
        n[a] = np.where(np.where(np.isnan(x), mgl[nn] == 1, x <= th[nn]), l[nn], r[nn])


def trees_sum(w, X, return_leaves=False):
    s = np.full(len(X), float(w['init'])); leaves = []
    for t in w['trees']:
        lv = tree_leaves(t, X); s += np.asarray(t['v'], float)[lv]
        if return_leaves: leaves.append(lv)
    return (s, leaves) if return_leaves else s


def dist_group(m): return np.where(m <= 1700, 0, np.where(m <= 4100, 1, np.where(m <= 7000, 2, 3)))
def iv_keys(nb, m): return [f"{int(min(a, 3))}|{g}" for a, g in zip(np.nan_to_num(nb, nan=0), dist_group(m))]


def lite_pred(w, L):
    """log-seconds prediction and 80% range, as liteOne in src/models.js."""
    mu = L.base.values + trees_sum(w, L[w['feats']].values.astype(float))
    q = np.array([w['interval'].get(k, w['interval']['1|0'])[:2] for k in iv_keys(L.n_buckets.values, L.target_m.values)])
    return mu, mu + q[:, 0], mu + q[:, 1]


# ---------- Riegel and VDOT from the nearest PR ----------

vo2At = lambda v: -4.6 + 0.182258 * v + 0.000104 * v * v
pctAt = lambda t: 0.8 + 0.1894393 * np.exp(-0.012778 * t) + 0.2989558 * np.exp(-0.1932605 * t)
vdotOf = lambda m, sec: vo2At(m / (sec / 60)) / pctAt(sec / 60)


def vdot_time(v, m):
    lo = np.full(np.shape(v), 30.0); hi = np.full(np.shape(v), 36000.0)
    for _ in range(80):
        mid = (lo + hi) / 2; up = vdotOf(m, mid) > v; lo = np.where(up, mid, lo); hi = np.where(up, hi, mid)
    return (lo + hi) / 2


def nearest_prs(R, targets, surfaces=('track', 'indoor')):
    """For each target race, the athlete's best time per distance over the previous 1-730 days on `surfaces`, and the
    one nearest in log distance (as riegelPredict / vdotPredict pick it). Flat surfaces by default: Kestrel credits
    every result back to flat before a model sees it."""
    R = R[R.surf.isin(surfaces)].sort_values(['athlete_id', 'date']); by = {a: g for a, g in R.groupby('athlete_id')}; out = []
    for t in targets.itertuples():
        g = by.get(t.athlete_id)
        if g is None: continue
        age = (t.date - g.date).dt.days; h = g[(age >= 1) & (age <= 730)]
        if not len(h): continue
        pr = h.groupby('m').sec.min(); d = np.abs(np.log(t.target_m / pr.index.values)); i = int(np.argmin(d))
        out.append((t.athlete_id, t.date, t.target_m, t.y, float(pr.index[i]), float(pr.iloc[i]), float(d[i])))
    return pd.DataFrame(out, columns=['athlete_id', 'date', 'target_m', 'y', 'src_m', 'src_sec', 'd'])


def riegel(P, exponent=1.06, sd=0.04):
    mu = np.log(P.src_sec.values) + exponent * np.log(P.target_m.values / P.src_m.values); s = sd * (1 + P.d.values)
    return mu, mu - Z80 * s, mu + Z80 * s


def vdot(P, sd=0.035):
    mu = np.log(vdot_time(vdotOf(P.src_m.values, P.src_sec.values), P.target_m.values)); s = sd * (1 + P.d.values)
    return mu, mu - Z80 * s, mu + Z80 * s


# ---------- metrics ----------

rel = lambda y, p: np.abs(np.expm1(p - y))
def mae(y, p): return 100 * rel(y, p).mean()                       # mean absolute error, % of race time
def cover(y, lo, hi): return 100 * np.mean((y >= lo) & (y <= hi))  # share inside the 80% range
def score80(y, lo, hi, a=0.2):
    """Interval score of an 80% range in log-% (lower is better): its width plus 10x every miss."""
    return 100 * np.mean((hi - lo) + (2 / a) * np.maximum(lo - y, 0) + (2 / a) * np.maximum(y - hi, 0))


def boot_paired(y, pa, pb, athletes, n=1000, seed=0):
    """MAE(pa) - MAE(pb) in points, with a 95% CI from an athlete-clustered bootstrap (as hawks common.boot_ci)."""
    rng = np.random.default_rng(seed); e = (rel(y, pa) - rel(y, pb)) * 100
    df = pd.DataFrame({'a': athletes, 'e': e}).groupby('a').e.agg(['sum', 'count']); s, c = df['sum'].values, df['count'].values
    k = len(df); out = [s[i].sum() / c[i].sum() for i in (rng.integers(0, k, k) for _ in range(n))]
    return e.mean(), np.percentile(out, [2.5, 97.5])


def ci(d, c): return f'{d:+.2f} [{c[0]:+.2f}, {c[1]:+.2f}]'
