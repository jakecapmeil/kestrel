"""Reads a Garmin .fit file: one row a second and the laps. Position is skipped, never read into memory.
  records(path) -> dict of arrays: t (s since the first record), dist (m), v (m/s), hr, cad (steps/min), alt (m), temp (C), gct (ms), step (m)"""
import gzip, struct
import numpy as np
FMT = {0: 'B', 1: 'b', 2: 'B', 131: 'h', 132: 'H', 133: 'i', 134: 'I', 7: 's', 136: 'f', 137: 'd', 10: 'B', 139: 'H', 140: 'I', 13: 'B', 142: 'q', 143: 'Q', 144: 'Q'}
BAD = {'B': 0xFF, 'b': 0x7F, 'h': 0x7FFF, 'H': 0xFFFF, 'i': 0x7FFFFFFF, 'I': 0xFFFFFFFF, 'q': 2 ** 63 - 1, 'Q': 2 ** 64 - 1}
REC = {253: ('ts', 1, 0), 2: ('alt', 5, 500), 78: ('alt', 5, 500), 3: ('hr', 1, 0), 4: ('cad', 1, 0), 53: ('fcad', 128, 0), 5: ('dist', 100, 0), 6: ('v', 1000, 0), 73: ('v', 1000, 0), 13: ('temp', 1, 0), 41: ('gct', 10, 0), 85: ('step', 10000, 0)}
LAP = {253: ('ts', 1, 0), 2: ('start', 1, 0), 7: ('elapsed', 1000, 0), 8: ('timer', 1000, 0), 9: ('dist', 100, 0), 15: ('hr', 1, 0), 16: ('hrmax', 1, 0), 17: ('cad', 1, 0), 23: ('intensity', 1, 0)}
SES = {5: ('sport', 1, 0), 6: ('sub', 1, 0), 2: ('start', 1, 0)}


def messages(b):
    hs = b[0]; end = hs + struct.unpack('<I', b[4:8])[0]; p = hs; defs = {}; last = 0
    while p < end:
        h = b[p]; p += 1
        if h & 0x80: lt, ts = (h >> 5) & 3, h & 31; last += (ts - (last & 31)) & 31; comp = last
        else:
            lt, comp = h & 15, None
            if h & 0x40:
                e = '>' if b[p + 1] else '<'; g, = struct.unpack(e + 'H', b[p + 2:p + 4]); n = b[p + 4]; p += 5
                F = [tuple(b[p + 3 * i:p + 3 * i + 3]) for i in range(n)]; p += 3 * n; dv = 0
                if h & 0x20: k = b[p]; dv = sum(b[p + 1 + 3 * i + 1] for i in range(k)); p += 1 + 3 * k
                defs[lt] = (e, g, F, dv); continue
        e, g, F, dv = defs[lt]; out = {}; want = {20: REC, 19: LAP, 18: SES}.get(g)
        for num, size, base in F:
            raw = b[p:p + size]; p += size; c = FMT.get(base, 'B')
            if num != 253 and (want is None or num not in want): continue
            if c == 's' or struct.calcsize(c) != size: continue
            x, = struct.unpack(e + c, raw)
            if c in BAD and x == BAD[c]: continue
            if num == 253: last = x
            if want and num in want: k, sc, of = want[num]; out[k] = x / sc - of
        p += dv
        if comp is not None: out.setdefault('ts', comp)
        if want: yield g, out


def read(path):
    b = (gzip.open if str(path).endswith('.gz') else open)(path, 'rb').read(); R, L, S = [], [], {}
    for g, m in messages(b): (R if g == 20 else L).append(m) if g != 18 else S.update(m)
    if not R: return None, L, S
    t0 = R[0]['ts']; o = {'t': np.array([r['ts'] - t0 for r in R])}
    for k in ('dist', 'v', 'hr', 'cad', 'fcad', 'alt', 'temp', 'gct', 'step'): o[k] = np.array([r.get(k, np.nan) for r in R], float)
    o['cad'] = 2 * (o['cad'] + np.nan_to_num(o.pop('fcad'))); o['t0'] = t0 + 631065600; return o, L, S
