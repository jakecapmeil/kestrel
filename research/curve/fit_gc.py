"""The final model on every development runner, and the one place that loads it.   python3 fit_gc.py <data dir> [dry]
Writes runs/sense.pkl: the curve and the four sets of trees. Test runners are never read here."""
import os, pickle, sys, time
import torch
from multiprocessing import get_context
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sense
from reader import learn
from sense import new_curve, train


def job(q):
    what, D, name, epochs, seed = q; torch.set_num_threads(4 if what == 'curve' else 2); b = torch.load(f'{D}/gc/{name}.pt'); sense.SHAPE = f'{D}/runs/v6_enc_s2.pt'
    return train(b, torch.arange(len(b['ty'])), epochs, seed=seed).state_dict() if what == 'curve' else learn(b)


def fit(D, name='dev', out='sense', epochs=10, seed=0):
    b = torch.load(f'{D}/gc/{name}.pt')
    with get_context('spawn').Pool(2) as p: curve, trees = p.map(job, [(w, D, name, epochs, seed) for w in ('curve', 'trees')], chunksize=1)
    pickle.dump({'curve': curve, 'trees': trees, 'targets': len(b['ty']), 'runners': int(b['who'].max()) + 1}, open(f'{D}/runs/{out}.pkl', 'wb'))


def load(D, name='sense'): q = pickle.load(open(f'{D}/runs/{name}.pkl', 'rb')); return new_curve(q['curve']), q['trees']


if __name__ == '__main__': t = time.time(); fit(sys.argv[1], *(('dryfit', 'sense_dry') if 'dry' in sys.argv else ())); print(f'{time.time() - t:.0f}s')
