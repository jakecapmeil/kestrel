"""The trees' answers used as one more clue in sense.py.   python3 reader.py <data dir>
For every outer fold: answers at 5 km, 10 km and the half for every runner and input pattern, always from trees that never saw that runner."""
import sys, os
import numpy as np, torch
from multiprocessing import get_context
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sense import PATTERNS, READ, folds, pattern, some_pattern
from trees_gc import feats, fitted


def ask(model, b, names=None):
    """len(b) x patterns x distances"""
    out = []
    for n in names or PATTERNS:
        c = pattern(b, n); o = []
        for d in READ: c['td'] = torch.full_like(b['td'], float(np.log(d))); X, base = feats(c); o.append(base + model.predict(X))
        out.append(np.stack(o, -1))
    return torch.tensor(np.stack(out, 1))


def learn(b, reps=8):
    torch.manual_seed(0); y = b['ty'].numpy(); A = [feats(some_pattern(b)) for _ in range(reps)] + [feats(pattern(b, 'everything'))]; return fitted(np.concatenate([a[0] for a in A]), np.concatenate([y - a[1] for a in A]))


sub = lambda b, k: {q: v[torch.tensor(np.where(k)[0])] for q, v in b.items()}


def outer(q):
    D, k = q; torch.set_num_threads(1); b = torch.load(f'{D}/gc/dev.pt'); fo = folds(b, 4); inn = folds(b, 5, seed=9); R = torch.zeros(len(fo), len(PATTERNS), len(READ))
    R[torch.tensor(fo == k)] = ask(learn(sub(b, fo != k)), sub(b, fo == k))
    for j in range(5): t = (fo != k) & (inn == j); R[torch.tensor(t)] = ask(learn(sub(b, (fo != k) & (inn != j))), sub(b, t))
    torch.save(R, f'{D}/gc/read_{k}.pt'); return k


if __name__ == '__main__':
    os.environ['OMP_NUM_THREADS'] = '2'
    with get_context('spawn').Pool(4) as p: print(sorted(p.map(outer, [(sys.argv[1], k) for k in range(4)])))
