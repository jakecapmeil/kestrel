"""Made-up runners and Python's own answers for them, to hold src/curve.js to.   python3 cases.py <data dir> <race tag> <marathon tag> <out.json>
No real athlete is in this file: results come from a made-up curve with noise, training days from a made-up habit.
From 14:00 to about 59:00 for 5K, so the runners far from the training data (where the networks fade out) are held to it too."""
import json, os, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from data_bmclab import load_inputs
import train_load as TL, train_nrcd as TR
D, race, mara, out = sys.argv[1:5]; torch.set_default_dtype(torch.float64); r = np.random.default_rng(3); S = ['xc', 'track', 'indoor', 'road']; EV = [400, 800, 1000, 1500, 1609.344, 3000, 3200, 5000, 8000, 10000, 21097.5]; Q = {'race': [], 'marathon': []}
m = TR.restore(TR.CurveModel('omni4', True), f'{D}/runs/{race}.pt'); n = 60; H = np.full((n, 24, 4), np.nan); T = np.zeros((n, 3))
for i in range(n):
    k = [1, 2, 3, 5, 8, 14, 24][i % 7]; five = 840 * 4.2 ** r.uniform(); T[i] = r.choice(EV), r.integers(0, 4), r.integers(0, 2)
    for j in range(k): x = r.choice(EV); H[i, j] = x, round(five * (x / 5000) ** r.uniform(1.04, 1.1) * np.exp(abs(r.normal(0, .03))), 1), 0 if x >= 5000 and r.random() < .5 else r.integers(1, 4), r.integers(1, 700)
P = TR.predict(m, TR.batch(H, T[:, 0], T[:, 1], T[:, 2], np.zeros(n)), torch.arange(n))
for h, t, p in zip(H, T, P): Q['race'].append(dict(results=[dict(m=float(x[0]), sec=float(x[1]), surf=S[int(x[2])], days=int(x[3])) for x in h if x[0] == x[0]], m=float(t[0]), surf=S[int(t[1])], male=int(t[2]), want=[round(float(v), 4) for v in np.exp(p[1:4])]))
m = TR.restore(TL.LoadModel('load'), f'{D}/runs/{mara}.pt'); W, E, X = [], [], []
for i in range(24):
    span = int(r.integers(60, 300)); per = r.uniform(.3, .95); pace = r.uniform(3.6, 10); a = np.array([d for d in range(1, min(span, 190)) if r.random() < per]); km = np.round(np.where(a % 7 == 0, r.uniform(14, 32, len(a)), r.uniform(3, 14, len(a))), 2); mn = np.round(km * pace * r.uniform(.85, 1.12, len(a)), 2)
    w, e = load_inputs(a, km, mn, span); W.append(w); E.append(e); X.append((a, km, mn, int(r.integers(0, 2)), int(r.integers(-1, 3)), span))
P = TL.predict(m, TL.batch(dict(ef=np.array(E), wk=np.array(W), male=np.array([x[3] for x in X]), age=np.array([x[4] for x in X]), y=np.zeros(len(X)))), torch.arange(len(X)))
for x, p in zip(X, P): Q['marathon'].append(dict(days=[[int(a), float(b), float(c)] for a, b, c in zip(*x[:3])], male=x[3], age=x[4] if x[4] >= 0 else 3, span=x[5], want=[round(float(v), 3) for v in np.exp(p[:3])]))
json.dump(Q, open(out, 'w'), separators=(',', ':')); print(out, os.path.getsize(out) // 1024, 'KB')
