"""The app's own answers against the live app's, on one split.   python3 final.py <data dir> <split> <tag>      (after app.mjs, rows.py and shipped.mjs)"""
import json, sys, numpy as np
from score import boot
from train import BANDS, fresh, load
D, sp, tag = sys.argv[1:4]; T, h = load(D); k = (T.split == sp).values; T, h = T[k].reset_index(drop=True), h[k]; y, m, a = T.y.values, T.m.values, T.athlete_id.values; P = np.array(json.load(open(f'{D}/v3/{sp}.{tag}.app.json'))); J = lambda i: np.array([np.nan if q[i] is None else np.log(q[i]) for q in json.load(open(f'{D}/v3/{sp}.shipped.json'))]); live, rie = J(0), J(1); ok = np.isfinite(live); E = lambda p: 100 * np.abs(np.expm1(p - y))
print(f'{sp}: {len(y)} races, {len(set(a))} runners. Error {E(P[:, 1]).mean():.2f}, range holds {100 * ((y >= P[:, 2]) & (y <= P[:, 3])).mean():.1f}%. Where the live app answers too ({ok.sum()}): {E(P[:, 1])[ok].mean():.3f}, live {E(live)[ok].mean():.3f}, Riegel {E(rie)[ok].mean():.3f}, gain {boot((E(live) - E(P[:, 1]))[ok], a[ok])}')
for b, lo, hi in BANDS: g = ok & (m >= lo) & (m < hi); print(f'  {b:9s} n {g.sum():5d}  new {E(P[:, 1])[g].mean():.2f}  live {E(live)[g].mean():.2f}  Riegel {E(rie)[g].mean():.2f}  gain {boot((E(live) - E(P[:, 1]))[g], a[g])}   races faster than fit {100 * (y[g] < P[g, 0]).mean():.0f}%')
g = ~ok; print(f'  no live answer: n {g.sum()}, new {E(P[:, 1])[g].mean():.2f}'); f, rec = fresh(h, m, T.surf.values)
for n, i in [('fit', 0), ('typical', 1)]: d = 100 * (np.exp(P[f, i]) / rec[f] - 1); print(f'  {n}: slower than a PR from the last 5 weeks for {100 * (d > 0).mean():.0f}% of {f.sum()} runners, by over 1% for {100 * (d > 1).mean():.1f}%')
