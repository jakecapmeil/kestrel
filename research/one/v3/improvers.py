"""How each model does on runners who were visibly improving, judged from their history alone.   python3 improvers.py <data dir> <split> tag ..."""
import json, sys, numpy as np
from train import load, mae
D, sp = sys.argv[1:3]; T, h = load(D); k = (T.split == sp).values; T, h = T[k].reset_index(drop=True), h[k]; y, m = T.y.values, T.m.values
tilt = np.where(h[..., 2] == 0, .05, 0); q = np.log(h[..., 1]) - tilt - 1.06 * np.log(h[..., 0]); q[h[..., 0] < 700] = np.nan
best = lambda lo, hi: np.nanmin(np.where((h[..., 3] > lo) & (h[..., 3] <= hi) & np.isfinite(q), q, np.inf), 1); g = best(75, 365) - best(0, 75); g[~np.isfinite(g)] = np.nan   # > 0: faster lately
P = {'live': np.array([np.nan if v[0] is None else np.log(v[0]) for v in json.load(open(f'{D}/v3/{sp}.shipped.json'))]), **{t: np.load(f'{D}/v3/{sp}.{t}.npy')[:, 1] for t in sys.argv[3:]}}
ok = np.isfinite(P['live']) & (m >= 700) & np.isfinite(g)
for l, a, b in [('slower lately', -1, -.01), ('steady', -.01, .015), ('1.5-3% faster', .015, .03), ('3-5% faster', .03, .05), ('5%+ faster', .05, .2)]:
    s = ok & (g > a) & (g <= b); print(f'{l:14s} n {s.sum():5d}', ' '.join(f'{n} {mae(y[s], p[s]):.2f} (bias {100 * np.median(np.expm1(p - y)[s]):+.2f})' for n, p in P.items()))
