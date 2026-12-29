"""The fair opponents for sense.py, on the same runs with the same inputs hidden.   python3 trees_gc.py <data dir>
  best effort   the best of the runner's races and of their runs in the last 90 days, moved to the target distance with Riegel's 1.06
  one model     one set of boosted trees that takes missing inputs, trained with inputs hidden by coin flips
  router        a separate set of trees for each input pattern, each trained on every runner who has those inputs, with the others hidden, and smaller: it sees each run once
The trees get the same comparison sense.py makes for itself: heart-rate-adjusted pace now against the same thing around the last race."""
import pickle, sys, os
os.environ.setdefault('OMP_NUM_THREADS', '2')                    # boosted trees take every core otherwise, in every worker
import numpy as np, torch
from sklearn.ensemble import HistGradientBoostingRegressor as Trees
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sense import PATTERNS, folds, has, pattern, some_pattern


def feats(b):
    d, y, m, race, x, td = (b[k].numpy() for k in ('d', 'y', 'mask', 'race', 'x', 'td')); L = b['load'].numpy(); lon = b['load_on'].numpy() if 'load_on' in b else np.ones(len(td)); N = np.nan; q = y + 1.06 * (td[:, None] - d); ago = b['ago'].numpy() * 365; F, base = [], []
    mn = lambda v: v.min() if len(v) else N; md = lambda v: np.median(v) if len(v) else N
    for i in range(len(td)):
        R = (m[i] > 0) & (race[i] > 0); T = (m[i] > 0) & (race[i] == 0); qr, ar = q[i][R], ago[i][R]; o = np.argsort(ar); qt, at, dt = q[i][T], ago[i][T], d[i][T]; hr = x[i][T][:, 1] > 0; f = x[i][T][:, 0]; e = qt - .9 * (1 - f) - .02
        f_ = [td[i], b['male'][i].item(), b['age'][i].item(), len(qr), qr[o[0]] if len(qr) else N, ar[o[0]] if len(qr) else N, mn(qr), qr[o[:3]].mean() if len(qr) else N, q[i][R][np.argmin(np.abs(d[i][R] - td[i]))] if len(qr) else N, np.abs(d[i][R] - td[i]).min() if len(qr) else N]
        f_ += [mn(qt[at <= k]) for k in (21, 45, 90, 180, 280)] + [np.quantile(qt[at <= 90], .1) if (at <= 90).any() else N, md(qt[at <= 45]), md(qt[at <= 180]), len(qt), (at <= 28).sum() if len(qt) else N, dt.max() if len(qt) else N, mn(qt[(at <= 90) & (dt > np.log(7500))])]
        eh, ah = e[hr], at[hr]; f_ += [hr.sum() if len(qt) else N, md(eh[ah <= 21]), md(eh[ah <= 45]), md(eh[ah <= 120]), md(eh), np.quantile(eh, .2) if len(eh) > 4 else N, md(f[hr][ah <= 45]), f[hr].max() if hr.any() else N]
        h85 = f[hr] > .84; f_ += [mn(eh[h85 & (ah <= 90)]), md(eh[h85 & (ah <= 90)])]; near = eh[np.abs(ah - ar[o[0]]) <= 35] if len(qr) else eh[:0]; f_ += [qr[o[0]] + md(eh[ah <= 35]) - md(near) if len(qr) and len(near) and (ah <= 35).any() else N]
        z = x[i][T]; f_ += [md(z[z[:, k + 1] > 0][:, k]) if (z[:, k + 1] > 0).any() else N for k in (5, 7, 9, 11)]; f_ += list(L[i, :4].ravel()) + list(L[i].mean(0)) if lon[i] else [N] * 20
        a = mn(np.r_[qr, qt[at <= 90]]); a = a if a == a else mn(np.r_[qr, qt]); a = a if a == a else np.log(.33) + td[i] * 1.0; base.append(a); F.append(f_)
    F, base = np.array(F, float), np.array(base); c = [4, 6, 7, 8] + list(range(10, 18)) + [21] + list(range(23, 28)) + [30, 31, 32]; F[:, c] -= base[:, None]; return np.c_[F, base - td], base


KW = dict(max_iter=250, learning_rate=.04, max_leaf_nodes=12, min_samples_leaf=15, l2_regularization=2., loss='absolute_error', early_stopping=False)
SMALL = {**KW, 'max_leaf_nodes': 6, 'min_samples_leaf': 10}
fitted = lambda X, r, seed=0, kw=KW: Trees(random_state=seed, **kw).fit(X, np.clip(r, -.4, .4))


def run(tr, te, reps=8, kw=SMALL):
    """Predictions for te under every pattern from models fitted on tr."""
    y = tr['ty'].numpy(); torch.manual_seed(0); A = [feats(some_pattern(tr)) for _ in range(reps)] + [feats(pattern(tr, 'everything'))]; one = fitted(np.concatenate([a[0] for a in A]), np.concatenate([y - a[1] for a in A])); o = {}
    for n in PATTERNS: k = has(tr, n); Xr, br = feats(pattern(tr, n)); X, bt = feats(pattern(te, n)); o[n] = {'best effort': bt, 'one model': bt + one.predict(X), 'router': bt + fitted(Xr[k], (y - br)[k], kw=kw).predict(X)}
    return o


def fold(q): D, k = q; torch.set_num_threads(1); b = torch.load(f'{D}/gc/dev.pt'); f = torch.tensor(folds(b, 4) == k); return k, run({q: v[~f] for q, v in b.items()}, {q: v[f] for q, v in b.items()})


if __name__ == '__main__':
    from multiprocessing import get_context
    D = sys.argv[1]; b = torch.load(f'{D}/gc/dev.pt'); y = b['ty'].numpy(); fo = folds(b, 4); out = {n: {k: np.zeros(len(y)) for k in ('best effort', 'one model', 'router')} for n in PATTERNS}
    with get_context('spawn').Pool(4) as p:
        for k, r in p.imap_unordered(fold, [(D, k) for k in range(4)]):
            for n in r:
                for j in r[n]: out[n][j][fo == k] = r[n][j]
    e = lambda p, k: 100 * np.abs(np.expm1(p - y))[k].mean()
    for n in out: k = has(b, n); print(f'{n:32s}{k.sum():5d} ', '  '.join(f'{j} {e(p, k):.2f}' for j, p in out[n].items()), flush=True)
    pickle.dump(out, open(f'{D}/gc/cv_trees.pkl', 'wb'))
