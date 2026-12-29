"""One fit in which every sensor is optional evidence.   python3 sense.py <data dir> [--tag T]      4-fold cross-validation, writes gc/cv_T.pkl
Unknowns for a runner on a given day:  z (the four curve numbers), g_k (how much slower than today the runner was 2k weeks ago),
and the runner's own habits: c, how hard they train compared with others, and h = (h0, h1), their heart rate offset and slope. Every clue says
    race:  ln t_i = ln T(d_i; z) + g_week(i) + N(0, s^2) + Exp(tau)
    run:   the same + gap(x_i) + (h0 + h1 (1 - f_i) if heart rate is known, else c), with s and tau read from x_i
gap is how much slower than flat out that stretch was run. Without heart rate it is wide and one-sided (at least this fast); heart rate,
climb, stops, drift and cadence sharpen it through one small shared network that also sees which of them are missing. c and h are shared by all of a
runner's runs, so a hundred easy runs are not a hundred independent opinions; once a race has been compared with them, they are worth more.
Runs near each other are alike in ways nothing here records (heat, tiredness, a loose strap), so each kind of clue also has a learned weight below 1.
"""
import argparse, hashlib, json, math, os, pickle, sys, time
import numpy as np, torch, torch.nn as nn
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from curve import FAMILIES, emg_factor, emg_nll, emg_quantile, log_time
sp = nn.functional.softplus; inv = lambda x: math.log(math.expm1(x)); W = 20; NF = 13; NC = 5; HMAX = 170           # W steps of two weeks
INPUTS = ('race', 'runs', 'hr', 'more', 'load')
LOGS = (1, 3, 10, 30, 0); some = lambda k: f'{k} run' + 's' * (k != 1) if k else 'all runs'                       # newest runs kept; 0 = all
PATTERNS = {'one race': ('race', 1, 0), 'races': ('race', 0, 0)}                                                   # name: inputs, newest race only, newest runs only
for _k in LOGS: PATTERNS.update({some(_k): ('runs', 0, _k), some(_k) + ' + heart rate': ('runs hr', 0, _k), 'one race + ' + some(_k): ('race runs', 1, _k), 'one race + ' + some(_k) + ' + heart rate': ('race runs hr', 1, _k)})
PATTERNS.update({'races + all runs': ('race runs', 0, 0), 'races + all runs + heart rate': ('race runs hr', 0, 0), 'everything': ('race runs hr more load', 0, 0)})
# with only the newest few runs, max heart rate is the highest of those few or what the age says, never what the hidden runs would have shown
STD = [5000, 10000, 21097.5, 42195]; READ = [5000., 10000., 21097.5]                  # distances the trees are asked about
STAGES = {'races': 0, 'times': 1, 'hr': 2, 'bias': 3, 'more': 4, 'load': 5}


CAP = []                                          # how many runners were still moving when the steps ran out
def solve_path(fam, mu, P0, A, logd, y, s, lam, bias, mask, eps, iters=60, tol=1e-6):
    """Mode and precision of x = (z, rest): prior N((mu, 0), P0^-1), one factor per clue, design A for the linear part. Newton in information form, halved
    when a step does not help; the last step carries the gradient. eps: the chance that a clue is simply wrong (a bad distance, a strap that slipped), in
    which case it says nothing; a clue far from what the others say loses its weight instead of dragging the curve."""
    p = mu.shape[1]; B, H, q = A.shape; x0 = torch.cat([mu, torch.zeros(B, q)], 1)

    def parts(x, lt0, grad, rob=True):
        lt, J = log_time(fam, logd, x[:, None, :p].expand(B, H, p), lt0); r = y - bias - lt - torch.einsum('bhq,bq->bh', A, x[:, p:]); sc, h = emg_factor(r, s, lam)
        good = torch.log1p(-eps) - emg_nll(r, s, lam).clamp(max=60); tot = torch.logaddexp(good, torch.log(eps)); w = torch.exp(good - tot) * mask if rob else mask; tot = tot if rob else -emg_nll(r, s, lam); sc, h = sc * w, h * w
        F = torch.cat([J, A], -1); dx = x - x0; Pd = torch.einsum('bij,bj->bi', P0, dx); P = P0 + torch.einsum('bhi,bhj->bij', F * h.unsqueeze(-1), F); g = torch.einsum('bh,bhi->bi', sc, F) - Pd
        return lt, P, g, None if grad else -(tot * mask).sum(1) + .5 * (dx * Pd).sum(1)
    with torch.no_grad():
        x = x0.clone(); lt = None
        for rob in (False, True):                                            # first everything is believed, so the answer does not depend on where the search starts; then clues that contradict it fade
            lt, P, g, o = parts(x, lt, False, rob)
            for _ in range(iters):
                st = torch.linalg.solve(P, g.unsqueeze(-1)).squeeze(-1); st = st / torch.clamp(st.abs().amax(1, keepdim=True) / .5, min=1.); a = torch.ones(B)
                for _h in range(8):
                    n = x + a[:, None] * st; Q = parts(n, lt, False, rob); ok = Q[3] <= o + 1e-10
                    if bool(ok.all()): break
                    a = torch.where(ok, a, a / 2)
                k = ok[:, None]; x = torch.where(k, n, x); lt = torch.where(k, Q[0], lt); g = torch.where(k, Q[2], g); P = torch.where(k[:, None], Q[1], P); o = torch.where(ok, Q[3], o)
                if float((st * k).abs().max()) < tol: break
            else: CAP.append(int(((st * k).abs().amax(1) >= tol).sum()))
    _l, P, g, _o = parts(x.detach(), lt, True); return x.detach() + torch.linalg.solve(P, g.unsqueeze(-1)).squeeze(-1), P


def context(b):
    """How this run compares with the runner's own: against their usual, against their best of the season, their level, how many there are. Read
    from the clues that are switched on, at a common distance by a 1.06 power law. The fastest of many runs was probably a hard one."""
    q = b['y'] - 1.06 * (b['d'] - math.log(5000.)) - 7.2; on = (b['mask'] > 0) & (b['race'] == 0); v = torch.where(on, q, torch.full_like(q, float('nan'))); med = torch.nanmedian(v, 1, keepdim=True)[0].nan_to_num(0.)
    new = torch.where(on & (b['ago'] < .25), q, torch.full_like(q, 9.)).amin(1, keepdim=True); lo = torch.where(on, q, torch.full_like(q, 9.)).amin(1, keepdim=True); new = torch.where(new > 8, lo, new); new = torch.where(new > 8, q, new)
    return torch.stack([((q - med) * 5).clamp(-2, 2), ((q - new) * 5).clamp(-1, 3), (med * 3).expand_as(q), (on.sum(1, keepdim=True) + 1.).log().expand_as(q) / 4, b['ago'].sqrt()], -1) * on.unsqueeze(-1)


def n_runs(b): on = (b['mask'] > 0) & (b['race'] == 0); return torch.where(on, b['rank'] + 1, torch.zeros_like(b['rank'])).amax(1)


class Sense(nn.Module):
    def __init__(self, stage='load'):
        super().__init__(); self.st = STAGES[stage]; self.fam = 'omni4'; self.shaped = False; self.ef = nn.Parameter(torch.zeros(1)); self.wide = nn.Parameter(torch.tensor(.3)); p, _, m, sd = FAMILIES['omni4']; self.p = p
        self.mu = nn.Parameter(torch.tensor([m, m])); self.mu.data[:, 0] = math.log(3.6); self.age = nn.Parameter(torch.zeros(2)); self.Ld = nn.Parameter(torch.tensor(sd).log()); self.Lo = nn.Parameter(torch.zeros(p, p))
        self.q = nn.Parameter(torch.tensor(inv(.6))); self.q0 = nn.Parameter(torch.tensor(inv(1.)))              # % a week the runner's level wanders; % at once
        self.hs = nn.Parameter(torch.tensor([inv(5.), inv(6.), inv(4.)])); self.k = nn.Parameter(torch.tensor([-1., 0.]))    # spread of c (%), h0 (%), h1 (x10 %); weights
        self.rs, self.rt = nn.Parameter(torch.tensor(inv(2.))), nn.Parameter(torch.tensor(inv(4.)))               # a race's noise and slowdown, %
        self.ts, self.tt = nn.Parameter(torch.tensor(inv(2.))), nn.Parameter(torch.tensor(inv(4.)))               # the target's
        self.a = nn.Parameter(torch.tensor([inv(.10), inv(.02), inv(.9)]))                                        # gap without heart rate; with it: at max, per share below max
        self.w = nn.Parameter(torch.tensor([[inv(.05), inv(.15)], [inv(.04), inv(.05)]]))                         # s and tail of a run, without and with heart rate
        self.both = nn.Parameter(torch.tensor(0.)); self.e = nn.Parameter(torch.tensor([-4., -3.5, -3.5]))                                                     # chance a run, a run with heart rate is wrong (first unused: a race is believed)
        self.net = nn.Sequential(nn.Linear(NF + NC, 24), nn.SiLU(), nn.Linear(24, 24), nn.SiLU(), nn.Linear(24, 3)); nn.init.zeros_(self.net[-1].weight); nn.init.zeros_(self.net[-1].bias)
        self.load = nn.Sequential(nn.Linear(4, 12), nn.SiLU(), nn.Linear(12, 1)); nn.init.zeros_(self.load[-1].weight); nn.init.zeros_(self.load[-1].bias)

    def prior(self, b):
        ld, mu_ = (self.Ld, self.mu) if not self.shaped else (self.Ld.detach(), torch.cat([self.mu[:, :1], self.mu[:, 1:3].detach(), self.mu[:, 3:].detach() + self.ef], 1))
        L = torch.tril(self.Lo, -1) + torch.diag(ld.exp()); C = L @ L.T; C = C + torch.diag(torch.tensor([1., 0, 0, 0])) * (.2 * sp(self.wide)) ** 2 if self.shaped else C; a = b['age']; mu = mu_[b['male']]; lev = self.age[0] * a + self.age[1] * a ** 2
        return torch.cat([mu[:, :1] + lev[:, None], mu[:, 1:]], 1), C

    def clues(self, b):
        """(shift, s, lam, uses heart rate, mask) for every clue under this stage. Column order of x: see tokens()."""
        X = b['x'].clone(); hr = X[..., 1] * (self.st >= 2); race = b['race']; f = X[..., 0] * hr
        if self.st < 2: X[..., :3] = 0
        if self.st < 4: X[..., 5:] = 0
        X = torch.cat([X, context(b)], -1) if self.st >= 1 else torch.cat([X, torch.zeros(*X.shape[:2], NC)], -1); n = self.net(X); hrb = hr > 0; gap = torch.where(hrb, sp(self.a[1]) + sp(self.a[2]) * (1 - f), sp(self.a[0])) + .1 * torch.tanh(n[..., 0]); w = sp(self.w)[hrb.long()]
        s = w[..., 0] * torch.exp(n[..., 1].clamp(-2, 2)); tau = w[..., 1] * torch.exp(n[..., 2].clamp(-2, 2))
        s = torch.where(race > 0, sp(self.rs) / 100, s); tau = torch.where(race > 0, sp(self.rt) / 100, tau); gap = torch.where(race > 0, torch.zeros_like(gap), gap)
        kap = torch.sigmoid(self.k)[hrb.long()]; m = b['mask'] * torch.where(race > 0, torch.ones_like(kap), kap * (self.st >= 1)); sure = (race > 0) | (((b['mask'] > 0) & (race == 0)).sum(1, keepdim=True) <= 2); eps = torch.where(sure, torch.full_like(f, 1e-12), torch.sigmoid(self.e)[1 + hrb.long()]);          # one or two clues cannot be outvoted: there is nothing but the average runner to contradict them
        return gap, s, 1 / tau, hr * (race == 0), m, f, eps

    def posterior(self, b):
        mu, C = self.prior(b); gap, s, lam, hr, m, f, eps = self.clues(b); B, H = m.shape; q = 3 + W; A = None
        run = (b['race'] == 0) * 1.; on = 1. * (self.st >= 3); A = torch.cat([(on * run * (1 - hr * (1 - torch.sigmoid(self.both)))).unsqueeze(-1), (on * hr).unsqueeze(-1), (on * hr * (1 - f - .2)).unsqueeze(-1), torch.zeros(B, H, W)], -1)
        k = b['wk']; A = A + torch.nn.functional.pad(torch.nn.functional.one_hot(k.clamp(min=0), W + 1)[..., 1:].to(A.dtype), (3, 0))     # week 0 is today: g = 0
        var = torch.full((W,), 1.) * (sp(self.q) / 100) ** 2; var = var + torch.cat([(sp(self.q0) / 100)[None] ** 2, torch.zeros(W - 1)]); iv = 1 / var
        R = torch.diag(iv + torch.cat([iv[1:], torch.zeros(1)])) - torch.diag(iv[1:], 1) - torch.diag(iv[1:], -1)            # a random walk back from today
        P0 = torch.block_diag(torch.linalg.inv(C), torch.diag((sp(self.hs) / torch.tensor([100., 100., 10.])) ** -2), R).expand(B, -1, -1); drift = torch.zeros(B, W)
        if self.st >= 5: drift = torch.cumsum(.01 * torch.tanh(self.load(b['load']).squeeze(-1)), 1) * b.get('load_on', torch.ones(B))[:, None]                         # the mean of g: what the weekly load says fitness did
        shift = gap + torch.gather(torch.cat([torch.zeros(B, 1), drift], 1), 1, k.clamp(min=0))
        d, y = b['d'], b['y']
        self.seen = (A, d, y, s, lam, shift, m, eps, P0); x, P = solve_path(self.fam, mu, P0, A, d, y, s, lam, shift, m, eps, tol=1e-3 if self.training else 1e-6); return x, P

    def at(self, td, x, P):
        """ln time on the curve at one distance per runner, and how sure of it the fit is."""
        lt, J = log_time(self.fam, td, x[:, :self.p]); J = torch.cat([J, torch.zeros(len(J), 3 + W)], 1); return lt, torch.sqrt((sp(self.ts) / 100) ** 2 + (J * torch.linalg.solve(P, J.unsqueeze(-1)).squeeze(-1)).sum(1)), (100 / sp(self.tt)).expand(len(lt))

    def forward(self, b): x, P = self.posterior(b); return (*self.at(b['td'], x, P), x)


def past_races(X, T, new=False):
    """Runs that looked like races, judged only by runs before day T: the targets' rule (data_gc.py) with nothing from T on. At least 28 days old; new: the younger ones instead, which the models see as ordinary runs."""
    P = X[X[:, 0] < T]; day, d, t, el = P[:, 0], P[:, 1], P[:, 2], P[:, 3]; S = np.log(t) - 1.06 * np.log(d / 5000); out = []
    for i in np.where((day >= T - 28) if new else (day >= T - 14 * W) & (day < T - 28))[0]:
        if not (min(abs(math.log(d[i] / x)) for x in STD) < .035 and any(.985 <= d[i] / x <= 1.035 for x in STD) and (el[i] != el[i] or t[i] / el[i] > .95)): continue
        n = (np.abs(day - day[i]) <= 28) & (d >= 3000); w = (np.abs(day - day[i]) <= 90) & (d >= 3000); w[i] = False
        if n.sum() >= 4 and w.sum() >= 8 and S[i] <= S[n].min() + 1e-9 and S[i] <= np.median(S[w]) - .03: out.append(i)
    return set(P[out, 0])


def top_hr(P, e):
    """Max heart rate from some runs: near the highest minute, but not above what five minutes or the age (e) can support (a strap that slipped reads high)."""
    a, b = (P[:, k][np.isfinite(P[:, k])] for k in (5, 6)); hi = lambda v: np.percentile(v, 98) if len(v) >= 8 else v.max() if len(v) else np.nan; v = np.nanmin([hi(a), 1.04 * hi(b)]) if len(a) or len(b) else np.nan
    return e if v != v else min(max(v, .9 * e if len(a) >= 8 else e), e + 20)


def tokens(a, i, cols='all'):
    """Everything known about runner a before the day of run i. Two clues a run: its best stretch, and the whole run when it was steady."""
    X = a['X']; T = np.floor(X[i, 0]); past = X[:, 0] < T; H = X[past & (X[:, 0] >= T - 14 * W)]; out = []; races = a['races'] if 'races' in a else past_races(X, T); age = np.clip(((T - 693596) / 365.25 + 1900 - a['yob'] - 35) / 10, -2.5, 3.5) if a['yob'] > 1920 else 0.
    e = 208 - .7 * (35 + 10 * age); hm = top_hr(X[past][[r[0] not in races for r in X[past]]], e); last = H[[r[0] not in races for r in H]]; hk = [top_hr(last[-k:], e) for k in LOGS if k]
    cm = np.nanmedian(H[:, 8]) if np.isfinite(H[:, 8]).sum() > 5 else np.nan
    for r in H:
        wk = min(int((T - r[0] + 7) // 14), W); ago = (T - r[0]) / 365; stop = r[2] / r[3] if r[3] == r[3] and r[3] > 0 else np.nan
        def tok(d, t, h, race, whole):
            sh = lambda top: (0., 0., 0.) if h != h or not .5 < h / top < 1.05 else (h / top, 1., 5 * min(max(1 - h / top, 0), .5)); g = lambda v, c, s: (0., 0.) if v != v else (float(np.clip((v - c) / s, -3, 3)), 1.)
            cl = g(r[10] / (r[1] / 1000), 6, 8); dc = g(r[11], 4, 8); st = g(stop, .93, .1); cd = g(r[8] - cm if cm == cm else np.nan, 0, 8); return [np.log(d), np.log(t), wk, race, *sh(hm), np.log(d / 5000), float(whole), cl[0], cl[1], dc[0], dc[1], st[0], st[1], cd[0], cd[1], ago, *[v for top in hk for v in sh(top)]]
        if r[0] in races: out.append(tok(r[1], r[2], np.nan, 1., 1)); continue
        if r[13] == r[13]: out.append(tok(r[13], r[14], r[15], 0., 0))
        if r[1] >= 2500 and stop == stop and stop > .9 and (r[13] != r[13] or r[1] > 1.25 * r[13]): out.append(tok(r[1], r[2], r[4], 0., 1))
    L = np.zeros((W, 4)); km = np.zeros(W + 9); ot = np.zeros(W + 9); lw = X[past]; j = ((T - lw[:, 0]) // 14).astype(int); k = j < W + 9; np.add.at(km, j[k], lw[k, 1] / 2000)
    if len(a['other']): j = ((T - 1 - a['other'][:, 0]) // 14).astype(int); k = (j >= 0) & (j < W + 9); np.add.at(ot, j[k], a['other'][k, 1])
    for w in range(W): b = km[w + 1:w + 5].mean(); L[w] = [np.log1p(km[w]) - np.log1p(b), np.log1p(b) - 3, np.log1p(ot[w]) - np.log1p(ot[w + 1:w + 5].mean()), np.log1p(km[w:w + 2].mean()) - 3]
    s = X[past & (X[:, 0] >= T - 28) & (X[:, 1] >= 3000)]; best = (np.log(s[:, 2]) - 1.06 * np.log(s[:, 1])).min() if len(s) else 9.          # the fastest whole run of the last 28 days: every target beat it, by the way targets are picked
    return np.array(out, float).reshape(-1, 30), L, age, best, float('races' not in a and len(past_races(X, T, True)) > 0)


def build(A, least=3):
    """All (runner, target) pairs as one padded batch. Newest clues are kept when there are more than HMAX."""
    S = [(a, i) + tokens(a, i) for a in A for i in a['tg']]; S = [s for s in S if len(s[2]) >= least]; n = len(S)
    if not n: return None
    H = max(min(HMAX, len(s[2])) for s in S); F = np.zeros((n, H, 30)); M = np.zeros((n, H))
    for j, s in enumerate(S): f = s[2][np.argsort(s[2][:, 17] - 10 * s[2][:, 3], kind='stable')][:H]; F[j, :len(f)] = f; M[j, :len(f)] = 1
    F[..., 0] = np.where(M > 0, F[..., 0], np.log(5000)); F[..., 1] = np.where(M > 0, F[..., 1], np.log(1500)); t = torch.tensor
    return {'d': t(F[..., 0]), 'y': t(F[..., 1]), 'wk': t(F[..., 2].astype(int)), 'race': t(F[..., 3]), 'x': t(F[..., 4:17]), 'xk': t(F[..., 18:30].reshape(n, H, 4, 3)), 'ago': t(F[..., 17]), 'rank': t(np.array([np.searchsorted(np.unique(np.where((m > 0) & (r == 0), g, 99.)), g) for m, r, g in zip(M, F[..., 3], F[..., 17])]).astype(float)), 'mask': t(M), 'load': t(np.array([s[3] for s in S])), 'age': t(np.array([s[4] for s in S])), 'male': t(np.array([int(s[0]['male']) for s in S])), 'cap': t(np.array([s[5] for s in S])), 'fresh': t(np.array([s[6] for s in S])), 'id': t(np.array([int(hashlib.sha256(s[0]['id'].encode()).hexdigest()[:12], 16) for s in S])),
            'td': t(np.log([s[0]['X'][s[1], 1] for s in S])), 'ty': t(np.log([s[0]['X'][s[1], 2] for s in S])), 'who': t(np.unique([s[0]['id'] for s in S], return_inverse=True)[1])}


def take(b, i): return {k: v[i] for k, v in b.items()}


def hide(b, on, one=None, keep=None):
    """The same runners with some inputs taken away. on: B x 5 of 0/1 in the order of INPUTS. one: only the newest race. keep: only the newest so many runs (0 = all)."""
    c = dict(b); r = b['race']; m = b['mask'] * torch.where(r > 0, on[:, :1], on[:, 1:2])
    if one is not None: new = torch.where((r > 0) & (b['mask'] > 0), b['ago'], torch.full_like(r, 9.)); first = torch.nn.functional.one_hot(new.argmin(1), r.shape[1]).to(r.dtype); m = m * torch.where((r > 0) & (one[:, None] > 0), first, torch.ones_like(m))
    if keep is not None: m = m * torch.where((r == 0) & (keep[:, None] > 0) & (b['rank'] >= keep[:, None]), torch.zeros_like(m), torch.ones_like(m))
    x = b['x'].clone()
    if keep is not None:
        for j, k in enumerate(LOGS[:-1]): x[..., :3] = torch.where((keep == k)[:, None, None], b['xk'][:, :, j], x[..., :3])
    x[..., :3] = x[..., :3] * on[:, 2, None, None]; x[..., 5:] = x[..., 5:] * on[:, 3, None, None]; c.update(mask=m, x=x, load_on=on[:, 4]); return c


FLAGS = torch.tensor([[float(k in v[0].split()) for k in INPUTS] for v in PATTERNS.values()]); ONE = torch.tensor([float(v[1]) for v in PATTERNS.values()]); KEEP = torch.tensor([float(v[2]) for v in PATTERNS.values()])
SHARE = torch.tensor([.05, .08] + [.03] * 16 + [.06, .06, .03, .03, .07, .07, .07]); FULL = list(PATTERNS).index('all runs')


def by_index(b, j): return hide(b, FLAGS[j], ONE[j], KEEP[j])


def some_pattern(b):
    """Each runner of a training batch under one of the input patterns, at random."""
    B = len(b['ty']); j = torch.multinomial(SHARE, B, replacement=True); dead = (FLAGS[j, 1] == 0) & ((b['race'] * b['mask']).sum(1) == 0); j = torch.where(dead, torch.randint(FULL, len(PATTERNS), (B,)), j); return by_index(b, j)


def pattern(b, name): return by_index(b, torch.full((len(b['ty']),), list(PATTERNS).index(name)))


def has(b, name):
    """Which runners have every input this pattern names."""
    c = pattern(b, name); m = c['mask']; w = PATTERNS[name][0].split(); k = torch.ones(len(m), dtype=torch.bool)
    if 'race' in w: k &= (m * c['race']).sum(1) > 0
    if 'runs' in w: k &= (m * (c['race'] == 0)).sum(1) > 0
    if 'hr' in w: k &= (m * c['x'][..., 1]).sum(1) >= min(PATTERNS[name][2] or 15, 5) // 2 + 1
    return k.numpy()


@torch.no_grad()
def predict(m, b, bs=64):
    """The curve alone: median, 10% and 90% ln time at the target, log score, how hard they train, heart rate offset, then the median at the distances in READ."""
    o = []; m.eval()
    for i in range(0, len(b['ty']), bs):
        c = take(b, slice(i, i + bs)); x, P = m.posterior(c); mu, s, lam = m.at(c['td'], x, P); q = lambda p, v: v[0] + emg_quantile(p, *v[1:])
        o.append(torch.stack([q(p, (mu, s, lam)) for p in (.5, .1, .9)] + [emg_nll(c['ty'] - mu, s, lam), x[:, 5], x[:, 6]] + [q(.5, m.at(torch.full_like(mu, math.log(d)), x, P)) for d in READ], 1))
    return torch.cat(o).numpy()


CURVE_HR = 5                                     # the curve listens to heart rate only up to this many runs, and only with no race; the trees always do


def lean(name):
    """The input set as the curve hears it: heart rate only where it helped."""
    v = PATTERNS[name]; l = name.replace(' + heart rate', ''); return l if 'hr' in v[0] and ('race' in v[0].split() or not 0 < v[2] <= CURVE_HR) and l in PATTERNS else name


def half(p, says, td):
    """Half way from the curve to the trees. p: predict(); says: their ln times at READ. The step is read off between those distances and kept level outside them,
    so below 5 km, where the trees were never taught, the curve keeps its shape. The range is the curve's own. A plain average did as well as any weight we learned."""
    g = np.asarray(says) - p[:, 6:9]; return p[:, :3] + .5 * np.array([np.interp(t, np.log(READ), v) for t, v in zip(np.asarray(td), g)])[:, None]


def score(y, p): e = np.abs(np.expm1(p[:, 0] - y)) * 100; return f'{e.mean():.2f}%  median {np.median(e):.2f}  bias {100 * (y - p[:, 0]).mean():+.1f}  80% range holds {100 * ((y >= p[:, 1]) & (y <= p[:, 2])).mean():.0f}%  nll {p[:, 3].mean():.3f}'


SHAPE = None


@torch.no_grad()
def trust(m, b):
    """How hard each clue pulls on the curve's answer at the target distance (B x clues), and how hard the average runner does: the change in the answer when that
    one time moves by 1%, without its sign, as a share of all of them. An old run pulls one way and a new one the other, and both were used."""
    x, P = m.posterior(b); A, d, y, s, lam, shift, k, eps, P0 = m.seen; lt, J = log_time(m.fam, d, x[:, None, :m.p].expand(*d.shape, m.p)); r = y - shift - lt - torch.einsum('bhq,bq->bh', A, x[:, m.p:]); h = emg_factor(r, s, lam)[1]; good = torch.log1p(-eps) - emg_nll(r, s, lam).clamp(max=60); h = h * k * torch.exp(good - torch.logaddexp(good, torch.log(eps)))
    jt = log_time(m.fam, b['td'], x[:, :m.p])[1]; v = torch.linalg.solve(P, torch.cat([jt, torch.zeros(len(jt), 3 + W)], 1).unsqueeze(-1)).squeeze(-1); q = (h * torch.einsum('bhi,bi->bh', torch.cat([J, A], -1), v)).abs(); o = torch.einsum('bj,bj->b', P0[:, 0], v).abs(); tot = q.sum(1) + o; return q / tot[:, None], o / tot


def shape_from_races(m, path):
    """The curve's shape (top speed over critical speed, D', fade, and how they go together) comes from the college race curve, fitted on far more races.
    Only the level, one shift of the fade, and everything about runs are learned here."""
    sd = torch.load(path); m.mu.data[:, 1:] = sd['mu'][:, 1:]; m.Ld.data = sd['Ld'].clone(); m.Lo.data = sd['Lo'].clone(); m.Lo.requires_grad_(False); m.shaped = True


def train(b, tr, epochs=10, lr=.02, seed=0, bs=16):
    """The curve, fitted on runners `tr` with inputs hidden at random."""
    torch.manual_seed(seed); m = Sense(); shape_from_races(m, SHAPE)
    net = [p for n, p in m.named_parameters() if n.startswith(('net', 'load'))]; hyp = [p for n, p in m.named_parameters() if not n.startswith(('net', 'load'))]
    steps = epochs * max(1, len(tr) // bs); opt = torch.optim.AdamW([{'params': hyp, 'lr': lr, 'weight_decay': 0.}, {'params': net, 'lr': lr / 2, 'weight_decay': .05}]); sch = torch.optim.lr_scheduler.OneCycleLR(opt, [lr, lr / 2], total_steps=steps, pct_start=.2)
    for _ in range(epochs):
        q = tr[torch.randperm(len(tr))]
        for i in range(max(1, len(tr) // bs)): c = some_pattern(take(b, q[i * bs:(i + 1) * bs])); mu, s, lam, _ = m(c); l = emg_nll(c['ty'] - mu, s, lam).clamp(max=12).mean(); opt.zero_grad(); l.backward(); nn.utils.clip_grad_norm_(m.parameters(), 1.); opt.step(); sch.step()
    return m


FOLDS = 4
def folds(b, n, seed=1): w = b['who'].numpy(); return np.random.default_rng(seed).permutation(w.max() + 1)[w] % n


def new_curve(state): m = Sense(); m.load_state_dict(state); m.shaped = True; return m.eval()


def one_fold(q):
    """Fitted on three folds, answering for the fourth under every input set: with everything in the set, and (| door) as the front door lets the curve hear it."""
    global SHAPE; D, k, epochs, seed = q; SHAPE = f'{D}/runs/v6_enc_s2.pt'; torch.set_num_threads(1); b = torch.load(f'{D}/gc/dev.pt'); fo = folds(b, FOLDS); m = train(b, torch.tensor(np.where(fo != k)[0]), epochs, seed=seed); te = take(b, torch.tensor(np.where(fo == k)[0])); CAP.clear()
    o = {n: predict(m, pattern(te, n)) for n in PATTERNS}; o.update({n + ' | door': o[lean(n)] for n in PATTERNS}); return k, o, sum(CAP)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('data'); ap.add_argument('--epochs', type=int, default=10); ap.add_argument('--tag', default='cv'); ap.add_argument('--seed', type=int, default=0); a = ap.parse_args()
    from multiprocessing import get_context
    t0 = time.time(); D = a.data; b = torch.load(f'{D}/gc/dev.pt'); fo = folds(b, FOLDS); y = b['ty'].numpy(); out = {}
    with get_context('spawn').Pool(FOLDS) as pool:
        for k, r, cap in pool.imap_unordered(one_fold, [(D, k, a.epochs, a.seed) for k in range(FOLDS)]):
            print(f'fold {k}: {time.time() - t0:.0f}s, {cap} of {len(PATTERNS) * int((fo == k).sum())} fits still moving when the steps ran out', flush=True)
            for n in r: out.setdefault(n, np.zeros((len(y), r[n].shape[1])))[fo == k] = r[n]
    for n in PATTERNS: print(f'{n:32s}', score(y[has(b, n)], out[n][has(b, n)]), flush=True)
    pickle.dump(out, open(f'{D}/gc/cv_{a.tag}.pkl', 'wb')); print(f'{time.time() - t0:.0f}s')
