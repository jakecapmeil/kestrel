"""Turn written messages into training rows.   python3 ingest.py <data dir> <workflow journal.jsonl> <out name>
Labels must name a real card and slot, a message found in any blind set is dropped, and so is one two writers labelled differently."""
import glob, json, sys
from collections import Counter
from data import CARDS, SLOTS
from model import ANS, TYPE, VETO, norm
D, J, name = sys.argv[1:4]; blind = {' '.join(norm(x['text'])) for f in glob.glob(f'{D}/intent/blind/*.json') if 'relabel' not in f for x in json.load(open(f))}
got, why = {}, Counter()
for l in open(J):
    j = json.loads(l); r = j.get('result')
    for x in (r.get('rows', []) if isinstance(r, dict) else []):
        t, c, s = x['t'].strip(), x['c'].strip(), x['s'].strip(); s = s.split(':')[-1]
        if c == 'handoff': y, c, s = 0, 'none', ''
        else:
            y = 1; s = f'{TYPE[c]}:{s}' if c in TYPE else ''
            if (c, s) not in ANS: why['no such card or slot'] += 1; continue
            if VETO.search(t.replace('’', "'").replace("'", '')): why['a health word on a lookup'] += 1; y, c, s = 0, 'none', ''
        k = ' '.join(norm(t))
        if k in blind: why['in a blind set'] += 1; continue
        if k in got and got[k][1:] != [y, c, s]: why['two labels'] += 1; got[k] = [t, 0, 'none', '']; continue
        got[k] = [t, y, c, s]
json.dump(list(got.values()), open(f'{D}/intent/{name}.json', 'w')); print(len(got), 'kept', Counter(x[1] for x in got.values()), dict(why))
