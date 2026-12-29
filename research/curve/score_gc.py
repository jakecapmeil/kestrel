"""Every input set, every model, on runners none of them has seen.
  python3 score_gc.py <data dir> cv <tag>       the cross-validated development runners (after reader.py, trees_gc.py, v6_gc.py and sense.py --read 1 --tag <tag>)
  python3 score_gc.py <data dir> test           the sealed runners, once: everything fitted on the development runners by fit_gc.py
  python3 score_gc.py <data dir> dry            a rehearsal of `test` on a fifth of the development runners, with everything refitted on the rest"""
import os, pickle, subprocess, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hover import mix
from sense import PATTERNS, by_index, door, folds, n_runs, pattern, predict
HERE = os.path.dirname(os.path.abspath(__file__)); e = lambda p, y: 100 * np.abs(np.expm1(p - y))


def answers(D, b, train, name):
    """Sense and the trees, fitted on `train`, answering for b under every pattern."""
    from fit_gc import load
    from reader import ask
    from trees_gc import run
    m, trees = load(D, name); R = ask(trees, b); S = {}
    for j, n in enumerate(PATTERNS): c = pattern(b, n); S[n + ' | no trees'] = predict(m, c); c['read'] = R[:, j]; S[n] = predict(m, c); S[n + ' | door'] = predict(m, door(m, b, R, n))
    return S, run(torch.load(f'{D}/gc/{train}.pt'), b)


def table(b, S, T, V):
    y = b['ty'].numpy(); who = b['who'].numpy(); G = [np.where(who == i)[0] for i in range(who.max() + 1)]; E = lambda p: e(p, y)

    def ci(d, k, n=2000):
        rng = np.random.default_rng(0); g = [i[k[i]] for i in G]; g = [i for i in g if len(i)]; a = np.array([d[i].sum() for i in g]); c = np.array([len(i) for i in g]); j = rng.integers(0, len(g), (n, len(g))); q = a[j].sum(1) / c[j].sum(1); return f'{d[k].mean():+.2f} [{np.percentile(q, 2.5):+.2f}, {np.percentile(q, 97.5):+.2f}]'

    def ok(n):
        c = pattern(b, n); m = c['mask']; w = PATTERNS[n][0].split(); k = np.ones(len(y), bool)
        if 'race' in w: k &= ((m * c['race']).sum(1) > 0).numpy()
        if 'runs' in w: k &= ((m * (c['race'] == 0)).sum(1) > 0).numpy()
        if 'hr' in w: k &= ((m * c['x'][..., 1]).sum(1) >= min(PATTERNS[n][2] or 15, 5) // 2 + 1).numpy()
        return k

    H = {}
    for n, v in PATTERNS.items():
        if n in V: H[n] = V[n][:, :3]
        elif n != 'everything': H[n] = mix(V['one race' if v[1] else 'races'][:, :3], S[n + ' | door'][:, :3], n_runs(pattern(b, n)).numpy()) if 'race' in v[0].split() else S[n + ' | door'][:, :3]
    print(f'{len(y)} race-like runs, {len(G)} runners\n{"mean error, %":34s}{"n":>5s}{"best+Riegel":>12s}{"one tree":>9s}{"router":>8s}{"DOOR":>7s}{"bias":>6s}{"80%":>5s}{"width":>6s} | DOOR better than one tree by; than the router by')
    for n, p in H.items(): k = ok(n); q = T[n]; print(f'{n:34s}{k.sum():5d}{E(q["best effort"])[k].mean():12.2f}{E(q["one model"])[k].mean():9.2f}{E(q["router"])[k].mean():8.2f}{E(p[:, 0])[k].mean():7.2f}{100 * (y - p[:, 0])[k].mean():+6.1f}{100 * ((y >= p[:, 1]) & (y <= p[:, 2]))[k].mean():5.0f}{100 * (p[:, 2] - p[:, 1])[k].mean():6.1f} | {ci(E(q["one model"]) - E(p[:, 0]), k)}; {ci(E(q["router"]) - E(p[:, 0]), k)}')
    k = ok('everything'); print(f'{"everything (curve + trees)":34s}{k.sum():5d}{"":12s}{E(T["everything"]["one model"])[k].mean():9.2f}{E(T["everything"]["router"])[k].mean():8.2f}{E(S["everything"][:, 0])[k].mean():7.2f}')
    print('\nwhat adding an input does to the same runners (door; positive = less error; better / worse = share of runners)')
    for a, c in (('races', 'races + all runs'), ('one race', 'one race + 1 run'), ('one race', 'one race + 3 runs'), ('one race', 'one race + 10 runs'), ('all runs', 'races + all runs'), ('3 runs', 'one race + 3 runs')):
        k = ok(c); d = E(H[a][:, 0]) - E(H[c][:, 0]); r = np.array([d[i[k[i]]].mean() for i in G if k[i].any()]); print(f'  {a} -> {c}: {ci(d, k)}, better for {100 * (r > .25).mean():.0f}% of runners, worse for {100 * (r < -.25).mean():.0f}%')
    k = ok('one race'); print('  the answer moves by (median, 90th, %):', {n: tuple(np.round(np.percentile(np.abs(100 * (H[n][:, 0] - H['one race'][:, 0]))[k], [50, 90]), 1).tolist()) for n in ('one race + 1 run', 'one race + 3 runs')})
    print('\nwhat heart rate adds (positive = less error): door | curve with it everywhere, no trees | one tree')
    for n in PATTERNS:
        h = n + ' + heart rate'
        if h in PATTERNS: k = ok(h); f = lambda q, s=' | no trees': E(S[q + s][:, 0]); print(f'  {h:34s} n={k.sum():4d}  {ci(E(H[n][:, 0]) - E(H[h][:, 0]), k)} | {ci(f(n) - f(h), k)} | {ci(E(T[n]["one model"]) - E(T[h]["one model"]), k)}')
    return H


if __name__ == '__main__':
    D, what = sys.argv[1:3]; g = lambda f: f'{D}/gc/{f}'; L = lambda f: pickle.load(open(g(f), 'rb'))
    if what == 'cv': b = torch.load(g('dev.pt')); S, T = L(f'cv_{sys.argv[3]}.pkl'), L('cv_trees.pkl'); V = L('v6_dev.pkl')
    else:
        tr, name = ('dev', 'sense') if what == 'test' else ('dryfit', 'sense_dry')
        if what == 'dry': b = torch.load(g('dev.pt')); f = torch.tensor(folds(b, 5, seed=3) == 0); torch.save({k: v[~f] for k, v in b.items()}, g('dryfit.pt')); torch.save({k: v[f] for k, v in b.items()}, g('dry.pt')); d = torch.load(g('dryfit.pt')); d['who'] = torch.unique(d['who'], return_inverse=True)[1]; torch.save(d, g('dryfit.pt')); d = torch.load(g('dry.pt')); d['who'] = torch.unique(d['who'], return_inverse=True)[1]; torch.save(d, g('dry.pt')); subprocess.run([sys.executable, f'{HERE}/fit_gc.py', D, 'dry'], check=True)
        elif os.path.exists(g('answers_test.pkl')): sys.exit('the sealed runners were already opened')
        subprocess.run([sys.executable, f'{HERE}/v6_gc.py', D, what], check=True); b = torch.load(g(f'{what}.pt')); V = L(f'v6_{what}.pkl'); S, T = answers(D, b, tr, name); pickle.dump((S, T), open(g(f'answers_{what}.pkl'), 'wb'))
    pickle.dump(table(b, S, T, V), open(g(f'hover_{what}.pkl'), 'wb'))
