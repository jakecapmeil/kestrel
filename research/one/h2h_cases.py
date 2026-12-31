"""Identical inputs for Curve, Curve Hover and One on the GoldenCheetah runners One never trained on.
python3 -B research/one/h2h_cases.py ~/kestrel-lab-data <dev|test> <private out.jsonl>"""
import json
import pickle
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'curve'))
from sense import past_races

root, split, out = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
people = pickle.load(open(root / f'gc/{split}.pkl', 'rb'))
v = lambda z: None if z != z else float(z)
n = 0
with open(out, 'w') as f:
    for who, a in enumerate(people):
        X = a['X']
        for i in a['tg']:
            T = int(np.floor(X[i, 0]))
            anchors = past_races(X, T) | past_races(X, T, True)
            races, runs = [], []
            for r in X[(X[:, 0] < T) & (X[:, 0] >= T - 280)]:
                m, sec, days = float(r[1]), float(r[2]), max(1, T - int(r[0]))
                if r[0] in anchors:
                    races.append(dict(m=m, sec=sec, days=days, surf='road'))
                    continue
                best = dict(m=v(r[13]), sec=v(r[14]), hr=v(r[15])) if np.isfinite(r[13]) else None
                runs.append(dict(m=m, sec=sec, days=days, elapsed=v(r[3]), hr=v(r[4]), hr_max=v(r[5] + 2), hr_5min=v(r[6]), best=best))
            age = int((T - 693596) / 365.25 + 1900 - a['yob']) if a['yob'] > 1920 else None
            print(json.dumps(dict(id=who, m=float(X[i, 1]), sec=float(X[i, 2]), male=int(a['male']), age=age,
                                  races=races, runs=runs)), file=f)
            n += 1
print(split, len(people), 'runners', n, 'targets')
