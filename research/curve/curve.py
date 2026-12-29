"""KestrelPredict-Curve: speed-duration curves, the race likelihood, and the factor layer that fits them (PyTorch).

A curve family maps an unconstrained vector z to D(t; z), the metres a runner covers in t seconds. D rises with t for every
z, so each distance has exactly one time and a longer race can never come out at a faster pace.
  omni4  Vmax, CS, D', E   v(t) = CS + (D'/t)(1 - exp(-t (Vmax-CS)/D')) - E L(t),  L(t) = ln(1 + (t/T*)^8) / 8,  T* = 30 min.
                           (the omni-domain power-duration model of Puchowicz et al. 2020, moved to running speed; its fade
                           ln(t/T*) starts at T* with a corner, where the fit can jump back and forth, so L rounds it off)
  cs3    the same without E;  cs2  D = CS t + D';  power  ln t = a + k ln(d/5000);  log3  v = vm (1 - g ln(t/6 min)),
         with one g below 6 min and one above.
A race is fitness plus a slowdown that is never negative: ln t = ln T(d; z) + offset + N(0, s^2) + Exp(1/lam). That density
(an exponentially modified Gaussian) is log-concave, so every result adds a positive semi-definite precision to z: a fast
result counts in full, a slow one hardly at all. Results add up as Gaussian factors in information form."""
import math, torch
torch.set_default_dtype(torch.float64)
TSTAR, TC, EMAX, KN = 1800.0, 360.0, 0.2, 8.0          # EMAX: E < 0.2 CS keeps D rising out to 24 h
LOG2PI = math.log(2 * math.pi)


def _omni(t, z, use_e):
    cs = z[..., 0].exp(); dv = cs * z[..., 1].exp(); dp = z[..., 2].exp()          # dv = Vmax - CS
    x = t * dv / dp; ex = torch.exp(-x); D = cs * t + dp * (1 - ex); Dt = cs + dv * ex
    g0 = cs * t + t * ex * dv; g1 = t * ex * dv; g2 = dp * (1 - ex) - t * dv * ex  # dD/dz (dv scales with cs)
    if not use_e: return D, Dt, torch.stack([g0, g1, g2], -1)
    s = torch.sigmoid(z[..., 3]); e = cs * EMAX * s; w = KN * torch.log(t / TSTAR); on = torch.sigmoid(w); lg = torch.nn.functional.softplus(w) / KN
    D = D - e * t * lg; Dt = Dt - e * (lg + on)
    return D, Dt, torch.stack([g0 - e * t * lg, g1, g2, -e * (1 - s) * t * lg], -1)


def _log3(t, z):
    vm = z[..., 0].exp(); lt = torch.log(t / TC); lng = (lt > 0).to(t.dtype)
    gs = 0.2 * torch.sigmoid(z[..., 1]); gl = 0.15 * torch.sigmoid(z[..., 2]); g = lng * gl + (1 - lng) * gs
    D = vm * t * (1 - g * lt); Dt = vm * (1 - g * (lt + 1))
    return D, Dt, torch.stack([D, -vm * t * lt * (1 - lng) * gs * (1 - gs / 0.2), -vm * t * lt * lng * gl * (1 - gl / 0.15)], -1)


FAMILIES = {
    'omni4': (4, lambda t, z: _omni(t, z, True), [math.log(4.3), math.log(0.75), math.log(200.), -1.0], [.13, .3, .45, .7]),
    'cs3': (3, lambda t, z: _omni(t, z, False), [math.log(4.3), math.log(0.75), math.log(200.)], [.13, .3, .45]),
    'cs2': (2, None, [math.log(4.3), math.log(150.)], [.13, .5]),
    'log3': (3, _log3, [math.log(4.9), 0.0, -0.5], [.13, .5, .5]),
    'power': (2, None, [math.log(1150.), math.log(1.08)], [.13, .04]),
}


def log_time(fam, logd, z, lt0=None):
    """ln seconds for ln metres `logd`, and its Jacobian in z. Newton on ln t from a power-law start; the last step
    carries gradients, which makes first derivatives exact (implicit function theorem). lt0: a nearby answer to start from."""
    if fam == 'power':
        k = z[..., 1].exp(); x = logd - math.log(5000.)
        return z[..., 0] + k * x, torch.stack([torch.ones_like(x) * torch.ones_like(k), k * x], -1)
    if fam == 'cs2':                                                    # no answer below D' metres: D' is capped at d / 2
        d = logd.exp(); dp = torch.minimum(z[..., 1].exp(), d / 2)
        return torch.log(d - dp) - z[..., 0], torch.stack([-torch.ones_like(d), -dp / (d - dp) * (dp < d / 2)], -1)
    f = FAMILIES[fam][1]; d = logd.exp()
    with torch.no_grad():
        zz = z.detach(); c = logd - zz[..., 0]; lo = c - 3.0; hi = c + 1.5      # around d / CS
        lt = c if lt0 is None else lt0.detach()
        for _ in range(40):                                              # Newton, kept inside a shrinking bracket
            t = lt.exp(); D, Dt, _g = f(t, zz); e = D.clamp_min(1e-9).log() - logd
            hi = torch.where(e > 0, lt, hi); lo = torch.where(e > 0, lo, lt); n = lt - e * D / (t * Dt)
            n = torch.where((n >= lo) & (n <= hi), n, (lo + hi) / 2); done = lt.numel() == 0 or float((n - lt).abs().max()) < 1e-9; lt = n
            if done: break
    t = lt.exp(); D, Dt, _g = f(t, z); lt = lt - (D - d) / (t * Dt)
    t = lt.exp(); D, Dt, g = f(t, z)
    return lt, -g / (t * Dt).unsqueeze(-1)


# ---- race likelihood ----
def mills(u):
    """phi(u) / Phi(u), stable for very negative u."""
    return torch.exp(-0.5 * u * u - 0.5 * LOG2PI - torch.special.log_ndtr(u))


def emg_nll(r, s, lam):
    """-ln density of r = N(0, s^2) + Exp(rate lam)."""
    return -(lam.log() + 0.5 * (lam * s) ** 2 - lam * r + torch.special.log_ndtr(r / s - lam * s))


def emg_factor(r, s, lam):
    """Score and curvature of ln density in the location m (r = y - m): the factor a result adds. Curvature >= 0."""
    u = r / s - lam * s; M = mills(u)
    return lam - M / s, (M * (u + M) / s ** 2).clamp_min(0.0)


def emg_cdf(r, s, lam):
    return torch.special.ndtr(r / s) - torch.exp(0.5 * (lam * s) ** 2 - lam * r + torch.special.log_ndtr(r / s - lam * s))


@torch.no_grad()
def emg_quantile(q, s, lam):
    lo = -8 * s; hi = 8 * s + 12 / lam
    for _ in range(50):
        mid = (lo + hi) / 2; up = emg_cdf(mid, s, lam) < q; lo = torch.where(up, mid, lo); hi = torch.where(up, hi, mid)
    return (lo + hi) / 2


# ---- the factor layer ----
def fit(fam, mu0, P0, logd, y, s, lam, mask, bias, extra=None, iters=25, reach=None):
    """Posterior mode and precision of z: prior N(mu0, P0^-1) times one factor per result (B x H), times an optional extra
    factor (precision, information relative to mu0) from another encoder. Newton steps in information form, each kept only if
    the fit improves (halved otherwise). The search carries no gradient; two last steps from the mode, which move nothing, do.
    reach: past this many prior spreads the average runner's pull stops growing (a Huber prior). A slow race's pull is capped at lam, so with a
    plain Gaussian prior every result slower than some point was read as the same runner on a worse day."""
    p = mu0.shape[-1]

    def parts(z, lt0, grad=True):
        lt, J = log_time(fam, logd, z.unsqueeze(-2).expand(*logd.shape, p), lt0); r = y - bias - lt; sc, h = emg_factor(r, s, lam); sc = sc * mask; h = h * mask; dz = z - mu0; Pd = torch.einsum('bij,bj->bi', P0, dz); Pp = P0; pr = .5 * (dz * Pd).sum(1)
        if reach is not None:
            u = (2 * pr).clamp_min(1e-12).sqrt(); far = u > reach; w = torch.where(far, reach / u, torch.ones_like(u)); pr = torch.where(far, reach * u - .5 * reach ** 2, pr)
            Pp = w[:, None, None] * P0 - (far * .98 * w / u ** 2)[:, None, None] * Pd.unsqueeze(2) * Pd.unsqueeze(1); Pd = w.unsqueeze(1) * Pd
        P = Pp + torch.einsum('bh,bhi,bhj->bij', h, J, J); g = torch.einsum('bh,bhi->bi', sc, J) - Pd
        if extra is not None: Ed = torch.einsum('bij,bj->bi', extra[0], dz); P = P + extra[0]; g = g + extra[1] - Ed
        if grad: return lt, P, g, None
        o = (emg_nll(r, s, lam) * mask).sum(1) + pr
        return lt, P, g, o if extra is None else o + .5 * (dz * Ed).sum(1) - (extra[1] * dz).sum(1)

    full = (mu0, P0, logd, y, s, lam, mask, bias, extra)
    with torch.no_grad():                                                # rows drop out of the search as they settle
        z = mu0.detach().clone(); ltz = torch.zeros_like(logd); idx = torch.arange(len(z)); cz, (lt, P, g, o) = z, parts(z, None, False); ltz[idx] = lt
        for _ in range(iters):
            st = torch.linalg.solve(P, g.unsqueeze(-1)).squeeze(-1); st = st / torch.clamp(st.abs().amax(-1, keepdim=True) / 0.5, min=1.0); a = torch.ones_like(o)
            for _h in range(10):
                n = cz + a.unsqueeze(-1) * st; q = parts(n, lt, False); ok = q[3] <= o + 1e-10
                if bool(ok.all()): break
                a = torch.where(ok, a, a / 2)
            sel = ok & (st.abs().amax(-1) > 1e-7); z[idx[ok]] = n[ok]; ltz[idx[ok]] = q[0][ok]
            if not bool(sel.any()): break
            idx = idx[sel]; cz = n[sel]; lt, P, g, o = (v[sel] for v in q); sub = lambda v: v[sel] if torch.is_tensor(v) and v.dim() and v.shape[0] == len(sel) else v
            mu0, P0, logd, y, s, lam, mask, bias = map(sub, (mu0, P0, logd, y, s, lam, mask, bias)); extra = None if extra is None else (sub(extra[0]), sub(extra[1]))
    mu0, P0, logd, y, s, lam, mask, bias, extra = full
    for _ in range(2): _l, P, g, _o = parts(z, ltz); z = z + torch.linalg.solve(P, g.unsqueeze(-1)).squeeze(-1)
    return z, P
