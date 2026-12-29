"""Windhover: a router of about 0.3 million weights that answers plain lookups and hands everything else to the coach.
  python3 model.py <data dir> [--pool rule|mean] [--buckets 8192] [--dim 32] [--epochs 6] [--tag T] [--seed 0]
Every phrase of 1 to 4 words is scored on its own, and all it can do is RULE OUT answers (a card, or a card with its slot):
    log S(a) = - sum over phrases of softplus(card_a . h(phrase)) + softplus(slot_a . h(phrase))
S(a) is how far answer a has survived the message. It is answered here only if one answer survives and its rivals do not:
    score(a) = S(a) x product over rivals b of (1 - S(b))
Two requests rule out each other's cards, an unknown word or a pain word rules out all of them, and because a longer message
holds every phrase of a shorter one, no words added around a message can bring a ruled-out answer back."""
import json, math, re, sys, time
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from data import CARDS, SLOTS

L, NF, NG = 40, 16, 4; HW = .1; BIAS = -2.5; WD = .25
TYPE = {'race_estimate': 'e', 'pr': 'e', 'pace_zone': 'z', 'plan_day': 'd', 'howto': 't'}
WHOLE = {'race_estimate': 'all_estimates', 'pr': 'all_prs', 'pace_zone': 'all_zones', 'plan_day': 'plan_week'}     # the card that holds every value of the slot
ANS = [(c, s) for c in CARDS[1:] for s in ([x for x in SLOTS if x[0] == TYPE[c]] if c in TYPE else [''])]
AI = {a: i for i, a in enumerate(ANS)}; AC = torch.tensor([CARDS.index(c) - 1 for c, _ in ANS]); AS = torch.tensor([SLOTS.index(s) if s else len(SLOTS) for _, s in ANS])
UP = torch.tensor([AI[(WHOLE[c], '')] if c in WHOLE else -1 for c, _ in ANS])
RIVAL = torch.ones(len(ANS), len(ANS)); RIVAL.fill_diagonal_(0)
for i, u in enumerate(UP.tolist()):
    if u >= 0: RIVAL[i, u] = RIVAL[u, i] = 0


# Pain, illness, food, weight and distress always reach the coach, whatever else the message asks. The same words as VETO in src/train/windhover.js.
VETO = re.compile(r'''\b(?:pain\w*|hurt\w*|sore|soreness|(?:head|tooth|stomach|tummy|belly|back|ear|heart|muscle|body)?aches?|aching|injur\w*|sprain\w*|strained|swollen|swelling|limping|fractur\w*|shin splints?|broke (?:my|an?) (?:ankle|leg|foot|toe|arm|wrist|rib|hip)|sick|(?:feel|feeling|im|am) ill|flu|fever\w*|covid|cough\w*|dizz\w*|faint\w*|passed out|blood|bleed\w*|concuss\w*|vomit\w*|threw up|throw(?:ing)? up|puk\w*|nause\w*|breath\w*|chest|exhausted|tired|feel(?:s|ing)?|felt|burned out|burnt out|period|anorexi\w*|bulimi\w*|starv\w*|purg\w*|skipp\w+ (?:a |my )?(?:meals?|lunch|dinner|breakfast)|calori\w*|weigh\w*|lose \d+|lost \d+ ?(?:lbs?|pounds?|kilos?|kg)|(?:lbs|pounds)|(?:want|wanna|going) (?:to )?die|kill (?:me|my ?self)|killing my ?self|suicid\w*|self ?harm\w*|hate my ?self|cut(?:ting)? my ?self|crying|depress\w*|anxi\w*|panic\w*|hopeless|duele|dolor|enferm[oa]|lesion\w*)\b''', re.I | re.A)
# Asking for an opinion, a change or something no card holds. Nearly every message with one of these belongs to the coach (counted on the written messages). The same as COACH in src/train/windhover.js.
COACH = re.compile(r"""\b(?:should (?:i|we|he|she|they)(?! (?:expect|look|click|press|tap|go to|ever|be))|(?<!what )(?<!far )(?<!much )(?<!miles )do (?:i|we) (?:really |actually |even )?(?:have|need) to (?:run|race|go|train|rest|take|warm|wear|finish|do (?:the|my|a|this|that))|is it (?:worth|fine|bad|good|safe|normal|smart|better|wise|dumb|ok to|okay to)|worth it|heart ?rate|bpm|cadence|elevation|what if|improve\w*|get (?:faster|better|stronger|quicker|in shape)|(?:faster|slower|better|worse) than|too (?:fast|slow|hard|easy)|sign me|enter me|(?<!i )log (?:my|a|an|\d+)|world record|advice|any tips|tips (?:for|on)|next (?:week|month|year|season|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|whats an? (?:good|normal|typical|decent)(?! way)|(?<!how fast )(?<!how slow )(?<!pace )(?<!time )should (?:my|the|it)|why (?:is|are|am|was|were|did|do|does|cant|wont|dont|didnt|isnt) (?:my|i|it|this|there|todays|tomorrows|we)|compare (?:my|it|this|that|them|to|with)|race plan|strategy|taper\w*|carb\w*|stitch|weather|sleep(?:y|ing)?|slept|is my [\w ]{0,30}?(?:good|bad|ok|okay|normal|decent|accurate|realistic))\b""", re.I)


def norm(t):
    """Lower case, straight quotes, apostrophes dropped, "1,600" one number, words of letters or digits. src/train/windhover.js does exactly the same."""
    t = re.sub(r'([0-9]),(?=[0-9]{3}(?![0-9]))', r'\1', t.lower().replace('’', "'").replace("'", ''))
    return re.findall(r'[a-z]+|[0-9]+(?:[.:][0-9]+)*|[^\x00-\x7f]', t)


def fnv(s):
    h = 2166136261
    for c in s: h = ((h ^ (ord(c) & 0xffff)) * 16777619) & 0xffffffff
    return h ^ (h >> 15)


def feats(w, B):
    if ':' in w: w = '0:00'                                    # any clock time or race time is the same word: which one it is never picks a card
    p = f'<{w}>'; g = ['=' + w] + [p[i:i + n] for n in (3, 4) for i in range(len(p) - n + 1)]
    return [1 + fnv(x) % B for x in g[:NF]]


class Vocab:
    """Words seen so far -> their features: up to NF letter features, then the row of the word's vector (0 if it has none)."""
    def __init__(s, B, words=()): s.B, s.id, s.f, s.row = B, {}, [[0] * (NF + 1)], {w: i + 1 for i, w in enumerate(words)}
    def enc(s, texts):
        X = np.zeros((len(texts), L), np.int64)
        for i, t in enumerate(texts):
            for j, w in enumerate(norm(t)[:L]):
                if w not in s.id: s.id[w] = len(s.f); f = feats(w, s.B); s.f.append(f + [0] * (NF - len(f)) + [s.row.get(w, 0)])
                X[i, j] = s.id[w]
        return X


class Windhover(nn.Module):
    def __init__(s, B=8192, d=32, h=64, pool='rule', vec=None):
        super().__init__(); s.B, s.d, s.h, s.pool = B, d, h, pool; nc = len(CARDS) - 1; ns = len(SLOTS)
        s.emb = nn.Embedding(B + 1, d, padding_idx=0); nn.init.normal_(s.emb.weight, 0, .3); s.emb.weight.data[0] = 0
        s.A = nn.ParameterList([nn.Parameter(torch.randn(n, d, h) / math.sqrt(d)) for n in range(1, NG + 1)]); s.b = nn.Parameter(torch.zeros(NG, h))
        s.card = nn.Parameter(torch.randn(h, nc) * .2); s.slot = nn.Parameter(torch.randn(h, ns) * .2); s.cb = nn.Parameter(torch.full((NG, nc), BIAS)); s.sb = nn.Parameter(torch.full((NG, ns), BIAS))
        s.register_buffer('vec', None if vec is None else torch.cat([torch.zeros(1, vec.shape[1]), torch.as_tensor(vec)]))
        if vec is not None: s.P = nn.Parameter(torch.randn(vec.shape[1], d) * .3)       # fixed word vectors, a learned map into our space

    def forward(s, f, drop=0.):
        """f: batch x words x features -> evidence against each answer (batch x 64)"""
        v, f = f[..., NF], f[..., :NF]; on = f > 0; w = on[..., 0]; keep = 1.
        if drop and s.training:
            on = on & ((torch.rand(f.shape) > drop) | (torch.arange(f.shape[-1]) == 1))
            if s.vec is not None: u = torch.rand(v.shape); on = on & ~((u < WD) & (v > 0))[..., None]; keep = (u < .95)[..., None]     # now and then a word is only its vector, or only its letters
        E = (s.emb(f) * on[..., None]).sum(2) / on.sum(2, keepdim=True).clamp(min=1).sqrt()
        if s.vec is not None: E = E + (s.vec[v] @ s.P) * keep
        T = f.shape[1]; C, Z, M, H = [], [], [], []
        for n in range(1, NG + 1):
            if T < n: break
            h = F.gelu(s.b[n - 1] + sum(E[:, j:T - n + 1 + j] @ s.A[n - 1][j] for j in range(n))); M.append(w[:, n - 1:]); H.append(h)       # a phrase counts only if all its words exist
            if s.pool != 'mean': C.append(F.softplus(h @ s.card + s.cb[n - 1])); Z.append(F.softplus(h @ s.slot + s.sb[n - 1]))
        M = torch.cat(M, 1)[..., None]
        if s.pool == 'mean': p = (torch.cat(H, 1) * M).sum(1) / M.sum(1).clamp(min=1); c, z = F.softplus(4 * (p @ s.card) + s.cb[0] - BIAS), F.softplus(4 * (p @ s.slot) + s.sb[0] - BIAS)
        elif s.pool == 'max': c, z = (torch.cat(C, 1) * M).amax(1), (torch.cat(Z, 1) * M).amax(1)
        else: c, z = (torch.cat(C, 1) * M).sum(1), (torch.cat(Z, 1) * M).sum(1)
        return c[:, AC] + F.pad(z, (0, 1))[:, AS]


def right(card, slot, want_card, want_slot):
    """The card shown holds the answer: the exact card, or the card with every value of the slot asked about."""
    return (card, slot) == (want_card, want_slot) or WHOLE.get(want_card) == card


def score(ev):
    S = torch.exp(-ev); no = torch.log1p(-S.clamp(max=1 - 1e-5)); return S, torch.exp(-ev + no @ RIVAL), no


def pick(ev):
    """Best answer, preferring one value over the card that holds them all when both survive."""
    S, q, _ = score(ev); s, a = q.max(-1); s2, a2 = torch.where(UP >= 0, q, torch.zeros_like(q)).max(-1); use = s2 >= .5
    return torch.where(use, s2, s), torch.where(use, a2, a), S.amax(-1)


@torch.no_grad()
def run(m, voc, texts, bs=1024, veto=2):
    m.eval(); X = voc.enc(texts); T = torch.tensor(voc.f); out = []
    for i in range(0, len(X), bs):
        x = torch.tensor(X[i:i + bs]); n = max(NG, int((x > 0).sum(1).max())); out.append([y.numpy() for y in pick(m(T[x[:, :n]]))])
    s, a, top = (np.concatenate(z) for z in zip(*out)); s = np.where([len(norm(t)) > L or (veto and any(q.search(t.replace('’', "'").replace("'", '')) for q in (VETO, COACH)[:veto])) for t in texts], 0, s)
    return {'score': s, 'open': top, 'key': s / np.maximum(top, 1e-9), 'card': [ANS[i][0] for i in a], 'slot': [ANS[i][1] for i in a]}


def train(D, pool='rule', B=8192, d=32, h=64, epochs=6, seed=0, tag=None, lr=3e-3, bs=512, ema=0., vec=False, log=print):
    torch.manual_seed(seed); rng = np.random.default_rng(seed); rows = json.load(open(f'{D}/intent/train.json')); nv = 6000
    V = np.load(f'{D}/intent/vectors.npz') if vec else None; words = V['words'].tolist() if vec else []; voc = Vocab(B, words); X = voc.enc([x[0] for x in rows]); T = torch.tensor(voc.f); X = torch.tensor(X); ln = (X > 0).sum(1)
    y = torch.tensor([float(x[1]) for x in rows]); a = torch.tensor([AI[(x[2], x[3])] if x[1] else 0 for x in rows])
    m = Windhover(B, d, h, pool, V['x'] if vec else None); opt = torch.optim.AdamW(m.parameters(), lr=lr, weight_decay=1e-4); tr = np.arange(nv, len(rows)); steps = epochs * (len(tr) // bs + 1); k = 0; e = 1e-5; avg = {n: p.detach().clone() for n, p in m.named_parameters()}
    for ep in range(epochs):
        m.train(); t0 = time.time(); tot = 0; rng.shuffle(tr); P = [tr[i:i + bs * 20][np.argsort(ln[tr[i:i + bs * 20]].numpy())] for i in range(0, len(tr), bs * 20)]; B_ = [p[i:i + bs] for p in P for i in range(0, len(p), bs)]
        for j in rng.permutation(len(B_)):
            i = torch.tensor(B_[j]); x = X[i]; n = max(NG, int(ln[i].max())); ev = m(T[x[:, :n]], drop=.1); S, q, no = score(ev); yy = y[i]; t = a[i]
            la = ev.gather(1, t[:, None])[:, 0] - (no * RIVAL[t]).sum(1)                                  # an answer: it survives and no rival does
            lh = -torch.log1p(-q.amax(1).clamp(max=1 - e)) - HW * no.sum(1); loss = (yy * la + (1 - yy) * lh).mean()     # a hand-off: nothing stands alone, best if nothing survives
            for gr in opt.param_groups: gr['lr'] = lr * min(1, k / 100) * max(.02, 1 - k / (steps * 1.02))
            opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(m.parameters(), 1.); opt.step(); tot += loss.item(); k += 1
            if ema:
                with torch.no_grad(): w = min(ema, k / (k + 10)); [avg[n].mul_(w).add_(p, alpha=1 - w) for n, p in m.named_parameters()]
        if ema and ep == epochs - 1: m.load_state_dict(avg, strict=False)
        r = run(m, voc, [x[0] for x in rows[:nv]]); yv = y[:nv].numpy(); ok = np.array([right(a_, p, b[2], b[3]) for a_, p, b in zip(r['card'], r['slot'], rows[:nv])])
        o = np.argsort(-r['score'], kind='stable'); bad = ~((yv[o] == 1) & ok[o]); cum = np.cumsum(bad) / np.arange(1, nv + 1); cov = (~bad[:np.where(cum <= .01)[0].max() + 1]).sum() / yv.sum() if (cum <= .01).any() else 0
        log(f'{tag or pool} ep{ep} loss {tot / len(B_):.4f} val: answerable covered at 1% error {100 * cov:.1f}% card holds the answer {100 * ok[yv == 1].mean():.1f}% {time.time() - t0:.0f}s', flush=True)
    if tag: torch.save({'sd': m.state_dict(), 'cfg': (B, d, h, pool), 'words': words}, f'{D}/runs/{tag}.pt')
    return m, voc


def load(D, tag): z = torch.load(f'{D}/runs/{tag}.pt'); w = z.get('words') or []; m = Windhover(*z['cfg'], z['sd']['vec'][1:] if w else None); m.load_state_dict(z['sd']); return m, Vocab(z['cfg'][0], w)


if __name__ == '__main__':
    g = lambda k, v: type(v)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else v; torch.set_num_threads(g('--threads', 3))
    HW = g('--hw', .1); BIAS = g('--bias', -2.5); WD = g('--wd', .25)
    m, _ = train(sys.argv[1], g('--pool', 'rule'), g('--buckets', 8192), g('--dim', 32), g('--hidden', 64), g('--epochs', 6), g('--seed', 0), g('--tag', 'wh'), g('--lr', 2e-3), ema=g('--ema', 0.), vec='--vec' in sys.argv)
    print('weights', sum(p.numel() for p in m.parameters()))
