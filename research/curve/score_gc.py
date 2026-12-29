"""Every input set, every model, on runners none of them has seen.
  python3 score_gc.py <data dir> cv <tag>       the cross-validated development runners (after reader.py, trees_gc.py, v6_gc.py and sense.py --tag <tag>)
  python3 score_gc.py <data dir> test           the sealed runners, once: everything fitted on the development runners by fit_gc.py
  python3 score_gc.py <data dir> dry            a rehearsal of `test` on a fifth of the development runners, with everything refitted on the rest"""
import os, pickle, subprocess, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hover import mix
import sense
from sense import PATTERNS, folds, half, has, lean, n_runs, pattern, predict
HERE = os.path.dirname(os.path.abspath(__file__)); e = lambda p, y: 100 * np.abs(np.expm1(p - y))


def answers(D, b, train, name):
    """The curve alone, the opponents and the four sets of trees, all fitted on `train`, answering for b under every pattern."""
    from fit_gc import load
    from reader import ask
    from trees_gc import run
    m, trees = load(D, name); sense.CAP.clear(); S = {n: predict(m, pattern(b, n)) for n in PATTERNS}; print(f'{sum(sense.CAP)} of {len(PATTERNS) * len(b["ty"])} fits still moving when the steps ran out'); S.update({n + ' | door': S[lean(n)] for n in PATTERNS}); return S, run(torch.load(f'{D}/gc/{train}.pt'), b), ask(trees, b)


def door_answers(b, S, R, V):
    """The front door's median, 10% and 90% for every input set."""
    H = {}
    for j, (n, v) in enumerate(PATTERNS.items()):
        if n in V: H[n] = V[n][:, :3]; continue
        h = half(S[n + ' | door'], R[:, j], b['td']); H[n] = mix(V['one race' if v[1] else 'races'][:, :3], h, n_runs(pattern(b, n)).numpy()) if 'race' in v[0].split() else h
    H.pop('everything'); return H


def table(b, S, T, R, V, fair=None):
    y = b['ty'].numpy(); who = b['who'].numpy(); G = [np.where(who == i)[0] for i in range(who.max() + 1)]; E = lambda p: e(p, y); ok = lambda n: has(b, n)

    def ci(d, k, G=G, n=2000):
        rng = np.random.default_rng(0); g = [i[k[i]] for i in G]; g = [i for i in g if len(i)]; a = np.array([d[i].sum() for i in g]); c = np.array([len(i) for i in g]); j = rng.integers(0, len(g), (n, len(g))); q = a[j].sum(1) / c[j].sum(1); return f'{d[k].mean():+.2f} [{np.percentile(q, 2.5):+.2f}, {np.percentile(q, 97.5):+.2f}]'

    H = door_answers(b, S, R, V)
    alone = {n: V[n] if n in V else S[n + ' | door'] for n in H}
    print(f'{len(y)} race-like runs, {len(G)} runners\n{"mean error, %":34s}{"n":>5s}{"best+Riegel":>12s}{"one tree":>9s}{"router":>8s}{"curve":>7s}{"DOOR":>7s}{"bias":>6s}{"80%":>5s}{"width":>6s} | DOOR better than one tree by; than the router by; than the curve alone by')
    for n, p in H.items(): k = ok(n); q = T[n]; d = lambda a: ci(E(a) - E(p[:, 0]), k); print(f'{n:34s}{k.sum():5d}{E(q["best effort"])[k].mean():12.2f}{E(q["one model"])[k].mean():9.2f}{E(q["router"])[k].mean():8.2f}{E(alone[n][:, 0])[k].mean():7.2f}{E(p[:, 0])[k].mean():7.2f}{100 * (y - p[:, 0])[k].mean():+6.1f}{100 * ((y >= p[:, 1]) & (y <= p[:, 2]))[k].mean():5.0f}{100 * (p[:, 2] - p[:, 1])[k].mean():6.1f} | {d(q["one model"])}; {d(q["router"])}; {d(alone[n][:, 0])}')
    k = ok('everything'); n = 'races + all runs + heart rate'; print(f'the curve with cadence, climb and load as well: {E(S["everything"][:, 0])[k].mean():.2f}, without them {E(S[n][:, 0])[k].mean():.2f}; one tree {E(T["everything"]["one model"])[k].mean():.2f} and {E(T[n]["one model"])[k].mean():.2f}')
    k = ok('one race + 3 runs + heart rate') & ok('races + all runs + heart rate'); print(f'\nthe same {k.sum()} runs in every row (rows above cover different runners)\n{"":34s}best+Riegel  one tree  router    curve    DOOR')
    for n, p in H.items(): print(f'{n:34s}' + ''.join(f'{E(v)[k].mean():9.2f}' for v in (*T[n].values(), alone[n][:, 0], p[:, 0])))
    k = ok('races + all runs'); cap = np.minimum(H['races'][:, 0], b['cap'].numpy() + 1.06 * b['td'].numpy()); all_ = E(H['races + all runs'][:, 0]); f = b['fresh'].numpy() > 0
    print(f"\nhow much of `races -> races + all runs` is only that a target beats every run of the last 28 days, by the way targets are picked\n  races, capped at the best of those runs: {ci(E(H['races'][:, 0]) - E(cap), k)};  the door beyond that: {ci(E(cap) - all_, k)}")
    print(f"  with a race-like run in those 28 days (n={(k & f).sum()}): {ci(E(H['races'][:, 0]) - all_, k & f)};  without (n={(k & ~f).sum()}): {ci(E(H['races'][:, 0]) - all_, k & ~f)}")
    if fair:
        bf, Sf, Tf, Rf, Vf = fair; yf = bf['ty'].numpy(); w = bf['who'].numpy(); Gf = [np.where(w == i)[0] for i in range(w.max() + 1)]; Hf = door_answers(bf, Sf, Rf, Vf); Ef = lambda p: e(p, yf); d = lambda a, c: ci(Ef(Hf[a][:, 0]) - Ef(Hf[c][:, 0]), has(bf, c), Gf)
        print(f'\nthe same frozen models on {len(yf)} runs picked by looking only at runs from that day on ({len(Gf)} runners)\n{"":34s}    n best+Riegel  one tree  router   DOOR  80%')
        for n, p in Hf.items(): k = has(bf, n); print(f'{n:34s}{k.sum():5d}' + ''.join(f'{Ef(v)[k].mean():9.2f}' for v in (*Tf[n].values(), p[:, 0])) + f'{100 * ((yf >= p[:, 1]) & (yf <= p[:, 2]))[k].mean():6.0f}')
        for a, c in (('races', 'races + all runs'), ('one race', 'one race + 3 runs'), ('1 run', '1 run + heart rate'), ('3 runs', '3 runs + heart rate')): print(f'  {a} -> {c}: {d(a, c)}')
    print('\nwhat adding an input does to the same runners (door; positive = less error; better / worse = share of runners)')
    for a, c in (('races', 'races + all runs'), ('one race', 'one race + 1 run'), ('one race', 'one race + 3 runs'), ('one race', 'one race + 10 runs'), ('all runs', 'races + all runs'), ('3 runs', 'one race + 3 runs')):
        k = ok(c); d = E(H[a][:, 0]) - E(H[c][:, 0]); r = np.array([d[i[k[i]]].mean() for i in G if k[i].any()]); print(f'  {a} -> {c}: {ci(d, k)}, better for {100 * (r > .25).mean():.0f}% of runners, worse for {100 * (r < -.25).mean():.0f}%')
    k = ok('one race'); print('  the answer moves by (median, 90th, %):', {n: tuple(np.round(np.percentile(np.abs(100 * (H[n][:, 0] - H['one race'][:, 0]))[k], [50, 90]), 1).tolist()) for n in ('one race + 1 run', 'one race + 3 runs')})
    print('\nwhat heart rate adds (positive = less error): door | the curve if it always heard it | one tree | router')
    for n in PATTERNS:
        h = n + ' + heart rate'
        if h in PATTERNS: k = ok(h); f = lambda q: E(S[q][:, 0]); t = lambda j: ci(E(T[n][j]) - E(T[h][j]), k); print(f'  {h:34s} n={k.sum():4d}  {ci(E(H[n][:, 0]) - E(H[h][:, 0]), k)} | {ci(f(n) - f(h), k)} | {t("one model")} | {t("router")}')
    return H


def held_out(D):
    """A fifth of the development runners as dry.pt, the rest as dryfit.pt, and the fifth's fair targets."""
    b, q = (torch.load(f'{D}/gc/{n}.pt') for n in ('dev', 'dev_fair')); f = torch.tensor(folds(b, 5, seed=3) == 0); g = torch.isin(q['id'], b['id'][f])
    for n, x, k in (('dryfit', b, ~f), ('dry', b, f), ('dry_fair', q, g)): c = {i: v[k] for i, v in x.items()}; c['who'] = torch.unique(c['who'], return_inverse=True)[1]; torch.save(c, f'{D}/gc/{n}.pt')


if __name__ == '__main__':
    D, what = sys.argv[1:3]; g = lambda f: f'{D}/gc/{f}'; L = lambda f: pickle.load(open(g(f), 'rb')); fair = None
    if what == 'cv': b = torch.load(g('dev.pt')); S, T, R, V = L(f'cv_{sys.argv[3]}.pkl'), L('cv_trees.pkl'), torch.load(g('read_dev.pt')), L('v6_dev.pkl')
    else:
        tr, name = ('dev', 'sense') if what == 'test' else ('dryfit', 'sense_dry'); A = []
        if what == 'dry': held_out(D); subprocess.run([sys.executable, f'{HERE}/fit_gc.py', D, 'dry'], check=True)
        elif os.path.exists(g('answers_test.pkl')): sys.exit('the sealed runners were already opened')
        for q in (what, what + '_fair'): subprocess.run([sys.executable, f'{HERE}/v6_gc.py', D, q], check=True); b = torch.load(g(f'{q}.pt')); A.append((b, *answers(D, b, tr, name), L(f'v6_{q}.pkl')))
        pickle.dump([x[1:4] for x in A], open(g(f'answers_{what}.pkl'), 'wb')); (b, S, T, R, V), fair = A
    pickle.dump(table(b, S, T, R, V, fair), open(g(f'hover_{what}.pkl'), 'wb'))
