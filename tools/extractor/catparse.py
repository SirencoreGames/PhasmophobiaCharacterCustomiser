"""Structured parser for Phasmophobia cosmetic definition records (sharedassets0.assets).

IL2CPP builds ship without type trees, so records are decoded from their serialised byte
stream: aligned int32 values and length-prefixed strings. Layout established from the
game data (see docs/ASSET_REPORT.md):

  header strings (name, icon path, localisation keys) . item guid . 8-byte slot mask .
  option count N, then N x {
      [hair only: scalp material name] . 16 zero bytes . option guid . 0 . RGBA swatch .
      renderer count R, then R x { slot count K, K material names } }
  then per-category trailers: prefab variants as (key, path) pairs, socket names, etc.
"""
import re, struct

GUID = re.compile(rb'(\x20\x00\x00\x00[0-9a-f]{32}|\x24\x00\x00\x00[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')


def dash(g):
    g = g.replace('-', '')
    return f'{g[:8]}-{g[8:12]}-{g[12:16]}-{g[16:20]}-{g[20:]}'


def tokens(b, start=0):
    """Decode a byte range as aligned int32s and length-prefixed ASCII strings (len >= 3)."""
    i, out = start, []
    while i + 4 <= len(b):
        L = struct.unpack_from('<i', b, i)[0]
        s = b[i + 4:i + 4 + L] if 3 <= L < 200 else b''
        if s and len(s) == L and all(32 <= c < 127 for c in s):
            out.append(('s', s.decode(), i)); i = (i + 4 + L + 3) & ~3
        else:
            f = struct.unpack_from('<f', b, i)[0]
            out.append(('i', L, i) if abs(L) < 1_000_000 else ('f', f, i)); i += 4
    return out


def parse_record(b):
    n = struct.unpack_from('<i', b, 28)[0]
    if not 0 < n < 200:
        return None
    name = b[32:32 + n].decode('utf8', 'replace')
    gm = GUID.search(b)
    if not gm or gm.end() + 8 > len(b):
        return None
    mask = struct.unpack_from('<Q', b, gm.end())[0]
    if mask == 0:
        return None
    head = [t[1] for t in tokens(b[:gm.start()], 32 + n) if t[0] == 's']
    rec = dict(id=name, guid=dash(gm.group(1)[4:].decode()), slots=[i for i in range(64) if mask >> i & 1],
               header=head, options=[], trailer=[])
    toks = tokens(b, gm.end() + 8)
    # option guids are 32/36-char hex strings
    idx = [k for k, t in enumerate(toks) if t[0] == 's' and re.fullmatch(r'[0-9a-f]{32}|[0-9a-f-]{36}', t[1])]
    for j, k in enumerate(idx):
        pre = [t[1] for t in toks[(idx[j - 1] + 1 if j else 0):k] if t[0] == 's']
        o = dict(guid=dash(toks[k][1]), pre=pre[-1:] if pre else [])
        p = k + 1
        if p < len(toks) and toks[p][0] == 'i':
            p += 1  # 4-byte empty field
        rgba = []
        while p < len(toks) and len(rgba) < 4 and toks[p][0] in ('f', 'i'):
            v = toks[p][1]
            rgba.append(float(v) if toks[p][0] == 'f' else float(v))
            p += 1
        o['rgba'] = [round(x, 4) for x in rgba]
        rend = []
        if p < len(toks) and toks[p][0] == 'i' and 0 <= toks[p][1] <= 16:
            R = toks[p][1]; p += 1
            for _ in range(R):
                if p >= len(toks) or toks[p][0] != 'i':
                    break
                K = toks[p][1]; p += 1
                mats = []
                for _ in range(K):
                    if p < len(toks) and toks[p][0] == 's':
                        mats.append(toks[p][1]); p += 1
                    else:
                        mats.append(None)
                rend.append(mats)
        o['renderers'] = rend
        o['end'] = p
        rec['options'].append(o)
    last = rec['options'][-1]['end'] if rec['options'] else 0
    rec['trailer'] = [t[1] for t in toks[last:]]
    for o in rec['options']:
        o.pop('end', None)
    return rec


def variants(trailer):
    """(key, path) pairs from a trailer like [0, 2, 0, 'Rig/A', 1, 'Rig/B', ...]."""
    out, strs = [], []
    for k in range(len(trailer) - 1):
        a, b_ = trailer[k], trailer[k + 1]
        if isinstance(a, int) and isinstance(b_, str):
            out.append((a, b_))
    return out


def classify(rec):
    s = set(rec['slots'])
    if 0 in s: return 'character'
    if s & {33}: return 'legs'
    if s & {34}: return 'arms'
    if s & {2}: return 'hair'
    if s & {35}: return 'facialhair'
    if s & {25, 26, 27, 28, 32}: return 'clothing'
    return 'accessory'


def structure(rec):
    """Category-specific interpretation used by the extractor and the app catalogue."""
    kind = classify(rec)
    tr = rec['trailer']; strs = [t for t in tr if isinstance(t, str)]
    out = dict(kind=kind)
    if kind == 'character':
        mats = [h for h in rec['header'] if h.startswith(('M_', 'Materials/'))] + [t for t in strs if t.startswith(('M_', 'Materials/'))]
        allm = [x for o in rec['options'] for r in o['renderers'] for x in r if x] or mats
        out['head'] = (strs or rec['header'])[-1]
    elif kind in ('arms', 'legs'):
        out['sections'] = [t for t in strs if '/' in t]
    elif kind == 'hair':
        gos = [t for t in strs if not t.startswith('M_')]
        out['prefabs'] = list(dict.fromkeys(gos))
    elif kind == 'facialhair':
        out['prefabs'] = [t for t in strs if t.startswith('Rig/')]
    else:
        out['variants'] = variants(tr)
        out['extra'] = [t for t in strs if t not in [v[1] for v in out['variants']]]
    return out
