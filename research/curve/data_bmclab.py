"""Marathon days with the training before them, from the BMClab Long-Distance Running Dataset (figshare 16620238, CC BY 4.0).
  python3 data_bmclab.py <data dir>      (<data dir>/bmclab/run_ww_2019_d.parquet)
Same races, targets and 15% held-out athletes as KestrelPredict-Marathon (hawks exp20_marathon.py, seed 20261023), so the two can
be compared row by row. Adds what the load stage needs: 26 weeks of weekly load and the best training days at each length.
Writes <data dir>/bmclab/marathons.npz."""
import os, sys, time
import numpy as np, pandas as pd
D = os.path.join(sys.argv[1], 'bmclab'); MARA = 42.195; NW = 26
DATES = {'BOSTON': '2019-04-15', 'LONDON': '2019-04-28', 'BERLIN': '2019-09-29', 'CHICAGO': '2019-10-13', 'NEW YORK': '2019-11-03', 'TOKYO': '2019-03-03'}
FEATS = ['wk_mean', 'wk_max', 'wk_last6', 'longest', 'long_n', 'long16_n', 'runs_wk', 'weeks_active', 'pace_med', 'pace_p10', 'pace_long', 'best_riegel', 'n_eff', 'best_recent', 'vol_trend']
BANDS = [(3, 6), (6, 9), (9, 12), (12, 16), (16, 20.5), (20.5, 23), (23, 30), (30, 45)]; TOP = 3


def features(days, km, mn):
    """KestrelPredict-Marathon's 15 features (days 1 to 112 before the race), as in exp20_marathon.py."""
    run = km >= 1.0
    if run.sum() < 15: return None
    d, k, m = days[run], km[run], mn[run]; pace = m / k; wk = np.zeros(16)
    for di, ki in zip(days, km): wk[(int(di) - 1) // 7] += ki
    eff = (k >= 8) & (k <= 25) & (pace > 2.6) & (pace < 8); riegel = m * (MARA / k) ** 1.06; recent = eff & (d <= 42); lg = k >= 16
    return [wk.mean(), wk.max(), wk[:6].sum() / 6, k.max(), int((k >= 25).sum()), int(lg.sum()), len(k) / 16, int((wk > 0).sum()), float(np.median(pace)), float(np.quantile(pace, .1)),
            float(np.median(pace[lg])) if lg.any() else np.nan, float(np.log(riegel[eff].min() * 60)) if eff.any() else np.nan, int(eff.sum()),
            float(np.log(riegel[recent].min() * 60)) if recent.any() else np.nan, float(wk[:6].sum() / 6 / max(wk[6:].sum() / 10, 1.0))]


def load_inputs(ago, k, m, r):
    """26 weeks of load (week 0 = the last one) and the best training runs at each length. r: day of the race, counted from the start of the log's year."""
    p = (ago >= 1) & (ago <= 7 * NW) & (k >= 1) & (m > 0); a_, k_, m_ = ago[p], k[p], m[p]; v = k_ / m_ * 1000 / 60; ok = (v > 1.4) & (v < 6.6); a_, k_, m_, v = a_[ok], k_[ok], m_[ok], v[ok]
    W = np.zeros((NW, 8)); wi = (a_ - 1) // 7
    np.add.at(W[:, 0], wi, k_); np.add.at(W[:, 1], wi, 1); np.add.at(W[:, 2], wi, m_); np.maximum.at(W[:, 3], wi, k_); np.maximum.at(W[:, 4], wi, v); np.add.at(W[:, 5], wi, k_ * v); np.add.at(W[:, 6], wi, k_ >= 16); W[:, 5] /= np.maximum(W[:, 0], 1)
    W[:, 7] = (np.arange(NW) * 7 + 7) <= r                          # the week is inside the log, so an empty one means no running
    E = np.full((len(BANDS) * TOP, 3), np.nan)
    for b, (lo, hi) in enumerate(BANDS):
        s = np.where((k_ >= lo) & (k_ < hi))[0]; s = s[np.argsort(m_[s] / k_[s] ** 1.06)[:TOP]]; E[b * TOP:b * TOP + len(s)] = np.c_[k_[s] * 1000, m_[s] * 60, a_[s]]
    return W, E


if __name__ == '__main__':
    t0 = time.time(); d = pd.read_parquet(f'{D}/run_ww_2019_d.parquet', columns=['datetime', 'athlete', 'distance', 'duration', 'gender', 'age_group', 'major']); d['datetime'] = pd.to_datetime(d.datetime)
    race_of = {}
    for a, m in d.drop_duplicates('athlete')[['athlete', 'major']].values:
        for tok in str(m).split(','):
            for city, day in DATES.items():
                if tok.strip() == f'{city} 2019': race_of.setdefault(a, []).append((city, pd.Timestamp(day)))
    d = d[d.athlete.isin(race_of) & (d.distance > 0)].sort_values(['athlete', 'datetime']); T0 = pd.Timestamp('2019-01-01'); dn = (d.datetime.dt.normalize() - T0).dt.days.values
    A, K, M = d.athlete.values, d.distance.values, d.duration.values; g1 = np.r_[0, np.where(np.diff(A))[0] + 1, len(A)]; sexes, ages = d.gender.values, d.age_group.values; out = {k: [] for k in ('y', 'f', 'wk', 'ef', 'male', 'age', 'city', 'ath')}
    for i, j in zip(g1[:-1], g1[1:]):
        dd, k, m = dn[i:j], K[i:j], M[i:j]
        for city, day in race_of[A[i]]:
            r = (day - T0).days; w = np.where((abs(dd - r) <= 1) & (k >= 40) & (k <= 44.5) & (m > 120) & (m < 420))[0]
            if len(w) != 1: continue
            w = w[0]; ago = r - dd; p = (ago >= 1) & (ago <= 112); f = features(ago[p], k[p], m[p])
            if f is None: continue
            W, E = load_inputs(ago, k, m, r)
            age = {'18 - 34': 0, '35 - 54': 1, '55 +': 2}.get(ages[i], -1)
            for kk, vv in zip(out, (np.log(m[w] * 60 * (MARA / k[w]) ** 1.06), f, W, E, int(sexes[i] == 'M'), age, city, A[i])): out[kk].append(vv)
    o = {k: np.array(v) for k, v in out.items()}; ath = np.sort(np.unique(o['ath'])); hold = set(np.random.default_rng(20261023).choice(ath, int(.15 * len(ath)), replace=False)); o['hold'] = np.array([a in hold for a in o['ath']])
    np.savez_compressed(f'{D}/marathons.npz', **o); u, c = np.unique(o['ath'], return_counts=True)
    print(f"{len(o['y'])} marathons, {len(ath)} athletes ({(c > 1).sum()} with two or more), held out {o['hold'].sum()}; median {np.exp(np.median(o['y'])) / 3600:.2f} h; {time.time() - t0:.0f}s"); print({c: int((o['city'] == c).sum()) for c in DATES})
