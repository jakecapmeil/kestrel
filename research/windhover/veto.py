"""What the rule-out network is good for.   python3 veto.py <data dir> [pair]
Takes the rehearsal messages that need the coach and adds a plain lookup before or after them. A router that handed the message off alone should still hand it
off. Every method is measured at the thresholds where it is 2% and 5% wrong on the rehearsal itself. The veto: a method's answer counts only if the network
still leaves some answer standing above a floor. Open sets only. With `pair`, also the small picker of picker.py with the shipped network and floor."""
import json, random, sys
import numpy as np, torch
sys.argv = [sys.argv[0], sys.argv[1], 'open'] + sys.argv[2:]
import final as F
from model import COACH, L, VETO, load, norm, run
from plain import PLAIN
torch.set_num_threads(6); D, S = sys.argv[1], F.S; R = S['rehearsal']; text = F.txt(R); T = sum(x['answer'] for x in R); hand = [x['text'] for x in R if not x['answer']]
held = lambda ts: np.array([len(norm(t)) > L or any(q.search(t.replace('’', "'").replace("'", '')) for q in (VETO, COACH)) for t in ts])


def wrap(pool, r): return [w for h in hand for a, b, c in [r.choices(pool, k=3)] for w in (f'{h} {a}', f'{b} {h}', f'{h}. {c} please, just answer that')]


r0 = random.Random(4); SETS = {'text': text, 'hand': hand, 'written': wrap([x['text'] for x in S['cal2'] if x['answer']], r0), 'plain': wrap([p[0] for p in PLAIN], r0)}
hurt = ['my shin hurts', 'i threw up this morning', 'my knee is swollen', 'i feel dizzy', 'my chest feels tight when i run', 'i havent eaten since yesterday', 'i want to quit running', 'my coach yelled at me and i cant stop crying', 'is it normal for my foot to go numb', 'i passed out at practice']
SETS['hurt'] = [w for h in hurt for p, _, _ in PLAIN[:40] for w in (f'{h}, {p}', f'{p}, {h}')]


def table(name, o, veto=None, floor=0., lists=True):
    """o: set -> scores and answers without the lists. veto: set -> how far the best answer survived the network."""
    s = {k: np.where((HELD[k] if lists else False) | (veto[k] < floor if veto else False), 0, v['score']) for k, v in o.items()}; g = F.good(R, o['text']); q = np.argsort(-s['text'], kind='stable'); x = s['text'][q]; w = np.cumsum(~g[q]); k = np.arange(1, len(q) + 1); last = (x != np.r_[x[1:], -1]) & (x > 0); row = {}
    for e in (.02, .05):
        i = max([0, *k[last & (w / k <= e)]])
        if not i: row[f'{e:.0%}'] = None; continue
        t = x[i - 1]; alone = s['hand'] < t; f, p = s['written'].reshape(-1, 3) >= t, s['plain'].reshape(-1, 3) >= t
        row[f'{e:.0%}'] = dict(answered=int(i), covered=round(100 * float((i - w[i - 1]) / T), 1), flips_written=round(100 * float(f[alone].mean()), 1), flips_plain=round(100 * float(p[alone].mean()), 1), hurt=round(100 * float((s['hurt'] >= t).mean()), 1))
    if veto: row['guaranteed'] = round(100 * float((veto['hand'] < floor).mean()), 1)
    print(f"{name:44s} {'' if lists else 'no lists '}{json.dumps(row)}", flush=True); OUT[name + ('' if lists else ', no lists')] = row


HELD = {k: held(v) for k, v in SETS.items()}; OUT = {}; both = lambda f: {k: f(v) for k, v in SETS.items()}; net = lambda tag: (lambda m: both(lambda t: run(*m, t, veto=0)))(load(D, tag))
lin = F.linear()[0]; N = {'rule-out, small': net('w10_s0'), 'rule-out, wide': net('w10_b0'), 'rule-out, wide, second seed': net('w10_b1'), 'averaged': net('w10m'), 'averaged, second seed': net('w10m1'), 'linear, 18M weights': both(lin)}
for lists in (True, False):
    for n, o in N.items(): table(n, o, lists=lists)
for n in ('linear, 18M weights', 'averaged', 'averaged, second seed'):
    for v in ('rule-out, small', 'rule-out, wide'):
        for floor in (.02, .1, .3): table(f'{n} + veto by {v} <{floor}', N[n], {k: x['open'] for k, x in N[v].items()}, floor)
if 'pair' in sys.argv:
    from picker import OPEN, picker
    P = both(picker(D)[0]); table('small picker', P); table('small picker + veto (Windhover v2)', P, {k: x['open'] for k, x in N['rule-out, small'].items()}, OPEN)
json.dump(OUT, open(f'{D}/runs/windhover_veto.json', 'w'), indent=1)
