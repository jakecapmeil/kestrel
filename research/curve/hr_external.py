"""Does heart rate from two steady runs say anything about a real 5 km time?   python3 hr_external.py <data dir> [race tag]
20 other runners (figshare 14005982, CC BY 4.0): each ran a timed level 5 km, and has a speed and heart rate at two efforts (first and
second ventilatory threshold, about 75% and 93% of max). The factor learned in Dublin (hr_factor.py) is added to the average runner's
curve (train_nrcd.py), and the 5 km is read off the curve. Nothing here is fitted on these 20 people."""
import json, os, sys, warnings
import numpy as np, openpyxl, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from curve import fit, log_time
from hr_factor import top
from train_nrcd import CurveModel
warnings.filterwarnings('ignore'); D = sys.argv[1]; tag = sys.argv[2] if len(sys.argv) > 2 else 'v3_omni4_enc'
j = json.load(open(f'{D}/runs/hr_factor.json')); par = (np.array(j['mean']), np.array(j['cov']), j['noise2']); m = CurveModel('omni4', True); m.load_state_dict(torch.load(f'{D}/runs/{tag}.pt'))
R = [r for r in list(openpyxl.load_workbook(f'{D}/fivek/f.xlsx', read_only=True).worksheets[0].iter_rows(values_only=True))[2:] if isinstance(r[0], (int, float)) and isinstance(r[10], (int, float))]
age, hm, sec, v1, v2, h1, h2 = (np.array([float(r[i]) for r in R]) for i in (1, 4, 10, 25, 28, 33, 35)); V = np.c_[v1, v2] / 3.6; H = np.c_[h1, h2]


@torch.no_grad()
def five(e=None, s=None):
    n = len(R); mu = m.mu[1].expand(n, -1); P0 = torch.linalg.inv(m.cov()).expand(n, -1, -1); t = torch.tensor; e = np.zeros(n) if e is None else e; on = 0. if s is None else 1.; s = np.ones(n) if s is None else s
    z, P = fit('omni4', mu, P0, t(e + np.log(j['top_sec']))[:, None], torch.full((n, 1), np.log(j['top_sec'])), t(s)[:, None], torch.full((n, 1), 1e4), torch.full((n, 1), on), torch.zeros(n, 1)); lt, J = log_time('omni4', torch.full((n,), np.log(5000.)), z)
    return lt.numpy(), np.sqrt((J * torch.linalg.solve(P, J.unsqueeze(-1)).squeeze(-1)).sum(-1).numpy())


y = np.log(sec); print(len(R), f'runners, 5 km from {sec.min() / 60:.1f} to {sec.max() / 60:.1f} min')
for n, k, mx in (('average runner, no evidence', [], hm), ('one easy run (first threshold)', [0], hm), ('both efforts', [0, 1], hm), ('both, max heart rate = 220 - age', [0, 1], 220 - age)):
    if k: q = [top(par, V[i, k], H[i, k] / mx[i]) for i in range(len(R))]; p, sd = five(np.array([a for a, _ in q]), np.array([b for _, b in q]))
    else: p, sd = five()
    r = y - p; b = np.random.default_rng(0).choice(len(r), (4000, len(r))); g = 100 * np.abs(np.expm1(-r)); lo, hi = np.percentile(g[b].mean(1), [2.5, 97.5])
    print(f'{n:36s} 5 km error {g.mean():.1f}% [{lo:.1f}, {hi:.1f}]  bias {100 * r.mean():+.1f}%  after removing the bias {100 * np.abs(r - r.mean()).mean():.1f}%  correlation {np.corrcoef(p, y)[0, 1] if k else float("nan"):.2f}  stated sd {100 * sd.mean():.1f}%')
