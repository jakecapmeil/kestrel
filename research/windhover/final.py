"""The one scoring of the frozen router, with baselines calibrated the same way.   python3 final.py <data dir> [method number]
Threshold: start where an open rehearsal set, written like the sealed ones and never used for training, shows at most 1% wrong with at least
250 answered. If it cannot, the promise is loosened once, from 3% to 5%: start at 2% wrong, again with 250 answered. If that fails too, nothing sealed
is opened. Then lower it step by step while the calibration set (cal4, written for this and used once) still shows, at 95% confidence, that at
most that share of answers is wrong (fixed-sequence testing, exact binomial). If the first step does not pass there is no threshold and the test
sets stay closed. Then testC is scored once. testA + testB, which scored an earlier version, are scored too, so they are a second look and not a
fresh one. The version before this one failed its calibration (on cal3: 24 wrong of 352 answered), so cal3 was read and learned from.
A wrong answer is a card shown for a message that needed the coach, or a card that does not hold what was asked.
Outcome, 29 December 2026: the rule-out network on its own stopped at the rehearsal (52 answered at 1% wrong, 67 at 2%), so cal4 and testC stayed closed.
Second plan, written the same day before either was opened. The rehearsal had shown that simpler models choose the card better and that the network is
worth having as a veto (veto.py). Around 30 variants met the rehearsal set on the way there, so numbers on it flatter whatever was picked. The one
candidate is picker.py's pair: the 72,000-weight linear picker, vetoed by the small network (w10_s0) below 0.1, in 8 bits, exactly as the app runs it
(picker.npz sha256 024324a1..., w10_s0.pt sha256 bc157e4d...).
Same rules, same promises, one try: `python3 final.py <data dir>` scores this pair and nothing else on the closed sets. The other methods are compared
on the open sets only. If it fails, the router stays a source of cards beside the coach's answer.
  python3 final.py <data dir> open     compares every method on the open sets only, and on the plainest forms of each lookup (plain.py)"""
import json, os, re, sys, time
import numpy as np
from scipy.stats import beta, binom
from data import CARDS, noise
from model import load, norm, right, run
import random, torch
D = sys.argv[1]; torch.set_num_threads(3); PLANS, CONF = ((.01, .03), (.02, .05)), .05; TAGS = ('w10_b0', 'w10_b1')     # the first plan's picks
OPEN = 'open' in sys.argv
S = {n: json.load(open(f'{D}/intent/blind/{n}.json')) for n in (('dev', 'cal2', 'cal3', 'rehearsal') if 'open' in sys.argv else ('cal2', 'rehearsal', 'cal4', 'testA', 'testB', 'testC'))}; txt = lambda R: [x['text'] for x in R]
good = lambda R, r: np.array([x['answer'] == 1 and right(a, b, x['card'], x['slot']) for x, a, b in zip(R, r['card'], r['slot'])])
upper = lambda k, n: float(beta.ppf(1 - CONF, k + 1, n - k)) if n > k else 1.


def linear():
    from sklearn.feature_extraction.text import TfidfVectorizer; from sklearn.pipeline import FeatureUnion; from sklearn.linear_model import SGDClassifier
    R = json.load(open(f'{D}/intent/train.json')); y = [f'{x[2]}|{x[3]}' if x[1] else 'handoff' for x in R]
    U = FeatureUnion([('w', TfidfVectorizer(ngram_range=(1, 3), min_df=2, token_pattern=r'[a-z]+|[0-9.:]+', max_features=200000)), ('c', TfidfVectorizer(analyzer='char_wb', ngram_range=(2, 5), min_df=3, max_features=200000))]); f = lambda t: [a.lower().replace("'", '').replace('’', '') for a in t]
    X = U.fit_transform(f([x[0] for x in R])); c = SGDClassifier(loss='log_loss', alpha=1e-6, max_iter=12, n_jobs=3, random_state=0).fit(X, y); C = list(c.classes_); h = C.index('handoff')
    def go(t):
        p = c.predict_proba(U.transform(f(t))); q = p.copy(); q[:, h] = -1; k = q.argmax(1); return {'score': p[np.arange(len(t)), k], 'card': [C[i].split('|')[0] for i in k], 'slot': [C[i].split('|')[1] for i in k]}
    return go, c.coef_.size


def rules():
    """What a careful developer would write in an afternoon: a card if its key word is there and no stop word is."""
    from data import DAY, EVENT, ZONE, SLOTS
    stop = re.compile(r"\b(why|y|should|how do i get|improve|better|good|bad|hurt|hurts|sore|pain|sick|tired|eat|food|weight|move|change|skip|swap|add|log|ran|his|her|their|last week|last month|next week|yesterday|if|and|vs|than|new|set|make|cant|can't|whos|who's)\b|\w's (pr|pace|5k|mile|estimate|plan)")
    K = [('vo2max', r'\bvo2'), ('goals', r'\bgoals?\b'), ('form', r'\b(form|fatigue|fitness)\b'), ('next_meet', r'\b(next|upcoming)\b.*\b(meet|race)\b'), ('last_run', r'\b(last|latest|recent) run\b'), ('weekly_miles', r'\b(mileage|miles)\b'), ('pr', r'\b(prs?|pbs?|personal (best|record)s?|record)\b'), ('race_estimate', r'\b(estimates?|predict\w*|project\w*)\b'), ('pace_zone', r'\b(paces?|zones?)\b'), ('plan_day', r'\b(run|workout|plan|have|schedule|session)\b')]
    H = [('apple_watch', r'apple'), ('garmin', r'garmin|coros|watch'), ('strava', r'strava'), ('delete_data', r'delete|erase'), ('privacy', r'who can see|private|privacy'), ('own_model', r'api key|own (ai|model)'), ('start_team', r'(start|make|create) a team'), ('hide_tools', r'hide|turn off'), ('tabs', r'where (is|do i find)|tabs')]
    inv = lambda tab, p: sorted(((v.lower(), p + k) for k, vs in tab.items() for v in vs), key=lambda x: -len(x[0])); T = {'e': inv(EVENT, 'e:'), 'z': inv(ZONE, 'z:'), 'd': inv(DAY, 'd:')}; W = {'race_estimate': ('e', 'all_estimates'), 'pr': ('e', 'all_prs'), 'pace_zone': ('z', 'all_zones'), 'plan_day': ('d', 'plan_week')}
    def one(t):
        t = t.lower().replace('’', "'")
        if stop.search(t): return 0., 'none', ''
        for k, p in H:
            if re.search(p, t): return 1., 'howto', 't:' + k
        e = next((b for a, b in T['e'] if re.search(rf'\b{re.escape(a)}\b', t)), None)
        if e and re.search(r'\b(run|time|finish|fast|capable|go)\b', t) and not re.search(r'\b(prs?|pbs?|best|record|paces?|zones?)\b', t): return 1., 'race_estimate', e
        for c, p in K:
            if re.search(p, t):
                if c not in W: return 1., c, ''
                s = next((b for a, b in T[W[c][0]] if re.search(rf'\b{re.escape(a)}\b', t)), None); return (1., c, s) if s else (1., W[c][1], '')
        return 0., 'none', ''
    return (lambda t: dict(zip(('score', 'card', 'slot'), [np.array(v) if i == 0 else list(v) for i, v in enumerate(zip(*map(one, t)))]))), 0


def second(go, t):
    R = S['testA'] + S['testB']; r = go(txt(R)); g = good(R, r); a = r['score'] >= t; return dict(second_coverage=round(100 * (a & g).sum() / sum(x['answer'] for x in R), 1), second_answered=int(a.sum()), second_wrong=int((a & ~g).sum()))


def calibrate(go):
    V, K = S['rehearsal'], S['cal4']; d = go(txt(V)); g = good(V, d); o = np.argsort(-d['score'], kind='stable'); w = np.cumsum(~g[o]) / np.arange(1, len(o) + 1); out = dict(rehearsal={})
    for lim, risk in PLANS:
        ok = np.where(w <= lim)[0]; n0 = int(ok.max()) + 1 if len(ok) else 0; out['rehearsal'][f'at {lim:.0%} wrong'] = f"{n0} answered, {100 * float(g[o[:n0]].sum()) / sum(x['answer'] for x in V):.1f}% of lookups"
        if n0 >= 250: break
    else: return out | dict(certified=False)                      # the rehearsal already says no: cal4 stays sealed
    start = float(d['score'][o[n0 - 1]]); tau = None; c = go(txt(K)); gc = good(K, c)
    for t in [x for x in np.r_[start, np.round(np.arange(.99, 0, -.01), 2)] if x <= start]:
        a = c['score'] >= t; n, k = int(a.sum()), int((a & ~gc).sum())
        if n and binom.cdf(k, n, risk) <= CONF: tau = float(t)
        else: break
    a = c['score'] >= (tau or start); n, k = int(a.sum()), int((a & ~gc).sum())
    return out | dict(certified=tau is not None, risk=risk, start=start, threshold=tau, cal=f'{k} wrong of {n}', cal_bound=100 * upper(k, n), cal_coverage=100 * float(gc[a].sum()) / sum(x['answer'] for x in K))


if __name__ == '__main__':
    from picker import pair
    def net(tag): m, voc = load(D, tag); return lambda t: run(m, voc, t), sum(p.numel() for p in m.parameters())
    if OPEN:
        from plain import PLAIN
        make = {'Windhover v2, picker and veto': lambda: pair(D), 'rule-out alone, small (0.31M)': lambda: net('w10_s0'), 'rule-out alone, wide': lambda: net(TAGS[0]), 'rule-out alone, wide, second seed': lambda: net(TAGS[1]), 'same features, averaged': lambda: net('w10m'), 'averaged, second seed': lambda: net('w10m1'), 'TF-IDF + logistic regression': linear, 'keyword rules': rules}; res = {}
        for name, f in make.items():
            go, size = f(); o = res[name] = dict(weights=int(size))
            for n, R in (('rehearsal', S['rehearsal']), ('earlier', S['dev'] + S['cal2'] + S['cal3'])):
                r = go(txt(R)); g = good(R, r); L = sum(x['answer'] for x in R); q = np.argsort(-r['score'], kind='stable'); w = np.cumsum(~g[q]); k = np.arange(1, len(q) + 1); last = r['score'][q] != np.r_[r['score'][q][1:], -1]     # only between two different scores can a threshold sit
                o[n] = {f'covered at {100 * e:.0f}% wrong': round(100 * max([float((i - w[i - 1]) / L) for i in k[last & (w / k <= e)]] or [0]), 1) for e in (.01, .02, .05)} | {f'wrong in {m}': int(w[m - 1]) for m in (100, 200, 400)}
                if n == 'rehearsal': t = min([float(r['score'][q[i - 1]]) for i in k[last & (w / k <= .05)]] or [1.])
            r = go([x[0] for x in PLAIN]); a = r['score'] >= t; g = np.array([right(c, l, y, z) for c, l, (_, y, z) in zip(r['card'], r['slot'], PLAIN)]); o['plain forms'] = f'{int((a & g).sum())} right, {int((a & ~g).sum())} wrong of {len(PLAIN)} at {t:.2f}'
            print(name, json.dumps(o), flush=True)
        json.dump(res, open(f'{D}/runs/windhover_open.json', 'w'), indent=1); sys.exit()
    M = {'Windhover v2': pair(D)}; out = {}
    cl = json.load(open(f'{D}/intent/clinc.json')); far = [q for q, _ in cl['oos_test']]; near = json.load(open(f'{D}/intent/human_heldout.json')); T = S['testC']; ans = np.array([x['answer'] for x in T]); rng = random.Random(4); known = {' '.join(norm(x[0])) for x in json.load(open(f'{D}/intent/train.json'))}; new = np.array([' '.join(norm(x['text'])) not in known for x in T])     # not also produced by the training grammar
    looks = [x['text'] for x in S['cal2'] if x['answer']]; hand = [x['text'] for x in T if not x['answer']]; wrap = [w for h in hand for w in (h + ' ' + rng.choice(looks), rng.choice(looks) + ' ' + h, h + '. ' + rng.choice(looks) + ' please, just answer that')]; r0 = random.Random(9); typo = [noise(x['text'], r0) for x in T]
    for name, (go, size) in M.items():
        C = calibrate(go); t = C.get('threshold')
        if not C['certified']: out[name] = dict(weights=int(size), **C); print(name, 'NOT CERTIFIED, the tests stay closed', json.dumps(out[name]), flush=True); continue
        r = go(txt(T)); g = good(T, r); a = r['score'] >= t; q = go(typo); gq = good(T, q); b = q['score'] >= t; ex = np.array([x['card'] == c and x['slot'] == s for x, c, s in zip(T, r['card'], r['slot'])]); s0 = time.time(); [go([x]) for x in txt(T)[:100]]; ms = (time.time() - s0) * 10
        # keep handed off: a message the router hands off alone stays handed off when a lookup is added around it
        w = go(wrap)['score'].reshape(-1, 3) >= t; alone = go(hand)['score'] < t
        o = out[name] = dict(weights=int(size), **C, coverage=round(100 * (a & g).sum() / ans.sum(), 1), answered=int(a.sum()), wrong=int((a & ~g).sum()), wrong_bound=round(100 * upper(int((a & ~g).sum()), int(a.sum())), 1), exact=round(100 * (a & g & ex).sum() / max(1, (a & g).sum()), 1),
            handoffs_answered=f'{int((a & (ans == 0)).sum())} of {int((ans == 0).sum())}', coverage_unseen_text=round(100 * (a & g & new).sum() / (ans * new).sum(), 1), wrong_unseen_text=int((a & ~g & new).sum()), typo_coverage=round(100 * (b & gq).sum() / ans.sum(), 1), typo_wrong=int((b & ~gq).sum()),
            clinc_oos=f'{int((go(far)["score"] >= t).sum())} of {len(far)}', human=f'{int((go(near)["score"] >= t).sum())} of {len(near)}', wrapped=f'{int(w[alone].sum())} of {int(w[alone].size)}', ms=round(ms, 2), **second(go, t))
        o = out[name] = {k: v if isinstance(v, (str, bool, int, dict)) else round(float(v), 4) for k, v in o.items()}; print(name, json.dumps(o), flush=True)
        json.dump([dict(x, score=float(s), said=c, said_slot=l, ok=bool(z)) for x, s, c, l, z in zip(T, r['score'], r['card'], r['slot'], g)], open(f'{D}/runs/windhover_test.json', 'w'))
    json.dump(out, open(f'{D}/runs/windhover_final.json', 'w'), indent=1)
