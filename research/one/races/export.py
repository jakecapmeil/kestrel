"""Weights for src/racefit.js.   python3 export.py <data dir> <tag> [out.json]      Refuses weights tuned on one runner's own races."""
import json, os, sys, numpy as np, torch
from model import sp
from score import restore
D, tag = sys.argv[1:3]; out = sys.argv[3] if len(sys.argv) > 3 else f'{D}/v3/{tag}.weights.json'; c = json.load(open(f'{D}/v3/{tag}.json'))
if c.get('private'): sys.exit('private weights')
m = restore(D, tag); r = lambda v, n=7: [r(x, n) for x in v] if isinstance(v, list) else float(f'{v:.{n}g}'); t = lambda v: r(v.detach().double().numpy().tolist()); U = 1e-4; q = lambda v: np.round(v.detach().double().numpy() / U).astype(int).tolist(); l = lambda k: {'w': q(k.weight), 'b': q(k.bias)}; e = m.enc
assert float(m.offd.clamp_min(0).abs().max()) == 0; fix = torch.tensor([1., 0, 1, 1, 1]); g = torch.tensor([1., 0, 0, 1, 1]); C = m.cov().detach().numpy(); C = np.round((C + C.T) / 2, 9)
w = {'mu': t(m.mu), 'cov': C.tolist(), 'off': t(m.off * fix), 'bend': t(m.short_in), 's': t(sp(m.s) / 100), 'tau': t(sp(m.tau) / 100), 'ss': t(m.ss.clamp(-1, 1)), 'drift': t(sp(m.q[:3]) / 100), 'rate': t(.1 + sp(m.q[3])), 'trend': t(m.trend), 'near': t(torch.stack([sp(m.near[0]) / 100, .15 + sp(m.near[1])])), 'ground': t(sp(m.ground) / 100 * g), 't0': t(sp(m.t0)), 'best': c.get('best', 1.), 'trust': c.get('trust', 0), 'grace': c.get('grace', .1), 'room': c.get('room', [1., 0., .5]), 'reach': m.reach, 'slower': m.slower or [99., 0., 0.], 'gate': t(m.gate),
     'att': {'u': U, 'heads': 4, 'inp': l(e.inp), 'blocks': [{k: l(b[k]) for k in ('n1', 'qkv', 'o', 'n2', 'a', 'b')} for b in e.blocks], 'norm': l(e.norm), 'out': l(e.out), 'glob': l(e.glob)}}
json.dump(w, open(out, 'w'), separators=(',', ':')); print(out, os.path.getsize(out))
