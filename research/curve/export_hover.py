"""Curve Hover for the app: weights, and Python's own answers for made-up runners so the JavaScript can be held to them.
  python3 export_hover.py <data dir> [model name] [weights.json] [cases.json]"""
import json, math, os, sys
import numpy as np, torch
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from hover import Hover
D = sys.argv[1]; name = sys.argv[2] if len(sys.argv) > 2 else 'sense'; out = sys.argv[3] if len(sys.argv) > 3 else f'{HERE}/../../models/curve-hover.json'; cases = sys.argv[4] if len(sys.argv) > 4 else f'{HERE}/../../scripts/hover-cases.json'
H = Hover(D, name); m = H.m; sp = torch.nn.functional.softplus; R = lambda v, k=7: np.round(np.asarray(v.detach() if torch.is_tensor(v) else v, float), k).tolist()
_, C = m.prior({'age': torch.zeros(1), 'male': torch.zeros(1, dtype=torch.long)}); mu = torch.cat([m.mu[:, :3], m.mu[:, 3:] + m.ef], 1); T = H.trees
nodes = lambda t: [[-1, round(float(n['value']), 7)] if n['is_leaf'] else [int(n['feature_idx']), min(float(n['num_threshold']), 1e300), int(n['missing_go_to_left']), int(n['left']), int(n['right'])] for n in t.nodes]
w = {'fit': {'mu': R(mu), 'age': R(m.age), 'prec': R(torch.linalg.inv(C), 6), 'habits': R(sp(m.hs) / torch.tensor([100., 100., 10.])), 'walk': R([(sp(m.q) / 100).item() ** 2, (sp(m.q0) / 100).item() ** 2], 12), 'race': R(torch.stack([sp(m.rs), sp(m.rt)]) / 100), 'target': R(torch.stack([sp(m.ts), sp(m.tt)]) / 100),
             'gap': R(sp(m.a)), 'noise': R(sp(m.w)), 'weight': R(torch.sigmoid(m.k)), 'wrong': R(torch.sigmoid(m.e)[1:]), 'both': R(torch.sigmoid(m.both)), 'net': [{'w': R(m.net[i].weight, 6), 'b': R(m.net[i].bias, 6)} for i in (0, 2, 4)]},
     'trees': {k: {'features': int(t.n_features_in_), 'start': round(float(np.ravel(t._baseline_prediction)[0]), 8), 'trees': [nodes(p[0]) for p in t._predictors]} for k, t in T.items()}}
# a split that only asks whether a value is missing has an infinite threshold, which JSON cannot hold
json.dump({'kestrel': 1, 'slug': 'curve-hover', 'name': 'Curve Hover', 'version': 'v1', 'kind': 'curve-hover', 'task': 'race', 'license': 'CC-BY-4.0',
           'description': 'One front door for whatever a runner has. With races only it is the Kestrel Curve, unchanged. With runs it answers half way between one curve fitted to races and runs together and the set of trees that fits what you have, and says how much each counted. Heart rate helps most with a few runs and no race.',
           'trained_on': 'GoldenCheetah OpenData (osf.io/6hfpz, CC0): watch logs of adult runners, nearly all men, with races picked out by pace. The curve\'s shape comes from the Kestrel Curve (NRCD v2.0.0, CC BY 4.0).', 'weights': w}, open(out, 'w'), separators=(',', ':'), allow_nan=False)
r = np.random.default_rng(7); K = []; U = lambda a, b: float(r.uniform(a, b)); SF = ['track', 'road', 'xc', 'indoor']
for i in range(60):                                                                            # made-up runners: every mix of inputs, slow and fast, thin and long logs
    v5 = U(2.4, 5.6); hrm = U(170, 205); n = [0, 1, 2, 3, 4, 6, 12, 40, 150][i % 9]; k = [0, 1, 3, 30][(i // 2) % 4] if n else 1 + i % 3; hr = i % 3 != 0; races, runs = [], []
    for _ in range(k): d = float(r.choice([800, 1609.344, 3000, 5000, 10000, 21097.5])); races.append({'m': d, 'sec': round(d / (v5 * (5000 / d) ** .06) * U(1, 1.08), 1), 'days': int(U(1, 700)), 'surf': SF[int(r.integers(4))]})
    for _ in range(n):
        d = U(900, 26000); f = U(.62, .92); sec = d / (v5 * f); q = {'m': round(d, 1), 'sec': round(sec, 1), 'days': int(U(1, 330))}
        if U(0, 1) < .8: q['elapsed'] = round(sec * U(1, 1.2), 1)
        if hr: q.update(hr=round(hrm * (f + .05)), hr_max=round(hrm * min(1, f + .15)))
        if hr and U(0, 1) < .5: q['hr_5min'] = round(hrm * min(1, f + .1))
        if d > 1200 and U(0, 1) < .7: b = U(1000, min(d, 9000)); q['best'] = {'m': round(b, 1), 'sec': round(b / (v5 * min(1.05, f * U(1, 1.15))), 1), **({'hr': round(hrm * (f + .08))} if hr else {})}
        runs.append(q)
    if i % 4 == 3:                                                                             # and what real logs hold: no date, a race today, an old one, a stretch or a heart rate nobody has, a peak that is a glitch
        for r_, d in zip(races, (None, 0, 300, 500, 900)): r_['days'] = d
        for r_, x in zip(runs, ({'best': {'m': 1000, 'sec': 90}}, {'hr': 230, 'hr_max': 255}, {'elapsed': 99999.}, {'m': 2100, 'sec': 700.})): r_.update(x)
    c = {'races': races, 'runs': runs, 'sex': 'mf'[i % 2], 'age': int(U(14, 70)) if i % 4 else None}; want = []
    for d, s in ((800, 'track'), (5000, 'road'), (10000, 'xc'), (21097.5, 'road')): a = H({**c, 'target': {'m': d, 'surf': s}}); want.append(a and [d, s, a['sec'], a['lo'], a['hi'], a['path'], a.get('trusted')])
    K.append({**c, 'want': want})
json.dump(K, open(cases, 'w'), separators=(',', ':')); print(os.path.getsize(out) // 1024, 'KB of weights,', os.path.getsize(cases) // 1024, 'KB of cases')
