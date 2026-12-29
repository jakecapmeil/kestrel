"""Weights for the app.
  python3 export.py <data dir> race <tag> <out.json>        python3 export.py <data dir> marathon <tag> <out.json>        then cases.py"""
import json, os, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_nrcd import REACH, CurveModel, release, restore
D, kind, tag, out = sys.argv[1:5]; sd = {k: v.numpy() for k, v in torch.load(f'{D}/runs/{tag}.pt').items()}; sd.setdefault('gate', np.array([1e6, 1.])); R = lambda x: np.asarray(x, float).round(6).tolist() if np.ndim(x) else round(float(x), 8)
sp = lambda x: np.log1p(np.exp(x)); L = lambda n: {'w': np.asarray(sd[n + '.weight'], float).round(5).tolist(), 'b': np.asarray(sd[n + '.bias'], float).round(5).tolist()}; C = np.tril(sd['Lo'], -1) + np.diag(np.exp(sd['Ld'])); C = (C @ C.T)
if kind == 'race': w = dict(family='omni4' if len(C) == 4 else 'cs3', mu=R(sd['mu']), cov=C.round(9).tolist(), off=R(sd['off']), offd=R(np.maximum(sd['offd'], 0)), s=R(sp(sd['s']) / 100), tau=R(sp(sd['tau']) / 100), q=R(sp(sd['q']) / 100), trend=R(sd['trend']),
                              enc={k: [L(f'enc.{k}.0'), L(f'enc.{k}.2')] for k in ('tok', 'out', 'glob')})
else:
    g = {k: {'w': np.asarray(sd[f'gru.weight_{k}_l0'], float).round(5).tolist(), 'b': np.asarray(sd[f'gru.bias_{k}_l0'], float).round(5).tolist()} for k in ('ih', 'hh')}
    w = dict(family='omni4', mu=R(sd['mu']), age=R(sd['age']), cov=C.round(9).tolist(), b=R(sd['b']), t=R(sd['t']), sg=R(sp(sd['sg']) / 100), q=R(sp(sd['q']) / 100), sm=R(sp(sd['sm']) / 100), tm=R(sp(sd['tm']) / 100), tok=[L('tok.0'), L('tok.2')], out=[L('out.0'), L('out.2')], inp=L('inp'), gru=g, head=[L('head.0'), L('head.2')])
del w['family']; w['gate'] = R(sd['gate']); w.update({'reach': REACH} if kind == 'race' else {})
if kind == 'race' and REACH >= .95 * release(restore(CurveModel('omni4', True), f'{D}/runs/{tag}.pt')): sys.exit('REACH is too long for these weights: very slow races would read as fast runners on a bad day')
META = {'race': {'slug': 'kestrel-curve', 'name': 'Kestrel Curve', 'version': 'v1', 'kind': 'speed-curve', 'task': 'race',
    'description': 'One speed-duration curve per runner: top speed, critical speed, D\' and an endurance fade, each with an error, fitted to all their results. Every race time is read off that curve, so a longer race never comes out at a faster pace.',
    'trained_on': 'NRCD v2.0.0 collegiate results (Zenodo, CC BY 4.0).'},
  'marathon': {'slug': 'kestrel-curve-marathon', 'name': 'Kestrel Curve Marathon', 'version': 'v1', 'kind': 'load-curve', 'task': 'marathon',
    'description': 'The same curve from training alone: the best runs of the last 26 weeks as one-sided clues, plus a small recurrent network over weekly load that adds its own evidence.',
    'trained_on': 'BMClab long-distance running dataset, 2019 marathons with training logs (Figshare 16620238, CC BY 4.0).'}}[kind]
json.dump({'kestrel': 1, **{k: META[k] for k in ('slug', 'name', 'version', 'kind', 'task')}, 'license': 'CC-BY-4.0', 'description': META['description'], 'trained_on': META['trained_on'], 'weights': w}, open(out, 'w'), separators=(',', ':')); print(out, os.path.getsize(out) // 1024, 'KB', sum(v.size for v in sd.values()), 'weights')
