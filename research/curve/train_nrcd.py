"""Fit the hierarchical curve on NRCD: every hyperparameter by empirical Bayes, i.e. gradient descent on how well a
runner's earlier races predict the next one.   python3 train_nrcd.py <data dir> <family> [--enc] [--epochs N] [--tag T]
--enc adds the set encoder: a small permutation-invariant network that adjusts how much each result counts. It starts at
zero, so training starts from the plain hierarchical model. It never sees the target distance, so one runner has one curve."""
import argparse, json, math, os, sys, time
import numpy as np, pandas as pd, torch, torch.nn as nn
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from curve import FAMILIES, emg_nll, emg_quantile, fit, log_time

sp = nn.functional.softplus
inv = lambda x: math.log(math.expm1(x))
GATE = (1.0, 1.0)       # the network is fully on within one prior spread of the average runner's critical speed and fades out beyond
REACH = 2.0             # the average runner's pull stops growing past this many prior spreads. Must be under release() for the weights in use: see 2.3 of the paper

OPEN = (1e6, 1.0)       # no gate


def inside(z0, mu0, C, gate):
    """1 for runners like the ones the network was fitted on, falling to 0 outside: there the plain curve answers."""
    u = (z0[:, 0] - mu0[:, 0]).abs() / C[0, 0].sqrt(); return torch.exp(-.5 * ((u - gate[0]).clamp_min(0) / gate[1]) ** 2).unsqueeze(-1)


@torch.no_grad()
def release(m):
    """How many prior spreads from the average a lone slow race stops counting, at the distance and surface where that comes first. Its pull is
    capped at 1/tau. A Gaussian prior pulls back harder than that from here on, so every slower time would read as the same runner on a worse day."""
    lam = 100 / sp(m.tau); C = m.cov(); d = torch.log(torch.tensor([800., 1609.344, 5000., 10000., 21097.5])); z = m.mu.mean(0).expand(5, -1).clone(); z[:, 0] -= .5
    J = log_time(m.fam, d, z)[1]; return float((torch.sqrt(((J @ C) * J).sum(1))[:, None] * lam[None]).min())


class CurveModel(nn.Module):
    def __init__(self, fam, enc=False, gate=GATE):
        super().__init__(); self.fam = fam; self.reach = REACH; self.register_buffer('gate', torch.tensor(gate or OPEN)); p, _, m, sd = FAMILIES[fam]; self.p = p
        self.mu = nn.Parameter(torch.tensor([m, m]))                                   # prior mean, women then men
        self.Ld = nn.Parameter(torch.tensor(sd).log()); self.Lo = nn.Parameter(torch.zeros(p, p))   # prior covariance = L L'
        self.off = nn.Parameter(torch.tensor([0.03, 0.0, 0.0, 0.0])); self.offd = nn.Parameter(torch.zeros(4))   # xc, track, indoor, road
        self.s = nn.Parameter(torch.full((4,), inv(1.5))); self.tau = nn.Parameter(torch.full((4,), inv(3.0)))    # % of time
        self.q = nn.Parameter(torch.tensor(inv(2.0))); self.trend = nn.Parameter(torch.zeros(2))
        self.enc = None
        if enc:
            f, h = 13, 32
            self.enc = nn.ModuleDict({'tok': nn.Sequential(nn.Linear(f, h), nn.SiLU(), nn.Linear(h, h), nn.SiLU()),
                                      'out': nn.Sequential(nn.Linear(3 * h, h), nn.SiLU(), nn.Linear(h, 3)),
                                      'glob': nn.Sequential(nn.Linear(2 * h, h), nn.SiLU(), nn.Linear(h, 2 * p))})
            for k in ('out', 'glob'): nn.init.zeros_(self.enc[k][-1].weight); nn.init.zeros_(self.enc[k][-1].bias)

    def cov(self):
        L = torch.tril(self.Lo, -1) + torch.diag(self.Ld.exp()); return L @ L.T

    def offsets(self, surf, logd):
        # The slope is never negative, so a longer race is never predicted at a faster pace on any surface.
        fix = torch.tensor([1., 0., 1., 1.]); return (self.off * fix)[surf] + (self.offd.clamp_min(0) * fix)[surf] * (logd - math.log(5000.))

    def noise(self, surf, age):
        s = torch.sqrt((sp(self.s)[surf] / 100) ** 2 + (sp(self.q) / 100) ** 2 * age); return s, 100 / sp(self.tau)[surf]

    def posterior(self, b, iters=25, extra=None):
        mu0 = self.mu[b['male']]; P0 = torch.linalg.inv(self.cov()).expand(len(mu0), -1, -1)
        s, lam = self.noise(b['hs'], b['ha']); bias = self.offsets(b['hs'], b['hd']) + self.trend[b['male']].unsqueeze(1) * b['ha']
        if self.enc is None: return fit(self.fam, mu0, P0, b['hd'], b['hy'], s, lam, b['mask'], bias, extra, iters, self.reach)
        with torch.no_grad(): z0, _ = fit(self.fam, mu0, P0, b['hd'], b['hy'], s, lam, b['mask'], bias, None, 15, self.reach)
        lt, _ = log_time(self.fam, b['hd'], z0.unsqueeze(1).expand(*b['hd'].shape, self.p)); r = ((b['hy'] - bias - lt).detach() * 20).clamp(-4, 4)
        x = torch.cat([(b['hd'] - 8.5).unsqueeze(-1), nn.functional.one_hot(b['hs'], 4).to(r.dtype), b['ha'].unsqueeze(-1), b['ha'].sqrt().unsqueeze(-1),
                       r.unsqueeze(-1), r.abs().unsqueeze(-1), (b['male'].unsqueeze(1) * 1.0).expand_as(r).unsqueeze(-1), (b['ha'] < 0.17).unsqueeze(-1) * 1.0,
                       (b['mask'].sum(1, keepdim=True).log().expand_as(r)).unsqueeze(-1), ((z0[:, :1] - mu0[:, :1]) * 5).expand_as(r).unsqueeze(-1)], -1)
        m = b['mask'].unsqueeze(-1); h = self.enc['tok'](x) * m; mean = h.sum(1) / m.sum(1); mx = (h - 1e9 * (1 - m)).amax(1); ctx = torch.cat([mean, mx], -1)
        o = self.enc['out'](torch.cat([h, ctx.unsqueeze(1).expand(-1, h.shape[1], -1)], -1)); g = self.enc['glob'](ctx); on = inside(z0, mu0, self.cov(), self.gate)
        s = s * torch.exp(on * o[..., 0].clamp(-2, 2)); lam = lam * torch.exp(on * o[..., 1].clamp(-2, 2)); bias = bias + 0.05 * on * torch.tanh(o[..., 2])
        # The set's own factor: diagonal precision (relative to the prior's) and a mean shift, both zero at the start.
        d = on * P0.diagonal(dim1=1, dim2=2) * sp(g[:, :self.p]) * torch.tanh(g[:, self.p:]).abs(); sh = torch.tanh(g[:, self.p:]) * self.cov().diagonal().sqrt()
        ex = (torch.diag_embed(d), d * sh)
        return fit(self.fam, mu0, P0, b['hd'], b['hy'], s, lam, b['mask'], bias, ex, iters, self.reach)

    def forward(self, b, iters=25):
        z, P = self.posterior(b, iters); lt, J = log_time(self.fam, b['d'], z)
        var = (J * torch.linalg.solve(P, J.unsqueeze(-1)).squeeze(-1)).sum(-1); s, lam = self.noise(b['surf'], torch.zeros_like(b['d']))
        return lt + self.offsets(b['surf'], b['d']), torch.sqrt(s ** 2 + var), lam, z


def batch(h, m, surf, male, y):
    """h: runners x results x (metres, seconds, surface, days ago), empty places nan"""
    k = ~np.isnan(h[..., 0]); h0 = np.where(k[..., None], h, 0); t = lambda x: torch.tensor(np.asarray(x))
    return {'hd': t(np.log(np.where(k, h[..., 0], 5000.))), 'hy': t(np.log(np.where(k, h[..., 1], 1200.))), 'hs': t(np.where(k, h[..., 2], 1).astype(int)), 'ha': t(h0[..., 3] / 365.),
            'mask': t(k * 1.0), 'd': t(np.log(m.astype(float))), 'surf': t(surf.astype(int)), 'male': t(male.astype(int)), 'y': t(y)}


def load(D, rel='nrcd'):
    T = pd.read_pickle(f'{D}/{rel}/targets.pkl').reset_index(drop=True); return T, batch(np.load(f'{D}/{rel}/hist.npy'), T.m.values, T.surf.values, T.male.values, T.y.values)


def restore(m, path):
    """Weights with the gate they were trained with; files from before the gate have none."""
    sd = torch.load(path); sd.setdefault('gate', torch.tensor(OPEN, dtype=sd['mu'].dtype)); m.load_state_dict(sd); return m


def take(b, i): return {k: v[i] for k, v in b.items()}
def mae(y, p): return float(100 * np.abs(np.expm1(p - y)).mean())


@torch.no_grad()
def predict(model, b, idx, bs=4096):
    out = []
    for i in range(0, len(idx), bs):
        m, s, lam, z = model(take(b, idx[i:i + bs])); out.append(torch.cat([torch.stack([m, m + emg_quantile(.5, s, lam), m + emg_quantile(.1, s, lam), m + emg_quantile(.9, s, lam), emg_nll(take(b, idx[i:i + bs])['y'] - m, s, lam)], 1), z], 1))
    return torch.cat(out).numpy()


if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('data'); a.add_argument('fam'); a.add_argument('--enc', action='store_true'); a.add_argument('--epochs', type=int, default=6)
    a.add_argument('--lr', type=float, default=0.02); a.add_argument('--tag', default=''); a.add_argument('--threads', type=int, default=2); a.add_argument('--init', default=''); a.add_argument('--seed', type=int, default=0)
    a = a.parse_args(); torch.set_num_threads(a.threads); torch.manual_seed(a.seed); T, b = load(a.data, 'nrcd200'); tag = a.tag or a.fam + ('_enc' if a.enc else '')
    pool = np.where(T.split == 'pool')[0]; ath = np.sort(T.athlete_id[pool].unique()); va = set(np.random.default_rng(7).choice(ath, len(ath) // 12, replace=False)); isva = T.athlete_id.isin(va).values
    tr = torch.tensor(pool[~isva[pool]]); vi = torch.tensor(pool[isva[pool]]); os.makedirs(f'{a.data}/runs', exist_ok=True)
    model = CurveModel(a.fam, a.enc)
    if a.init: model.load_state_dict(torch.load(a.init), strict=False)
    enc = [p for n, p in model.named_parameters() if n.startswith('enc.')]; hyp = [p for n, p in model.named_parameters() if not n.startswith('enc.')]
    opt = torch.optim.Adam([{'params': hyp, 'lr': a.lr}] + ([{'params': enc, 'lr': 2e-3}] if enc else [])); bs = 2048; steps = a.epochs * (len(tr) // bs); n = 0; best = 1e9
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, [g['lr'] for g in opt.param_groups], total_steps=steps, pct_start=0.15)
    for ep in range(a.epochs):
        t0 = time.time(); perm = tr[torch.randperm(len(tr))]; tot = 0
        for i in range(len(tr) // bs):
            c = take(b, perm[i * bs:(i + 1) * bs]); m, s, lam, _ = model(c); loss = emg_nll(c['y'] - m, s, lam).clamp(max=20).mean()
            opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(model.parameters(), 1.0); opt.step(); sched.step(); tot += loss.item(); n += 1
        v = predict(model, b, vi); yv = b['y'][vi].numpy(); print(f'{tag} ep{ep} train {tot / (len(tr) // bs):.4f} val nll {v[:, 4].mean():.4f} mae {mae(yv, v[:, 1]):.3f} {time.time() - t0:.0f}s', flush=True)
        if v[:, 4].mean() < best: best = v[:, 4].mean(); torch.save(model.state_dict(), f'{a.data}/runs/{tag}.pt')
    model.load_state_dict(torch.load(f'{a.data}/runs/{tag}.pt')); T, b = load(a.data); devA = torch.tensor(np.where(T.split == 'A')[0]); p = predict(model, b, devA); y = b['y'][devA].numpy()
    print(tag, 'DEV-A', json.dumps({'mae': round(mae(y, p[:, 1]), 3), 'nll': round(float(p[:, 4].mean()), 4), 'cover80': round(float(((y >= p[:, 2]) & (y <= p[:, 3])).mean() * 100), 1), 'lite': round(mae(y, T.lite.values[devA]), 3)}))
