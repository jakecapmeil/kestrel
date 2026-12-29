"""Runners with watch data, from the GoldenCheetah OpenData project (osf.io/6hfpz, CC0). One row per run, no position data.
  python3 data_gc.py <data dir>      reads <data dir>/gc/scan*.jsonl.gz, writes gc/dev.pkl and gc/test.pkl
There are no race labels, so a target is a run that looks like a race WITHOUT looking at heart rate (heart rate is what is being tested):
5 km, 10 km, a half or a marathon, no stops, the runner's fastest for its length within 28 days either side and 3% faster than their usual run then.
A second set, `fair`, picks targets by looking only at runs from the target day on, so nothing about the answer follows from the runs a model is shown.
Some people are in the archive twice under two ids: the shorter copy is dropped, and a test runner who is also a development runner is dropped from the test.
Test athletes: sha256(id) mod 10 in 6-9 among athletes scanned after the split was fixed (gc/SPLIT.md). They are written, not printed."""
import collections, datetime as dt, gzip, hashlib, itertools, json, os, pickle, sys, time
import numpy as np
COLS = ['day', 'd', 't', 'el', 'hr', 'p1', 'p5', 'p20', 'cad', 'stride', 'climb', 'dec', 'temp', 'bd', 'bt', 'bhr']
BEST = {'best_1000m': 1000, 'best_1500m': 1500, 'best_2000m': 2000, 'best_3000m': 3000, 'best_4000m': 4000, 'best_5000m': 5000, 'best_10km': 10000, 'best_15km': 15000, 'best_20km': 20000, 'best_half_marathon': 21097.5}
STD = [5000, 10000, 21097.5, 42195]; K = 1.06          # 15 km and 10 miles were dropped on the dev runners: both are common training runs


def num(m, k, lo, hi):
    v = m.get(k); v = v[0] if isinstance(v, list) else v
    try: v = float(v)
    except (TypeError, ValueError): return np.nan
    return v if lo <= v <= hi else np.nan


PACE, MEAN_HR, PEAK_HR, BEST_HR = (1.6, 6.4), (80, 215), (90, 222), (80, 225)             # what a run may say (m/s, beats a minute); hover.py holds a runner's own log to the same limits
inside = lambda v, k: k[0] <= v <= k[1]
stretch = lambda x, y, d: x <= d * 1.02 and inside(x / y, (1.6, 7.1 if x < 3000 else 6.5))    # a best stretch: not longer than its run, not faster than people run


def run_row(r):
    m = r['m']; s = r['d'][:19]; day = dt.datetime.strptime(s, '%Y/%m/%d %H:%M:%S'); d = num(m, 'total_distance', .8, 110) * 1000; t = num(m, 'time_riding', 180, 60000); el = num(m, 'workout_time', 180, 90000)
    if not (d > 0 and t > 0): return None
    v = d / t
    if not inside(v, PACE): return None                                                  # walks, rides saved as runs, broken distances
    b = [(x, num(m, k, .1, 400) * 60) for k, x in BEST.items()]; b = [(x, y) for x, y in b if y == y and stretch(x, y, d)]
    bd, bt = min(b, key=lambda q: np.log(q[1]) - K * np.log(q[0])) if b else (np.nan, np.nan)
    h = {5: '5m', 10: '10m', 20: '20m', 30: '30m', 60: '60m'}; bhr = np.nan
    if bt == bt: q = min(h, key=lambda x: abs(np.log(x * 60 / bt))); bhr = num(m, h[q] + '_critical_pace_hr', *BEST_HR) if abs(np.log(q * 60 / bt)) < .75 else np.nan
    cad = num(m, 'average_run_cad', 60, 110); cad = 2 * cad if cad == cad else num(m, 'average_run_cad', 120, 220)
    return [day.toordinal() + (day.hour * 60 + day.minute) / 1440, d, t, el, num(m, 'average_hr', *MEAN_HR), num(m, '1m_peak_hr', *PEAK_HR), num(m, '5m_peak_hr', *PEAK_HR), num(m, '20m_peak_hr', *PEAK_HR), cad, num(m, 'average_stride_length', .3, 4), num(m, 'elevation_gain', 0, 4000), num(m, 'aerobic_decoupling', -40, 60), num(m, 'average_temp', -20, 45), bd, bt, bhr]


def targets(X, fair=False):
    """fair: compare with runs from this one on only, never with the earlier runs that the models see."""
    day, d, t, el = X[:, 0], X[:, 1], X[:, 2], X[:, 3]; S = np.log(t) - K * np.log(d / 5000); out = []
    for i in range(len(X)):
        std = min(STD, key=lambda x: abs(np.log(d[i] / x)))
        if not (.985 <= d[i] / std <= 1.035 and (el[i] != el[i] or t[i] / el[i] > .95)): continue
        n = (np.abs(day - day[i]) <= 28) & (d >= 3000); w = (np.abs(day - day[i]) <= 90) & (d >= 3000); w[i] = False
        if fair: n &= day >= day[i]; w &= day > day[i]
        if n.sum() < (2 if fair else 4) or w.sum() < (4 if fair else 8) or S[i] > S[n].min() + 1e-9 or S[i] > np.median(S[w]) - .03: continue
        if (day < np.floor(day[i])).sum() >= 10 and day[i] - day[day < np.floor(day[i])].max() <= 28: out.append(i)
    return out


def athlete(a):
    R = [q for q in (run_row(r) for r in a['runs']) if q]
    if len(R) < 15: return None
    X = np.array(sorted(R)); keep = np.r_[True, ~((np.diff(X[:, 0]) < .01) | ((np.diff(X[:, 0]) < .1) & (np.abs(np.diff(np.log(X[:, 1]))) < .02)))]; X = X[keep]
    ot = np.array([[dt.datetime.strptime(o[0][:10], '%Y/%m/%d').toordinal(), float(o[2] or 0) / 3600] for o in (a['other'] if isinstance(a['other'], list) else []) if o[0]], float).reshape(-1, 2); ot = ot[(ot[:, 1] > .05) & (ot[:, 1] < 16)]
    y = a['a'].get('yob'); return {'id': a['a']['id'].strip('{}'), 'male': a['a'].get('gender') != 'F', 'yob': int(y) if str(y).isdigit() else 0, 'X': X, 'other': ot, 'tg': targets(X), 'fair': targets(X, True)}


def twins(A, least=6):
    """Pairs of rows that are one person: the same start minute and distance, or the same day, distance and time, at least `least` times (chance gives 3 at most)."""
    C = collections.Counter()
    for key, ok in ((lambda r: round(r[0] * 1440), lambda p, q: abs(np.log(p[1] / q[1])) < .03), (lambda r: int(r[0]), lambda p, q: abs(np.log(p[1] / q[1])) < .003 and abs(np.log(p[2] / q[2])) < .003)):
        I = collections.defaultdict(list); c = collections.Counter()
        for j, a in enumerate(A):
            for r in a['X']: I[key(r)].append((j, r[1], r[2]))
        for v in I.values(): c.update({(p[0], q[0]) for p, q in itertools.combinations(v, 2) if p[0] < q[0] and ok(p, q)})
        C |= c
    return [p for p, n in C.items() if n >= least]


def once(A, keep):
    """Each person once. A test runner (row >= keep) who is any development runner goes first, even if that copy is dropped too; then the longer log of each pair stays."""
    P = sorted(twins(A)); gone = {j for i, j in P if i < keep <= j}
    for i, j in P:
        if i not in gone and j not in gone: gone.add(j if len(A[i]['X']) >= len(A[j]['X']) else i)
    return gone


def rows(p):
    try:
        with gzip.open(p, 'rt') as f:
            for l in f: yield json.loads(l)
    except (EOFError, FileNotFoundError, json.JSONDecodeError): pass


if __name__ == '__main__':
    t0 = time.time(); G = os.path.join(sys.argv[1], 'gc'); dev, test, seen = [], [], set()
    for f, first in (('scan.jsonl.gz', True), ('scan2.jsonl.gz', False)):
        for a in rows(f'{G}/{f}'):
            i = a['a']['id']
            if not a['runs'] or i in seen: continue
            seen.add(i); q = athlete(a)
            if q is None: continue
            (dev if first or int(hashlib.sha256(q['id'].encode()).hexdigest()[:8], 16) % 10 < 6 else test).append(q)
    gone = once(dev + test, len(dev)); n = len(dev); print(f'the same person twice: {sum(j < n for j in gone)} dropped from dev, {sum(j >= n for j in gone)} from test'); dev, test = [a for j, a in enumerate(dev) if j not in gone], [a for j, a in enumerate(test) if j + n not in gone]
    pickle.dump(dev, open(f'{G}/dev.pkl', 'wb')); pickle.dump(test, open(f'{G}/test.pkl', 'wb'))
    n = [len(a['X']) for a in dev]; tg = [len(a['tg']) for a in dev]; hr = [np.isfinite(a['X'][:, 4]).mean() for a in dev]; yr = [(a['X'][-1, 0] - a['X'][0, 0]) / 365 for a in dev]
    print(f"dev {len(dev)} runners, {sum(n)} runs, {sum(tg)} race-like runs from {sum(x > 0 for x in tg)} runners; test {len(test)} runners; {time.time() - t0:.0f}s")
    print('race-like per runner-year', round(sum(tg) / max(sum(yr), 1), 1), '| share of runs with heart rate', round(float(np.average(hr, weights=n)), 2), '| women', sum(not a['male'] for a in dev))
    D = np.array([a['X'][i, 1] for a in dev for i in a['tg']]); V = np.array([a['X'][i, 1] / a['X'][i, 2] for a in dev for i in a['tg']]); H = np.array([a['X'][i, 4] / np.nanpercentile(a['X'][:, 5], 99) if np.isfinite(a['X'][:, 5]).sum() > 10 else np.nan for a in dev for i in a['tg']])
    print(collections.Counter(min(STD, key=lambda x: abs(np.log(d / x))) for d in D)); print('heart rate share at targets, quartiles (checked after, not used to pick)', np.nanpercentile(H, [10, 25, 50, 75, 90]).round(2), 'pace min/km', (1000 / 60 / np.percentile(V, [10, 50, 90])).round(2))
