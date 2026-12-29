"""Speculative decoding for the coach on a laptop: guess K tokens, check them all in one pass of the big model, keep the ones it agrees with.
  python3 spec.py <prompts.json> <models dir> <out.json> [--n 96] [--k 5] [--cases 24]
The loop is standard (Leviathan et al. 2023; prompt lookup, Saxena 2023) and already exists in mlx-lm. What is measured here is where the guesses come from:
  model    Qwen3-0.6B guesses for Qwen3-4B
  lookup   the last few tokens are looked up in the prompt (the runner's own data) and what followed them is the guess
  cards    the same lookup, over the sentences Kestrel's cards already wrote for this runner and the answer's fixed JSON shape, then the prompt
Every run is greedy, so the text should equal plain decoding token for token; any difference is counted, with how close the two words were.
stock is mlx-lm's own loop, the time to beat. Run it on an idle machine; the passes do not depend on that, the seconds do."""
import argparse, json, time
import mlx.core as mx
from mlx_lm import load
from mlx_lm.generate import generate_step
from mlx_lm.models.cache import make_prompt_cache, trim_prompt_cache

a = argparse.ArgumentParser(); a.add_argument('prompts'); a.add_argument('models'); a.add_argument('out'); a.add_argument('--n', type=int, default=96); a.add_argument('--k', default='5'); a.add_argument('--cases', type=int, default=24); a.add_argument('--from', dest='start', type=int, default=0); a.add_argument('--methods', default='plain,stock,model,lookup,cards'); a = a.parse_args()
big, tok = load(f'{a.models}/Qwen3-4B-4bit'); small = load(f'{a.models}/Qwen3-0.6B-4bit')[0] if 'model' in a.methods else None; eos = set(tok.eos_token_ids)


def prefill(m, ids, c=None, seen=()):
    """Read the prompt, keeping whatever an earlier prompt already left in the cache (the coach's instructions are the same every time)."""
    same = next((i for i, (x, y) in enumerate(zip(ids, seen)) if x != y), min(len(ids), len(seen))) if c else 0
    same = min(same, len(ids) - 1); c = c or make_prompt_cache(m)
    if c[0].offset > same: trim_prompt_cache(c, c[0].offset - same)
    for i in range(same, len(ids) - 1, 512): m(mx.array(ids[i:min(i + 512, len(ids) - 1)])[None], cache=c); mx.eval([x.state for x in c])
    return c


def top(m, ids, c): r = mx.argmax(m(mx.array(ids)[None], cache=c)[0], -1); mx.eval(r); return r.tolist()


def near_tie(ids, ref, o, d, c):
    """How far apart the big model scored the two words where a run first differed from plain decoding (in logits; 0 is a tie).
    A quantised model's sums depend a little on how many tokens go through together, so an exact tie can fall either way."""
    x = big(mx.array([ids[-1]] + ref[:d])[None], cache=c)[0, -1]; g = abs((x[ref[d]] - x[o[d]]).item()); trim_prompt_cache(c, d + 1); return round(g, 4)


def index(ids, n=3):
    d = {}
    for g in range(n, 0, -1):
        for i in range(len(ids) - g): d[(g, *ids[i:i + g])] = i + g          # the last place it was seen wins
    return d


def find(corpora, out, k, n=3):
    for g in range(n, 0, -1):
        if g == 1: break                                                    # one token alone is a coin toss
        if len(out) < g: continue
        for ids, d in corpora:
            i = d.get((g, *out[-g:]))
            if i is not None: return ids[i:i + k]
    return []


def decode(ids, cb, cs, n, k, corpora=None):
    """Greedy decoding; with cs a draft model, with corpora a lookup, with neither plain. -> tokens, seconds, passes, guesses offered, guesses kept"""
    out, last, passes, off, kept = [], ids[-1], 0, 0, 0; hist = ids[-8:]; behind = [ids[-1]]; t0 = time.perf_counter()
    while len(out) < n:
        if cs is not None:
            g = []; feed = behind
            for _ in range(k): g.append(top(small, feed, cs)[-1]); feed = [g[-1]]
        else: g = find(corpora, hist + out, k) if corpora else []
        r = top(big, [last] + g, cb); passes += 1; m = 0
        while m < len(g) and g[m] == r[m]: m += 1                            # check them one by one
        new = r[:m + 1]; off += len(g); kept += m
        if len(g) - m: trim_prompt_cache(cb, len(g) - m)
        if cs is not None:                                                  # the small model has read `behind` and all but the last guess
            if m == k: behind = [g[-1], new[-1]]
            else: trim_prompt_cache(cs, k - 1 - m); behind = [new[-1]]
        out += new; last = new[-1]
        if eos & set(new): out = out[:next(i for i, x in enumerate(out) if x in eos) + 1]; break
    return out[:n], time.perf_counter() - t0, passes, off, kept


def stock(ids, cb, n):
    """mlx-lm's own greedy loop, which starts the next pass before the last word is read back: the honest time to beat."""
    t0 = time.perf_counter(); o = []
    for t, _ in generate_step(mx.array([ids[-1]]), big, max_tokens=n, prompt_cache=cb):
        o.append(int(t))
        if o[-1] in eos: break
    return o, time.perf_counter() - t0, len(o), 0, 0


R = json.load(open(a.prompts))[a.start:a.start + a.cases]; res = []; cb = cs = None; seen = []; K = [int(x) for x in a.k.split(',')]
runs = [(me, k) for me in a.methods.split(',') for k in ([0] if me in ('plain', 'stock') else K)]
for num, q in enumerate(R):
    ask = q['prompt'] + '\n\nReply with one JSON object only, no other text. "answer" is your reply to the runner. Leave out keys that do not apply. Keys: ' + ', '.join(q['keys'])
    ids = list(tok.apply_chat_template([{'role': 'system', 'content': q['system']}, {'role': 'user', 'content': ask}], add_generation_prompt=True, enable_thinking=False)); t0 = time.perf_counter(); cb = prefill(big, ids, cb, seen); pre = time.perf_counter() - t0
    t0 = time.perf_counter(); cs = prefill(small, ids, cs, seen) if small else None; pres = time.perf_counter() - t0; seen = ids[:-1]
    base = cb[0].offset; pl = (ids, index(ids)); shape = tok.encode('{"answer": "' + ' '.join(q['cards']) + '"}'); cd = (shape, index(shape)); row = {'id': q['id'], 'prompt_tokens': len(ids), 'read': round(pre, 2), 'small_read': round(pres, 2)}; out = {}
    def go(me, k, n=a.n):
        r = stock(ids, cb, n) if me == 'stock' else decode(ids, cb, cs if me == 'model' else None, n, k, {'lookup': [pl], 'cards': [cd, pl]}.get(me))
        trim_prompt_cache(cb, cb[0].offset - base)
        if small: trim_prompt_cache(cs, cs[0].offset - base)
        return r
    if num == 0: [go(me, k, 12) for me, k in runs]                          # warm up: the first passes compile
    for me, k in runs[num % len(runs):] + runs[:num % len(runs)]: out[me, k] = go(me, k)      # a new order each time, so heat and other programs favour nobody
    ref = out['plain', 0][0]; row['text'] = tok.decode(ref)
    for me, k in runs:
        o, t, p, off, kept = out[me, k]; v = row[f'{me}{k or ""}'] = dict(tokens=len(o), sec=round(t, 3), passes=p, offered=off, kept=kept, same=o == ref, first_diff=None, gap=None)
        if o != ref:
            d = next((i for i, (x, y) in enumerate(zip(o, ref)) if x != y), None)
            if d is not None: v.update(first_diff=d, gap=near_tie(ids, ref, o, d, cb))
    res.append(row); print(row['id'], len(ids), f'{pre:.1f}s read', {m: (round(v['tokens'] / v['sec'], 1), round(v['tokens'] / v['passes'], 2), v['same']) for m, v in row.items() if isinstance(v, dict)}, flush=True); json.dump(res, open(a.out, 'w'), indent=1)
med = lambda x: sorted(x)[len(x) // 2]
for me, k in runs:
    n = f'{me}{k or ""}'; v = [r[n] for r in res]; sec = [x['sec'] + (r['small_read'] if me == 'model' else 0) for x, r in zip(v, res)]     # the small model has to read the prompt too
    T = sum(x['tokens'] for x in v)
    print(f"{n:9s} words per pass {T / sum(x['passes'] for x in v):.2f}  guesses kept {100 * sum(x['kept'] for x in v) / max(1, sum(x['offered'] for x in v)):.0f}%  {T / sum(sec):.1f} tokens/s  median speed against stock x{med([x['tokens'] / t / (r['stock']['tokens'] / r['stock']['sec']) for x, t, r in zip(v, sec, res)]):.2f}  differs from plain in {sum(not x['same'] for x in v)} of {len(v)}, largest gap {max([x['gap'] or 0 for x in v])}")
