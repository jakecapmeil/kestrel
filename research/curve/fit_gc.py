"""The final model on every development runner, and the one place that answers a question with it.   python3 fit_gc.py <data dir> [dry]
Writes runs/sense.pkl: the fitted curve model, the trees whose answer is one of its clues, and the settings. Test runners are never read here."""
import os, pickle, sys, time
import numpy as np, torch
from multiprocessing import get_context
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sense
from sense import Sense, folds, predict, train
from reader import ask, learn, sub


def inner(q): D, j, f = q; torch.set_num_threads(1); b = torch.load(f'{D}/gc/{f}.pt'); k = folds(b, 5, seed=9) == j; return j, ask(learn(sub(b, ~k)), sub(b, k))


def fit(D, name='dev', out='sense', epochs=10, seed=0):
    b = torch.load(f'{D}/gc/{name}.pt'); f = folds(b, 5, seed=9); R = None
    with get_context('spawn').Pool(5) as p:
        for j, r in p.imap_unordered(inner, [(D, j, name) for j in range(5)]): R = torch.zeros(len(f), *r.shape[1:]) if R is None else R; R[torch.tensor(f == j)] = r
    sense.SHAPE = f'{D}/runs/v6_enc_s2.pt'; tr = torch.arange(len(f)); m0 = train(b, tr, 'load', epochs, seed=seed, inputs='random'); m = train(b, tr, 'load', 6, lr=.08, seed=seed, inputs='random', read=R, init=m0, only=('rd',))
    pickle.dump({'curve': m.state_dict(), 'trees': learn(b), 'targets': len(f), 'runners': int(b['who'].max()) + 1}, open(f'{D}/runs/{out}.pkl', 'wb'))


def load(D, name='sense'): q = pickle.load(open(f'{D}/runs/{name}.pkl', 'rb')); m = Sense('load'); m.load_state_dict(q['curve']); m.shaped = True; return m.eval(), q['trees']


if __name__ == '__main__': t = time.time(); torch.set_num_threads(4); fit(sys.argv[1], *(('dryfit', 'sense_dry') if 'dry' in sys.argv else ())); print(f'{time.time() - t:.0f}s')
