"""Does training load add anything to a runner's curve? Four stages on the same marathons, each kept only if it beats the one before.
  python3 train_load.py <data dir> <stage> [--epochs 12] [--seed 0] [--later] [--threads 2]
  efforts   the curve from the best training days alone, each a one-sided clue: nobody trains flat out, so the true curve is at least that fast
  set       + the set encoder on those days
  load      + a GRU over 26 weeks of load. It never predicts a time: it adds a Gaussian factor (precision and shift) on the four curve numbers
  trees     KestrelPredict-Marathon refitted on the same athletes (15 features, 150 trees); trees+ adds sex and age, which the curve also sees
  trees++   the same trees given everything the curve is given (24 best efforts, 26 weeks of load), with settings picked on the validation athletes
--later trains on races up to 29 September and tests on October and November races of held-out athletes."""
import argparse, json, math, os, sys, time
import numpy as np, torch, torch.nn as nn
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from curve import FAMILIES, emg_nll, emg_quantile, fit, log_time
from data_bmclab import FEATS
from train_nrcd import OPEN, inside
GATE = (2., 1.)
sp = nn.functional.softplus; inv = lambda x: math.log(math.expm1(x)); LM = math.log(42195.)


class LoadModel(nn.Module):
    def __init__(s, stage, fam='omni4', h=32, gate=GATE):
        super().__init__(); s.fam, s.stage = fam, stage; s.register_buffer('gate', torch.tensor(gate or OPEN)); p, _, m, sd = FAMILIES[fam]; s.p = p
        s.mu = nn.Parameter(torch.tensor([m, m])); s.age = nn.Parameter(torch.zeros(4, p)); s.Ld = nn.Parameter(torch.tensor(sd).log()); s.Lo = nn.Parameter(torch.zeros(p, p))
        s.b = nn.Parameter(torch.tensor([.05, 0.])); s.t = nn.Parameter(torch.tensor([inv(8.), 0.])); s.sg = nn.Parameter(torch.tensor(inv(3.))); s.q = nn.Parameter(torch.tensor(inv(2.)))   # slack and noise of a training day
        s.sm = nn.Parameter(torch.tensor(inv(3.))); s.tm = nn.Parameter(torch.tensor(inv(5.)))                                                                                       # and of the marathon
        z = lambda l: (nn.init.zeros_(l.weight), nn.init.zeros_(l.bias), l)[2]
        if stage in ('set', 'load'): s.tok = nn.Sequential(nn.Linear(7, h), nn.SiLU(), nn.Linear(h, h), nn.SiLU()); s.out = nn.Sequential(nn.Linear(3 * h, h), nn.SiLU(), z(nn.Linear(h, 3)))
        if stage in ('load', 'loadonly'): s.inp = nn.Linear(8, h); s.gru = nn.GRU(h, h, batch_first=True); s.head = nn.Sequential(nn.Linear(2 * h + p, h), nn.SiLU(), z(nn.Linear(h, 2 * p)))

    def cov(s): L = torch.tril(s.Lo, -1) + torch.diag(s.Ld.exp()); return L @ L.T

    def forward(s, b, iters=25):
        C = s.cov(); mu0 = s.mu[b['male']] + s.age[b['age']]; P0 = torch.linalg.inv(C).expand(len(mu0), -1, -1); x = b['ed'] - 9.4
        sd = torch.sqrt((sp(s.sg) / 100) ** 2 + (sp(s.q) / 100) ** 2 * b['ea']); lam = 100 / sp(s.t[0] + s.t[1] * x); bias = s.b[0] + s.b[1] * x; ex = None
        if s.stage != 'efforts':
            with torch.no_grad(): z0, _ = fit(s.fam, mu0, P0, b['ed'], b['ey'], sd, lam, b['em'], bias, None, 8)
            on = inside(z0, mu0, C, s.gate)
        if s.stage in ('set', 'load'):
            lt, _ = log_time(s.fam, b['ed'], z0.unsqueeze(1).expand(*b['ed'].shape, s.p)); r = ((b['ey'] - bias - lt).detach() * 10).clamp(-4, 4); m = b['em'].unsqueeze(-1)
            f = torch.stack([x, b['ea'] * 2, r, r.abs(), (b['ea'] < .12) * 1., b['male'].unsqueeze(1).expand_as(r) * 1., ((z0[:, :1] - mu0[:, :1]) * 5).expand_as(r)], -1)
            h = s.tok(f) * m; c = torch.cat([h.sum(1) / m.sum(1).clamp(min=1), (h - 1e9 * (1 - m)).amax(1).clamp(min=-10)], -1); o = s.out(torch.cat([h, c.unsqueeze(1).expand(-1, h.shape[1], -1)], -1))
            sd = sd * torch.exp(on * o[..., 0].clamp(-2, 2)); lam = lam * torch.exp(on * o[..., 1].clamp(-2, 2)); bias = bias + .1 * on * torch.tanh(o[..., 2])
        if s.stage in ('load', 'loadonly'):
            H, hn = s.gru(torch.tanh(s.inp(b['wk']))); g = s.head(torch.cat([hn[-1], H.mean(1), (z0 - mu0).detach() * 3], -1)); seen = (b['wk'][..., 1] > 0).to(z0.dtype).mean(1, keepdim=True)      # share of the 26 weeks with any running: no log, no evidence
            d = on * seen * P0.diagonal(dim1=1, dim2=2) * sp(g[:, :s.p]) * 3
            sh = 2 * torch.tanh(g[:, s.p:]) * C.diagonal().sqrt(); ex = (torch.diag_embed(d), d * sh)
        z, P = fit(s.fam, mu0, P0, b['ed'], b['ey'], sd, lam, b['em'], bias, ex, iters); lt, J = log_time(s.fam, torch.full((len(z),), LM, dtype=z.dtype), z)
        return lt, torch.sqrt((sp(s.sm) / 100) ** 2 + (J * torch.linalg.solve(P, J.unsqueeze(-1)).squeeze(-1)).sum(-1)), (100 / sp(s.tm)).expand(len(z)), z


def batch(o):
    t = lambda x: torch.tensor(np.asarray(x)); e = o['ef']; m = ~np.isnan(e[..., 0]); W = o['wk'].copy()
    W = np.stack([W[..., 0] / 50, W[..., 1] / 5, W[..., 2] / 300, W[..., 3] / 20, (W[..., 4] - 3.4) * (W[..., 4] > 0), (W[..., 5] - 3.1) * (W[..., 5] > 0), W[..., 6], W[..., 7]], -1)[:, ::-1].copy()     # oldest week first
    return {'ed': t(np.log(np.where(m, e[..., 0], 1e4))), 'ey': t(np.log(np.where(m, e[..., 1], 3000.))), 'ea': t(np.where(m, e[..., 2], 0) / 365.), 'em': t(m * 1.), 'wk': t(W), 'male': t(o['male'].astype(int)), 'age': t(np.where(o['age'] < 0, 3, o['age']).astype(int)), 'y': t(o['y'])}


def load(D):
    o = dict(np.load(f'{D}/bmclab/marathons.npz')); return o, batch(o)


mae = lambda y, p: float(100 * np.abs(np.expm1(p - y)).mean())
take = lambda b, i: {k: v[i] for k, v in b.items()}


@torch.no_grad()
def predict(m, b, idx):
    r = []
    for i in range(0, len(idx), 2048): c = take(b, idx[i:i + 2048]); a, s, l, z = m(c); r.append(torch.stack([a + emg_quantile(.5, s, l), a + emg_quantile(.1, s, l), a + emg_quantile(.9, s, l), emg_nll(c['y'] - a, s, l)], 1))
    return torch.cat(r).numpy()


if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('data'); a.add_argument('stage'); a.add_argument('--epochs', type=int, default=12); a.add_argument('--seed', type=int, default=0); a.add_argument('--later', action='store_true'); a.add_argument('--threads', type=int, default=2); a.add_argument('--fam', default='omni4'); a.add_argument('--final', action='store_true'); a.add_argument('--gate', default='')
    a = a.parse_args(); gate = OPEN if a.gate == 'none' else tuple(map(float, a.gate.split(','))) if a.gate else GATE; torch.set_default_dtype(torch.float64); torch.set_num_threads(a.threads); torch.manual_seed(a.seed); o, b = load(a.data); y = o['y']; t0 = time.time()
    dev = np.sort(np.unique(o['ath'][~o['hold']])); va = np.isin(o['ath'], np.random.default_rng(5).choice(dev, len(dev) // 6, replace=False)); late = np.isin(o['city'], ['CHICAGO', 'NEW YORK'])
    tr = ~o['hold'] & ~va & (~late if a.later else True); te = (o['hold'] if a.final else va) & (late if a.later else True); tag = f"{a.stage}{'_later' if a.later else ''}{'_g' + a.gate if a.gate else ''}_s{a.seed}"
    if a.stage.startswith('trees'):
        from sklearn.ensemble import HistGradientBoostingRegressor as HGB
        X = o['f'] if a.stage == 'trees' else np.c_[o['f'], o['male'], np.where(o['age'] < 0, np.nan, o['age'])]; tr2 = tr | (va & (~late if a.later else True)) if a.final else tr
        mk = lambda n=150, lr=.06, leaf=8, few=40: HGB(loss='absolute_error', max_iter=n, learning_rate=lr, max_leaf_nodes=leaf, min_samples_leaf=few, l2_regularization=1., random_state=0); cfg = {}
        if a.stage == 'trees++':
            e = o['ef']; W = o['wk']; X = np.c_[X, np.log(e[..., 1] * (42195. / e[..., 0]) ** 1.06), e[..., 2], *[W[:, i:j].mean(1) for i, j in ((0, 4), (4, 8), (8, 16), (16, 26))], W[:, :, 1].astype(bool).sum(1)]; V = va & (~late if a.later else True)
            grid = [dict(n=n, lr=lr, leaf=leaf, few=few) for n, lr in ((150, .06), (300, .06), (500, .03), (800, .03), (1000, .015)) for leaf in (8, 16) for few in (40, 100)]; sc = [mae(y[V], mk(**g).fit(X[tr], y[tr]).predict(X[V])) for g in grid]; cfg = grid[int(np.argmin(sc))]; print('picked', cfg, round(min(sc), 3), 'on validation')
        p = mk(**cfg).fit(X[tr2], y[tr2]).predict(X[te]); r = {'mae': mae(y[te], p)}
        P = np.c_[p, p, p, p * 0]
    else:
        m = LoadModel(a.stage, a.fam, gate=gate); hy = [q for n, q in m.named_parameters() if n.split('.')[0] in ('mu', 'age', 'Ld', 'Lo', 'b', 't', 'sg', 'q', 'sm', 'tm')]; nn_ = [q for n, q in m.named_parameters() if n.split('.')[0] in ('tok', 'out', 'inp', 'gru', 'head')]
        opt = torch.optim.AdamW([{'params': hy, 'lr': .03, 'weight_decay': 0}] + ([{'params': nn_, 'lr': 3e-3, 'weight_decay': 1e-3}] if nn_ else [])); I = torch.tensor(np.where(tr)[0]); V = torch.tensor(np.where(va & (~late if a.later else True))[0]); bs = 512; n = len(I) // bs; best = 1e9
        sch = torch.optim.lr_scheduler.OneCycleLR(opt, [g['lr'] for g in opt.param_groups], total_steps=a.epochs * n, pct_start=.15); fn = f'{a.data}/runs/load_{tag}.pt'
        for ep in range(a.epochs):
            pm = I[torch.randperm(len(I))]
            for i in range(n): c = take(b, pm[i * bs:(i + 1) * bs]); mm, s, l, _ = m(c); L = emg_nll(c['y'] - mm, s, l).clamp(max=20).mean(); opt.zero_grad(); L.backward(); gn = nn.utils.clip_grad_norm_(m.parameters(), 1.); opt.step() if torch.isfinite(gn) else None; sch.step()     # a step that is not finite is skipped
            v = predict(m, b, V); q = v[:, 3].mean(); print(f'{tag} ep{ep} train {L.item():.3f} val nll {q:.4f} mae {mae(y[V], v[:, 0]):.3f} {time.time() - t0:.0f}s', flush=True)
            if q < best: best = q; torch.save(m.state_dict(), fn)
        m.load_state_dict(torch.load(fn)); P = predict(m, b, torch.tensor(np.where(te)[0])); r = {'mae': mae(y[te], P[:, 0]), 'nll': float(P[:, 3].mean()), 'cover80': float(100 * ((y[te] >= P[:, 1]) & (y[te] <= P[:, 2])).mean())}
    np.save(f"{a.data}/runs/load_{tag}{'_final' if a.final else ''}.npy", P); print('RESULT', tag, 'held-out' if a.final else 'validation', int(te.sum()), json.dumps({k: round(v, 3) for k, v in r.items()}))
