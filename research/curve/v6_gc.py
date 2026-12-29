"""The shipped race curve (v6, untouched) on the same runners' races alone.   python3 v6_gc.py <data dir> [dev|test]     writes gc/v6_<split>.pkl"""
import os, pickle, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from curve import emg_nll, emg_quantile
from sense import pattern
from train_nrcd import CurveModel, restore


@torch.no_grad()
def v6(m, b, surf=3):
    """Median, 10%, 90%, log score, then the curve (4 numbers) and its precision (16), from the races switched on in b (NaN where there are none). GoldenCheetah does not say track or road: road, the dearer guess, is what these distances usually are."""
    R = b['race'] * b['mask']; k = torch.where(R.sum(1) > 0)[0]; i = torch.argsort(torch.where(R > 0, b['ago'], torch.full_like(b['ago'], 99.)), 1)[:, :24]; M = torch.gather(R, 1, i); g = lambda q, e: torch.where(M > 0, torch.gather(b[q], 1, i), torch.tensor(e, dtype=b[q].dtype))
    c = {'hd': g('d', 8.5), 'hy': g('y', 7.1), 'hs': torch.full(M.shape, surf), 'ha': g('ago', 0.), 'mask': M, 'd': b['td'], 'surf': torch.full((len(M),), surf), 'male': b['male'], 'y': b['ty']}; c = {q: v[k] for q, v in c.items()}
    out = np.full((len(M), 24), np.nan); mu, s, lam, _ = m(c); z, P = m.posterior(c); out[k.numpy()] = torch.cat([torch.stack([mu + emg_quantile(p, s, lam) for p in (.5, .1, .9)] + [emg_nll(c['y'] - mu, s, lam)], 1), z, P.flatten(1)], 1).numpy(); return out


load_v6 = lambda D: restore(CurveModel('omni4', True), f'{D}/runs/v6_enc_s2.pt').eval()
if __name__ == '__main__': D = sys.argv[1]; sp = sys.argv[2] if len(sys.argv) > 2 else 'dev'; b = torch.load(f'{D}/gc/{sp}.pt'); m = load_v6(D); pickle.dump({n: v6(m, pattern(b, n)) for n in ('one race', 'races')}, open(f'{D}/gc/v6_{sp}.pkl', 'wb'))
