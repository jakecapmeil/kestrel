"""One v3: one speed-duration curve per runner from 60 m to the marathon, whose level moves through time.

Three changes to the Kestrel Curve (research/curve):
 1. Shared drift. The old curve gave every old result its own private error for being old, so ten slow races from last season
    averaged their errors away and outvoted three fast ones from last month. Here fitness is a path: results that are old together are
    wrong together. cov(drift_i, drift_j) = level^2 min(a_i, a_j) + tilt^2 x_i x_j min(a_i, a_j) + slope^2 r(a_i) r(a_j), a = years before today,
    x = ln distance from the mile, r(a) = rate (1 - exp(-a / rate)): the runner's own rate of improvement, which is a random effect.
 2. A start. ln t = ln(T(d; z) + t0): getting up to speed costs a fixed time, which is what separates 60 m from 200 m.
 3. Strengths. A runner can be better at the mile than four numbers allow, or lose more on grass than most. Both are random effects:
    near^2 exp(-(x_i - x_j)^2 / 2 w^2) over distance, and one effect for each of cross country, road and steeplechase. They apply to the
    distance and surface asked about too, so a fresh mile says more about the next mile than about the next 5K.
The drift and strengths are integrated out by Laplace's method inside the same Newton solve, so the answer is still one curve with an error on every number."""
import math, os, sys
import numpy as np, torch, torch.nn as nn
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'curve'))
from curve import emg_factor, emg_nll, emg_quantile, log_time as curve_time
sp = nn.functional.softplus; inv = lambda x: math.log(math.expm1(x)); NS = 5; XM = math.log(1609.344)


def log_time(logd, z, t0, lt0=None):
    """ln seconds including the start, and its Jacobian in z"""
    lt, J = curve_time('omni4', logd, z, lt0); t = lt.exp(); return torch.log(t + t0), J * (t / (t + t0)).unsqueeze(-1), lt.detach()


class Net(nn.Module):
    """Looks at all of a runner's results together and adjusts how much each one counts. Never sees the distance asked about."""
    def __init__(self, f, h, p):
        super().__init__(); self.tok = nn.Sequential(nn.Linear(f, h), nn.SiLU(), nn.Linear(h, h), nn.SiLU())
        self.out = nn.Sequential(nn.Linear(3 * h, h), nn.SiLU(), nn.Linear(h, 3)); self.glob = nn.Sequential(nn.Linear(2 * h, h), nn.SiLU(), nn.Linear(h, 2 * p + 2))
        for k in (self.out, self.glob): nn.init.zeros_(k[-1].weight); nn.init.zeros_(k[-1].bias)

    def forward(self, x, m):
        h = self.tok(x) * m; ctx = torch.cat([h.sum(1) / m.sum(1), (h - 1e9 * (1 - m)).amax(1)], -1); return self.out(torch.cat([h, ctx.unsqueeze(1).expand(-1, h.shape[1], -1)], -1)), self.glob(ctx)


class Att(nn.Module):
    """The same job with attention: results compare themselves with each other before voting."""
    def __init__(self, f, h, p, layers=2, heads=4):
        super().__init__(); self.h, self.k = h, heads; self.inp = nn.Linear(f, h); L = lambda a, b: nn.Linear(a, b)
        self.blocks = nn.ModuleList([nn.ModuleDict({'n1': nn.LayerNorm(h), 'qkv': L(h, 3 * h), 'o': L(h, h), 'n2': nn.LayerNorm(h), 'a': L(h, 2 * h), 'b': L(2 * h, h)}) for _ in range(layers)]); self.norm = nn.LayerNorm(h)
        self.out = nn.Linear(2 * h, 3); self.glob = nn.Linear(h, 2 * p + 2)
        for k in (self.out, self.glob): nn.init.zeros_(k.weight); nn.init.zeros_(k.bias)

    def forward(self, x, m):
        B, N, _ = x.shape; h = self.inp(x); bias = torch.where(m.view(B, 1, 1, N) > 0, 0., -1e9)
        for b in self.blocks:
            q, k, v = b['qkv'](b['n1'](h)).view(B, N, 3, self.k, -1).permute(2, 0, 3, 1, 4); w = torch.softmax(q @ k.transpose(-1, -2) / math.sqrt(self.h / self.k) + bias, -1); h = h + b['o']((w @ v).transpose(1, 2).reshape(B, N, -1)); h = h + b['b'](nn.functional.silu(b['a'](b['n2'](h))))
        h = self.norm(h) * m; c = h.sum(1) / m.sum(1); return self.out(torch.cat([h, c.unsqueeze(1).expand_as(h)], -1)), self.glob(c)


class One(nn.Module):
    def __init__(self, enc=0, drift='shared', start=True, own=True, gate=(1., 1.), reach=2.0, slower=None):
        super().__init__(); self.slower = slower; self.p = p = 4; self.drift = drift; self.start = start; self.own = own; self.reach = reach; self.register_buffer('gate', torch.tensor(gate, dtype=torch.float64))
        m = [math.log(4.3), math.log(.75), math.log(200.), -1.]; self.mu = nn.Parameter(torch.tensor([m, m])); self.Ld = nn.Parameter(torch.tensor([.13, .3, .45, .7]).log()); self.Lo = nn.Parameter(torch.zeros(p, p))
        self.off = nn.Parameter(torch.tensor([.03, 0, 0, 0, .1])); self.offd = nn.Parameter(torch.zeros(NS)); self.short_in = nn.Parameter(torch.tensor(0.))   # an extra indoor cost under 400 m (tight bends)
        self.s = nn.Parameter(torch.full((NS,), inv(1.5))); self.tau = nn.Parameter(torch.full((NS,), inv(3.))); self.ss = nn.Parameter(torch.zeros(2))         # noise also depends on distance
        self.q = nn.Parameter(torch.full((4,), inv(1.5))); self.trend = nn.Parameter(torch.zeros(2)); self.near = nn.Parameter(torch.tensor([inv(1.), inv(.5)])); self.ground = nn.Parameter(torch.full((NS,), inv(1.))); self.t0 = nn.Parameter(torch.full((2,), inv(.8))); self.enc = (Net(18, enc, p) if enc > 0 else Att(18, -enc, p)) if enc else None   # negative: attention of that width

    def cov(self): L = torch.tril(self.Lo, -1) + torch.diag(self.Ld.exp()); return L @ L.T

    def offsets(self, surf, logd):
        fix = torch.tensor([1., 0., 1., 1., 1.]); return (self.off * fix)[surf] + (self.offd.clamp_min(0) * fix)[surf] * (logd - math.log(5000.)) + self.short_in * (surf == 2) * ((math.log(400.) - logd).clamp_min(0))

    def noise(self, surf, logd):
        x = logd - XM; return sp(self.s)[surf] / 100 * torch.exp(self.ss[0].clamp(-1, 1) * x.clamp(-3.4, 0)), 100 / sp(self.tau)[surf] * torch.exp(-self.ss[1].clamp(-1, 1) * x.clamp(-3.4, 0))

    def kernel(self, a, x, f, a2, x2, f2):
        """covariance between two sets of races of one runner: a years before today, x ln metres, f surface. Drift is zero today."""
        q = sp(self.q) / 100; a, x, f = a.unsqueeze(2), x.unsqueeze(2) - XM, f.unsqueeze(2); a2, x2, f2 = a2.unsqueeze(1), x2.unsqueeze(1) - XM, f2.unsqueeze(1); mn = torch.minimum(a, a2)
        if self.drift == 'private': K = q[0] ** 2 * a * ((a == a2) & (x == x2) & (f == f2))
        else: rate = .1 + sp(self.q[3]); r = lambda v: rate * (1 - torch.exp(-v / rate)); K = q[0] ** 2 * mn + q[1] ** 2 * mn * x * x2 + q[2] ** 2 * r(a) * r(a2)
        if self.own: K = K + (sp(self.near[0]) / 100) ** 2 * torch.exp(-.5 * ((x - x2) / (.15 + sp(self.near[1]))) ** 2) + ((sp(self.ground) / 100) ** 2 * torch.tensor([1., 0., 0., 1., 1.]))[f] * (f == f2)
        return K

    def solve(self, mu0, P0, hd, hy, s, lam, mask, bias, K, t0, extra=None, iters=30, grad=True):
        """Joint mode of the curve z (today) and the drift K a, by Newton steps that are kept only when the fit improves."""
        wide = torch.tensor([15., 6., 6., 6.]) * P0[0].inverse().diagonal().sqrt().detach(); W2 = mask.unsqueeze(2) * mask.unsqueeze(1); K = K * W2; I = torch.eye(hd.shape[1]); B, H = hd.shape

        def parts(z, a, lt0, full=True):
            lt, J, raw = log_time(hd, z.unsqueeze(1).expand(B, H, self.p), t0, lt0); dl = (K @ a.unsqueeze(-1)).squeeze(-1); r = hy - bias - lt - dl; sc, h = emg_factor(r, s, lam); sc = sc * mask; h = h * mask
            dz = z - mu0; Pd = torch.einsum('bij,bj->bi', P0, dz); pr = .5 * (dz * Pd).sum(1); u = (2 * pr).clamp_min(1e-12).sqrt(); far = u > self.reach; w = torch.where(far, self.reach / u, torch.ones_like(u)); pr = torch.where(far, self.reach * u - .5 * self.reach ** 2, pr)
            o = (emg_nll(r, s, lam) * mask).sum(1) + pr + .5 * (a * dl).sum(1)
            if extra is not None: Ed = extra[0] * dz; o = o + .5 * (dz * Ed).sum(1) - (extra[1] * dz).sum(1)
            if not full: return o, raw, None, None, None, None
            Pp = w[:, None, None] * P0 - (far * .98 * w / u ** 2)[:, None, None] * Pd.unsqueeze(2) * Pd.unsqueeze(1); g0 = -w.unsqueeze(1) * Pd
            if extra is not None: Pp = Pp + torch.diag_embed(extra[0]); g0 = g0 + extra[1] - Ed
            q = (h + 1e-12).sqrt(); Bm = I + q.unsqueeze(2) * K * q.unsqueeze(1); c = sc + h * dl; X = torch.linalg.solve(Bm, torch.cat([q.unsqueeze(-1) * J, (q * (K @ c.unsqueeze(-1)).squeeze(-1)).unsqueeze(-1)], -1))
            RJ = q.unsqueeze(-1) * X[..., :-1]; c = c - q * X[..., -1]; P = Pp + J.transpose(1, 2) @ RJ; g = (J.transpose(1, 2) @ c.unsqueeze(-1)).squeeze(-1) + g0 
            st = torch.linalg.solve(P, g.unsqueeze(-1)).squeeze(-1); return o, raw, P, st, c - (RJ @ st.unsqueeze(-1)).squeeze(-1), (q, Bm, RJ)
        with torch.no_grad():
            z = mu0.clone(); a = torch.zeros_like(hd); o, raw, P, st, an, _ = parts(z, a, None)
            for _ in range(iters):
                k = 1 / torch.clamp(st.abs().amax(-1) / .5, min=1.); ok = torch.zeros(B, dtype=torch.bool); zz, aa = z, a
                for _h in range(12):
                    n = z + k.unsqueeze(1) * st; na = a + k.unsqueeze(1) * (an - a); on, rn, *_ = parts(n, na, raw, False); good = (on <= o + 1e-10) & ((n - mu0) / wide).abs().amax(1).lt(1) & ~ok
                    zz = torch.where(good.unsqueeze(1), n, zz); aa = torch.where(good.unsqueeze(1), na, aa); ok |= good
                    if bool(ok.all()): break
                    k = torch.where(ok, k, k / 2)
                done = float((zz - z).abs().max()); z, a = zz, aa; o, raw, P, st, an, _ = parts(z, a, raw)
                if done < 1e-7: break
        if not grad: return z, P, a, None
        for _ in range(2): _, _, P, st, an, R = parts(z, a, raw); k = (.05 / st.detach().abs().amax(1).clamp_min(1e-12)).clamp(max=1).unsqueeze(1); z = z + k * st; a = a + k * (an - a)   # at the mode these move nothing and carry the gradient
        return z, P, a, R

    def posterior(self, b):
        mu0 = self.mu[b['male']]; C = self.cov(); P0 = torch.linalg.inv(C).expand(len(mu0), -1, -1); t0 = sp(self.t0)[b['male']].unsqueeze(1) * (1. if self.start else 0.)
        s, lam = self.noise(b['hs'], b['hd']); bias = self.offsets(b['hs'], b['hd']) + self.trend[b['male']].unsqueeze(1) * b['ha']; hh = (b['ha'], b['hd'], b['hs']); K = self.kernel(*hh, *hh) + 1e-9 * torch.eye(b['hd'].shape[1]); one = torch.ones(1)
        mid = mu0
        if self.slower:                                                      # past its training range on the slow side: the same rule as src/racefit.js, set after training
            lt, J, _ = log_time(b['hd'], mid.unsqueeze(1).expand(*b['hd'].shape, 4), t0); room = b['hy'] - bias - lt - self.slower[0] * torch.einsum('bhi,ij,bhj->bh', J, C, J).sqrt(); under = torch.where(b['mask'] > 0, room, torch.full_like(room, 1e9)).amin(1).clamp_min(0)
            mu0 = mid + under.unsqueeze(1) * torch.tensor([-self.slower[1], self.slower[2], 0., 0.])
        if self.enc is None: return (*self.solve(mu0, P0, b['hd'], b['hy'], s, lam, b['mask'], bias, K, t0), one)
        with torch.no_grad(): z0, _, a0, _ = self.solve(mu0, P0, b['hd'], b['hy'], s, lam, b['mask'], bias, K, t0, iters=15, grad=False); lt = log_time(b['hd'], z0.unsqueeze(1).expand(*b['hd'].shape, 4), t0)[0]
        m = b['mask'].unsqueeze(-1); f = lambda v: v.unsqueeze(-1); r = ((b['hy'] - bias - lt).detach() * 20).clamp(-4, 4); dl = ((K.detach() @ a0.unsqueeze(-1)).squeeze(-1) * 20).clamp(-4, 4); ha = b['ha']
        x = torch.cat([f(b['hd'] - 7.6), nn.functional.one_hot(b['hs'], NS) * 1., f(ha), f(ha.sqrt()), f(r), f(r.abs()), f(dl), f((b['male'].unsqueeze(1) * 1.).expand_as(r)), f((ha < .17) * 1.), f((ha < .08) * 1.), f(b['mask'].sum(1, keepdim=True).log().expand_as(r)),
                       ((z0 - mid.detach())[:, :3] / C.detach().diagonal().sqrt()[:3]).clamp(-3, 3).unsqueeze(1).expand(*r.shape, 3)], -1)
        o, g = self.enc(x, m); u = (z0[:, 0] - mid[:, 0]).abs() / C[0, 0].sqrt(); on = torch.exp(-.5 * ((u - self.gate[0]).clamp_min(0) / self.gate[1]) ** 2).unsqueeze(-1)
        s = s * torch.exp(on * o[..., 0].clamp(-2, 2)); lam = lam * torch.exp(on * o[..., 1].clamp(-2, 2)); bias = bias + .05 * on * torch.tanh(o[..., 2]); kk = torch.exp(on * g[:, 8:9].clamp(-1.5, 1.5)); K = K * kk.unsqueeze(-1)
        d = on * P0.diagonal(dim1=1, dim2=2) * sp(g[:, :4]) * torch.tanh(g[:, 4:8]).abs(); return (*self.solve(mu0, P0, b['hd'], b['hy'], s, lam, b['mask'], bias, K, t0, (d, d * torch.tanh(g[:, 4:8]) * C.diagonal().sqrt())), kk)

    def forward(self, b):
        z, P, a, (q, Bm, RJ), kk = self.posterior(b); lt, J, _ = log_time(b['d'], z, sp(self.t0)[b['male']] * (1. if self.start else 0.)); s, lam = self.noise(b['surf'], b['d'])
        t = (torch.zeros_like(b['d']).unsqueeze(1), b['d'].unsqueeze(1), b['surf'].unsqueeze(1)); k = self.kernel(*t, b['ha'], b['hd'], b['hs']).squeeze(1) * b['mask'] * kk; k0 = self.kernel(*t, *t).view(-1) * kk.view(-1)
        J = J - (RJ * k.unsqueeze(-1)).sum(1); v = q * k; var = (J * torch.linalg.solve(P, J.unsqueeze(-1)).squeeze(-1)).sum(-1) + (k0 - (v * torch.linalg.solve(Bm, v.unsqueeze(-1)).squeeze(-1)).sum(-1)).clamp_min(0)
        return lt + self.offsets(b['surf'], b['d']) + (k * a).sum(1), torch.sqrt(s ** 2 + var), lam, z


def batch(h, m, surf, male, y):
    k = ~np.isnan(h[..., 0]); t = lambda x: torch.tensor(np.asarray(x)); h0 = np.where(k[..., None], h, 0)
    return {'hd': t(np.log(np.where(k, h[..., 0], 5000.))), 'hy': t(np.log(np.where(k, h[..., 1], 1200.))), 'hs': t(np.where(k, h[..., 2], 1).astype(int)), 'ha': t(h0[..., 3] / 365.), 'mask': t(k * 1.), 'd': t(np.log(np.asarray(m, float))), 'surf': t(np.asarray(surf).astype(int)), 'male': t(np.asarray(male).astype(int)), 'y': t(np.asarray(y, float))}


def take(b, i): n = max(1, int(b['mask'][i].sum(1).max())); return {k: (v[i][:, :n] if v.dim() == 2 else v[i]) for k, v in b.items()}


@torch.no_grad()
def predict(m, b, bs=2048):
    """location, median, 10%, 90%, nll and z for each row. Sorted by history length so short histories are not padded."""
    n = b['mask'].sum(1); order = torch.argsort(n); out = [None] * 0
    for i in range(0, len(order), bs):
        c = take(b, order[i:i + bs]); l, s, lam, z = m(c); out.append(torch.cat([torch.stack([l, l + emg_quantile(.5, s, lam), l + emg_quantile(.1, s, lam), l + emg_quantile(.9, s, lam), emg_nll(c['y'] - l, s, lam)], 1), z], 1))
    r = torch.cat(out); q = torch.empty_like(r); q[order] = r; return q.numpy()
