"""The fair opponent for the race curve: boosted trees that see everything it sees, how old each result is included.
  python3 trees_nrcd.py <data dir> [--search] [--final]
Same rows and the same validation runners as train_nrcd.py. KestrelPredict-Lite's 21 features, then the same history with its dates: the
nearest and best results' ages, the best of the last 60, 180 and 365 days, the latest results and an age-weighted average. The trees correct
Lite's own baseline. Settings were chosen on the validation runners (--search does it again, about 6 minutes), then sets A and B are scored. --final scores the frozen test once."""
import os, sys
import joblib, numpy as np, pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor as Trees
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(HERE, '..', 'weight-edits'))
from common import boot_paired, ci, lite_feats
S = ['xc', 'track', 'indoor', 'road']; mae = lambda y, p: float(100 * np.abs(np.expm1(p - y)).mean())

PICKED = {'no dates': dict(max_iter=403, learning_rate=.03, max_leaf_nodes=63, min_samples_leaf=60), 'with dates': dict(max_iter=798, learning_rate=.05, max_leaf_nodes=31, min_samples_leaf=40)}


def dated(H, ms, surfs, males):
    """Lite's features (from the same up-to-24 results the curve gets) and the dated ones. Every time is put at the target distance by a 1.06 power law."""
    out = []
    for h, m, s, male in zip(H, ms, surfs, males):
        h = h[~np.isnan(h[:, 0])]; f = lite_feats(h[:, 0], h[:, 1], [S[int(i)] for i in h[:, 2]], m, S[int(s)], male)
        q = np.log(h[:, 1]) + 1.06 * np.log(m / h[:, 0]); far = np.abs(np.log(h[:, 0] / m)); age = h[:, 3]; o = np.argsort(age, kind='stable'); near = far <= far.min() + .02; w = np.exp(-age / 180) / (.15 + far)
        f.update(age_last=age[o[0]], q_last=q[o[0]], far_last=far[o[0]], q_last3=q[o[:3]].mean(), age_near=age[near].min(), q_near_last=q[near][np.argmin(age[near])], n_near=near.sum(), age_best=age[np.argmin(q)], q_med=np.median(q), q_sd=q.std(),
                 q_w=(w * q).sum() / w.sum(), n_60=(age <= 60).sum(), n_365=(age <= 365).sum(), age_near_best=age[near][np.argmin(q[near])], trend=np.polyfit(age / 365, q, 1)[0] if len(q) > 2 and np.ptp(age) > 30 else np.nan)
        for d in (60, 180, 365): f[f'q_{d}'] = q[age <= d].min() if (age <= d).any() else np.nan
        same = h[:, 2] == s; f['q_same_last'] = q[same][np.argmin(age[same])] if same.any() else np.nan; out.append(f)
    return pd.DataFrame(out)


def feats(D, rel):
    fn = f'{D}/{rel}/dated.pkl'; src = f'{D}/{rel}/targets.pkl'; T = pd.read_pickle(src).reset_index(drop=True)
    if not os.path.exists(fn) or os.path.getmtime(fn) < os.path.getmtime(src): dated(np.load(f'{D}/{rel}/hist.npy'), T.m.values, T.surf.values, T.male.values).to_pickle(fn)
    return T, pd.read_pickle(fn)


# Times become distances from the baseline, so a tree's split means the same thing for every distance.
rel = lambda X: X.assign(**{c: X[c] - X.base for c in X.columns if (c[0] == 'p' and c[1:].isdigit()) or c.startswith(('q_', 'base_', 'best_')) and c != 'q_sd'})


def trees(D, name, H, ms, surfs, males):
    """Log times from the trees already fitted."""
    m, cols = joblib.load(f'{D}/runs/trees_nrcd_{name}.pkl'); X = dated(H, ms, surfs, males); return X.base.values + m.predict(rel(X)[cols].values)


if __name__ == '__main__':
    D = sys.argv[1]
    T, X = feats(D, 'nrcd200'); R, Z = feats(D, 'nrcd'); lite = list(X.columns[:21]); pool = np.where(T.split == 'pool')[0]; ath = np.sort(T.athlete_id[pool].unique()); va = T.athlete_id.isin(set(np.random.default_rng(7).choice(ath, len(ath) // 12, replace=False))).values
    tr, vi = pool[~va[pool]], pool[va[pool]]; y = T.y.values; sets = ['A', 'B'] + (['final'] if '--final' in sys.argv else []); print(len(tr), 'to fit,', len(vi), 'to choose')
    for name, cols in (('no dates', lite), ('with dates', list(X.columns))):
        A, C = rel(X), rel(Z); best = None
        if '--search' not in sys.argv: best = (None, PICKED[name])
        for leaves, lr, leaf in () if best else ((15, .05, 40), (31, .05, 40), (31, .03, 100), (63, .03, 60)):
            m = Trees(loss='absolute_error', max_iter=1500, learning_rate=lr, max_leaf_nodes=leaves, min_samples_leaf=leaf, l2_regularization=1., random_state=0, early_stopping=False)
            m.set_params(max_iter=800); m.fit(A.loc[tr, cols].values, y[tr] - X.base.values[tr]); s = [mae(y[vi], X.base.values[vi] + p) for p in m.staged_predict(A.loc[vi, cols].values)]; k = int(np.argmin(s)); print(f'  {name}: {leaves} leaves, rate {lr}: {s[k]:.3f}% at {k + 1} trees', flush=True)
            if best is None or s[k] < best[0]: best = (s[k], dict(max_iter=k + 1, learning_rate=lr, max_leaf_nodes=leaves, min_samples_leaf=leaf))
        m = Trees(loss='absolute_error', l2_regularization=1., random_state=0, early_stopping=False, **best[1]).fit(A.loc[tr, cols].values, y[tr] - X.base.values[tr]); joblib.dump((m, cols), f'{D}/runs/trees_nrcd_{name.replace(" ", "_")}.pkl'); R['p'] = Z.base.values + m.predict(C[cols].values); R[f'trees, {name}'] = R.p
        for n in sets: r = R[R.split == n]; print(f'{name:10s} {n:5s} {mae(r.y.values, r.p.values):.3f}%  minus Lite {ci(*boot_paired(r.y.values, r.p.values, r.lite.values, r.athlete_id.values))}', flush=True)
    R.loc[R.split.isin(sets), ['trees, no dates', 'trees, with dates']].to_pickle(f"{D}/runs/trees_nrcd{'_final' if '--final' in sys.argv else ''}.pkl")
