"""Score a trained curve against Lite, Riegel and VDOT on the same later races of runners no model was fitted on.
  python3 eval_nrcd.py <data dir> <tag> <family> <A|B|final> [--enc] [--order]
--order checks the predictions against each other: for one runner on one day and surface, a longer race must take longer at a slower pace."""
import json, os, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'weight-edits'))
from common import boot_paired, ci, lite_feats, lite_pred, load_model
from train_nrcd import CurveModel, load, mae, predict, restore
from trees_nrcd import trees
import pandas as pd
D, tag, fam, split = sys.argv[1:5]; torch.set_num_threads(2); T, b = load(D); m = restore(CurveModel(fam, '--enc' in sys.argv), f'{D}/runs/{tag}.pt'); i = np.where(T.split == split)[0]; t = T.iloc[i].reset_index(drop=True)
t['dated'] = trees(D, 'with_dates', np.load(f'{D}/nrcd/hist.npy')[i], t.m.values, t.surf.values, t.male.values); P = predict(m, b, torch.tensor(i)); y = t.y.values; p = P[:, 1]; a = t.athlete_id.values; cov = lambda lo, hi: round(100 * float(((y >= lo) & (y <= hi)).mean()), 1)
print(f'{tag} on {split}: {len(t)} races, {t.athlete_id.nunique()} runners'); print(f'  curve {mae(y, p):.3f}%  80% range holds {cov(P[:, 2], P[:, 3])}%, mean width {100 * np.mean(P[:, 3] - P[:, 2]):.1f}%')
for k in ('dated', 'lite', 'riegel', 'vdot'): print(f"  {k:7s}{mae(y, t[k].values):.3f}%  curve minus {k}: {ci(*boot_paired(y, p, t[k].values, a))}" + (f"  range holds {cov(t.lite_lo, t.lite_hi)}%, width {100 * np.mean(t.lite_hi - t.lite_lo):.1f}%" if k == 'lite' else ''))
avg = (p + t.lite.values) / 2; print(f'  average of curve and Lite {mae(y, avg):.3f}%, of curve and dated trees {mae(y, (p + t.dated.values) / 2):.3f}%')
r = np.abs(np.log(t.m / t.near_m)).values
for n, g in (('same distance raced before', r < .1), ('nearest result 1.1 to 2x away', (r >= .1) & (r < .7)), ('nearest result over 2x away', r >= .7), ('one earlier result', t.n_hist.values == 1), ('2 to 5', (t.n_hist.values >= 2) & (t.n_hist.values <= 5)), ('6 or more', t.n_hist.values >= 6)):
    if g.sum() > 40: print(f'    {n:32s} n={g.sum():5d} curve {mae(y[g], p[g]):.2f} dated trees {mae(y[g], t.dated.values[g]):.2f} lite {mae(y[g], t.lite.values[g]):.2f} riegel {mae(y[g], t.riegel.values[g]):.2f}  curve-dated {ci(*boot_paired(y[g], p[g], t.dated.values[g], a[g], 400))} curve-lite {ci(*boot_paired(y[g], p[g], t.lite.values[g], a[g], 400))}')
if '--order' in sys.argv:
    M = np.array([400, 800, 1000, 1609.34, 3000, 3200, 5000, 8000, 10000, 21097.5]); j = np.random.default_rng(1).choice(i, 600, replace=False); H = np.load(f'{D}/nrcd/hist.npy')[j]; q = T.iloc[j]; w = load_model('kestrelpredict-lite')['weights']; S = ['xc', 'track', 'indoor', 'road']
    F = pd.DataFrame([dict(lite_feats(h[k, 0], h[k, 1], [S[int(s)] for s in h[k, 2]], x, 'track', ml), target_m=x) for h, ml in zip(H, q.male) for k in [~np.isnan(h[:, 0])] for x in M]); L = np.exp(lite_pred(w, F)[0]).reshape(len(j), -1); G = np.exp(trees(D, 'with_dates', np.repeat(H, len(M), 0), np.tile(M, len(j)), np.ones(len(j) * len(M)), np.repeat(q.male.values, len(M)))).reshape(len(j), -1)
    c = {k: v[torch.tensor(j)].repeat_interleave(len(M), 0) for k, v in b.items()}; c['d'] = torch.tensor(np.tile(np.log(M), len(j))); C = []
    for s in range(4): c['surf'] = torch.full_like(c['surf'], s); C.append(np.exp(predict(m, c, torch.arange(len(c['d'])))[:, 1]).reshape(len(j), -1))
    app = [1, 3, 5, 6, 8, 9]   # the distances the app shows, 800 m to the half
    for n, Z in (('Lite, track', L), ('Lite, distances the app shows', L), ('dated trees, track', G), ('dated trees, distances the app shows', G), *((f'curve, {k}', z) for k, z in zip(S, C))): v = M / Z; v = v[:, app] if 'shows' in n else v; bad = np.diff(v, axis=1) > 1e-9; print(f'  {n}: a longer race predicted at a faster pace for {100 * bad.any(1).mean():.1f}% of runners ({100 * bad.mean():.1f}% of neighbouring pairs); not even slower in time {100 * (np.diff(Z, axis=1) <= 0).any(1).mean():.1f}%')
