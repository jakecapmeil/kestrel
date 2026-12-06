"""Riegel and Daniels VDOT: their free weights (Riegel's exponent and range, VDOT's range) were set by hand. Fit them in
closed form on DEV-A + the Ontario train half, then score once on DEV-B, the NRCD frozen test and the Ontario holdout.
  python3 -I formulas.py <data dir> [--write]     (--write saves the candidates models/candidates/riegel-school.json and vdot.json)"""
import json, os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

D = sys.argv[1]
S = {k: pd.read_pickle(f'{D}/prs_{k}.pkl') for k in ('A', 'B', 'final')}; O = pd.read_pickle(f'{D}/prs_ont.pkl')
S['ont-train'], S['ont-hold'] = O[~O.holdout], O[O.holdout]

print('## 1. The numpy Riegel and VDOT are the app evaluators (300 rows through src/models.js)')
P = pd.concat([S['A'].head(150), S['ont-train'].head(150)]); cases = [dict(prs=[dict(key='s', m=r.src_m, sec=r.src_sec, surf='track')],
    ev=dict(key='t', m=r.target_m, surf='track'), sex='') for r in P.itertuples()]
json.dump(cases, open(f'{D}/rv_parity.json', 'w'))
for slug, f in (('riegel', riegel), ('vdot', vdot)):
    J = run_js(slug, f'{D}/rv_parity.json', f'{D}/rv_parity_out.json'); mu, lo, hi = f(P)
    print(f'  {slug}: worst relative difference', max(np.max(np.abs(J[c].values / np.exp(x) - 1)) for c, x in (('sec', mu), ('lo', lo), ('hi', hi))))

print('\n## 2. Shipped weights')
for name, f in (('Riegel 1.06, sd .040', riegel), ('VDOT sd .035', vdot)):
    for k, P in S.items():
        mu, lo, hi = f(P); y = P.y.values
        print(f'  {name:20s} {k:9s} n={len(P):5d}  MAE {mae(y, mu):5.2f}%  median resid {100*np.median(y-mu):+5.2f}  coverage {cover(y, lo, hi):5.1f}%')

print('\n## 3. Closed-form fit on DEV-A + Ontario train half')
FIT = pd.concat([S['A'], S['ont-train']]); Lg = np.log(FIT.target_m.values / FIT.src_m.values); ok = np.abs(Lg) > 1e-9
imp = (FIT.y.values[ok] - np.log(FIT.src_sec.values[ok])) / Lg[ok]; wt = np.abs(Lg[ok]); o = np.argsort(imp); c = np.cumsum(wt[o])
# The exact minimiser of sum |y - ln t_src - k ln(d2/d1)| (MAE in log time) is the |ln(d2/d1)|-weighted median of the
# exponents each race implies. A formula, not a search.
k_fit = float(imp[o][np.searchsorted(c, c[-1] / 2)])
sd_fit = lambda f: float(np.quantile(np.abs(FIT.y.values - f(FIT)[0]) / (1 + FIT.d.values), 0.8) / Z80)   # 80% of residuals inside
sd_r, sd_v = sd_fit(lambda P: riegel(P, k_fit)), sd_fit(vdot)
k_fit, sd_r, sd_v = round(k_fit, 3), round(sd_r, 4), round(sd_v, 4)
print(f'  n={len(FIT)}: Riegel exponent {k_fit}, Riegel sd {sd_r}, VDOT sd {sd_v}')

print('\n## 4. Held out from the fit (scored once). Control: the same step in the exponent, the wrong way.')
CANDS = {'Riegel shipped': lambda P: riegel(P), 'Riegel edit': lambda P: riegel(P, k_fit, sd_r),
         'Riegel control': lambda P: riegel(P, 2 * 1.06 - k_fit, sd_r), 'VDOT shipped': lambda P: vdot(P), 'VDOT edit': lambda P: vdot(P, sd_v)}
for k in ('B', 'final', 'ont-hold'):
    P = S[k]; y = P.y.values; print(f'  {k} (n={len(P)})'); base = {}
    for name, f in CANDS.items():
        mu, lo, hi = f(P); fam = name.split()[0]; line = f'    {name:15s} MAE {mae(y, mu):5.2f}%  coverage {cover(y, lo, hi):5.1f}%  interval score {score80(y, lo, hi):6.2f}'
        if fam in base: d, c_ = boot_paired(y, mu, base[fam], P.athlete_id.values); line += f'  MAE vs shipped {ci(d, c_)}'
        else: base[fam] = mu
        print(line)
H = pd.concat([S['B'], S['final'], S['ont-hold']]); y = H.y.values
for lo_, hi_ in ((0, 0.15), (0.15, 0.5), (0.5, 9)):
    s = ((H.d >= lo_) & (H.d < hi_)).values
    print(f'  all held out, source-target gap |ln d2/d1| in [{lo_}, {hi_}): n={s.sum():5d}  Riegel MAE {mae(y[s], riegel(H[s])[0]):.2f}% -> {mae(y[s], riegel(H[s], k_fit)[0]):.2f}%')
for m in sorted(H.target_m.unique()):
    s = (H.target_m == m).values
    if s.sum() >= 50: print(f'  all held out, target {m:7.1f} m: n={s.sum():5d}  Riegel MAE {mae(y[s], riegel(H[s])[0]):.2f}% -> {mae(y[s], riegel(H[s], k_fit)[0]):.2f}%')

Hb = H[H.d > 0.3]
for (sm, tm), g in Hb.groupby([Hb.src_m.round(), Hb.target_m.round()]):
    if len(g) < 25: continue
    yy = g.y.values; imp = np.median((yy - np.log(g.src_sec.values)) / np.log(g.target_m.values / g.src_m.values))
    print(f'  all held out, {sm:5.0f} -> {tm:5.0f} m: n={len(g):4d}  implied exponent {imp:.3f}  Riegel MAE {mae(yy, riegel(g)[0]):.2f}% -> {mae(yy, riegel(g, k_fit)[0]):.2f}%')

print('\n## 5. Past 5K: 10,000 m and half-marathon targets from any-surface results (NRCD test athletes)')
P = pd.read_pickle(f'{D}/prs_long.pkl'); y = P.y.values
for k in (1.06, k_fit):
    mu = riegel(P, k)[0]; print(f'  exponent {k}: n={len(P)}  MAE {mae(y, mu):.2f}%  median resid {100*np.median(y-mu):+.2f} (+ = slower than predicted)')

print('\n## 6. Against the default: KestrelPredict-Lite on the same held-out NRCD races, 3200 m and under. Lite sees the whole')
print('     history, Riegel the nearest flat PR, as in the app. Ontario is left out: Lite was fitted on both of its halves.')
L = pd.read_pickle(f'{D}/lite.pkl'); wl = load_model('kestrelpredict-lite')['weights']
for s in ('B', 'final'):
    Ls = L[L.split == s].copy(); Ls['lite'] = lite_pred(wl, Ls)[0]
    M = S[s].merge(Ls[['athlete_id', 'date', 'target_m', 'lite']], on=['athlete_id', 'date', 'target_m'])
    M = M[M.target_m <= 3300]; y = M.y.values; r = riegel(M, k_fit, sd_r)[0]
    d, c_ = boot_paired(y, r, M.lite.values, M.athlete_id.values)
    print(f'  {s:5s} n={len(M)}: Lite {mae(y, M.lite.values):.2f}%  Riegel 1.06 {mae(y, riegel(M)[0]):.2f}%  Riegel {k_fit} {mae(y, r):.2f}%  '
          f'(fitted Riegel minus Lite {ci(d, c_)})')

if '--write' in sys.argv:
    out = f'{REPO}/models/candidates'; os.makedirs(out, exist_ok=True)
    m = load_model('riegel'); m.update(slug='riegel-school', name='Riegel, school fit', version='2026-12',
        description=f'Riegel\'s formula t2 = t1 x (d2/d1)^{k_fit} from your nearest PR, with the exponent fitted to college and high-school '
                    'runners instead of 1.06. A better Riegel for 800 m to 3200 m only: at 5K it is already a little worse than 1.06 and past 5K it '
                    'predicts far too slow. KestrelPredict-Lite, the default, is still more accurate at these distances on runners neither saw, so '
                    'pick this for the 800, 1600 or 3200 slot only if you want a plain formula, and leave the 5K and up on another model.',
        trained_on=f'Exponent and range fitted in closed form (weighted median; 80% quantile) on {len(FIT)} races: NRCD v2.1.0 collegiate '
                   'results (Zenodo 22077479, CC BY 4.0) and the training half of the Ontario high-school finalists (Mendeley 7rxh2z7vrc, CC BY 4.0). '
                   'Flat races only. research/weight-edits/formulas.py.',
        license='CC-BY-4.0', weights={'exponent': k_fit, 'sd': sd_r})
    json.dump(m, open(f'{out}/riegel-school.json', 'w'), indent=1)
    m = load_model('vdot'); m.update(version='1979, range 2026-12', license='CC-BY-4.0', weights={'sd': sd_v},
        trained_on=m['trained_on'].replace('Published equations, no dataset. The range (log-SD 0.035, wider with distance) is a rough default, not fitted.',
            f'Published equations. The range (log-SD {sd_v}, wider with distance) is fitted: the 80% quantile on {len(FIT)} flat races of NRCD collegiate runners '
            '(Zenodo 22077479, CC BY 4.0) and Ontario high-school finalists (Mendeley 7rxh2z7vrc, CC BY 4.0).'))
    json.dump(m, open(f'{out}/vdot.json', 'w'), indent=1)
    print('\nwrote models/candidates/riegel-school.json and models/candidates/vdot.json')
