"""KestrelPredict-Short v1.1 on high-school sprinters: its pair lines are dominated by elite marks. Measure the teen offset
per target on the Ontario TRAIN half, move the intercepts of the pairs that predict that target, score on the holdout half.
  python3 -I short.py <data dir> [--write]     (--write saves models/kestrelpredict-short.json, the built-in since v1.2)
The starting point is v1.1, kept in baseline/kestrelpredict-short-v1.1.json, so the study reruns from the same file.
Sources are the runner's bests at the same championship (1-5 days earlier), so in-season improvement can't pass for a
pair-line error; the 'any' window (1-730 days) is shown too, as Kestrel sees it."""
import copy, json, os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
V11 = f'{HERE}/baseline/kestrelpredict-short-v1.1.json'   # the file the edit starts from

D = sys.argv[1]; O = pd.read_pickle(f'{D}/ontario.pkl').sort_values(['athlete_id', 'date']); KEY = {100: '100', 200: '200', 400: '400', 800: '800', 1500: '1500', 3000: '3000'}
cases = []
for aid, g in O.groupby('athlete_id'):
    for t in g.itertuples():
        age = (t.date - g.date).dt.days
        for win, (a, b) in (('same-meet', (1, 5)), ('any', (1, 730))):
            h = g[(age >= a) & (age <= b)]
            if not len(h): continue
            pr = h.groupby('m').sec.min()
            cases.append(dict(aid=int(aid), half='holdout' if t.holdout else 'train', win=win, target=KEY[int(t.m)], y=float(np.log(t.sec)),
                              prs=[dict(key=KEY[int(m)], m=float(m), sec=float(s), surf='track') for m, s in pr.items()],
                              ev=dict(key=KEY[int(t.m)], m=float(t.m), surf='track'), sex='m' if t.male else 'f'))
json.dump(cases, open(f'{D}/short_cases.json', 'w'))
V = run_js(V11, f'{D}/short_cases.json', f'{D}/short_v11.json')
ok = V.sec.notna().values; V['r'] = V.y - np.log(V.sec.astype(float))

print('## 1. Shipped v1.1 on Ontario runners: median log residual (+ = ran slower than predicted), coverage')
for win in ('same-meet', 'any'):
    t = V[ok & (V.win == win)].groupby(['target', 'half']).agg(n=('r', 'size'), median=('r', lambda r: 100 * r.median()),
        cover=('r', lambda r: 100 * np.mean((V.y[r.index] >= np.log(V.lo[r.index].astype(float))) & (V.y[r.index] <= np.log(V.hi[r.index].astype(float))))))
    print(f'-- sources: {win}'); print(t.unstack('half').round(2).to_string())

print('\n## 1b. Is the sprint offset wind? Same-meet sources, both halves: raw times, 100/200 m races with a legal wind (<= +2.0 m/s,')
print('     recorded) as the target, and every 100/200 m time (targets and sources) corrected to still air')
wc = []
for aid, g in O.groupby('athlete_id'):
    for t in g[g.m <= 400].itertuples():
        age = (t.date - g.date).dt.days; h = g[(age >= 1) & (age <= 5)]
        if not len(h): continue
        for var, col in (('raw', 'sec'), ('still-air', 'sec_still')):
            if var == 'raw' and t.m < 400 and not (t.wind <= 2.0): continue
            pr = h.groupby('m')[col].min()
            wc.append(dict(aid=int(aid), half='holdout' if t.holdout else 'train', var=var, target=KEY[int(t.m)], y=float(np.log(getattr(t, col))),
                           prs=[dict(key=KEY[int(m)], m=float(m), sec=float(s_), surf='track') for m, s_ in pr.items()],
                           ev=dict(key=KEY[int(t.m)], m=float(t.m), surf='track'), sex='m' if t.male else 'f'))
json.dump(wc, open(f'{D}/short_wind.json', 'w'))
W = run_js(V11, f'{D}/short_wind.json', f'{D}/short_wind_out.json').dropna(subset=['sec']); W['r'] = W.y - np.log(W.sec.astype(float))
print(W.groupby(['target', 'var', 'half']).r.agg(n='size', median=lambda r: round(100 * r.median(), 2)).unstack('half').to_string())

print('\n## 2. Edit: for each sprint target t, add delta_t to `a` of every pair that predicts t')
T = V[ok & (V.half == 'train') & (V.win == 'same-meet')]; delta = {}
for t in ('100', '200', '400'):
    r = T[T.target == t].r.values; delta[t] = float(np.median(r) * len(r) / (len(r) + 30))   # shrunk toward 0
    print(f'  {t} m: train-half median {100*np.median(r):+.2f}% (n={len(r)}), delta {100*delta[t]:+.2f}%')
# The inverse-variance weights over a target's pairs sum to 1, so this moves every prediction of t by exactly delta_t.
m0 = load_model(V11)
def shifted(sign):
    m = copy.deepcopy(m0)
    for p in m['weights']['pairs']:
        if p['t'] in delta: p['a'] += sign * delta[p['t']]
    return m
edit, ctrl = shifted(1), shifted(-1)
edit.update(version='v1.2', description=m0['description'] + ' v1.2 moves the 100, 200 and 400 m lines to high-school sprinters.',
            trained_on=m0['trained_on'].rstrip('.') + f'. v1.2: the intercepts of the {sum(p["t"] in delta for p in edit["weights"]["pairs"])} pairs that predict the '
            f'100, 200 and 400 m are moved by {", ".join(f"{100*v:+.2f}%" for v in delta.values())}: the shrunk median offset of same-meet predictions '
            'on the Ontario training half (research/weight-edits/short.py).')
for name, m in (('edit', edit), ('control', ctrl)): json.dump(m, open(f'{D}/short_{name}.json', 'w'))
E = run_js(f'{D}/short_edit.json', f'{D}/short_cases.json', f'{D}/short_e.json'); C = run_js(f'{D}/short_control.json', f'{D}/short_cases.json', f'{D}/short_c.json')

print('\n## 3. Ontario holdout half (never fitted): MAE, edit and control vs v1.1')
for win in ('same-meet', 'any'):
    for t in ('100', '200', '400'):
        s = (ok & (V.half == 'holdout') & (V.win == win) & (V.target == t)).values; y = V.y.values[s]; a = V.aid.values[s]
        pv, pe, pc = (np.log(X_.sec.values[s].astype(float)) for X_ in (V, E, C))
        cv = lambda X_: cover(y, np.log(X_.lo.values[s].astype(float)), np.log(X_.hi.values[s].astype(float)))
        d, c_ = boot_paired(y, pe, pv, a); dc, _ = boot_paired(y, pc, pv, a)
        print(f'  {win:9s} {t:>3s} m n={s.sum():4d}: MAE {mae(y, pv):.2f}% -> {mae(y, pe):.2f}% ({ci(d, c_)}), control {dc:+.2f} | '
              f'median {100*np.median(y-pv):+.2f} -> {100*np.median(y-pe):+.2f} | coverage {cv(V):.0f}% -> {cv(E):.0f}%')

print('\n## 4. Retention on college runners: NRCD 400 m from flat PRs (NRCD PBs were in v1.1\'s fit, so in-sample)')
R = pd.read_pickle(f'{D}/results.pkl'); R = R[R.surf.isin(['track', 'indoor'])].sort_values(['athlete_id', 'date'])
NK = {400: '400', 800: '800', 1000: '1000', 1500: '1500', 1600: '1600', 1609.34: 'mile', 3000: '3000', 3200: '3200', 5000: '5000'}; nc = []
for aid, g in R.groupby('athlete_id'):
    for t in g[g.m == 400].itertuples():
        age = (t.date - g.date).dt.days; h = g[(age >= 1) & (age <= 730) & g.m.isin(list(NK))]
        if len(h): nc.append(dict(aid=int(aid), y=float(np.log(t.sec)), sex='m' if t.male else 'f', ev=dict(key='400', m=400.0, surf='track'),
                                  prs=[dict(key=NK[m], m=float(m), sec=float(s), surf='track') for m, s in h.groupby('m').sec.min().items()]))
json.dump(nc, open(f'{D}/short_nrcd.json', 'w'))
NV = run_js(V11, f'{D}/short_nrcd.json', f'{D}/sn_v.json').dropna(subset=['sec']); NE = run_js(f'{D}/short_edit.json', f'{D}/short_nrcd.json', f'{D}/sn_e.json').dropna(subset=['sec'])
d, c_ = boot_paired(NV.y.values, np.log(NE.sec.values), np.log(NV.sec.values), NV.aid.values)
print(f'  n={len(NV)}: MAE {mae(NV.y.values, np.log(NV.sec.values)):.2f}% -> {mae(NV.y.values, np.log(NE.sec.values)):.2f}% ({ci(d, c_)})')

if '--write' in sys.argv:
    json.dump(edit, open(f'{REPO}/models/kestrelpredict-short.json', 'w'), separators=(',', ':'))
    print('\nwrote models/kestrelpredict-short.json')
