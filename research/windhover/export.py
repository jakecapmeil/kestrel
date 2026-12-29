"""Pack a trained router for the app: 8-bit rows with one scale a row.   python3 export.py <data dir> <tag> <threshold> <out.json> [--certified] [--cases cases.json]
--certified only if final.py says so: without it the app shows cards beside the coach's answer and never in its place.
--cases also writes what Python says for a few thousand messages, for scripts/check-windhover.mjs to compare with."""
import base64, json, sys
import numpy as np, torch
from model import ANS, SLOTS, CARDS, WHOLE, Vocab, load, run
D, tag, thr, out = sys.argv[1:5]; m, voc = load(D, tag); sd = m.state_dict(); b64 = lambda a: base64.b64encode(a.tobytes()).decode(); T = {}


def q(x):
    x = x.reshape(x.shape[0], -1) if x.ndim == 2 else x.reshape(-1, x.shape[-1]); s = np.abs(x).max(1) / 127; s[s == 0] = 1
    return np.clip(np.round(x / s[:, None]), -127, 127).astype(np.int8), s.astype(np.float32)


with torch.no_grad():
    for k, v in sd.items():
        a = v.numpy(); n = {'emb.weight': 'emb'}.get(k, k.replace('A.', 'A') if not k.startswith('A.') else f"A{int(k[2:]) + 1}")
        if n == 'emb' or n[0] == 'A' or n in ('card', 'slot'): i8, s = q(a); T[n] = {'data': b64(i8), 'scale': b64(s)}; v.copy_(torch.tensor((i8 * s[:, None]).reshape(a.shape)))
        else: T[n] = {'data': b64(a.astype(np.float32))}
m.load_state_dict(sd); B, d, h, _ = m.B, m.d, m.h, m.pool
W = {'buckets': B, 'dim': d, 'hidden': h, 'cards': CARDS[1:], 'slots': SLOTS, 'whole': WHOLE, 'answers': [[CARDS.index(c) - 1, SLOTS.index(s) if s else -1] for c, s in ANS], 'threshold': float(thr), 'certified': '--certified' in sys.argv, 'tensors': T}
size = sum(p.numel() for p in m.parameters())
f = {'kestrel': 1, 'slug': 'windhover', 'name': 'Windhover', 'version': 'v1', 'kind': 'router', 'task': 'route', 'license': 'CC-BY-4.0',
     'description': 'Finds the chat questions that a card of the runner\'s own numbers holds the answer to. Every phrase of one to four words can only rule answers out, so nothing added to a message can bring a ruled-out answer back. ' + ('' if '--certified' in sys.argv else 'It has not passed the test for answering alone, so its cards show beside the coach\'s answer. ') + f'{size / 1e6:.2f} million weights, about 2 ms, runs in the app.',
     'trained_on': 'Runner questions written by Claude for this router only, plus human questions as hand-offs: CLINC150 (CC BY 3.0), HWU64 (CC BY 4.0) and OpenAssistant oasst1 (Apache-2.0). No Kestrel user data.', 'weights': W}
json.dump(f, open(out, 'w'), separators=(',', ':')); print(out, round(len(json.dumps(f)) / 1024), 'KB', size, 'weights')
if '--cases' in sys.argv:
    R = json.load(open(f'{D}/intent/train.json'))[:3000]; t = [x[0] for x in R] + ['', 'é 5k pr', 'whats my 5k pr 😀', 'a ' * 45, "WHAT’S my Mile PR??"]; r = run(m, voc, t)
    json.dump([[a, float(s), c, l] for a, s, c, l in zip(t, r['score'], r['card'], r['slot'])], open(sys.argv[sys.argv.index('--cases') + 1], 'w'))
