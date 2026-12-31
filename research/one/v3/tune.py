"""Fine-tune a trained One on the mixture: real college races, made-up improving runners, and (privately) one runner's own races.
python3 tune.py <data dir> <from> <to> [--synth share] [--gain G] [--own weight --before YYYY-MM-DD] [--steps N]      --own reads <data dir>/v3/me and its weights must not be published."""
import argparse, datetime as dt, json, os, sys, numpy as np, torch
from model import batch, emg_nll, take
from score import restore
from synth import make
from train import load
a = argparse.ArgumentParser(); a.add_argument('data'); a.add_argument('src'); a.add_argument('dst'); a.add_argument('--synth', type=float, default=0); a.add_argument('--pr', type=float, default=0, help='share of histories cut down to the best result at each distance, which is all the app has for many people'); a.add_argument('--gain', type=float, default=.055); a.add_argument('--own', type=float, default=0); a.add_argument('--before', default='2027-01-01'); a.add_argument('--steps', type=int, default=110); a.add_argument('--lr', type=float, default=1e-3); a.add_argument('--seed', type=int, default=0); a.add_argument('--threads', type=int, default=2); a = a.parse_args()
torch.set_num_threads(a.threads); torch.manual_seed(a.seed); rng = np.random.default_rng(a.seed); T, h = load(a.data); k = (T.split == 'train').values; T, h = T[k], h[k].copy()
if a.pr:
    f = np.round(h[..., 0]) * 2 + (h[..., 2] == 0); best = np.array([[np.isfinite(t) and t <= np.min(r[1][r[0] == d]) for d, t in zip(*r)] for r in zip(f, h[..., 1])]); cut = rng.random(len(h)) < a.pr; h[cut[:, None] & ~best] = np.nan
    o = np.argsort(np.isnan(h[..., 0]), 1, kind='stable'); h = np.take_along_axis(h, o[..., None], 1)
b = batch(h, T.m, T.surf, T.male, T.y); m = restore(a.data, a.src); nb = 768; ns = int(nb * a.synth / (1 - a.synth))
if ns: sy = batch(*make(m, max(ns * 12, 3000), a.seed, (a.gain, .025))); sn = len(sy['d'])
if a.own:
    sys.path.insert(0, f'{a.data}/v3/me'); from races import R, hist, o; R = [r for r in R if r[0] < o(a.before)][1:]; me = batch(np.array([hist(r[0]) for r in R]), [r[1] for r in R], [r[3] for r in R], np.ones(len(R)), np.log([r[2] for r in R])); print(len(R), 'own races')
loss = lambda c: (lambda l, s, lam, _: emg_nll(c['y'] - l, s, lam).clamp(max=20).mean())(*m(c)); opt = torch.optim.Adam(m.parameters(), a.lr); sch = torch.optim.lr_scheduler.OneCycleLR(opt, a.lr, total_steps=a.steps, pct_start=.2)
for i in range(a.steps):
    L = loss(take(b, torch.tensor(rng.integers(0, len(T), nb))))
    if ns: L = L + a.synth / (1 - a.synth) * loss(take(sy, torch.tensor(rng.integers(0, sn, ns))))
    if a.own: L = L + a.own * loss(me)
    opt.zero_grad(); L.backward(); torch.nn.utils.clip_grad_norm_(m.parameters(), 1.); opt.step(); sch.step()
torch.save(m.state_dict(), f'{a.data}/v3/{a.dst}.pt'); c = json.load(open(f'{a.data}/v3/{a.src}.json')); json.dump({**c, 'from': a.src, 'synth': a.synth, 'gain': a.gain, 'own': c.get('own', False), 'pr': a.pr, 'private': bool(a.own)}, open(f'{a.data}/v3/{a.dst}.json', 'w'))
