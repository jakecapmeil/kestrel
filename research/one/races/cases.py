"""Made-up runners and the Python model's answers, for scripts/check-races.mjs.   python3 cases.py <data dir> <tag> ../../../scripts/race-cases.json"""
import json, sys, numpy as np, torch
from model import batch, predict
from score import restore
D, tag, out = sys.argv[1:4]; m = restore(D, tag); S = ['xc', 'track', 'indoor', 'road', 'steeple']
R = [([(5000, 1150, 0, 40), (1600, 300, 1, 200)], 1, (3200, 1)), ([(100, 11.4, 1, 20), (200, 23.1, 1, 20)], 1, (400, 2)), ([(60, 7.9, 2, 12), (200, 26.4, 2, 12), (400, 59.8, 1, 300)], 0, (200, 1)), ([(3000, 640, 4, 30), (1500, 262, 1, 45), (5000, 1010, 1, 90)], 1, (3000, 4)),
     ([(5000, 1890, 3, 9)], 0, (10000, 3)), ([(5000, 2400, 3, 9)], 1, (100, 1)), ([(42195, 11400, 3, 60), (21097.5, 5300, 3, 100), (10000, 2350, 3, 150)], 1, (42195, 3)), ([(800, 131 + i, 1, 400 + 9 * i) for i in range(20)] + [(800, 126, 1, 20), (1600, 282, 2, 12), (400, 57, 2, 8)] + [(5000, 1040 + 4 * i, 0, 90 + 7 * i) for i in range(1)], 1, (1600, 2)), ([(1609.344, 330, 2, 5)], 0, (800, 2)), ([(8000, 1700, 0, 30), (6000, 1500, 0, 400), (1000, 175, 2, 700)], 0, (5000, 1))]
H = np.full((len(R), 24, 4), np.nan)
for i, (h, *_) in enumerate(R): H[i, :len(h)] = h
P = predict(m, batch(H, [q[0] for *_, q in R], [q[1] for *_, q in R], [g for _, g, _ in R], np.zeros(len(R))))
json.dump([{'results': [{'m': a, 'sec': b, 'surf': S[c], 'days': d} for a, b, c, d in h], 'male': g, 'm': q[0], 'surf': S[q[1]], 'want': [round(float(v), 6) for v in p[:4]]} for (h, g, q), p in zip(R, P)], open(out, 'w'), indent=0)
