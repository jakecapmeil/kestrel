"""The picker of Windhover v2: a sparse linear model small enough for the app. It says which answer fits; the network in model.py can still rule everything out.
  python3 picker.py <data dir> [--features 36000] [--weights 72000]     -> runs/picker.npz
Features: phrases of one to three words, and pieces of two to five letters inside a word (with its ends). Each block is weighted by how rare the feature
is and scaled to length one. One yes-or-no regression for each answer and one for "none of these", fitted three times: on every feature, on the ones that
matter most, and on the weights that survive pruning. Settings are picked on held-back training rows and the earlier open sets, never on the rehearsal."""
import json, sys, time
from collections import Counter
from functools import lru_cache
import numpy as np, scipy.sparse as sp, torch
from joblib import Parallel, delayed
from sklearn.linear_model import SGDClassifier
from model import ANS, L, VETO, COACH, fnv, norm, right, load, run
STEP, OPEN = .05, .1        # idf is kept in steps of 0.05 (one byte); below OPEN the network vetoes
hash_ = lru_cache(None)(fnv)


def grams(text):
    """The two blocks of features of one message, as hashes (repeats kept)."""
    w = ['0:00' if ':' in x else x for x in norm(text)]; h = hash_
    a = [h('w' + ' '.join(w[i:i + n])) for n in (1, 2, 3) for i in range(len(w) - n + 1)]
    return a, [h('c' + p[i:i + n]) for x in w for p in (f'<{x}>',) for n in (2, 3, 4, 5) for i in range(len(p) - n + 1)]


def matrix(G, ids, idf):
    """Messages x kept features. ids: sorted hashes, idf: one number each."""
    pos = {int(h): i for i, h in enumerate(ids)}; r, c, v = [], [], []
    for i, g in enumerate(G):
        for block in g:
            k = Counter(pos[h] for h in block if h in pos)
            if not k: continue
            x = np.array([n * idf[j] for j, n in k.items()]); r += [i] * len(k); c += k; v += (x / np.sqrt((x * x).sum())).tolist()
    return sp.csr_matrix((np.array(v, np.float32), (r, c)), (len(G), len(ids)))


def fit(X, y, K, keep=None, jobs=6):
    def one(k):
        s = slice(None) if keep is None else np.where(keep[k])[0]; m = SGDClassifier(loss='log_loss', alpha=1e-6, max_iter=12, tol=None, random_state=0).fit(X if keep is None else X[:, s], y == k); w = np.zeros(X.shape[1], np.float32); w[s] = m.coef_[0]; return w, m.intercept_[0]
    W, b = zip(*Parallel(jobs)(delayed(one)(k) for k in range(K))); return np.stack(W), np.array(b, np.float32)


def pick(X, W, b):
    z = np.asarray(X @ W.T) + b; p = 1 / (1 + np.exp(-z)); q = p[:, :-1]; a = q.argmax(1); return q[np.arange(len(q)), a] / p.sum(1), a


def held(t): t = t.replace('’', "'").replace("'", ''); return bool(VETO.search(t) or COACH.search(t))


def picker(D, tag='picker'):
    """-> texts to {'score', 'card', 'slot'}, with the lists applied, as the app does it."""
    z = np.load(f'{D}/runs/{tag}.npz'); W = sp.csr_matrix((z['val'] * z['scale'][z['cls']], (z['cls'], np.repeat(np.arange(len(z['ids'])), z['count']))), (len(z['b']), len(z['ids']))).toarray().astype(np.float32)
    def go(t):
        s, a = pick(matrix([grams(x) for x in t], z['ids'], z['idf'] * STEP), W, z['b']); s = np.where([held(x) or not norm(x) or len(norm(x)) > L for x in t], 0, s); return {'score': s, 'card': [ANS[i][0] for i in a], 'slot': [ANS[i][1] for i in a]}
    return go, int(z['val'].size + z['b'].size)


def quantize(m):
    """8 bits a weight with one scale a row, as in the app. Changes the network to match. -> name: (numbers, scales)"""
    out = {}
    with torch.no_grad():
        sd = m.state_dict()
        for k, v in sd.items():
            a = v.numpy(); n = 'emb' if k == 'emb.weight' else f'A{int(k[2:]) + 1}' if k.startswith('A.') else k
            if n != 'emb' and n[0] != 'A' and n not in ('card', 'slot'): out[n] = (a.astype(np.float32), None); continue
            x = a.reshape(a.shape[0], -1) if a.ndim == 2 else a.reshape(-1, a.shape[-1]); s = np.abs(x).max(1) / 127; s[s == 0] = 1; q = np.clip(np.round(x / s[:, None]), -127, 127).astype(np.int8); out[n] = (q, s.astype(np.float32)); v.copy_(torch.tensor((q * s[:, None]).reshape(a.shape)))
        m.load_state_dict(sd)
    return out


def pair(D, tag='w10_s0', ptag='picker'):
    """Windhover v2: the picker's answer, unless the network has ruled out everything."""
    go, n = picker(D, ptag); m, voc = load(D, tag); quantize(m)
    def both(t): o = go(t); return dict(o, score=np.where(run(m, voc, t)['open'] < OPEN, 0, o['score']))
    return both, n + sum(p.numel() for p in m.parameters())


def report(name, R, s, card, slot):
    g = np.array([x['answer'] == 1 and right(c, l, x['card'], x['slot']) for x, c, l in zip(R, card, slot)]); q = np.argsort(-s, kind='stable'); w = np.cumsum(~g[q]); k = np.arange(1, len(q) + 1); last = (s[q] != np.r_[s[q][1:], -1]) & (s[q] > 0); T = sum(x['answer'] for x in R)
    print(f'  {name:26s} lookups covered at 1/2/5% wrong', [round(100 * max([0] + [float((i - w[i - 1]) / T) for i in k[last & (w / k <= e)]]), 1) for e in (.01, .02, .05)], 'wrong in 100/300/500', [int(w[i - 1]) for i in (100, 300, 500)], flush=True)


if __name__ == '__main__':
    D = sys.argv[1]; g = lambda k, d: int(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d; F, N = g('--features', 36000), g('--weights', 72000); t0 = time.time()
    R = json.load(open(f'{D}/intent/train.json')); ix = {(c, s): i for i, (c, s) in enumerate(ANS)}; K = len(ANS) + 1; y = np.array([ix[x[2], x[3]] if x[1] else K - 1 for x in R]); V = [x for s in ('dev', 'cal2', 'cal3') for x in json.load(open(f'{D}/intent/blind/{s}.json'))]
    G = [grams(x[0]) for x in R]; GV = [grams(x['text']) for x in V]; df = Counter(h for a, b in G for h in {*a, *b}); ids = np.array(sorted(h for h, n in df.items() if n >= 3), np.int64); idf = lambda ids: np.clip(np.round((np.log((1 + len(R)) / (1 + np.array([df[int(h)] for h in ids]))) + 1) / STEP), 1, 255)
    show = lambda n, ids, q, W, b: (lambda s, a: report(n, V, np.where([held(x['text']) for x in V], 0, s), [ANS[i][0] for i in a], [ANS[i][1] for i in a]))(*pick(matrix(GV, ids, q * STEP), W, b))
    q = idf(ids); X = matrix(G, ids, q * STEP); print(X.shape, f'{time.time() - t0:.0f}s', flush=True); W, b = fit(X, y, K); show(f'all {W.size / 1e6:.0f}M weights', ids, q, W, b)
    size = np.sqrt(np.asarray(X.multiply(X).sum(0)).ravel() / np.maximum(1, np.asarray((X > 0).sum(0)).ravel())); keep = np.sort(np.argsort(-np.abs(W).max(0) * size)[:F]); ids, q = ids[keep], q[keep]; X = matrix(G, ids, q * STEP); W, b = fit(X, y, K); show(f'{F} features', ids, q, W, b)
    size = np.sqrt(np.asarray(X.multiply(X).sum(0)).ravel() / np.maximum(1, np.asarray((X > 0).sum(0)).ravel())); A = np.abs(W) * size; on = A >= np.sort(A.ravel())[-N]; W, b = fit(X, y, K, on); show(f'{int(on.sum())} weights', ids, q, W, b)
    sc = np.abs(W).max(1) / 127; Q = np.where(on, np.round(W / sc[:, None]), 0).astype(np.int8); on = Q != 0; f, k = np.where(on.T); show('8 bits', ids, q, Q * sc[:, None], b)
    np.savez(f"{D}/runs/{sys.argv[sys.argv.index('--tag') + 1] if '--tag' in sys.argv else 'picker'}.npz", ids=ids, idf=q.astype(np.uint8), count=on.sum(0).astype(np.uint8), cls=k.astype(np.uint8), val=Q.T[f, k], scale=sc.astype(np.float32), b=b)
    raw = len(ids) * 6 + 2 * on.sum(); print(f'{len(ids)} features, {int(on.sum())} weights, {raw * 4 / 3 / 1000:.0f} KB in the file, {time.time() - t0:.0f}s')
