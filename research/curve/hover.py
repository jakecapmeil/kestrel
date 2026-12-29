"""Curve Hover: one front door for whatever a runner has, from a single race time to a watch log with heart rate.
  races only                the race curve (v6), untouched
  any runs                  half way between two answers: one curve fitted to every race and run together (sense.py), and the set of trees that fits what
                            this runner has (reader.py: race or no race, heart rate or none)
  a race and 1 or 2 runs    a fixed ramp from the race curve to that, so one jog cannot make the answer jump
Heart rate reaches the curve only when there are few runs and no race, the one place it helped; the trees read it whenever it is there.
Cadence, climb and weekly load are noticed and not used: on unseen runners neither the trees nor the curve gained from them over what they do without (paper, 8.3). Weight is never asked for.
  python3 hover.py <data dir> question.json      {"races": [{"m", "sec", "days", "surf"}], "runs": [{"m", "sec", "days", "elapsed", "hr", "hr_max", "hr_5min", "best": {"m", "sec", "hr"}}], "target": {"m", "surf"}, "sex", "age"}
A race needs m and sec (no date counts as a year old, no surface as a track, both as in the race curve); a run needs m, sec and days, and `best`, its fastest
stretch of 1 km or more, helps. Runs of today, and anything a person cannot run, are left out."""
import json, math, os, sys
import numpy as np, torch
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sense
from curve import emg_quantile
from data_gc import BEST_HR, MEAN_HR, PACE, PEAK_HR, inside, stretch
from sense import W, half, n_runs, predict, trust
from train_nrcd import batch as races_batch
SURF = {'xc': 0, 'track': 1, 'indoor': 2, 'road': 3}; UNUSED = ('cadence', 'climb', 'load', 'temp')
ramp = lambda runs: np.minimum(1., np.asarray(runs, float) / 3)[..., None]
age_of = lambda r: 365 if r.get('days') is None else max(1, r['days'])                       # days since a race
man = lambda q: str(q.get('sex') or 'm').strip().lower()[:1] != 'f'


def mix(races, runs, n):
    """ln seconds (median, 10%, 90%): the race curve's answer, the answer with runs, and how many runs there are."""
    w = ramp(n); return np.where(w < 1, (1 - w) * np.nan_to_num(races) + w * runs, runs)


class Hover:
    def __init__(self, D, name='sense'):
        from fit_gc import load
        from v6_gc import load_v6
        (self.m, self.trees), self.m6 = load(D, name), load_v6(D)

    def off(self, surf, m): return float(self.m6.offsets(torch.tensor([SURF.get(surf, 1)]), torch.tensor([math.log(m)]))[0].detach())       # ln time here minus ln time on a track

    @torch.no_grad()
    def races(self, q):
        """The race curve alone, exactly as shipped: its own surfaces, results of the last two years, at most 24 of them."""
        R = [(r['m'], r['sec'], SURF.get(r.get('surf'), 1), age_of(r)) for r in q.get('races') or [] if age_of(r) <= 730]
        if not R: return None
        if len(R) > 24: fast = sorted(R, key=lambda r: r[1] / r[0] ** 1.06)[:12]; R = fast + [r for r in sorted(R, key=lambda r: r[3]) if r not in fast][:12]
        g = q['target']; mu, s, lam, _ = self.m6(races_batch(np.array(R, float)[None], np.array([g['m']]), np.array([SURF.get(g.get('surf'), 1)]), np.array([man(q)]), np.zeros(1))); return np.array([float(mu + emg_quantile(p, s, lam)) for p in (.5, .1, .9)])

    def batch(self, q):
        """The same clue table the model was fitted on. Races come in as their road times, which is what it learned from; one older than the 40 weeks it looks
        back over counts as 40 weeks old, so it is not forgotten."""
        T = 739000.; n = np.nan; X, races = [], set()
        for i, r in enumerate(q.get('races') or []):
            if age_of(r) <= 730: day = T - min(age_of(r), 14 * W) + .6 + .001 * i; t = r['sec'] * math.exp(self.off('road', r['m']) - self.off(r.get('surf'), r['m'])); X.append([day, r['m'], t, t] + [n] * 9 + [r['m'], t, n]); races.add(day)
        for i, r in enumerate(q.get('runs') or []):
            val = lambda k, lim, o=r, less=0: float(o[k]) - less if o.get(k) and inside(o[k] - less, lim) else n
            if not ((r.get('days') or 0) >= 1 and (r.get('m') or 0) >= 800 and (r.get('sec') or 0) >= 180 and inside(r['m'] / r['sec'], PACE)): continue
            b = r.get('best') or {}; whole = r['sec'] / (r.get('elapsed') or r['sec']) > .9 and r['m'] >= 2500
            if not (b.get('m') and b.get('sec') and stretch(b['m'], b['sec'], r['m'])): b = {} if whole else {'m': r['m'], 'sec': r['sec'], 'hr': r.get('hr')}          # a short or stop-start run is its own best stretch
            X.append([T - r['days'] + .3 + .001 * (i % 100), r['m'], r['sec'], r.get('elapsed') or r['sec'], val('hr', MEAN_HR), val('hr_max', PEAK_HR, less=2), val('hr_5min', PEAK_HR)] + [n] * 6 + [b.get('m', n), b.get('sec', n), val('hr', BEST_HR, b)])
        X = sorted(X); d = q['target']['m']; X.append([T + .5, d, d / 4, d / 4] + [n] * 12); by = int((T - 693596) / 365.25 + 1900 - q['age']) if q.get('age') else 0
        return sense.build([{'X': np.array(X, float), 'other': np.zeros((0, 2)), 'yob': by, 'male': man(q), 'id': 'q', 'tg': [len(X) - 1], 'races': races}], least=1)

    def __call__(self, q):
        """{sec, lo, hi (80%), path, used, trusted, ignored}, or None when there is nothing to go on. trusted: how hard each source pulls on the answer, as shares."""
        from reader import ask
        a = self.races(q); b = self.batch(q) if q.get('runs') else None; runs = int(n_runs(b)[0]) if b else 0; back = self.off(q['target'].get('surf'), q['target']['m']) - self.off('road', q['target']['m']); info = {'used': {'races': sum(age_of(r) <= 730 for r in q.get('races') or []), 'runs': runs}}
        if not runs and a is None: return None
        if runs:
            near = float((b['race'] * b['mask']).sum()) > 0; hr = b['x'][0, :, 1] * b['mask'][0] * (b['race'][0] == 0) > 0; full = ('races + ' if near else '') + 'all runs' + (' + heart rate' if hr.any() else ''); in_curve = bool(hr.any()) and not near and runs <= sense.CURVE_HR
            c = sense.pattern(b, full if in_curve else full.replace(' + heart rate', '')); o = half(predict(self.m, c), ask(self.trees, b, [full])[:, 0], b['td'])[0] + back; s, avg = trust(self.m, c); s = s[0]; r = b['race'][0] > 0; w = float(ramp(runs)[0]) if a is not None else 1.
            info['used'].update({'runs with heart rate': len({float(v) for v in b['rank'][0][hr]}), 'heart rate read by': ('the curve and the trees' if in_curve else 'the trees') if hr.any() else 'nothing'})
            info['trusted'] = {n: round(float(v), 2) for n, v in (('race curve', 1 - w), ('races', w / 2 * s[r].sum()), ('runs', w / 2 * s[~r].sum()), ('trees', w / 2), ('average runner', w / 2 * avg[0])) if v > .004}
            info['path'] = 'runs and races' if near else 'runs'; info['path'] += '' if w == 1 else f' ({w:.0%}), the rest race curve'; out = o if a is None else mix(a, o, runs)
        else: out = a; info['path'] = 'race curve'
        sec, lo, hi = (round(math.exp(v), 2) for v in out); return {'sec': sec, 'lo': lo, 'hi': hi, **info, 'ignored': [k for k in UNUSED if any(r.get(k) is not None for r in q.get('runs') or [])]}


if __name__ == '__main__': print(json.dumps(Hover(sys.argv[1])(json.load(open(sys.argv[2]))), indent=1))
