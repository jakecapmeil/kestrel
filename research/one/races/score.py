"""python3 score.py <data dir> <split> tag [tag ...]   models against the live app and Riegel on the same rows. Several tags joined by + are averaged."""
import json, os, sys, numpy as np, torch
from model import One, batch, predict
from train import BANDS, fresh, load, mae
def restore(D, tag): c = json.load(open(f'{D}/v3/{tag}.json')); m = One(c['enc'], c['drift'], c['start'], c.get('own', False), reach=c.get('reach', 2.), slower=c.get('slower')); m.load_state_dict(torch.load(f'{D}/v3/{tag}.pt')); return m
def boot(g, w, n=3000):
    u, i = np.unique(w, return_inverse=True); ix = np.random.default_rng(0).integers(0, len(u), (n, len(u))); q = np.bincount(i, g)[ix].sum(1) / np.bincount(i)[ix].sum(1); return f'{g.mean():+.3f} [{np.percentile(q, 2.5):+.3f}, {np.percentile(q, 97.5):+.3f}]'
if __name__ == '__main__':
    torch.set_num_threads(4); D, sp = sys.argv[1:3]; T, h = load(D); k = (T.split == sp).values; T, h = T[k].reset_index(drop=True), h[k]; b = batch(h, T.m, T.surf, T.male, T.y); y, m = T.y.values, T.m.values; f, rec = fresh(h, m, T.surf.values); w = T.athlete_id.values
    Q = json.load(open(f'{D}/v3/{sp}.shipped.json')); live, rie = (np.array([np.nan if q[i] is None else np.log(q[i]) for q in Q]) for i in (0, 1)); ok = np.isfinite(live); E = lambda p: 100 * np.abs(np.expm1(p - y)); R = {'live': live, 'riegel': rie}
    for t in sys.argv[3:]:
        P = np.mean([predict(restore(D, x), b) for x in t.split('+')], 0); R[t] = P[:, 1]; print(f'{t}: every row n {len(y)} mae {mae(y, P[:, 1]):.3f} nll {P[:, 4].mean():.4f} 80% range holds {100 * ((y >= P[:, 2]) & (y <= P[:, 3])).mean():.1f}%, width {100 * np.expm1(P[:, 3] - P[:, 2]).mean():.1f}% | gain on live where both answer {boot((E(live) - E(P[:, 1]))[ok], w[ok])}'); np.save(f'{D}/v3/{sp}.{t}.npy', P)
    for n, p in R.items():
        print(f'{n:12.12s}', 'common', round(E(p)[ok].mean(), 3), ' '.join(f'{b_} {E(p)[g].mean():.2f}' for b_, lo, hi in BANDS for g in [ok & (m >= lo) & (m < hi)]), '| fresh PR', ' '.join(f'{b_} {E(p)[g].mean():.2f} bias {100 * np.median(np.expm1(p - y)[g]):+.2f} vsPR {100 * np.median(np.exp(p[g]) / rec[g] - 1):+.2f}' for b_, lo, hi in [('<700', 0, 700), ('800-mile', 700, 2100)] for g in [ok & f & (m >= lo) & (m < hi)]))
