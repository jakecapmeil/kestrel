"""python3 evalr.py <data dir> <set name> <tag...>   Coverage and error of the router on a blind set."""
import json, sys, numpy as np
from model import load, right as holds, run


def curve(score, good):
    o = np.argsort(-score, kind='stable'); bad = np.cumsum(~good[o]); return o, bad


def report(D, name, tag, show=False, need=None):
    R = json.load(open(f'{D}/intent/blind/{name}.json')); m, voc = load(D, tag); r = run(m, voc, [x['text'] for x in R])
    ans = np.array([x['answer'] for x in R]); right = np.array([x['answer'] == 1 and holds(a, b, x['card'], x['slot']) for x, a, b in zip(R, r['card'], r['slot'])]); exact = np.array([x['answer'] == 1 and x['card'] == a and x['slot'] == b for x, a, b in zip(R, r['card'], r['slot'])]); o, bad = curve(r['score'], right); n = np.arange(1, len(R) + 1); out = {}
    for e in (0, .01, .02, .05): ok = np.where(bad / n <= e)[0]; k = ok.max() + 1 if len(ok) else 0; out[f'answerable covered at {e:.0%} error'] = round(float(100 * right[o[:k]].sum() / ans.sum()), 1)
    out['card holds the answer'] = round(float(100 * right[ans == 1].mean()), 1); out['exact card'] = round(float(100 * exact[ans == 1].mean()), 1); print(name, tag, out)
    if show:
        print(' top wrong:'); [print(f"   {r['score'][i]:.3f} {R[i]['text'][:90]!r} said {r['card'][i]}/{r['slot'][i]} want {R[i]['card']}/{R[i]['slot']} {R[i]['kind']}") for i in [i for i in o if not right[i]][:25]]
        print(' lowest right answers:'); [print(f"   open {r['open'][i]:.2f} key {r['key'][i]:.2f} {R[i]['text'][:90]!r} said {r['card'][i]}/{r['slot'][i]} want {R[i]['card']}/{R[i]['slot']}") for i in [i for i in o[::-1] if ans[i]][:45]]


if __name__ == '__main__':
    for t in [x for x in sys.argv[3:] if x[0] != '-']: report(sys.argv[1], sys.argv[2], t, '--show' in sys.argv)
