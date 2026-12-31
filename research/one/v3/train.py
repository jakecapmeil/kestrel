"""python3 train.py <data dir> <tag> [--drift shared|private] [--no-start] [--enc H] [--min M] [--epochs N] [--seed S] [--init tag]"""
import argparse, copy, json, math, os, time
import numpy as np, pandas as pd, torch
from model import One, batch, emg_nll, predict, take
BANDS = [('60-200', 0, 250), ('300-600', 250, 700), ('800-1000', 700, 1200), ('mile', 1200, 2100), ('3K', 2100, 4000), ('5K', 4000, 7000), ('8K+', 7000, 5e4)]
mae = lambda y, p: float(100 * np.abs(np.expm1(p - y)).mean())


def fresh(h, m, surf):
    """rows whose runner set their best at this very distance in the last 35 days: the case that was obviously wrong"""
    same = (np.abs(np.log(h[..., 0] / m[:, None])) < .02) & np.isin(h[..., 2], [1, 2]) & np.isin(surf, [1, 2])[:, None]; adj = np.where(same, h[..., 1] * (m[:, None] / h[..., 0]) ** 1.06, np.inf); rec = np.where(h[..., 3] <= 35, adj, np.inf).min(1)
    return np.isfinite(rec) & (rec <= adj.min(1) + 1e-9), rec


def report(T, h, P, name=''):
    y, m = T.y.values, T.m.values; f, rec = fresh(h, m, T.surf.values); med = lambda k: 100 * np.median(np.expm1(P[k, 1] - y[k])); r = {'n': len(y), 'mae': mae(y, P[:, 1]), 'nll': float(P[:, 4].mean()), 'cover': float(100 * ((y >= P[:, 2]) & (y <= P[:, 3])).mean())}
    print(f"{name:26s} n {r['n']} mae {r['mae']:.3f} nll {r['nll']:.4f} cover {r['cover']:.1f} | " + ' '.join(f'{b} {mae(y[k], P[k, 1]):.2f}' for b, lo, hi in BANDS for k in [(m >= lo) & (m < hi)] if k.sum()) +
          ' | after a fresh PR: ' + ' '.join(f'{b} {mae(y[k], P[k, 1]):.2f} (bias {med(k):+.2f}, slower than the PR {100 * np.median(np.exp(P[k, 1]) / rec[k] - 1):+.2f})' for b, lo, hi in [('all', 0, 5e4), ('800-mile', 700, 2100)] for k in [f & (m >= lo) & (m < hi)]), flush=True); return r


def load(D): return pd.read_pickle(f'{D}/v3/targets.pkl').reset_index(drop=True), np.load(f'{D}/v3/hist.npy')


if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('data'); a.add_argument('tag'); a.add_argument('--drift', default='shared'); a.add_argument('--no-start', action='store_true'); a.add_argument('--no-own', action='store_true'); a.add_argument('--enc', type=int, default=0); a.add_argument('--min', type=float, default=0); a.add_argument('--epochs', type=int, default=4)
    a.add_argument('--seed', type=int, default=0); a.add_argument('--lr', type=float, default=.03); a.add_argument('--elr', type=float, default=2e-3); a.add_argument('--init', default=''); a.add_argument('--threads', type=int, default=3); a = a.parse_args(); torch.set_num_threads(a.threads); torch.manual_seed(a.seed); rng = np.random.default_rng(a.seed)
    T, h = load(a.data)
    if a.min:   # the old model's diet: nothing under `min` metres, as target or as evidence, and no steeplechase
        k = (T.m >= a.min) & (T.surf != 4); T, h = T[k].reset_index(drop=True), h[k.values].copy(); bad = (h[..., 0] < a.min) | (h[..., 2] == 4); h[bad] = np.nan; h = np.take_along_axis(h, np.argsort(np.isnan(h[..., 0]), 1, kind='stable')[..., None], 1); k = ~np.isnan(h[:, 0, 0]); T, h = T[k].reset_index(drop=True), h[k]
    b = batch(h, T.m, T.surf, T.male, T.y); tr = np.where(T.split == 'train')[0]; vi = np.where(T.split == 'val')[0]; m = One(a.enc, a.drift, not a.no_start, not a.no_own)
    if a.init: m.load_state_dict(torch.load(f'{a.data}/v3/{a.init}.pt'), strict=False)
    enc = [p for n, p in m.named_parameters() if n.startswith('enc.')]; hyp = [p for n, p in m.named_parameters() if not n.startswith('enc.')]; opt = torch.optim.Adam([{'params': hyp, 'lr': a.lr}] + ([{'params': enc, 'lr': a.elr, 'weight_decay': 1e-5}] if enc else []))
    bs = 1024; n = len(tr) // bs; sch = torch.optim.lr_scheduler.OneCycleLR(opt, [g['lr'] for g in opt.param_groups], total_steps=n * a.epochs, pct_start=.2); nh = b['mask'].sum(1).numpy(); best = 1e9; ema = copy.deepcopy(m); vb = {k: v[vi] for k, v in b.items()}
    for ep in range(a.epochs):
        t = time.time(); o = rng.permutation(tr); o = np.concatenate([c[np.argsort(nh[c], kind='stable')] for c in np.array_split(o, max(1, n // 12))]); st = rng.permutation(n); tot = 0
        for i in st:
            c = take(b, torch.tensor(o[i * bs:(i + 1) * bs])); l, s, lam, _ = m(c); loss = emg_nll(c['y'] - l, s, lam).clamp(max=20).mean(); opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(m.parameters(), 1.); opt.step(); sch.step(); tot += loss.item()
            with torch.no_grad():
                for p, q in zip(ema.parameters(), m.parameters()): p.lerp_(q, .02)
        P = predict(ema, vb); r = report(T.iloc[vi], h[vi], P, f'{a.tag} ep{ep} {time.time() - t:.0f}s tr {tot / n:.3f}')
        if r['nll'] < best: best = r['nll']; torch.save(ema.state_dict(), f'{a.data}/v3/{a.tag}.pt'); json.dump({'enc': a.enc, 'drift': a.drift, 'start': not a.no_start, 'own': not a.no_own, 'min': a.min}, open(f'{a.data}/v3/{a.tag}.json', 'w'))
