import json, os, pickle, numpy as np
D = os.path.expanduser('~/kestrel-lab-data/think27/one/h2h')
oof = json.load(open(f'{D}/dev.hover-oof.json')); preds = json.load(open(f'{D}/dev.pred.json'))
key = lambda s, m: (round(float(np.log(s)), 4), round(float(np.log(m)), 4))
P = {key(r['sec'], r['m']): r for r in preds}
rows = [(o, P.get((round(o['y'], 4), round(o['td'], 4)))) for o in oof]
rows = [(o, p) for o, p in rows if p and p.get('one') and p.get('curve')]
# One's shipped head was trained on the pilot's runners, who come from dev. They cannot judge the blend.
people = pickle.load(open(os.path.expanduser('~/kestrel-lab-data/gc/dev.pkl'), 'rb'))
pilot = {c['id'] for c in pickle.load(open(os.path.expanduser('~/kestrel-lab-data/think27/engine/run_cases.pkl'), 'rb'))}
# o['who'] and p['id'] number runners differently; p['id'] indexes dev.pkl.
assert len({(o['who'], p['id']) for o, p in rows}) == len({o['who'] for o, _ in rows})
all_n = len(rows)
rows = [(o, p) for o, p in rows if people[p['id']]['id'] not in pilot]
print('dropped pilot-runner targets', all_n - len(rows), 'of', all_n, 'pilot runners', len(pilot))
y = np.array([o['y'] for o, _ in rows]); h = np.array([o['p'] for o, _ in rows])
one = np.log([p['one'] for _, p in rows]); c = np.log([p['curve'] for _, p in rows]); who = np.array([o['who'] for o, _ in rows]); m = np.exp([o['td'] for o, _ in rows])
E = lambda q: 100 * np.abs(np.expm1(q - y))
print('matched', len(y), 'of', len(oof), 'hover', E(h).mean().round(3), 'one', E(one).mean().round(3), 'curve', E(c).mean().round(3))
grid = np.linspace(-.2, 1, 25); shift = np.linspace(-.03, .02, 21)
fold = who % 5
def cv(other, mask):
    out = h.copy(); picks = []
    for f in range(5):
        tr = mask & (fold != f); a, s = min(((a, s) for a in grid for s in shift), key=lambda z: E((1 - z[0]) * h + z[0] * (other + z[1]))[tr].mean())
        te = mask & (fold == f); out[te] = ((1 - a) * h + a * (other + s))[te]; picks.append((round(float(a), 2), round(float(s), 4)))
    return out, picks
def boot(g, w):
    u, i = np.unique(w, return_inverse=True); ix = np.random.default_rng(0).integers(0, len(u), (4000, len(u)))
    q = np.bincount(i, g)[ix].sum(1) / np.bincount(i)[ix].sum(1); return f'{g.mean():+.3f} [{np.percentile(q, 2.5):+.3f}, {np.percentile(q, 97.5):+.3f}]'
for label, other in [('One', one), ('Curve', c)]:
    out, picks = cv(other, m > 0)
    print('blend hover+' + label, E(out).mean().round(3), 'gain over hover', boot(E(h) - E(out), who), picks)
for label, lo, hi in [('5K', 0, 7000), ('10K', 7000, 16000), ('half', 16000, 30000), ('marathon', 30000, 5e4)]:
    k = (m >= lo) & (m < hi); print(label, k.sum(), 'hover', E(h)[k].mean().round(3), 'one', E(one)[k].mean().round(3), 'curve', E(c)[k].mean().round(3))

print('--- caps on how far training may move the race curve (dev, out of fold)')
full = 0.85 * h + 0.15 * one
print('uncapped', E(full).mean().round(3), 'curve', E(c).mean().round(3))
d = full - c
print('move from curve, percentiles', np.percentile(100 * d, [1, 5, 25, 50, 75, 95, 99]).round(1))
for slow in [.0, .02, .03, .04, .05, .06, .08, .10, .15]:
    q = c + np.clip(d, -.12, slow); hit = 100 * (d > slow).mean()
    print(f'slow cap {slow:.2f}  err {E(q).mean():.3f}  vs uncapped {boot(E(full) - E(q), who)}  capped {hit:.0f}%')
for fast in [.04, .06, .08, .10, .15, .25]:
    q = c + np.clip(d, -fast, 1); print(f'fast cap {fast:.2f}  err {E(q).mean():.3f}')
