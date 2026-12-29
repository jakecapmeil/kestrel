"""The front door behaves.   python3 check_hover.py <data dir> [model name]
Races only give the shipped race curve's numbers (scripts/curve-cases.json); a watch log asked through the door gets the answer that was scored; nothing breaks on odd input."""
import json, math, os, pickle, sys
import numpy as np, torch
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import sense
from hover import Hover, mix
from reader import ask
from sense import build, door, n_runs, pattern, predict
D = sys.argv[1]; name = sys.argv[2] if len(sys.argv) > 2 else 'sense'; H = Hover(D, name); bad = []; n = 0


def ok(c, msg):
    global n; n += 1
    if not c: bad.append(msg)


SEX = {0: 'f', 1: 'm'}; SURFS = [100, 300, 500]
for i, c in enumerate(json.load(open(f'{HERE}/../../scripts/curve-cases.json'))['race']):                   # 1. races only
    r = H({'races': c['results'], 'target': {'m': c['m'], 'surf': c['surf']}, 'sex': SEX[int(c['male'])]}); ok(r['path'] == 'race curve' and all(abs(a / b - 1) < 3e-4 for a, b in zip((r['sec'], r['lo'], r['hi']), c['want'])), f'race case {i}: {r} not {c["want"]}')
A = [a for a in pickle.load(open(f'{D}/gc/dev.pkl', 'rb')) if a['tg']][:40]; off = []
for a in A:                                                                                                  # 2. a watch log
    i = a['tg'][-1]; X = a['X']; T = np.floor(X[i, 0]); b = build([{**a, 'tg': [i]}]); q = {'runs': [], 'races': [], 'target': {'m': X[i, 1], 'surf': 'road'}, 'sex': 'm' if a['male'] else 'f', 'age': int((T - 693596) / 365.25 + 1900 - a['yob']) if a['yob'] > 1920 else None}; R = sense.past_races(X, T); v = lambda z: None if z != z else float(z)
    for r in X[X[:, 0] < T]: (q['races'] if r[0] in R else q['runs']).append({'m': r[1], 'sec': r[2], 'days': T - r[0] + (.6 if r[0] in R else .3), 'surf': 'road'} if r[0] in R else {'m': r[1], 'sec': r[2], 'days': max(1, T - r[0] + .3), 'elapsed': v(r[3]), 'hr': v(r[4]), 'hr_max': v(r[5] + 2), 'hr_5min': v(r[6]), 'best': {'m': v(r[13]), 'sec': v(r[14]), 'hr': v(r[15])}})
    if n_runs(b)[0] <= 5: continue
    p = ('races + ' if R else '') + 'all runs' + (' + heart rate' if float((b['x'][..., 1] * b['mask']).sum()) else ''); c = door(H.m, b, ask(H.trees, b), p); s = predict(H.m, c)[0, :3]; z = H(q); off += [abs(z['sec'] / math.exp(s[0]) - 1), abs(z['hi'] / math.exp(s[2]) - 1)]
ok(len(off) > 60 and max(off) < .02 and np.median(off) < .002, f'the door and the scored path differ by up to {100 * max(off):.2f}%, median {100 * np.median(off):.2f}%')
q = {'races': [{'m': 5000, 'sec': 1200, 'days': 40, 'surf': 'road'}], 'target': {'m': 10000, 'surf': 'road'}}; jog = lambda d, **k: {'m': 8000, 'sec': 2700, 'days': d, **k}; base = H(q)['sec']                       # 3. shape and odd input
one = H({**q, 'runs': [jog(3)]}); ok(abs(one['sec'] / base - 1) < .04, f'one jog moved a 10K from {base} to {one["sec"]}'); ok('33%' in one['path'], one['path'])
for extra in ({}, {'hr': 150, 'hr_max': 171}, {'hr': 0}, {'hr': 400}, {'cadence': 170, 'climb': 60}):
    log = [jog(d, **extra) for d in range(1, 60, 3)]; was = 0; r = None
    for race in ([], q['races']):
        was = 0
        for m in (800, 1609, 3000, 5000, 10000, 21097.5, 42195): r = H({'races': race, 'runs': log, 'target': {'m': m, 'surf': 'road'}}); ok(r['lo'] < r['sec'] < r['hi'] and r['sec'] / m >= was, f'{m} m, {extra}: {r}'); was = r['sec'] / m
    ok(abs(sum(r['trusted'].values()) - 1) < .03, f'trust adds to {sum(r["trusted"].values())}'); ok(('cadence' in r['ignored']) == ('cadence' in extra), str(r['ignored']))
ok(H({'target': {'m': 5000}}) is None, 'nothing to go on should be no answer'); ok(H({'runs': [{'m': 5000, 'sec': 60, 'days': 2}], 'target': {'m': 5000}}) is None, 'an impossible run should be dropped')
f = [H({'runs': [{'m': 8000, 'sec': 8 * p, 'days': d} for d in range(2, 40, 4)], 'target': {'m': 5000}})['sec'] for p in range(230, 460, 20)]; ok(all(b > a for a, b in zip(f, f[1:])), f'slower running gave a faster 5K: {f}')
print('\n'.join(['FAIL ' + x for x in bad[:12]] + [f'{len(bad)} of {n} FAILED' if bad else f'ok: {n} front door checks hold; the door and the scored path differ by {100 * np.median(off):.3f}% (median), {100 * max(off):.2f}% at most'])); sys.exit(bool(bad))
