"""Pack a trained router for the app: 8-bit rows with one scale a row.   python3 export.py <data dir> <tag> <threshold> <out.json> [--picker picker] [--beside 0.6] [--certified] [--cases cases.json]
--picker adds the linear picker of picker.py; the network then only vetoes.
--beside: a card that scores this much, but under the threshold, may show while the coach writes. No promise is made for it.
--certified only if final.py says so: without it the app shows cards beside the coach's answer and never in its place.
--cases also writes what Python says for a few thousand messages, for scripts/check-windhover.mjs to compare with."""
import base64, json, sys
import numpy as np
from model import ANS, SLOTS, CARDS, WHOLE, load, run
from picker import OPEN, STEP, pair, quantize
D, tag, thr, out = sys.argv[1:5]; m, voc = load(D, tag); b64 = lambda a: base64.b64encode(a.tobytes()).decode(); T = {}
for k, (i8, s) in quantize(m).items(): T[k] = {'data': b64(i8)} if s is None else {'data': b64(i8), 'scale': b64(s)}
B, d, h = m.B, m.d, m.h
W = {'buckets': B, 'dim': d, 'hidden': h, 'cards': CARDS[1:], 'slots': SLOTS, 'whole': WHOLE, 'answers': [[CARDS.index(c) - 1, SLOTS.index(s) if s else -1] for c, s in ANS], 'threshold': float(thr), 'certified': '--certified' in sys.argv, 'tensors': T}
if '--beside' in sys.argv: W['beside'] = float(sys.argv[sys.argv.index('--beside') + 1])
size = sum(p.numel() for p in m.parameters()); P = sys.argv[sys.argv.index('--picker') + 1] if '--picker' in sys.argv else None
if P:
    z = np.load(f'{D}/runs/{P}.npz'); W['picker'] = {k: b64(z[k].astype(t)) for k, t in (('ids', '<u4'), ('idf', 'u1'), ('count', 'u1'), ('cls', 'u1'), ('val', 'i1'), ('scale', '<f4'), ('b', '<f4'))} | {'step': STEP, 'floor': OPEN}; size += z['val'].size + z['b'].size
f = {'kestrel': 1, 'slug': 'windhover', 'name': 'Windhover', 'version': 'v2' if '--picker' in sys.argv else 'v1', 'kind': 'router', 'task': 'route', 'license': 'CC-BY-4.0',
     'description': 'Finds the chat questions that a card of the runner\'s own numbers holds the answer to. ' + ('A small linear model picks the card. A second network can only rule cards out, phrase by phrase, so once it has ruled every card out, no added words make a card answer alone. ' if P else 'Every phrase of one to four words can only rule answers out, so nothing added to a message can bring a ruled-out answer back. ') + ('' if '--certified' in sys.argv else 'It has not passed the test for answering alone, so its cards show beside the coach\'s answer. ') + f'{size / 1e6:.2f} million weights, about 2 ms, runs in the app.',
     'trained_on': 'Runner questions written by Claude for this router only, plus human questions as hand-offs: CLINC150 (CC BY 3.0), HWU64 (CC BY 4.0) and OpenAssistant oasst1 (Apache-2.0). No Kestrel user data.', 'weights': W}
json.dump(f, open(out, 'w'), separators=(',', ':')); print(out, round(len(json.dumps(f)) / 1024), 'KB', size, 'weights')
if '--cases' in sys.argv:
    R = json.load(open(f'{D}/intent/train.json'))[:3000]; t = [x[0] for x in R] + ['', 'é 5k pr', 'whats my 5k pr 😀', 'a ' * 45, "WHAT’S my Mile PR??"]; r = pair(D, tag, P)[0](t) if P else run(m, voc, t)
    json.dump([[a, float(s), c, l] for a, s, c, l in zip(t, r['score'], r['card'], r['slot'])], open(sys.argv[sys.argv.index('--cases') + 1], 'w'))
