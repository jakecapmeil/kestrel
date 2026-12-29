"""Download what section 8 needs from GoldenCheetah OpenData (osf.io/6hfpz, CC0): every athlete's activity summaries, no position data.
  python3 scan_gc.py <data dir> [seconds between athletes, default 1] [stop after this many]
Each athlete is one zip. Only its end and the summary file inside it are read, with range requests, and a run keeps its metrics without the cycling ones.
One request to OSF per athlete, no faster than the pace given, and every "too many requests" is waited out for as long as OSF asks. It picks up where it stopped.
The first 125 athletes we read (sealed_gc/first_pass.txt) were seen before the split was fixed, so they go to scan.jsonl.gz and only ever to development.
We stopped after 5,991 more of the 6,600 or so files, in the order below, so a full download gives somewhat more runners than the paper has."""
import gzip, json, os, random, struct, sys, threading, time, urllib.error, urllib.request, zlib
from concurrent.futures import ThreadPoolExecutor
LIST = 'https://files.osf.io/v1/resources/6hfpz/providers/osfstorage/'; AGENT = {'User-Agent': 'research-reader/1.0'}
DROP = ('power', 'watt', 'wpk', 'skiba', 'coggan', 'coggam', 'wtime', 'wwork', 'wcp', 'percent_in', 'time_in_zone_P', 'time_in_zone_L', 'left_right', 'swim', 'kcal', 'compat', 'tiss', 'govss_', 'skill', 'vam', 'torque', 'pedal', 'pco')


class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a): return None


ask = urllib.request.build_opener(Stay)


def link(x):
    """OSF answers with the address in storage; nothing is downloaded through OSF itself."""
    while True:
        try: ask.open(urllib.request.Request(x['links']['download'], headers=AGENT), timeout=60).close(); raise IOError('no redirect')
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307): return e.headers['Location']
            if e.code != 429: raise
            w = float(e.headers.get('Retry-After') or 300); print(f'asked to wait {w:.0f}s', flush=True); time.sleep(w)


def get(u, a, b, tries=6):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={**AGENT, 'Range': f'bytes={a}-{b}'}), timeout=60) as r: x = r.read() if r.status == 206 else b''
            if len(x) == b - a + 1: return x
        except urllib.error.HTTPError as e:
            if e.code in (403, 404, 410): raise
            time.sleep(min(60, float(e.headers.get('Retry-After') or 2 ** (k + 1))))
        except Exception: time.sleep(2 ** k)
    raise IOError('gave up')


def entries(u, size):
    """The files in a zip, from its last 64 KB."""
    n = min(size, 65536); t = get(u, size - n, size - 1); i = t.rfind(b'PK\x05\x06'); s = size - n
    if i < 0: raise ValueError('no end record')
    cnt, cs, co = struct.unpack('<HII', t[i + 10:i + 20])
    if co == 0xffffffff or cnt == 0xffff: raise ValueError('zip64')
    cd = t[co - s:co - s + cs] if co >= s else get(u, co, co + cs - 1); out = []; p = 0
    while p + 46 <= len(cd) and cd[p:p + 4] == b'PK\x01\x02':
        how, = struct.unpack('<H', cd[p + 10:p + 12]); csz, usz = struct.unpack('<II', cd[p + 20:p + 28]); nl, xl, cl = struct.unpack('<HHH', cd[p + 28:p + 34]); at, = struct.unpack('<I', cd[p + 42:p + 46])
        out.append((cd[p + 46:p + 46 + nl].decode('utf8', 'replace'), how, csz, usz, at)); p += 46 + nl + xl + cl
    return out


def read(u, e, size, cap=200_000_000):
    name, how, csz, usz, at = e
    if usz > cap: raise ValueError('too big')
    x = get(u, at, min(size - 1, at + 30 + len(name.encode()) + 512 + csz)); nl, xl = struct.unpack('<HH', x[26:30]); d = x[30 + nl + xl:30 + nl + xl + csz]
    if len(d) < csz: d = get(u, at + 30 + nl + xl, at + 30 + nl + xl + csz - 1)
    return zlib.decompressobj(-15).decompress(d, cap) if how == 8 else d


def athlete(x, u):
    size = x['attributes']['size']; js = [k for k in entries(u, size) if k[0].endswith('.json')]
    if not js: raise ValueError('no summary')
    j = json.loads(read(u, js[0], size)); runs, other = [], []
    for r in j.get('RIDES') or []:
        m = r.get('METRICS') or {}; sp = str(r.get('sport')); one = lambda k: m.get(k)[0] if isinstance(m.get(k), list) else m.get(k)
        if 'run' in sp.lower(): runs.append({'d': r.get('date'), 'k': r.get('data'), 's': sp, 'm': {k: v for k, v in m.items() if not any(q in k for q in DROP)}})
        else: other.append([r.get('date'), sp, one('workout_time'), one('average_hr')])
    return {'id': x['id'], 'size': size, 'a': j.get('ATHLETE'), 'runs': runs, 'other': other if runs else len(other)}


if __name__ == '__main__':
    G = os.path.join(sys.argv[1], 'gc'); os.makedirs(G, exist_ok=True); pace = float(sys.argv[2]) if len(sys.argv) > 2 else 1.; most = int(sys.argv[3]) if len(sys.argv) > 3 else None; L = threading.Lock(); n = [0, 0, 0]
    if not os.path.exists(f'{G}/list.json'):
        with urllib.request.urlopen(urllib.request.Request(LIST, headers=AGENT), timeout=120) as r: x = r.read()
        json.loads(x)['data']; open(f'{G}/list.json', 'wb').write(x)
    done = set(open(f'{G}/scan_done.txt').read().split()) if os.path.exists(f'{G}/scan_done.txt') else set(); first = set(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sealed_gc/first_pass.txt')).read().split())
    F = [x for x in json.load(open(f'{G}/list.json'))['data'] if x['attributes']['name'].endswith('.zip') and x['id'] not in done]
    random.Random(5).shuffle(F); F.sort(key=lambda x: not 2e6 <= x['attributes']['size'] <= 1.5e8)        # athletes with some history first

    def one(x, u):
        try:
            a = athlete(x, u); o = json.dumps(a) + '\n'
            with L:
                with gzip.open(f"{G}/{'scan' if x['id'] in first else 'scan2'}.jsonl.gz", 'at', compresslevel=5) as f: f.write(o)
                open(f'{G}/scan_done.txt', 'a').write(x['id'] + '\n'); n[0] += 1; n[1] += bool(a['runs'])
                if n[0] % 50 == 0: print(f'{n[0]} athletes, {n[1]} with runs, {n[2]} failed', flush=True)
        except Exception as e:
            with L: n[2] += 1; open(f'{G}/scan_bad.txt', 'a').write(f"{x['id']} {type(e).__name__} {str(e)[:80]}\n")

    with ThreadPoolExecutor(6) as ex:
        for x in F[:most]:
            t = time.time()
            try: ex.submit(one, x, link(x))
            except Exception as e: n[2] += 1; print('skipped', x['id'], str(e)[:80], flush=True)
            time.sleep(max(0, pace - (time.time() - t)))
    print(f'finished: {n[0]} athletes, {n[1]} with runs, {n[2]} failed')
