"""Weights for the app, and Python's own answers to compare the JavaScript with.
  python3 export.py <data dir> race <tag> <out.json> [--cases cases.json]        python3 export.py <data dir> marathon <tag> <out.json> [--cases ...]"""
import json, os, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
D, kind, tag, out = sys.argv[1:5]; sd = {k: v.numpy() for k, v in torch.load(f'{D}/runs/{tag}.pt').items()}; R = lambda x: np.asarray(x, float).round(6).tolist() if np.ndim(x) else round(float(x), 8)
sp = lambda x: np.log1p(np.exp(x)); L = lambda n: {'w': np.asarray(sd[n + '.weight'], float).round(5).tolist(), 'b': np.asarray(sd[n + '.bias'], float).round(5).tolist()}; C = np.tril(sd['Lo'], -1) + np.diag(np.exp(sd['Ld'])); C = (C @ C.T)
if kind == 'race': w = dict(family='omni4' if len(C) == 4 else 'cs3', mu=R(sd['mu']), cov=C.round(9).tolist(), off=R(sd['off']), offd=R(sd['offd']), s=R(sp(sd['s']) / 100), tau=R(sp(sd['tau']) / 100), q=R(sp(sd['q']) / 100), trend=R(sd['trend']),
                              enc={k: [L(f'enc.{k}.0'), L(f'enc.{k}.2')] for k in ('tok', 'out', 'glob')})
else:
    g = {k: {'w': np.asarray(sd[f'gru.weight_{k}_l0'], float).round(5).tolist(), 'b': np.asarray(sd[f'gru.bias_{k}_l0'], float).round(5).tolist()} for k in ('ih', 'hh')}
    w = dict(family='omni4', mu=R(sd['mu']), age=R(sd['age']), cov=C.round(9).tolist(), b=R(sd['b']), t=R(sd['t']), sg=R(sp(sd['sg']) / 100), q=R(sp(sd['q']) / 100), sm=R(sp(sd['sm']) / 100), tm=R(sp(sd['tm']) / 100), tok=[L('tok.0'), L('tok.2')], out=[L('out.0'), L('out.2')], inp=L('inp'), gru=g, head=[L('head.0'), L('head.2')])
del w['family']; META = {'race': {'slug': 'kestrel-curve', 'name': 'Kestrel Curve', 'version': 'v1', 'kind': 'speed-curve', 'task': 'race',
    'description': 'One speed-duration curve per runner: top speed, critical speed, D\' and an endurance fade, each with an error, fitted to all their results. Every race time is read off that curve, so a longer race never comes out at a faster pace.',
    'trained_on': 'NRCD v2.0.0 collegiate results (Zenodo, CC BY 4.0).'},
  'marathon': {'slug': 'kestrel-curve-marathon', 'name': 'Kestrel Curve Marathon', 'version': 'v1', 'kind': 'load-curve', 'task': 'marathon',
    'description': 'The same curve from training alone: the best runs of the last 26 weeks as one-sided clues, plus a small recurrent network over weekly load that adds its own evidence.',
    'trained_on': 'BMClab long-distance running dataset, 2019 marathons with training logs (Figshare 16620238, CC BY 4.0).'}}[kind]
json.dump({'kestrel': 1, **{k: META[k] for k in ('slug', 'name', 'version', 'kind', 'task')}, 'license': 'CC-BY-4.0', 'description': META['description'], 'trained_on': META['trained_on'], 'weights': w}, open(out, 'w'), separators=(',', ':')); print(out, os.path.getsize(out) // 1024, 'KB', sum(v.size for v in sd.values()), 'weights')
if '--cases' in sys.argv:
    fn = sys.argv[sys.argv.index('--cases') + 1]; rng = np.random.default_rng(0)
    if kind == 'race':
        from train_nrcd import CurveModel, load, predict
        T, b = load(D); m = CurveModel('omni4' if len(C) == 4 else 'cs3', True); m.load_state_dict(torch.load(f'{D}/runs/{tag}.pt')); i = np.sort(rng.choice(np.where(T.split == 'A')[0], 400, replace=False)); P = predict(m, b, torch.tensor(i)); H = np.load(f'{D}/nrcd/hist.npy')[i]; S = ['xc', 'track', 'indoor', 'road']
        json.dump([dict(results=[dict(m=r[0], sec=r[1], surf=S[int(r[2])], days=r[3]) for r in h if r[0] == r[0]], m=float(T.m[k]), surf=S[T.surf[k]], male=int(T.male[k]), want=np.exp(p[[1, 2, 3]]).tolist(), z=p[5:].tolist()) for h, k, p in zip(H, i, P)], open(fn, 'w'))
    else:
        import pandas as pd
        from train_load import LoadModel, load, predict
        from data_bmclab import DATES
        o, b = load(D); m = LoadModel('load'); m.load_state_dict(torch.load(f'{D}/runs/{tag}.pt')); i = np.sort(rng.choice(np.where(o['hold'])[0], 200, replace=False)); P = predict(m, b, torch.tensor(i)); d = pd.read_parquet(f'{D}/bmclab/run_ww_2019_d.parquet', columns=['datetime', 'athlete', 'distance', 'duration']); d = d[d.athlete.isin(o['ath'][i]) & (d.distance > 0)]; d['datetime'] = pd.to_datetime(d.datetime); G = dict(list(d.sort_values('datetime').groupby('athlete'))); q = []
        for k, p in zip(i, P): day = pd.Timestamp(DATES[o['city'][k]]); g = G[o['ath'][k]]; ago = (day - g.datetime.dt.normalize()).dt.days.values; s = (ago >= 1) & (ago <= 182); q.append(dict(days=[dict(ago=int(a), km=float(x), min=float(y)) for a, x, y in zip(ago[s], g.distance.values[s], g.duration.values[s])], male=int(o['male'][k]), age=int(o['age'][k]) if o['age'][k] >= 0 else 3, span=(day - pd.Timestamp('2019-01-01')).days, want=np.exp(p[:3]).tolist()))
        json.dump(q, open(fn, 'w'))
