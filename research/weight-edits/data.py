"""Build every table the study uses from the two open datasets, outside the repo.
  python3 -I data.py <data dir>
<data dir> must hold nrcd.zip (Zenodo 22077479, NRCD v2.1.0, CC BY 4.0) and ontario.csv (Mendeley 7rxh2z7vrc, CC BY 4.0);
both are checked against the sha256 recorded in hawks research/hawkspredict/DATASETS.md. Athlete names are never read.

Splits (all frozen; nothing here is chosen by looking at results):
  NRCD  pool       80% of athletes, what KestrelPredict-Lite was trained on (hawks build4.py, seed 20261021)
        final      the other 20% of athletes, races from 2025-08-01: Lite's frozen test (2,594 races, 674 runners)
        DEV-A/B    the other 20% of athletes who are NOT in the final test, any date: never trained on, never scored.
                   Split 60/40 by athlete (seed 20261205). Every diagnosis and every fit uses A only; B confirms.
  Ontario train / holdout  half the runners each (hawks exp14_ingest.py, seed 20261022). Short v1.1 was fitted with the
                   train half, Lite v1.1 with both halves, Riegel and VDOT with neither."""
import glob, hashlib, os, sys, zipfile
import numpy as np, pandas as pd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import lite_feats, nearest_prs

D = sys.argv[1]
SHA = {'nrcd.zip': '23d773929d4c75f3fc9d8b94b88a83606bd2f6fe2228fa9938610527fea87487',
       'ontario.csv': 'd97c8646f23f34c9448523b3ae67bd443e5dcf0e1be4bd142c2d990c5c612e23'}
for f, h in SHA.items():
    got = hashlib.sha256(open(f'{D}/{f}', 'rb').read()).hexdigest()
    if got != h: sys.exit(f'{f}: sha256 {got}, expected {h}')
if not glob.glob(f'{D}/nrcd_raw/*/joined.csv'):
    zipfile.ZipFile(f'{D}/nrcd.zip').extractall(f'{D}/nrcd_raw')

# ---- NRCD results (hawks prep4.py) ----
RAW = glob.glob(f'{D}/nrcd_raw/*/joined.csv')[0]
METERS = {'400m': 400, '800m': 800, '1000m': 1000, '1500m': 1500, '1600m': 1600, 'Mile': 1609.34, '3000m': 3000, '3200m': 3200,
          '2 Mile': 3218.69, '5000m': 5000, '6000m': 6000, '8000m': 8000, '10000m': 10000, 'Half Marathon': 21097.5}
def parse(t):
    if not isinstance(t, str): return np.nan
    try: p = [float(x) for x in t.split(':')]
    except ValueError: return np.nan
    s = 0
    for x in p: s = s * 60 + x
    return s
df = pd.read_csv(RAW, low_memory=False, usecols=['sport_name', 'event_name', 'start_date', 'athlete_id', 'gender', 'result_time', 'relay_split'])
df = df[df.relay_split.isna() & df.athlete_id.notna() & df.event_name.isin(METERS)]
df['m'] = df.event_name.map(METERS); df['sec'] = df.result_time.map(parse); df['date'] = pd.to_datetime(df.start_date)
df = df.dropna(subset=['sec', 'date']); v = df.m / df.sec; df = df[(v > 2.0) & (v < 10.5)]
df['surf'] = df.sport_name.map({'Cross Country': 'xc', 'Outdoor Track': 'track', 'Indoor Track': 'indoor', 'Road Race': 'road'})
df['athlete_id'] = df.athlete_id.astype(int); df['male'] = (df.gender == 'M').astype(int)
df = df.sort_values(['athlete_id', 'date', 'event_name', 'sec']).drop_duplicates(['athlete_id', 'date', 'event_name'], keep='first')
R = df[['athlete_id', 'male', 'date', 'surf', 'm', 'sec', 'event_name']].reset_index(drop=True); R.to_pickle(f'{D}/results.pkl')
print(f'NRCD: {len(R)} results, {R.athlete_id.nunique()} athletes')

# ---- Lite rows, 730-day histories (hawks build_lite.py) ----
rows = []
for aid, g in R.sort_values(['athlete_id', 'date']).groupby('athlete_id', sort=False):
    if len(g) < 2: continue
    dts = g.date.values; ms = g.m.values; sc = g.sec.values; sf = g.surf.values; ml = g.male.values
    for i in range(1, len(g)):
        age = (dts[i] - dts[:i]).astype('timedelta64[D]').astype(int); k = np.where((age >= 1) & (age <= 730))[0]
        if not len(k): continue
        r = lite_feats(ms[k], sc[k], sf[k], ms[i], sf[i], ml[i])
        if not np.isfinite(r['base']): continue
        r.update(athlete_id=aid, date=dts[i], target_m=ms[i], y=float(np.log(sc[i]))); rows.append(r)
L = pd.DataFrame(rows); L['date'] = pd.to_datetime(L.date)
ath = np.sort(L.athlete_id.unique()); test = set(np.random.default_rng(20261021).choice(ath, int(len(ath) * 0.2), replace=False))
L['test_athlete'] = L.athlete_id.isin(test); L['final_test'] = L.test_athlete & (L.date >= pd.Timestamp('2025-08-01')); L['pool'] = ~L.test_athlete
ft = set(L[L.final_test].athlete_id); dev = L.test_athlete & ~L.final_test & ~L.athlete_id.isin(ft)
dath = np.sort(L[dev].athlete_id.unique()); A = set(np.random.default_rng(20261205).choice(dath, int(len(dath) * 0.6), replace=False))
L['split'] = np.where(L.pool, 'pool', np.where(L.final_test, 'final', np.where(dev, np.where(L.athlete_id.isin(A), 'A', 'B'), 'other')))
L.to_pickle(f'{D}/lite.pkl')
print('Lite rows by split:', L.split.value_counts().to_dict(), '| final-test runners', L[L.final_test].athlete_id.nunique(),
      '(hawks RESULTS.md: pool 66529, final 2594 from 674)')

# ---- nearest-PR rows for Riegel and VDOT: flat targets, flat histories ----
for s in ('A', 'B', 'final'):
    P = nearest_prs(R, L[(L.split == s) & L.surf.isin([1, 2])]); P.to_pickle(f'{D}/prs_{s}.pkl')
P = nearest_prs(R, L[L.test_athlete & (L.target_m >= 10000)], surfaces=('track', 'indoor', 'xc', 'road')); P.to_pickle(f'{D}/prs_long.pkl')

# ---- Ontario finalists (the Ontario half of hawks exp14_ingest.py; names are not read) ----
d = pd.read_csv(f'{D}/ontario.csv', encoding='latin-1', usecols=['Competition', 'Year', 'Day', 'Gender', 'Event', 'Time_Sec', 'RunnerID', 'Wind', 'Wind-Adjusted'])
d = d.dropna(subset=['Time_Sec', 'RunnerID', 'Day'])
bad = set(d.groupby('RunnerID').Gender.nunique().loc[lambda s: s > 1].index)
bad |= set(d.groupby(['RunnerID', 'Year', 'Competition', 'Event']).size().loc[lambda s: s > 1].reset_index().RunnerID)
d = d[~d.RunnerID.isin(bad)].copy(); d['sec'] = d.Time_Sec.astype(float); d['male'] = (d.Gender == 'Men').astype(int); d['m'] = d.Event.astype(float)
lt = np.log(d.sec); med = lt.groupby([d.m, d.male]).transform('median'); mad = (lt - med).abs().groupby([d.m, d.male]).transform('median') * 1.4826
d = d[(lt - med).abs() <= 5 * mad]
date = pd.to_datetime(d.Year.astype(int).astype(str) + '-05-10') + pd.to_timedelta(np.where(d.Competition == 'OFSAA', 21, 0) + d.Day.astype(int), unit='D')
adj = pd.to_numeric(d['Wind-Adjusted'], errors='coerce')   # the time corrected to still air (100 and 200 m)
O = pd.DataFrame({'athlete_id': 10_000_000 + d.RunnerID.astype(int), 'male': d.male, 'date': date, 'surf': 'track', 'm': d.m, 'sec': d.sec,
                  'wind': pd.to_numeric(d.Wind, errors='coerce'), 'sec_still': np.where(d.m.isin([100, 200]) & adj.notna(), adj, d.sec)})
O = O.sort_values(['athlete_id', 'date', 'm']).drop_duplicates(['athlete_id', 'date', 'm']).reset_index(drop=True)
ids = np.sort(O.athlete_id.unique()); hold = set(np.random.default_rng(20261022).choice(ids, len(ids) // 2, replace=False))
O['holdout'] = O.athlete_id.isin(hold); O.to_pickle(f'{D}/ontario.pkl')
T = O[O.m >= 800].rename(columns={'m': 'target_m'}).assign(y=lambda x: np.log(x.sec))
P = nearest_prs(O, T).merge(O[['athlete_id', 'holdout']].drop_duplicates(), on='athlete_id'); P.to_pickle(f'{D}/prs_ont.pkl')
print(f'Ontario: {len(O)} results, {O.athlete_id.nunique()} runners ({len(hold)} holdout); nearest-PR rows {len(P)}')
