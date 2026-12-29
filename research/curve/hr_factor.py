"""Heart rate as evidence: a run at speed v and a share f of max heart rate says how fast a runner could go flat out.
  python3 hr_factor.py <data dir>
Data: Trinity College Dublin graded tests (Zenodo 10841412, CC BY 4.0), 3-minute stages to exhaustion with heart rate.
Model, for runner p and stage i:  ln v_top - ln v_i = a_p + b_p (1 - f_i) + noise,  (a_p, b_p) ~ N(m, S).
Everything is Gaussian, so any number of reps turns into one estimate of ln v_top with a standard error: a factor that adds to
the curve's evidence. v_top (the last full stage) is read as the speed the curve gives for about six minutes.
Tests: 10-fold by person on Dublin, then 20 other runners with a real 5 km time (figshare 14005982, CC BY 4.0)."""
import glob, json, os, sys, warnings
import numpy as np, pandas as pd
warnings.filterwarnings('ignore'); D = sys.argv[1]; TOP_SEC = 360.


def dublin():
    S = pd.read_excel(f'{D}/dublin/x/data/Data_Summary.xlsx'); S = S[S.sport.astype(str).str.strip().isin(['Running'])]; out = []
    for _, r in S.iterrows():
        x = pd.read_excel(f'{D}/dublin/x/data/{r.file}', sheet_name='Sheet2').iloc[:, :2].apply(pd.to_numeric, errors='coerce').dropna(); x.columns = ['v', 'hr']; x = x[(x.v >= 6) & (x.v <= 26) & (x.hr > 80) & (x.hr < 225)]
        hm = pd.to_numeric(r.HRmax, errors='coerce'); hm = max(hm, x.hr.max()) if hm == hm else x.hr.max()
        if len(x) < 4 or not 150 <= hm <= 225 or (np.diff(x.v) <= 0).any(): continue
        age = (pd.to_datetime(r.test_date, errors='coerce') - pd.to_datetime(r.DOB, errors='coerce')).days / 365.25 if r.DOB == r.DOB else np.nan
        out.append(dict(pid=f'{r.gender}|{r.DOB}', male=r.gender == 'M', age=age, hm=hm, v=x.v.values / 3.6, f=x.hr.values / hm, top=x.v.values[-1] / 3.6))
    return out


def fit(T, lo=.6, hi=.95, it=60):
    """EM for the mixed model on stages between lo and hi of max heart rate."""
    m, S, s2 = np.array([0., 1.5]), np.diag([.05 ** 2, .4 ** 2]), .03 ** 2; R = [(np.c_[np.ones(k.sum()), 1 - t['f'][k]], np.log(t['top'] / t['v'][k])) for t in T for k in [(t['f'] >= lo) & (t['f'] <= hi)] if k.sum() >= 2]
    for _ in range(it):
        E, C, r = [], [], 0; n = 0; Si = np.linalg.inv(S)
        for X, y in R: V = np.linalg.inv(Si + X.T @ X / s2); u = V @ (Si @ m + X.T @ y / s2); E.append(u); C.append(V); e = y - X @ u; r += e @ e + np.trace(X @ V @ X.T); n += len(y)
        E = np.array(E); m = E.mean(0); S = np.cov(E.T, bias=True) + np.mean(C, 0); s2 = r / n
    return m, S, s2


def top(par, v, f, w=None):
    """ln v_top and its standard error from reps at speed v (m/s) and share f of max heart rate; w scales each rep's weight."""
    m, S, s2 = par; X = np.c_[np.ones(len(v)), 1 - np.asarray(f)]; V = X @ S @ X.T + np.diag(s2 / (np.ones(len(v)) if w is None else w)); y = np.log(v) + X @ m; I = np.linalg.solve(V, np.ones(len(v))); p = I.sum(); return I @ y / p, p ** -.5


if __name__ == '__main__':
    T = dublin(); P = sorted({t['pid'] for t in T}); print(len(T), 'running tests,', len(P), 'people'); fold = dict(zip(P, np.random.default_rng(3).permutation(len(P)) % 10)); res = {k: [] for k in ('one easy (<80%)', 'two easy', 'all below 85%', 'all below 92%', 'all below 92%, max HR = 220 - age')}
    base = []
    for k in range(10):
        tr = [t for t in T if fold[t['pid']] != k]; par = fit(tr); mu = {s: np.mean([np.log(t['top']) for t in tr if t['male'] == s]) for s in (True, False)}
        for t in (t for t in T if fold[t['pid']] == k):
            y = np.log(t['top']); base.append(y - mu[t['male']]); f, v = t['f'], t['v']; ez = np.where((f >= .6) & (f < .8))[0]
            for n, i, g in (('one easy (<80%)', ez[-1:], f), ('two easy', ez[-2:] if len(ez) > 1 else [], f), ('all below 85%', np.where((f >= .6) & (f < .85))[0], f), ('all below 92%', np.where((f >= .6) & (f < .92))[0], f),
                            ('all below 92%, max HR = 220 - age', np.where((f >= .6) & (f < .92))[0] if t['age'] == t['age'] else [], f * t['hm'] / (220 - t['age']) if t['age'] == t['age'] else f)):
                if len(i): e, s = top(par, v[i], g[i]); res[n].append((y - e, s))
    print(f'spread of top speed around the sex mean: {100 * np.mean(np.abs(base)):.1f}%')
    for n, r in res.items(): r = np.array(r); print(f'{n:36s} n={len(r)} mean error {100 * np.abs(r[:, 0]).mean():.1f}%  stated sd {100 * r[:, 1].mean():.1f}%  z sd {np.std(r[:, 0] / r[:, 1]):.2f}')
    par = fit(T); print('intercept, slope', par[0].round(3), 'sd', np.sqrt(np.diag(par[1])).round(3), 'noise', round(par[2] ** .5, 4))
    json.dump({'mean': par[0].tolist(), 'cov': par[1].tolist(), 'noise2': par[2], 'top_sec': TOP_SEC}, open(f'{D}/runs/hr_factor.json', 'w'))
