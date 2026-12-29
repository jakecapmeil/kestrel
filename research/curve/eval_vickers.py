"""Does the race curve hold for runners unlike the ones it was fitted on?   python3 eval_vickers.py <data dir> <design|test> <tag> [tag...] [--noenc]
2,303 recreational runners (Vickers & Vertosick 2016, survey, CC BY 4.0): 5 km to marathon, most of them far slower than the college runners
in NRCD. Each race is predicted from the same runner's other races. The survey gives no dates, so all results count as 90 days old.
Odd ids are for design, even ids are the test. Nothing is ever fitted on either half."""
import os, sys
import numpy as np, pandas as pd, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'weight-edits'))
from common import boot_paired, ci, lite_feats, lite_pred, load_model, vdotOf, vdot_time
from train_nrcd import CurveModel, batch, mae, predict, restore
from trees_nrcd import trees
EV = {'k5': 5000., 'm5': 8046.7, 'k10': 10000., 'm10': 16093.4, 'mh': 21097.5, 'mf': 42195.}
FAST = 755 / 5000        # seconds a metre: 12:35 for 5 km


def rows(D, half):
    d = pd.read_excel(f'{D}/vickers/v.xlsx'); d = d[d.id % 2 == (1 if half == 'design' else 0)]; H, T = [], []
    for r in d.itertuples():
        g = [(m, float(getattr(r, k + '_ti'))) for k, m in EV.items() if getattr(r, k + '_ti') == getattr(r, k + '_ti')]
        g = [(m, s) for m, s in g if FAST < s / m < 0.9]                         # world record pace to 15:00 a km. Anything else is a typing slip
        for i, (m, s) in enumerate(g):
            h = g[:i] + g[i + 1:]
            if not h: continue
            x = np.full((24, 4), np.nan); x[:len(h)] = [(a, b, 3, 90) for a, b in h]; H.append(x); T.append((r.id, m, s, int(not r.female), len(h)))
    return np.array(H), pd.DataFrame(T, columns=['id', 'm', 'sec', 'male', 'n'])


if __name__ == '__main__':
    D, half = sys.argv[1:3]; tags = [t for t in sys.argv[3:] if t[0] != '-']; torch.set_num_threads(3); H, t = rows(D, half); y = np.log(t.sec.values); b = batch(H, t.m.values, np.full(len(t), 3), t.male.values, y); n = ~np.isnan(H[..., 0])
    near = np.array([h[k][np.argmin(abs(np.log(h[k][:, 0] / m)))] for h, k, m in zip(H, n, t.m)]); P = {'riegel': np.log(near[:, 1]) + 1.06 * np.log(t.m.values / near[:, 0]), 'vdot': np.array([np.log(vdot_time(vdotOf(a[0], a[1]), m)) for a, m in zip(near, t.m)])}
    F = pd.DataFrame([dict(lite_feats(h[k, 0], h[k, 1], ['road'] * int(k.sum()), m, 'road', ml), target_m=m) for h, k, m, ml in zip(H, n, t.m, t.male)]); P['lite'] = lite_pred(load_model('kestrelpredict-lite')['weights'], F)[0]; P['dated trees'] = trees(D, 'with_dates', H, t.m.values, np.full(len(t), 3), t.male.values); rng = {}
    if half == 'design': P['trees fitted without dates'] = trees(D, 'no_dates', H, t.m.values, np.full(len(t), 3), t.male.values)    # the fair opponent here: the survey has no dates. Added after the sealed half was scored, so on this half only
    for tag in tags:
        m = restore(CurveModel('omni4', True), f'{D}/runs/{tag}.pt'); q = predict(m, b, torch.arange(len(t))); P[tag] = q[:, 1]; rng[tag] = 100 * np.mean((y >= q[:, 2]) & (y <= q[:, 3])); m.enc = None; P[tag + ' without its network'] = predict(m, b, torch.arange(len(t)))[:, 1]
    print(half, len(t), 'races', t.id.nunique(), 'runners; median 5 km', np.median(t.sec[t.m == 5000]) / 60)
    pace = np.exp(y) / t.m.values * 5000 ** .0; slow = (np.log(near[:, 1]) + 1.06 * np.log(5000 / near[:, 0])); g5 = np.exp(slow) / 60; G = {'all': g5 > 0, '5 km under 20': g5 < 20, '20 to 25': (g5 >= 20) & (g5 < 25), '25 to 30': (g5 >= 25) & (g5 < 30), 'over 30': g5 >= 30, 'to 10 miles': t.m.values < 2e4, 'half': t.m.values == 21097.5, 'marathon': t.m.values == 42195.}
    print(f"{'':34s}" + ''.join(f'{k:>15s}' for k in G)); print(f"{'races':34s}" + ''.join(f'{int(v.sum()):15d}' for v in G.values()))
    for k, p in P.items(): print(f'{k:34s}' + ''.join(f"{mae(y[g], p[g]):7.2f} ({100 * np.mean(np.expm1(p[g] - y[g])):+5.1f})" for g in G.values()) + (f'  range holds {rng[k]:.1f}%' if k in rng else ''))
    for tag in tags:
        for k in [x for x in P if x == 'trees fitted without dates'] + ['dated trees', 'lite', 'riegel', 'vdot', tag + ' without its network']: print(f'  {tag} minus {k}:', ci(*boot_paired(y, P[tag], P[k], t.id.values)))
