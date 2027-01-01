"""NRCD results from 55 m to the marathon for One v3, with the athlete split of research/curve/data_nrcd.py (run that first).
  python3 data.py <data dir>
Train and validation rows come from release 2.0.0 (CC BY 4.0); every held-out athlete's rows come from release 2.1.0 (test only).
Row: one race with up to 24 earlier results from the 730 days before it (metres, seconds, surface, days ago)."""
import glob, os, sys
import numpy as np, pandas as pd
D = sys.argv[1]; H = 24
METERS = {'55m': 55, '60m': 60, '100m': 100, '200m': 200, '300m': 300, '400m': 400, '500m': 500, '600m': 600, '800m': 800, '1000m': 1000, '1500m': 1500, '1600m': 1600, 'Mile': 1609.344,
          '3000m': 3000, '3200m': 3200, '2 Mile': 3218.688, '5000m': 5000, '6000m': 6000, '4 Mile': 6437.4, '8000m': 8000, '5 Mile': 8046.7, '10000m': 10000, '10 Mile': 16093.4,
          'Half Marathon': 21097.5, 'Marathon': 42195, '3000m Steeplechase': 3000, '2000m Steeplechase': 2000}
SURF = {'Cross Country': 0, 'Outdoor Track': 1, 'Indoor Track': 2, 'Road Race': 3}     # 4: steeplechase


def parse(t):
    if not isinstance(t, str): return np.nan
    try: p = [float(x) for x in t.split(':')]
    except ValueError: return np.nan
    s = 0
    for x in p: s = s * 60 + x
    return s


def results(rel):
    df = pd.read_csv(glob.glob(f'{D}/{rel}/raw/*/joined.csv')[0], low_memory=False, usecols=['sport_name', 'event_name', 'start_date', 'athlete_id', 'gender_1', 'result_time', 'relay_split', 'wind'])
    df = df[df.relay_split.isna() & df.athlete_id.notna() & df.event_name.isin(METERS)].copy()
    df['m'] = df.event_name.map(METERS).astype(float); df['sec'] = df.result_time.map(parse); df['date'] = pd.to_datetime(df.start_date); df['surf'] = df.sport_name.map(SURF)
    df.loc[df.event_name.str.contains('Steeple'), 'surf'] = 4
    df = df.dropna(subset=['sec', 'date', 'surf']); v = df.m / df.sec; top = np.interp(np.log(df.m), np.log([55, 100, 200, 400, 800, 1600, 5000, 42195]), [9.3, 10.3, 10.3, 9.2, 7.9, 7.2, 6.6, 5.8])
    low = np.interp(np.log(df.m), np.log([100, 200, 400, 800, 1600]), [4.2, 4., 3.3, 2.4, 1.8])   # a 60 m in 21 s is a typing error or a hurdle race
    df = df[(v > low) & (v < top)]; df['athlete_id'] = df.athlete_id.astype(int); df['male'] = (df.gender_1 == 'M').astype(int); df['surf'] = df.surf.astype(int)
    return df.sort_values(['athlete_id', 'date', 'event_name', 'sec']).drop_duplicates(['athlete_id', 'date', 'event_name'], keep='first')


def rows(df):
    out, hist = [], []
    for aid, g in df.groupby('athlete_id', sort=True):
        if len(g) < 2: continue
        d, m, s, f, ml = g.date.values, g.m.values, g.sec.values, g.surf.values, g.male.values[0]
        for i in range(1, len(g)):
            age = (d[i] - d[:i]).astype('timedelta64[D]').astype(int); k = np.where((age >= 1) & (age <= 730))[0]
            if not len(k): continue
            out.append((aid, d[i], m[i], f[i], ml, np.log(s[i]), len(k)))
            if len(k) > H:
                q = np.log(s[k]) - 1.06 * np.log(m[k]); keep = set(np.argsort(q)[:H // 2])
                for j in range(len(k) - 1, -1, -1):
                    if len(keep) >= H: break
                    keep.add(j)
                k = k[sorted(keep)]
            h = np.full((H, 4), np.nan); h[:len(k)] = np.c_[m[k], s[k], f[k], (d[i] - d[k]).astype('timedelta64[D]').astype(int)]; hist.append(h)
    return pd.DataFrame(out, columns=['athlete_id', 'date', 'm', 'surf', 'male', 'y', 'n_hist']), np.array(hist)


if __name__ == '__main__':
    old = pd.read_pickle(f'{D}/nrcd/targets.pkl'); pool = pd.read_pickle(f'{D}/nrcd200/targets.pkl')
    # same athletes as before; runners the distance-only builder never saw (sprinters) are split here by the same rule and seed
    a, b = results('nrcd200'), results('nrcd'); seen = set(old.athlete_id); new = np.sort([x for x in b.athlete_id.unique() if x not in seen])
    held = set(old[old.split != 'pool'].athlete_id) | set(pool[pool.split == 'held'].athlete_id) | set(np.random.default_rng(20261231).choice(new, int(len(new) * .2), replace=False))
    k = ['date', 'm', 'sec', 'male', 'surf']; q = [x.assign(sec=x.sec.round(3))[k + ['athlete_id']] for x in (b[b.athlete_id.isin(held)], a)]
    c = q[0].merge(q[1], on=k); c = c[c.athlete_id_x != c.athlete_id_y].groupby(['athlete_id_x', 'athlete_id_y']).size(); held |= set(c[c >= 2].index.get_level_values(1))
    T, h = rows(a[~a.athlete_id.isin(held)]); ath = np.sort(T.athlete_id.unique()); va = set(np.random.default_rng(7).choice(ath, len(ath) // 10, replace=False)); T['split'] = np.where(T.athlete_id.isin(va), 'val', 'train')
    U, g = rows(b[b.athlete_id.isin(held)]); m = old.drop_duplicates('athlete_id').set_index('athlete_id').split
    s = U.athlete_id.map(m); fin = old[old.split == 'final']; fa = set(fin.athlete_id); r = np.random.default_rng(20261231); un = np.sort(U.athlete_id[s.isna()].unique()); half = set(r.choice(un, len(un) // 2, replace=False))
    U['split'] = np.where(s.isna(), np.where(U.athlete_id.isin(half), 'dev', 'test'), np.where(U.athlete_id.isin(fa), 'test', np.where(s == 'A', 'dev', 'test')))
    T = pd.concat([T, U], ignore_index=True); np.save(f'{D}/v3/hist.npy', np.concatenate([h, g])); T.to_pickle(f'{D}/v3/targets.pkl')
    T['band'] = pd.cut(T.m, [0, 80, 150, 250, 450, 700, 1200, 2100, 4000, 7000, 12000, 5e4], labels=['60', '100', '200', '400', '600', '800', 'mile', '3K', '5K', '8K', 'long']); print(T.groupby(['split', 'band'], observed=True).size().unstack().to_string()); print(T.groupby('split').athlete_id.nunique())
    assert not set(T[T.split.isin(['train', 'val'])].athlete_id) & held
