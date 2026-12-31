import json, os, sys, numpy as np
from train import load
D = sys.argv[1]; T, h = load(D)
for sp in sys.argv[2:]:
    k = (T.split == sp).values; json.dump([dict(h=[r.tolist() for r in g if not np.isnan(r[0])], m=float(m), surf=int(s), male=int(x)) for g, m, s, x in zip(h[k], T.m[k], T.surf[k], T.male[k])], open(f'{D}/v3/{sp}.rows.json', 'w'))
