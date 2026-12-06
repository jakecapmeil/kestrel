"""KestrelPredict-Lite v1.1: look for a defect in its weights, try the edits it suggests, and run a positive control.
  python3 -I lite.py <data dir>          (after data.py)
Every diagnosis and fit reads DEV-A only; DEV-B confirms. The frozen test is touched once, to reproduce the published
number for the unedited model, because no Lite edit earned a final score."""
import copy, json, math, os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

D = sys.argv[1]
L = pd.read_pickle(f'{D}/lite.pkl'); R = pd.read_pickle(f'{D}/results.pkl'); w0 = load_model('kestrelpredict-lite')['weights']
A, B = L[L.split == 'A'], L[L.split == 'B']


def section(t): print(f'\n## {t}')


section('1. The numpy evaluator is the app evaluator (300 DEV-A races, raw histories through src/models.js)')
S = A.sample(300, random_state=1); mu, lo, hi = lite_pred(w0, S); by = {a: g for a, g in R.groupby('athlete_id')}; cases = []
for r in S.itertuples():
    g = by[r.athlete_id]; age = (r.date - g.date).dt.days; h = g[(age >= 1) & (age <= 730)]
    tg = g[(g.date == r.date) & np.isclose(g.m, r.target_m)].iloc[0]
    cases.append(dict(prs=[dict(key=f'k{j}', m=float(m), sec=float(s), surf=sf) for j, (m, s, sf) in enumerate(zip(h.m, h.sec, h.surf))],
                      ev=dict(key='target', m=float(tg.m), surf=tg.surf), sex='m' if tg.male else 'f'))
json.dump(cases, open(f'{D}/lite_parity.json', 'w'))
J = run_js('kestrelpredict-lite', f'{D}/lite_parity.json', f'{D}/lite_parity_out.json')
print('worst relative difference:', max(np.max(np.abs(J[c].values / np.exp(x) - 1)) for c, x in (('sec', mu), ('lo', lo), ('hi', hi))))

section('2. Reproduce the published frozen-test score (the only time this script reads the final test)')
F = L[L.split == 'final']; mu, lo, hi = lite_pred(w0, F)
print(f'Lite v1.1: MAE {mae(F.y.values, mu):.3f}% (hawks RESULTS.md: 4.386%), 80% coverage {cover(F.y.values, lo, hi):.1f}%, n={len(F)}')

section('3. Out-of-sample residuals by slice, DEV-A (median: the trees were fitted with absolute error)')
mu, lo, hi = lite_pred(w0, A); y = A.y.values
T = pd.DataFrame({'surf': A.surf.map({0: 'xc', 1: 'track', 2: 'indoor', 3: 'road'}).values, 'm': A.target_m.round().values,
                  'r': y - mu, 'ae': rel(y, mu) * 100, 'in': (y >= lo) & (y <= hi)})
print(f'all: MAE {T.ae.mean():.3f}%  median resid {100*T.r.median():+.2f}  coverage {100*T["in"].mean():.1f}%  n={len(T)}')
for by_ in ('surf', 'm'):
    g = T.groupby(by_).agg(n=('ae', 'size'), mae=('ae', 'mean'), median=('r', lambda r: 100 * r.median()), mean=('r', lambda r: 100 * r.mean()),
                           cover=('in', lambda c: 100 * c.mean()))
    print(g[g.n >= 40].round(2).to_string())
k = [50, 100, 150]
print('trees used -> DEV-A MAE:', {n: round(mae(y, A.base.values + trees_sum(dict(w0, trees=w0['trees'][:n]), A[w0['feats']].values.astype(float))), 3) for n in k})
r = y - mu; sl = (A.surf == 1).values & A.target_m.between(1500, 1700).values
for b in (0.005, 0.01, 0.02):
    rr = r[sl] - b; t = rr.mean() / (rr.std() / np.sqrt(sl.sum()))
    print(f'detection power: a planted {100*b:.1f}% offset on track 1500-1609 m (n={sl.sum()}) gives t = {t:+.1f}')

section('4. Edit tried: 1600 m follows the mile, 3200 m follows 2 miles (4 thresholds that sit in 0.6% gaps)')
w1 = copy.deepcopy(w0); moved = []
for ti, t in enumerate(w1['trees']):
    for n, (f, th) in enumerate(zip(t['f'], t['t'])):
        if f == 0 and abs(math.exp(th) - 1604.7) < 0.5: t['t'][n] = math.log(math.sqrt(1500 * 1600)); moved.append((ti, n))
        if f == 0 and abs(math.exp(th) - 3209.3) < 0.5: t['t'][n] = math.log(math.sqrt(3000 * 3200)); moved.append((ti, n))
print('nodes moved (tree, node):', moved)
for name, S in (('DEV-A', A), ('DEV-B', B)):
    p0, p1 = lite_pred(w0, S)[0], lite_pred(w1, S)[0]; ch = np.abs(p1 - p0) > 1e-12
    print(f'{name}: {ch.sum()} of {len(S)} predictions change (all at 1600/3200 m); on them MAE {mae(S.y.values[ch], p0[ch]):.2f}% -> {mae(S.y.values[ch], p1[ch]):.2f}%')

section('5. Edit tried: recalibrate the 12 range cells from DEV-A out-of-sample residuals (shrunk n/(n+200))')
w2 = copy.deepcopy(w0); mu = lite_pred(w0, A)[0]; r = A.y.values - mu; ks = np.array(iv_keys(A.n_buckets.values, A.target_m.values))
for key, (lo_, hi_) in w0['interval'].items():
    sel = ks == key; n = sel.sum(); a = n / (n + 200); ql, qh = np.quantile(r[sel], [0.1, 0.9])
    w2['interval'][key] = [min(a * ql + (1 - a) * lo_, 0.0), max(a * qh + (1 - a) * hi_, 0.0)]
for name, S in (('DEV-A (fit)', A), ('DEV-B', B)):
    for tag, w in (('shipped', w0), ('edited', w2)):
        mu, lo, hi = lite_pred(w, S); y = S.y.values
        print(f'{name:12s} {tag:8s} coverage {cover(y, lo, hi):.1f}%  interval score {score80(y, lo, hi):.2f}')


def scan(w, S, min_n=60):
    """Leaf residual scan: every leaf's out-of-sample residuals, sign test on the median (robust to race-time skew)."""
    s, leaves = trees_sum(w, S[w['feats']].values.astype(float), return_leaves=True); r = S.y.values - (S.base.values + s); out = []
    for ti, lv in enumerate(leaves):
        for leaf in np.unique(lv):
            sel = lv == leaf; n = int(sel.sum())
            if n < min_n or n > 0.9 * len(S): continue
            rr = r[sel]; out.append((ti, int(leaf), n, 100 * np.median(rr), ((rr > 0).sum() - n / 2) / np.sqrt(n / 4)))
    return pd.DataFrame(out, columns=['tree', 'leaf', 'n', 'median', 'z'])


section('6. Leaf scan of the shipped trees: is any single leaf value off out of sample?')
SA = scan(w0, A); top = SA.reindex(SA.z.abs().sort_values(ascending=False).index).head(5); SB = scan(w0, B, 30).set_index(['tree', 'leaf'])
print(f'{len(SA)} leaves with 60+ DEV-A races; flagged at |z| > 4: {(SA.z.abs() > 4).sum()}')
for r_ in top.itertuples():
    b = SB.loc[(r_.tree, r_.leaf)] if (r_.tree, r_.leaf) in SB.index else None
    print(f'  tree {r_.tree:3d} leaf {r_.leaf:2d}: DEV-A median {r_.median:+.2f}% (z {r_.z:+.1f}), DEV-B ' + (f'{b["median"]:+.2f}% (z {b.z:+.1f})' if b is not None else 'too few'))

section('7. Positive control (vla-weight-editing S4/R2): plant a fault in one leaf, find and repair it blind')
XA = A[w0['feats']].values.astype(float); _, LA = trees_sum(w0, XA, return_leaves=True); m0 = mae(B.y.values, lite_pred(w0, B)[0])
def plant(seed, size):
    rng = np.random.default_rng(seed); w = copy.deepcopy(w0)
    while True:
        ti = int(rng.integers(len(w['trees']))); lv, cnt = np.unique(LA[ti], return_counts=True); ok = lv[(cnt >= 150) & (cnt <= 0.5 * len(A))]
        if len(ok): break
    leaf = int(rng.choice(ok)); delta = float(size * rng.choice([-1, 1])); w['trees'][ti]['v'][leaf] += delta
    return w, (ti, leaf, delta)
def repair(wb):   # sees only the broken weights and DEV-A
    sc = scan(wb, A); sc = sc[sc.z.abs() > 4]
    if not len(sc): return wb, None
    t = sc.loc[sc.z.abs().idxmax()]; w = copy.deepcopy(wb); shift = t['median'] / 100 * t.n / (t.n + 30)
    w['trees'][int(t.tree)]['v'][int(t.leaf)] += shift; return w, (int(t.tree), int(t.leaf), shift)
for size in (0.01, 0.02, 0.04):
    for seed in (1, 2, 3):
        wb, (ti, leaf, delta) = plant(seed, size); wr, fix = repair(wb)
        mb, mr = mae(B.y.values, lite_pred(wb, B)[0]), mae(B.y.values, lite_pred(wr, B)[0])
        same = fix is not None and ((LA[ti] == leaf) & (LA[fix[0]] == fix[1])).sum() / ((LA[ti] == leaf) | (LA[fix[0]] == fix[1])).sum() >= 0.9
        print(f'fault {100*delta:+.0f}% (tree {ti}, leaf {leaf}): DEV-B MAE {mb:.3f}% -> {mr:.3f}%, recovery {(mb-mr)/(mb-m0):+.2f}, '
              f'found {"yes" if same else "no"}' + (f', edit = {-fix[2]/delta:.2f} x the inverse' if same else ''))

section('8. Kestrel labels every input "track" (fitness.js). Does that cost accuracy? DEV-A track targets, flat histories')
byf = {a: g for a, g in R[R.surf.isin(['track', 'indoor'])].groupby('athlete_id')}; rt, rk, keep = [], [], []
for t in A[A.surf == 1].itertuples():
    g = byf.get(t.athlete_id)
    if g is None: continue
    age = (t.date - g.date).dt.days; h = g[(age >= 1) & (age <= 730)]
    if not len(h) or not (h.surf == 'indoor').any(): continue
    rt.append(lite_feats(h.m.values, h.sec.values, list(h.surf), t.target_m, 'track', t.male))
    rk.append(lite_feats(h.m.values, h.sec.values, ['track'] * len(h), t.target_m, 'track', t.male)); keep.append((t.athlete_id, t.y))
Ft, Fk = pd.DataFrame(rt), pd.DataFrame(rk); K_ = pd.DataFrame(keep, columns=['a', 'y'])
pt, pk = (F_.base.values + trees_sum(w0, F_[LITE_FEATS].values.astype(float)) for F_ in (Ft, Fk))
d, c = boot_paired(K_.y.values, pk, pt, K_.a.values)
print(f'races with an indoor result in the history: n={len(K_)}; MAE true surfaces {mae(K_.y.values, pt):.3f}%, all "track" {mae(K_.y.values, pk):.3f}% ({ci(d, c)})')
