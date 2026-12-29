"""NRCD race histories for the curve model, with the same rows and frozen splits as research/weight-edits/data.py.
  python3 data_nrcd.py <data dir>          release 2.1.0, <data dir>/nrcd/nrcd.zip, Zenodo 22077479. Used to test only: Zenodo
                                           marks it CC BY-NC 4.0, while the datasheet inside says CC BY 4.0.
  python3 data_nrcd.py <data dir> --train  release 2.0.0, <data dir>/nrcd200/n.zip, Zenodo 20578527, CC BY 4.0 in both places.
                                           The weights we give away are fitted on this one. Run it second: athletes held out in 2.1.0 are left out.
Writes targets.pkl and hist.npy next to the zip: one row per target race with a padded history of up to H earlier results (1-730 days
before it), plus KestrelPredict-Lite's own prediction for that row, so every model is scored on identical races."""
import glob, hashlib, os, sys, zipfile
import numpy as np, pandas as pd
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, '..', 'weight-edits'))
from common import lite_feats, lite_pred, load_model, vdotOf, vdot_time

TRAIN = '--train' in sys.argv; H = 24
D, Z, ALGO, SUM = (os.path.join(sys.argv[1], 'nrcd200'), 'n.zip', 'md5', '8c7a2a69803f032a02b817518fc182a4') if TRAIN else (os.path.join(sys.argv[1], 'nrcd'), 'nrcd.zip', 'sha256', '23d773929d4c75f3fc9d8b94b88a83606bd2f6fe2228fa9938610527fea87487')
got = hashlib.new(ALGO, open(f'{D}/{Z}', 'rb').read()).hexdigest()
if got != SUM: sys.exit(f'{Z}: {ALGO} {got}, expected {SUM}')
if not glob.glob(f'{D}/raw/*/joined.csv'): zipfile.ZipFile(f'{D}/{Z}').extractall(f'{D}/raw')
METERS = {'400m': 400, '800m': 800, '1000m': 1000, '1500m': 1500, '1600m': 1600, 'Mile': 1609.34, '3000m': 3000, '3200m': 3200,
          '2 Mile': 3218.69, '5000m': 5000, '6000m': 6000, '8000m': 8000, '10000m': 10000, 'Half Marathon': 21097.5}
SURF = {'xc': 0, 'track': 1, 'indoor': 2, 'road': 3}
def parse(t):
    if not isinstance(t, str): return np.nan
    try: p = [float(x) for x in t.split(':')]
    except ValueError: return np.nan
    s = 0
    for x in p: s = s * 60 + x
    return s
def results(D):
    df = pd.read_csv(glob.glob(f'{D}/raw/*/joined.csv')[0], low_memory=False,
                     usecols=['sport_name', 'event_name', 'start_date', 'athlete_id', 'gender_1', 'result_time', 'relay_split', 'temperature', 'dew_point', 'altitude'])
    df = df[df.relay_split.isna() & df.athlete_id.notna() & df.event_name.isin(METERS)]
    df['m'] = df.event_name.map(METERS); df['sec'] = df.result_time.map(parse); df['date'] = pd.to_datetime(df.start_date)
    df = df.dropna(subset=['sec', 'date']); v = df.m / df.sec; df = df[(v > 2.0) & (v < 10.5)]
    df['surf'] = df.sport_name.map({'Cross Country': 'xc', 'Outdoor Track': 'track', 'Indoor Track': 'indoor', 'Road Race': 'road'})
    df['athlete_id'] = df.athlete_id.astype(int); df['male'] = (df.gender_1 == 'M').astype(int)   # the runner's own sex. `gender` is the race entry's: blank for over half the rows
    df = df.sort_values(['athlete_id', 'date', 'event_name', 'sec']).drop_duplicates(['athlete_id', 'date', 'event_name'], keep='first')
    return df


df = results(D)
print(f'NRCD: {len(df)} results, {df.athlete_id.nunique()} athletes')

lite, out, hist = [], [], []
for aid, g in df.sort_values(['athlete_id', 'date']).groupby('athlete_id', sort=False):
    if len(g) < 2: continue
    dts = g.date.values; ms = g.m.values; sc = g.sec.values; sf = g.surf.values; ml = g.male.values
    te, dp, al = g.temperature.values, g.dew_point.values, g.altitude.values
    for i in range(1, len(g)):
        age = (dts[i] - dts[:i]).astype('timedelta64[D]').astype(int); k = np.where((age >= 1) & (age <= 730))[0]
        if not len(k): continue
        r = lite_feats(ms[k], sc[k], sf[k], ms[i], sf[i], ml[i])
        if not np.isfinite(r['base']): continue
        d = np.abs(np.log(ms[i] / ms[k])); prs = {}                      # nearest PR, as riegelPredict picks it
        for j in k: prs[ms[j]] = min(prs.get(ms[j], np.inf), sc[j])
        nm = min(prs, key=lambda m: abs(np.log(ms[i] / m)))
        lite.append(r); out.append((aid, dts[i], ms[i], SURF[sf[i]], ml[i], np.log(sc[i]), te[i], dp[i], al[i], nm, prs[nm], len(k)))
        # Keep at most H results: the fastest at each distance relative to a 1.06 power law, then the most recent.
        if len(k) > H:
            q = np.log(sc[k]) - 1.06 * np.log(ms[k]); keep = set(np.argsort(q)[:H // 2])
            for j in range(len(k) - 1, -1, -1):
                if len(keep) >= H: break
                keep.add(j)
            sel = k[sorted(keep)]
        else: sel = k
        h = np.full((H, 4), np.nan); h[:len(sel)] = np.c_[ms[sel], sc[sel], [SURF[s] for s in sf[sel]], (dts[i] - dts[sel]).astype('timedelta64[D]').astype(int)]
        hist.append(h)
L = pd.DataFrame(lite); T = pd.DataFrame(out, columns=['athlete_id', 'date', 'm', 'surf', 'male', 'y', 'temp', 'dew', 'alt', 'near_m', 'near_sec', 'n_hist'])
T['date'] = pd.to_datetime(T.date); L['target_m'] = T.m
if TRAIN:
    R = pd.read_pickle(os.path.join(sys.argv[1], 'nrcd', 'targets.pkl')); held = set(R[R.split != 'pool'].athlete_id)
    # The same runner can have another id in the other release: anyone who shares two exact results with a held-out runner is out too.
    k = ['date', 'm', 'sec', 'male', 'surf']; n = results(os.path.join(sys.argv[1], 'nrcd')); n = n[n.athlete_id.isin(held)]; q = [x.assign(sec=x.sec.round(3))[k + ['athlete_id']] for x in (n, df)]
    c = q[0].merge(q[1], on=k); c = c[c.athlete_id_x != c.athlete_id_y].groupby(['athlete_id_x', 'athlete_id_y']).size(); two = set(c[c >= 2].index.get_level_values(1)); print(f'{len(two - held)} more runners left out: they share two or more exact results with a held-out runner under another id'); held |= two
    k = ['athlete_id', 'date', 'm']; j = T.merge(R[k + ['y']], on=k, suffixes=('', '_new')); print(f'{len(j)} of {len(T)} rows are also in 2.1.0; same time in {100 * (abs(j.y - j.y_new) < 1e-6).mean():.1f}%')
    T['split'] = np.where(T.athlete_id.isin(held), 'held', 'pool'); print(T.split.value_counts().to_dict())
    T['lite'] = T['lite_lo'] = T['lite_hi'] = np.nan; T.to_pickle(f'{D}/targets.pkl'); np.save(f'{D}/hist.npy', np.array(hist, dtype=np.float64)); sys.exit()
ath = np.sort(T.athlete_id.unique()); test = set(np.random.default_rng(20261021).choice(ath, int(len(ath) * 0.2), replace=False))
ta = T.athlete_id.isin(test); fin = ta & (T.date >= pd.Timestamp('2025-08-01')); ft = set(T[fin].athlete_id)
dev = ta & ~fin & ~T.athlete_id.isin(ft); dath = np.sort(T[dev].athlete_id.unique())
A = set(np.random.default_rng(20261205).choice(dath, int(len(dath) * 0.6), replace=False))
T['split'] = np.where(~ta, 'pool', np.where(fin, 'final', np.where(dev, np.where(T.athlete_id.isin(A), 'A', 'B'), 'other')))
print(T.split.value_counts().to_dict(), '(expected pool 66529, A 6629, B 4428, final 2594)')
mu, lo, hi = lite_pred(load_model('kestrelpredict-lite')['weights'], L)
T['lite'], T['lite_lo'], T['lite_hi'] = mu, lo, hi
T['riegel'] = np.log(T.near_sec) + 1.06 * np.log(T.m / T.near_m)
T['vdot'] = np.log(vdot_time(vdotOf(T.near_m.values, T.near_sec.values), T.m.values))
for n in ('A', 'B', 'final'):
    s = T[T.split == n]; print(n, len(s), {k: round(100 * np.abs(np.expm1(s[k] - s.y)).mean(), 3) for k in ('lite', 'riegel', 'vdot')})
T.to_pickle(f'{D}/targets.pkl'); np.save(f'{D}/hist.npy', np.array(hist, dtype=np.float64))
