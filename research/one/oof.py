import sys, os, pickle, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'curve'))
import numpy as np, torch
from score_gc import door_answers
from sense import has, PATTERNS
D = os.path.expanduser('~/kestrel-lab-data'); g = lambda f: f'{D}/gc/{f}'; L = lambda f: pickle.load(open(g(f), 'rb'))
b = torch.load(g('dev.pt')); S = L('cv_final.pkl'); R = torch.load(g('read_dev.pt')); V = L('v6_dev.pkl')
H = door_answers(b, S, R, V)
y = b['ty'].numpy(); td = b['td'].numpy()
p = np.full(len(y), np.nan); name = np.array([''] * len(y), dtype=object)
for n in ['all runs', 'all runs + heart rate', 'races + all runs', 'races + all runs + heart rate']:
    if n not in H: continue
    k = has(b, n); p[k] = np.asarray(H[n][:, 0])[k]; name[k] = n
k = np.isfinite(p)
print(len(y), k.sum(), 100 * np.abs(np.expm1(p - y))[k].mean())
json.dump([dict(y=float(a), td=float(t), p=float(q), who=int(w), n=n) for a, t, q, w, n in zip(y[k], td[k], p[k], b['who'].numpy()[k], name[k])], open(f'{D}/think27/one/h2h/dev.hover-oof.json', 'w'))
