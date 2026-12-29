"""Turn a workflow's written and separately labelled messages into a blind set, without printing any of them.
  python3 blindset.py <data dir> <journal.jsonl> <id letter> <out name>
A message counts as a lookup only if the writer and the labeller, who never saw each other's answer, name the same card and value. Any text
that is also in training or in another set is dropped."""
import glob, json, os, sys
from collections import Counter
from data import CARDS, SLOTS
D, J, L0, name = sys.argv[1:5]; D += '/intent'; lab, key = {}, {}
for l in open(J):
    j = json.loads(l)
    if j['type'] == 'started': key[j['agentId']] = j['label']
    if j['type'] == 'result': lab[key[j['agentId']]] = j['result']['rows']
PRE = {'race_estimate': 'e:', 'pr': 'e:', 'pace_zone': 'z:', 'plan_day': 'd:', 'howto': 't:'}; low = {x.lower(): x for x in SLOTS}; flat = lambda t: ''.join(c for c in t.lower() if c.isalnum())


def fix(c, s):
    c, s = (c or '').strip(), (s or '').strip()
    if c in ('handoff', 'none', ''): return 0, 'none', ''
    if c not in CARDS: return None
    if c not in PRE: return 1, c, ''
    z = low.get((PRE[c] + s.split(':')[-1]).lower()); return (1, c, z) if z else None


T = {flat(x[0]) for x in json.load(open(f'{D}/train.json'))} | {flat(x[0]) for f in glob.glob(f'{D}/written*.json') for x in json.load(open(f))}
O = {flat(x['text']) for f in glob.glob(f'{D}/blind/*.json') if 'relabel' not in f and os.path.basename(f) != name + '.json' for x in json.load(open(f))}; c, o, seen = Counter(), [], set()
for w in sorted(int(k.split(':')[1]) for k in lab if k.startswith('write')):
    B = {x['id']: fix(x['c'], x['s']) for x in lab[f'label:{w}']}
    for i, r in enumerate(lab[f'write:{w}']):
        k = flat(r['t']); why = 'repeat dropped' if k in seen else 'also in training, dropped' if k in T else 'also in another set, dropped' if k in O else None
        if why: c[why] += 1; continue
        seen.add(k); a = fix(r['c'], r['s']) or (0, 'none', ''); b = B.get(f'{L0}{w}_{i}'); ok = a == b and a[0] == 1
        c['missing' if b is None else 'same' if a == b else 'writer answer, labeller hand-off' if a[0] and not b[0] else 'writer hand-off, labeller answer' if b[0] and not a[0] else 'different card'] += 1
        o.append({'id': f'{L0}{w}_{i}', 'text': r['t'], 'answer': int(ok), 'card': a[1] if ok else 'none', 'slot': a[2] if ok else '', 'kind': 'answer' if ok else 'handoff' if a == b else 'disputed'})
json.dump(o, open(f'{D}/blind/{name}.json', 'w')); print(name, len(o), 'messages', sum(x['answer'] for x in o), 'lookups', dict(c))
