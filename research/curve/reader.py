"""The trees whose answer is averaged with the curve's (sense.py half).   python3 reader.py <data dir> [dev]
Four sets of trees, one for each kind of runner: with or without a race, with or without heart rate. Each is trained on every log size at once, on runners who have
those inputs, and the one that fits the runner answers. (One set for everybody was worse in nearly every row on the development runners; see trees_gc.py for the rest.)
Writes gc/read_dev.pt: answers at 5 km, 10 km and the half for every runner and input pattern, always from trees that never saw that runner."""
import sys, os
import numpy as np, torch
from multiprocessing import get_context
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sense import FOLDS, PATTERNS, READ, folds, has, pattern
from trees_gc import KW, feats, fitted
FOUR = {**KW, 'max_leaf_nodes': 6, 'min_samples_leaf': 30}
kind = lambda n: ('race' if 'race' in PATTERNS[n][0].split() else 'no race') + (', heart rate' if 'hr' in PATTERNS[n][0].split() else '')


def ask(models, b, names=None):
    """len(b) x patterns x distances. With no run at all the answer is not used."""
    out = []
    for n in names or PATTERNS:
        c = pattern(b, n); o = []
        for d in READ: c['td'] = torch.full_like(b['td'], float(np.log(d))); X, base = feats(c); o.append(base + models[kind(n)].predict(X))
        out.append(np.stack(o, -1))
    return torch.tensor(np.stack(out, 1))


def learn(b):
    y = b['ty'].numpy(); G = {}
    for n in PATTERNS:
        if 'runs' in PATTERNS[n][0].split() and n != 'everything': k = has(b, n); X, base = feats(pattern(b, n)); G.setdefault(kind(n), []).append((X[k], (y - base)[k]))
    return {g: fitted(np.concatenate([x for x, _ in v]), np.concatenate([r for _, r in v]), kw=FOUR) for g, v in G.items()}


sub = lambda b, k: {q: v[torch.tensor(np.where(k)[0])] for q, v in b.items()}


def one(q): D, name, k = q; torch.set_num_threads(1); b = torch.load(f'{D}/gc/{name}.pt'); t = folds(b, FOLDS) == k; return t, ask(learn(sub(b, ~t)), sub(b, t))


def out_of_fold(D, name='dev'):
    """The trees' answers for every runner from trees fitted without that runner's fold (the same folds as the curves in sense.py)."""
    R = None
    with get_context('spawn').Pool(FOLDS) as p:
        for t, r in p.imap_unordered(one, [(D, name, k) for k in range(FOLDS)]): R = torch.zeros(len(t), *r.shape[1:], dtype=r.dtype) if R is None else R; R[torch.tensor(t)] = r
    torch.save(R, f'{D}/gc/read_{name}.pt')


if __name__ == '__main__': out_of_fold(*sys.argv[1:])
