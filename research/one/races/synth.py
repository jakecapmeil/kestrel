"""Made-up runners who trained for about half a year and got faster the way a new high-school runner does: a time trial or two in summer, a
cross-country season, then indoor track. No real person's times are in here; the improvement rates are the arguments.
What they teach is one thing: how far to believe recent races when a young runner is improving quickly."""
import math, numpy as np, torch
from model import log_time, sp
TRACK = [400., 600., 800., 1000., 1600., 1609.344, 3000., 3200.]; TP = np.array([.08, .1, .24, .12, .16, .14, .06, .1]); XC = [4000., 4023.36, 5000., 5000., 5000.]; SPR = [60., 100., 200., 400.]


@torch.no_grad()
def make(model, n, seed=0, gain=(.055, .025), noise=.8, slow=.6):
    """n races with their history. gain: mean and sd of the improvement over 180 days (log time). noise, slow: share of the fitted race-to-race spread and slowdown, under 1 = a bit cleaner than life."""
    r = np.random.default_rng(seed); C = model.cov().numpy(); L = np.linalg.cholesky(C); male = r.integers(0, 2, n); z = model.mu.numpy()[male] + r.normal(size=(n, 4)) @ L.T * .9; z[:, 0] -= r.uniform(0, .12, n)
    H = 24; h = np.full((n, H, 4), np.nan); m = np.zeros(n); surf = np.zeros(n, int); y = np.zeros(n); g = np.clip(r.normal(*gain, n), -.01, .13); near, w = float(sp(model.near[0])) / 100, .15 + float(sp(model.near[1])); gr = (sp(model.ground) / 100).numpy(); shape = r.uniform(.6, 1.6, n)
    D, F, A, I = [], [], [], []
    for i in range(n):
        sprint = r.random() < .2; span = r.uniform(110, 190); now = r.uniform(20, span); t = []                 # days since the runner started; `now` is the race asked about
        for _ in range(r.integers(0, 3)): t.append((r.uniform(0, 50), r.choice([1600., 1609.344, 800.]), 1))    # summer trials
        for _ in range(r.integers(2, 7)): t.append((r.uniform(40, 110), r.choice(XC), 0) if not sprint else (r.uniform(40, 110), r.choice(SPR), 1))
        for _ in range(r.integers(2, 8)): t.append((r.uniform(105, 190), r.choice(SPR) if sprint else r.choice(TRACK, p=TP / TP.sum()), 2))
        t = sorted(((round(a), d, s) for a, d, s in t if a < now - 1), key=lambda v: v[0]); nx = (now, *((r.choice(SPR), 2) if sprint else (r.choice(XC), 0) if now < 105 else (r.choice(TRACK, p=TP / TP.sum()), 2)))
        if not t: t = [(0, 1600., 1)]
        for a, d, s in t + [nx]: D.append(d); F.append(s); A.append(round(now) - round(a) if a != nx[0] else 0); I.append(i)
    D, F, A, I = map(np.array, (D, F, A, I)); lt = log_time(torch.tensor(np.log(D)), torch.tensor(z[I]), sp(model.t0)[torch.tensor(male[I])])[0].numpy(); s, lam = (v.numpy() for v in model.noise(torch.tensor(F), torch.tensor(np.log(D)))); off = model.offsets(torch.tensor(F), torch.tensor(np.log(D))).numpy()
    back = g[I] * (A / 180.) ** shape[I]                                                                          # slower the further back
    ap = np.zeros(len(D)); gx = r.normal(size=n) * gr[0]
    for i in range(n): k = I == i; x = np.log(D[k]); K = near ** 2 * np.exp(-.5 * ((x[:, None] - x) / w) ** 2) + 1e-10 * np.eye(k.sum()); ap[k] = np.linalg.cholesky(K) @ r.normal(size=k.sum())
    out = lt + off + back + ap + gx[I] * (F == 0) + noise * s * r.normal(size=len(D)) + slow * r.exponential(1 / lam)
    for i in range(n): k = np.where(I == i)[0]; q = k[:-1][-H:]; h[i, :len(q)] = np.c_[D[q], np.exp(out[q]), F[q], np.maximum(A[q], 1)]; m[i], surf[i], y[i] = D[k[-1]], F[k[-1]], out[k[-1]]
    return h, m, surf, male, y
