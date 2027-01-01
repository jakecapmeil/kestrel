"""Which number answers "what can I run?": the middle of the next ordinary race, or fitness with nothing going wrong.   python3 goodday.py <data dir> <split> tag"""
import sys, numpy as np, torch
from model import batch, predict
from score import restore
from train import BANDS, fresh, load
D, sp, tag = sys.argv[1:4]; torch.set_num_threads(2); T, h = load(D); k = (T.split == sp).values; T, h = T[k].reset_index(drop=True), h[k]; P = predict(restore(D, tag), batch(h, T.m, T.surf, T.male, T.y)); y, m = T.y.values, T.m.values; e = lambda i, g: 100 * np.expm1(P[g, i] - y[g])
same = (np.abs(np.log(h[..., 0] / m[:, None])) < .02) & (h[..., 2] == T.surf.values[:, None]); old = np.where(same, np.log(h[..., 1]) + 1.06 * np.log(m[:, None] / h[..., 0]), np.inf).min(1); pr = np.isfinite(old) & (y < old); f, rec = fresh(h, m, T.surf.values)
print(tag, 'finite', np.isfinite(P).all()); print('share of races faster than: fitness', ' '.join(f'{b} {100 * (y[g] < P[g, 0]).mean():.0f}%' for b, lo, hi in BANDS for g in [(m >= lo) & (m < hi)]), '| median', f'{100 * (y < P[:, 1]).mean():.0f}%')
for l, g in [('every race', np.ones(len(y), bool)), ('races that were a PR', pr), ('PRs, 800 m to mile', pr & (m >= 700) & (m < 2100))]: print(f'{l:24s} n {g.sum():5d}  fitness: bias {np.median(e(0, g)):+.2f}, error {np.abs(e(0, g)).mean():.2f}   typical race: bias {np.median(e(1, g)):+.2f}, error {np.abs(e(1, g)).mean():.2f}')
g = f & (m >= 350) & (m < 5500)
for i, n in [(0, 'fitness'), (1, 'typical race')]: d = 100 * (np.exp(P[g, i]) / rec[g] - 1); print(f'{n}: slower than a PR set in the last 5 weeks for {100 * (d > 0).mean():.0f}% of runners, by over 1% for {100 * (d > 1).mean():.0f}%, by over 2% for {100 * (d > 2).mean():.1f}%')
