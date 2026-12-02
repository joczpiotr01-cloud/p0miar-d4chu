"""Serwer pomiaru dachów: obrys z ewidencji (EGiB) + chmura punktów LiDAR (GUGiK) -> roofer -> połacie, linie, elewacje."""
import json, math, os, pathlib, re, subprocess, tempfile, time
import numpy as np, requests, laspy
from shapely.geometry import Polygon, Point, box as sbox
from shapely.ops import unary_union
try:
    from scipy import ndimage  # wykrywanie wiat/dobudówek; bez niego serwer działa, tylko bez tej funkcji
except ImportError:
    ndimage = None
from fastapi import FastAPI, HTTPException, Header
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

CACHE = pathlib.Path(os.environ.get('CACHE', '/data/cache')); CACHE.mkdir(parents=True, exist_ok=True)
TOKEN = os.environ.get('API_TOKEN', '')
ROOFER = os.environ.get('ROOFER', 'roofer')
GEO = 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/'
EGIB = GEO + 'EGIB/WFS/UslugaZbiorcza'
LIDAR_SETS = [('EVRF2007', GEO + 'DanePomiaroweLidarEVRF2007/WFS/Skorowidze'), ('KRON86', GEO + 'DanePomiaroweLidarKRON86/WFS/Skorowidze')]
UA = {'User-Agent': 'pomiar-dachu/1.0'}
RODZAJ = {'m': 'mieszkalny', 'g': 'gospodarczy', 't': 'garaż / transportu', 'h': 'handlowo-usługowy', 'b': 'biurowy', 'p': 'przemysłowy', 'i': 'inny niemieszkalny'}

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=['*'], allow_methods=['*'], allow_headers=['*'])

# ---------- układ 2180 ----------
_a, _f, _k0, _lon0, _FE, _FN = 6378137.0, 1 / 298.257222101, 0.9993, math.radians(19), 500000, -5300000
_n = _f / (2 - _f); _A = _a / (1 + _n) * (1 + _n ** 2 / 4 + _n ** 4 / 64)
_al = [_n / 2 - 2 * _n ** 2 / 3 + 5 * _n ** 3 / 16, 13 * _n ** 2 / 48 - 3 * _n ** 3 / 5, 61 * _n ** 3 / 240]
def to2180(lat, lon):
    phi, lam = math.radians(lat), math.radians(lon) - _lon0; c = 2 * math.sqrt(_n) / (1 + _n)
    t = math.sinh(math.atanh(math.sin(phi)) - c * math.atanh(c * math.sin(phi)))
    xi, eta = math.atan2(t, math.cos(lam)), math.atanh(math.sin(lam) / math.sqrt(1 + t * t))
    E = eta + sum(_al[j] * math.cos(2 * (j + 1) * xi) * math.sinh(2 * (j + 1) * eta) for j in range(3))
    N = xi + sum(_al[j] * math.sin(2 * (j + 1) * xi) * math.cosh(2 * (j + 1) * eta) for j in range(3))
    return _FE + _k0 * _A * E, _FN + _k0 * _A * N

# ---------- dane GUGiK ----------
def get(url, **kw):
    for i in range(3):
        try:
            r = requests.get(url, headers=UA, timeout=kw.pop('timeout', 60), **kw); r.raise_for_status(); return r
        except Exception as e:
            if i == 2: raise HTTPException(502, f'Serwer GUGiK nie odpowiada ({e.__class__.__name__}). Spróbuj za chwilę.')
            time.sleep(1.5)

def buildings(x, y, d=40):
    q = f'{EGIB}?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=ms:budynki&SRSNAME=EPSG:2180&BBOX={y-d},{x-d},{y+d},{x+d},urn:ogc:def:crs:EPSG::2180'
    out = []
    for ch in get(q).text.split('<ms:budynki')[1:]:
        pl = re.search(r'<gml:posList[^>]*>([^<]+)', ch)
        if not pl: continue
        v = [float(s) for s in pl.group(1).split()]
        pts = [(v[i + 1], v[i]) for i in range(0, len(v) - 1, 2)]
        if len(pts) < 4: continue
        bid = (re.search(r'<ms:ID_BUDYNKU>([^<]*)', ch) or [None, ''])[1]
        rodz = (re.search(r'<ms:RODZAJ>([^<]*)', ch) or [None, ''])[1]
        poly = Polygon(pts)
        if not poly.is_valid: poly = poly.buffer(0)
        out.append({'id': bid, 'rodzaj': RODZAJ.get(rodz, ''), 'poly': poly})
    return out

def lidar_sheets(poly):
    x0, y0, x1, y1 = poly.bounds
    for name, base in LIDAR_SETS:
        cap = get(base + '?SERVICE=WFS&REQUEST=GetCapabilities').text
        types = sorted(set(re.findall(r'<(?:wfs:)?Name>([^<]+)', cap)), reverse=True)  # najnowsze lata najpierw
        for t in types:
            txt = get(f'{base}?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES={t}&BBOX={y0-2},{x0-2},{y1+2},{x1+2},urn:ogc:def:crs:EPSG::2180').text
            feats = []
            for f in txt.split('<gugik:Skorowidz')[1:]:
                u = re.search(r'<gugik:url_do_pobrania>([^<]+)', f)
                if not u: continue
                g = lambda k: (re.search(f'<gugik:{k}>([^<]*)', f) or [None, ''])[1]
                feats.append({'url': u.group(1).strip(), 'rok': re.sub(r'\D', '', t)[-4:], 'gestosc': g('char_przestrz'), 'uklad': name})
            if feats: return feats
    return []

def download(url):
    p = CACHE / url.rsplit('/', 1)[-1]
    if p.exists() and p.stat().st_size > 1000: return p
    tmp = p.with_suffix('.part')
    with requests.get(url, headers=UA, stream=True, timeout=300) as r:
        r.raise_for_status()
        with open(tmp, 'wb') as f:
            for chunk in r.iter_content(1 << 20): f.write(chunk)
    tmp.rename(p); return p

def crop(paths, box, outdir):
    files = []
    for k, p in enumerate(paths):
        out = outdir / f'crop{k}.laz'; n = 0
        with laspy.open(p) as src, laspy.open(out, mode='w', header=src.header) as dst:
            for pts in src.chunk_iterator(2_000_000):
                m = (pts.x >= box[0]) & (pts.x <= box[2]) & (pts.y >= box[1]) & (pts.y <= box[3])
                if m.any(): dst.write_points(pts[m]); n += int(m.sum())
        if n: files.append(out)
        else: out.unlink(missing_ok=True)
    return files

def chimneys(files, faces, roofprint):
    """Kominy i inne elementy wystające ponad połać: punkty 0,4-4 m nad płaszczyzną dachu, zgrupowane w małe skupiska."""
    from shapely.geometry import Polygon as P2
    planes = []
    for f in faces:
        r = np.array(f['poly'])
        if len(r) < 3: continue
        A = np.c_[r[:, 0], r[:, 1], np.ones(len(r))]; coef = np.linalg.lstsq(A, r[:, 2], rcond=None)[0]
        planes.append((P2(r[:, :2]).buffer(0), coef))
    pts = []; inner = roofprint.buffer(-0.4)
    for fl in files:
        las = laspy.read(fl); xs, ys, zs = np.asarray(las.x), np.asarray(las.y), np.asarray(las.z); cl = np.asarray(las.classification)
        b = roofprint.bounds; sel = (xs > b[0]) & (xs < b[2]) & (ys > b[1]) & (ys < b[3]) & ~np.isin(cl, [3, 4, 5, 7])  # bez roślinności (drzewa nad dachem) i szumu
        for x, y, z in zip(xs[sel], ys[sel], zs[sel]):
            p = Point(x, y)
            if not inner.contains(p): continue  # przy krawędzi dachu to zwykle wyższa ściana sąsiada, nie komin
            for poly, c in planes:
                if poly.contains(p):
                    dz = z - (c[0] * x + c[1] * y + c[2])
                    if 0.4 < dz < 4: pts.append((x, y, dz, z - dz))
                    break
    if not pts: return []
    cell = 0.5; grid = {}
    for x, y, dz, zr in pts: grid.setdefault((int(x // cell), int(y // cell)), []).append((x, y, dz, zr))
    seen, out = set(), []
    for k in grid:
        if k in seen: continue
        comp, q = [], [k]; seen.add(k)
        while q:
            c = q.pop(); comp.append(c)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    n = (c[0] + dx, c[1] + dy)
                    if n in grid and n not in seen: seen.add(n); q.append(n)
        P = [p for c in comp for p in grid[c]]; area = len(comp) * cell * cell
        xs = [p[0] for p in P]; ys = [p[1] for p in P]
        if len(P) >= 3 and area <= 2.5 and max(xs) - min(xs) + cell <= 2.2 and max(ys) - min(ys) + cell <= 2.2:
            out.append({'x': float(np.mean(xs)), 'y': float(np.mean(ys)), 'w': float(max(xs) - min(xs) + cell), 'd': float(max(ys) - min(ys) + cell), 'h': float(max(p[2] for p in P)), 'z0': float(np.median([p[3] for p in P])), 'n': len(P)})
    return sorted(out, key=lambda c: -c['h'])[:8]

def overhang(files, poly):
    """Szacuje okap: jak daleko poza obrys ścian sięgają punkty dachu (klasa 6)."""
    ring = poly.buffer(1.4).difference(poly); d = []
    for f in files:
        las = laspy.read(f); m = np.asarray(las.classification) == 6
        xs, ys = np.asarray(las.x)[m], np.asarray(las.y)[m]
        b = ring.bounds; sel = (xs > b[0]) & (xs < b[2]) & (ys > b[1]) & (ys < b[3])
        for x, y in zip(xs[sel], ys[sel]):
            pt = Point(x, y)
            if ring.contains(pt): d.append(poly.exterior.distance(pt))
    if len(d) < 15: return 0.4
    return float(min(0.6, max(0.2, np.percentile(d, 50))))

# ---------- obiekty bez wpisu w ewidencji (wiaty, dobudówki) — obrys z punktów klasy 6 ----------
def lidar_objects(files, cx, cy, egib, r=25, cell=0.5):
    """Obiekty z punktów 'budynek' poza obrysami EGiB; dach dzielony tam, gdzie jest uskok wysokości."""
    X=[];Y=[];Z=[];C=[]
    for f in files:
        l=laspy.read(f); x=np.asarray(l.x); y=np.asarray(l.y); m=(abs(x-cx)<r)&(abs(y-cy)<r)
        X.append(x[m]);Y.append(y[m]);Z.append(np.asarray(l.z)[m]);C.append(np.asarray(l.classification)[m])
    x,y,z,c=map(np.concatenate,(X,Y,Z,C)); n=int(2*r/cell)
    i=np.clip(((x-(cx-r))/cell).astype(int),0,n-1); j=np.clip(((y-(cy-r))/cell).astype(int),0,n-1)
    g=c==2; dtm=np.full((n,n),np.nan); np.fmin.at(dtm,(i[g],j[g]),z[g]) if False else None
    dtm=np.full((n,n),np.inf); np.minimum.at(dtm,(i[g],j[g]),z[g]); dtm[np.isinf(dtm)]=np.nan
    if np.isnan(dtm).all(): return []
    idx=ndimage.distance_transform_edt(np.isnan(dtm),return_distances=False,return_indices=True); dtm=dtm[tuple(idx)]
    o=c==6; top=np.full((n,n),-np.inf); np.maximum.at(top,(i[o],j[o]),z[o])
    veg=np.zeros((n,n)); np.add.at(veg,(i[np.isin(c,[3,4,5])],j[np.isin(c,[3,4,5])]),1)
    cnt=np.zeros((n,n)); np.add.at(cnt,(i[o],j[o]),1)
    h=top-dtm; mask=(h>1.5)&(cnt>=1)
    ex=unary_union([p.buffer(0.7) for p in egib]) if egib else None
    if ex is not None:
        for a in range(n):
            for b in range(n):
                if mask[a,b] and ex.contains(Point(cx-r+(a+.5)*cell, cy-r+(b+.5)*cell)): mask[a,b]=False
    mask=ndimage.binary_opening(mask,iterations=1)
    for _ in range(2):  # wypełnij pojedyncze dziury (brak punktów), wysokość z sąsiadów
        fill=(~mask)&(ndimage.convolve(mask.astype(int),np.ones((3,3)),mode='constant')>=6)
        if not fill.any(): break
        tt=np.where(mask,top,np.nan); mx=ndimage.generic_filter(tt,np.nanmedian,size=3,mode='constant',cval=np.nan)
        top=np.where(fill,mx,top); mask=mask|fill
    lab=np.zeros((n,n),int); k=0
    for s0 in zip(*np.nonzero(mask)):
        if lab[s0]: continue
        k+=1; st=[s0]; lab[s0]=k
        while st:
            a,b=st.pop()
            for da,db in ((1,0),(-1,0),(0,1),(0,-1)):
                p=(a+da,b+db)
                if 0<=p[0]<n and 0<=p[1]<n and mask[p] and not lab[p] and abs(top[p]-top[a,b])<0.7: lab[p]=k; st.append(p)
    out=[]
    for q in range(1,k+1):
        cells=np.argwhere(lab==q)
        if len(cells)*cell*cell<6: continue
        poly=unary_union([sbox(cx-r+a*cell,cy-r+b*cell,cx-r+(a+1)*cell,cy-r+(b+1)*cell) for a,b in cells]).buffer(0.3,join_style=2).buffer(-0.3,join_style=2)
        if poly.geom_type!='Polygon': poly=max(poly.geoms,key=lambda p:p.area)
        poly=Polygon(poly.exterior)
        rr=poly.minimum_rotated_rectangle
        poly=rr if poly.area/rr.area>0.78 else poly.simplify(0.65)  # 0,65 m > schodek siatki 0,5 m
        out.append({'poly':poly,'h':float(np.median(h[lab==q])),'area':poly.area})
    return out

def find_unrecorded(x, y, blds):
    if ndimage is None: return None, None
    pt = Point(x, y); sheets = lidar_sheets(pt.buffer(25))
    if not sheets: return None, None
    paths = [download(s['url']) for s in sheets]
    with tempfile.TemporaryDirectory() as td:
        files = crop(paths, (x - 25, y - 25, x + 25, y + 25), pathlib.Path(td))
        if not files: return None, None
        objs = lidar_objects(files, x, y, [q['poly'] for q in blds])
    objs = [o for o in objs if o['poly'].distance(pt) < 1.0]
    if not objs: return None, None
    return min(objs, key=lambda o: o['poly'].distance(pt))['poly'], sheets

# ---------- analiza modelu roofer ----------
DEG = 180 / math.pi
def compass(az): return ['Pn', 'Pn-Wsch', 'Wsch', 'Pd-Wsch', 'Pd', 'Pd-Zach', 'Zach', 'Pn-Zach'][int(round((az % 360) / 45)) % 8]
def newell(r):
    n = np.zeros(3)
    for i in range(len(r)): n += np.cross(r[i], r[(i + 1) % len(r)])
    return n

def analyse(cjseq_text):
    lines_ = cjseq_text.strip().split('\n'); meta = json.loads(lines_[0])
    tr = meta.get('transform', {'scale': [1, 1, 1], 'translate': [0, 0, 0]}); S, T = np.array(tr['scale']), np.array(tr['translate'])
    res = {}
    for ln in lines_[1:]:
        feat = json.loads(ln); V = np.array(feat['vertices']) * S + T
        for oid, o in feat['CityObjects'].items():
            for g in o.get('geometry', []):
                if str(g.get('lod')) != '2.2': continue
                sem = g.get('semantics', {}); surf = sem.get('surfaces', []); vals = sem.get('values', [])
                roofs, walls, gz = [], [], []
                shells = g['boundaries'] if g['type'] == 'Solid' else [s for sol in g['boundaries'] for s in sol]
                vals_flat = vals if g['type'] == 'Solid' else [v for sol in vals for v in sol]
                for si, shell in enumerate(shells):
                    for fi, face in enumerate(shell):
                        idx = vals_flat[si][fi] if vals_flat else None
                        typ = surf[idx]['type'] if idx is not None else ''
                        ring = V[np.array(face[0])]
                        if typ == 'RoofSurface': roofs.append(ring)
                        elif typ.endswith('WallSurface'): walls.append(ring)
                        elif typ == 'GroundSurface': gz.extend(ring[:, 2].tolist())
                if roofs: res[feat.get('id', oid)] = (roofs, walls, min(gz) if gz else min(r[:, 2].min() for r in walls))
    out = {}
    for bid, (roofs, walls, g0) in res.items():
        faces = []
        for r in roofs:
            n = newell(r); a = np.linalg.norm(n) / 2
            if a < 0.2: continue
            nn = n / np.linalg.norm(n); pitch = math.degrees(math.acos(min(1, abs(nn[2]))))
            az = (math.degrees(math.atan2(nn[0], nn[1])) + 360) % 360 if pitch >= 5 else None
            faces.append({'poly': r.round(3).tolist(), 'area': a, 'pitch': pitch, 'az': az, 'flat': pitch < 5, 'zmin': float(r[:, 2].min()), 'c': r.mean(0).tolist()})
        # krawędzie dachu
        key = lambda p: (round(p[0], 2), round(p[1], 2), round(p[2], 2))
        edges = {}
        for k, f in enumerate(faces):
            P = f['poly']
            for i in range(len(P)):
                a, b = key(P[i]), key(P[(i + 1) % len(P)]); e = tuple(sorted([a, b]))
                if a != b: edges.setdefault(e, []).append(k)
        lines = []
        for (a, b), fs in edges.items():
            A, B = np.array(a), np.array(b); L = float(np.linalg.norm(B - A)); plan = float(np.hypot(*(B - A)[:2]))
            if L < 0.25: continue
            sl = abs(B[2] - A[2]) / max(plan, 1e-6); zm = (A[2] + B[2]) / 2
            if len(fs) >= 2:
                c = [faces[k]['c'][2] for k in fs[:2]]
                if faces[fs[0]]['flat'] and faces[fs[1]]['flat']: continue
                if all(z < zm - 0.05 for z in c): t = 'kalenica' if sl < 0.12 else 'naroznik'
                elif all(z > zm + 0.05 for z in c): t = 'kosz'
                else: t = 'zalamanie'
            else:
                f = faces[fs[0]]
                if f['flat']: t = 'krawedz_plaska'
                elif sl < 0.12: t = 'okap' if zm < f['zmin'] + 0.3 else 'krawedz_gorna'
                else: t = 'krawedz_szczytowa'
            lines.append({'type': t, 'len': L, 'plan': plan, 'p0': [float(A[0]), float(A[1])], 'p1': [float(B[0]), float(B[1])], 'z0': float(A[2]), 'z1': float(B[2])})
        # scal współliniowe, połączone odcinki tego samego typu (liczba sztuk jak na budowie)
        merged = []
        for t in set(l['type'] for l in lines):
            segs = [[np.array([*l['p0'], l['z0']]), np.array([*l['p1'], l['z1']])] for l in lines if l['type'] == t]
            changed = True
            while changed:
                changed = False
                for i in range(len(segs)):
                    for j in range(i + 1, len(segs)):
                        a, b = segs[i], segs[j]
                        for (p, q) in [(0, 0), (0, 1), (1, 0), (1, 1)]:
                            if np.linalg.norm(a[p] - b[q]) < 0.05:
                                u = a[1 - p] - a[p]; v = b[1 - q] - b[q]
                                if np.linalg.norm(u) > 0 and np.linalg.norm(v) > 0 and np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v)) < -0.996:
                                    segs[i] = [a[1 - p], b[1 - q]]; segs.pop(j); changed = True; break
                        if changed: break
                    if changed: break
            for A, B in segs:
                L = float(np.linalg.norm(B - A))
                if L >= 0.3: merged.append({'type': t, 'len': L, 'plan': float(np.hypot(*(B - A)[:2])), 'p0': [float(A[0]), float(A[1])], 'p1': [float(B[0]), float(B[1])], 'z0': float(A[2]), 'z1': float(B[2])})
        lines = merged
        # elewacje (ściany roofer, grupowane wg strony świata)
        sides = {}
        for w in walls:
            n = newell(w); a = np.linalg.norm(n) / 2
            if a < 0.3 or abs(n[2]) / (np.linalg.norm(n) + 1e-9) > 0.3: continue
            az = (math.degrees(math.atan2(n[0], n[1])) + 360) % 360; s = compass(az)
            ln_ = float(max(np.hypot(*(w[i, :2] - w[j, :2])) for i in range(len(w)) for j in range(len(w))))
            d = sides.setdefault(s, {'side': s, 'az': az, 'len': 0, 'area': 0, 'hMax': 0, 'hTop': []}); d['len'] += ln_; d['area'] += a; d['hMax'] = max(d['hMax'], float(w[:, 2].max() - g0))
            tops = sorted(w[:, 2])[-2:]; d['hTop'].append(float(min(tops) - g0))
        for d in sides.values(): d['hEave'] = float(np.median(d.pop('hTop'))) if d.get('hTop') else None
        eaves = [((l['z0'] + l['z1']) / 2 - g0) for l in lines if l['type'] == 'okap']
        out[bid] = {'faces': faces, 'lines': lines, 'facades': sorted(sides.values(), key=lambda d: -d['area']), 'walls3d': [w.round(3).tolist() for w in walls], 'groundZ': g0,
                    'hEave': float(np.median(eaves)) if eaves else None, 'hRidge': float(max(f['poly'][i][2] for f in faces for i in range(len(f['poly']))) - g0)}
    return out

# ---------- pobieranie danych dla okolicy (cache przed pokazem) ----------
import threading
AREAS = {'Józefów': (52.136, 21.236), 'Otwock': (52.105, 21.262), 'Michalin': (52.150, 21.222), 'Celestynów': (52.062, 21.385), 'Karczew': (52.083, 21.252), 'Wiązowna': (52.171, 21.302)}
PREFETCH = {'running': False, 'total': 0, 'done': 0, 'errors': 0, 'area': ''}
def prefetch_sheets(x, y, r):
    best = {}
    for name, base in LIDAR_SETS:
        cap = get(base + '?SERVICE=WFS&REQUEST=GetCapabilities').text
        for t in sorted(set(re.findall(r'<(?:wfs:)?Name>([^<]+)', cap))):
            txt = get(f'{base}?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES={t}&BBOX={y-r},{x-r},{y+r},{x+r},urn:ogc:def:crs:EPSG::2180', timeout=120).text
            for f in txt.split('<gugik:Skorowidz')[1:]:
                u = re.search(r'<gugik:url_do_pobrania>([^<]+)', f); g = re.search(r'<gugik:godlo>([^<]+)', f)
                if not u or not g: continue
                rank = (1 if name == 'EVRF2007' else 0, re.sub(r'\D', '', t)[-4:])
                if g.group(1) not in best or rank > best[g.group(1)][0]: best[g.group(1)] = (rank, u.group(1).strip())
    return [v[1] for v in best.values()]
def _prefetch(areas, r):
    try:
        urls = []
        for a in areas:
            PREFETCH['area'] = a; x, y = to2180(*AREAS[a]); urls += prefetch_sheets(x, y, r)
        urls = list(dict.fromkeys(urls)); PREFETCH.update(total=len(urls), done=0, errors=0)
        for u in urls:
            try: download(u)
            except Exception: PREFETCH['errors'] += 1
            PREFETCH['done'] += 1
    finally: PREFETCH['running'] = False

class Pre(BaseModel):
    areas: list[str] = list(AREAS)
    radius_km: float = 2.5

@app.post('/prefetch')
def prefetch(req: Pre, authorization: str = Header('')):
    if TOKEN and authorization != 'Bearer ' + TOKEN: raise HTTPException(401, 'Nieprawidłowy klucz serwera.')
    if PREFETCH['running']: return PREFETCH
    PREFETCH.update(running=True, total=0, done=0, errors=0)
    threading.Thread(target=_prefetch, args=([a for a in req.areas if a in AREAS], req.radius_km * 1000), daemon=True).start()
    return PREFETCH

@app.get('/prefetch')
def prefetch_status(): return {**PREFETCH, 'cache_files': len(list(CACHE.glob('*.laz'))), 'cache_gb': round(sum(p.stat().st_size for p in CACHE.glob('*.laz')) / 1e9, 2)}

# ---------- API ----------
class Req(BaseModel):
    lat: float
    lng: float
    polygon: list[list[float]] | None = None  # ręczny obrys dachu [[lat,lng],...] — dach liczony z LiDAR w tym obrysie

@app.get('/')
def health(): return {'ok': True, 'service': 'pomiar-dachu roofer', 'cache_files': len(list(CACHE.glob('*.laz')))}

@app.post('/reconstruct')
def reconstruct(req: Req, authorization: str = Header('')):
    if TOKEN and authorization != 'Bearer ' + TOKEN: raise HTTPException(401, 'Nieprawidłowy klucz serwera.')
    t0 = time.time(); x, y = to2180(req.lat, req.lng)
    blds = buildings(x, y)
    pt = Point(x, y); b = next((q for q in blds if q['poly'].contains(pt)), None)
    unrec = False
    if req.polygon and len(req.polygon) >= 3:  # obrys narysowany ręcznie = krawędź dachu
        pp = Polygon([to2180(a, c) for a, c in req.polygon]).buffer(0)
        if pp.area < 4: raise HTTPException(400, 'Obrys jest za mały.')
        unrec = True; b = {'id': f'obrys-{int(pp.centroid.x)}-{int(pp.centroid.y)}', 'rodzaj': 'obrys ręczny, dach z LiDAR', 'poly': pp}
    if not b:  # nie ma w ewidencji: szukaj obiektu w chmurze punktów (wiata, dobudówka), dopiero potem bardzo bliski budynek
        obj, _ = find_unrecorded(x, y, blds)
        if obj is not None:
            unrec = True; b = {'id': f'lidar-{int(x)}-{int(y)}', 'rodzaj': 'brak w ewidencji, obrys z LiDAR', 'poly': obj}
        else:
            near = sorted(blds, key=lambda q: q['poly'].distance(pt))
            if near and near[0]['poly'].distance(pt) < 1.5: b = near[0]
    if not b: raise HTTPException(404, 'Pod celownikiem nie ma budynku ani w ewidencji, ani w chmurze punktów. Ustaw celownik na środku dachu.')
    poly = b['poly']
    sheets = lidar_sheets(poly)
    if not sheets: raise HTTPException(404, 'Brak danych LiDAR GUGiK dla tego miejsca.')
    paths = [download(s['url']) for s in sheets]
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td); bx = poly.bounds; box = (bx[0] - 6, bx[1] - 6, bx[2] + 6, bx[3] + 6)
        files = crop(paths, box, td)
        if not files: raise HTTPException(404, 'W chmurze punktów nie ma tego obszaru.')
        oh = 0.0 if unrec else overhang(files, poly)  # obrys z LiDAR to już krawędź dachu
        roofprint = poly if unrec else poly.buffer(oh, join_style=2, mitre_limit=3)
        gj = {'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {'identificatie': b['id'] or 'b1'},
              'geometry': {'type': 'Polygon', 'coordinates': [list(map(list, roofprint.exterior.coords))]}}]}
        (td / 'fp.geojson').write_text(json.dumps(gj))
        cmd = [ROOFER, '--lod22', '--srs', 'EPSG:2180', '--id-attribute', 'identificatie', str(td), str(td / 'fp.geojson'), str(td / 'out')]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        outs = list((td / 'out').glob('*.jsonl'))
        if p.returncode != 0 or not outs: raise HTTPException(500, 'roofer nie zbudował modelu: ' + (p.stderr or p.stdout)[-400:])
        model = analyse(outs[0].read_text())
        for mm in model.values():
            try: mm['chimneys'] = chimneys(files, mm['faces'], roofprint)
            except Exception: mm['chimneys'] = []
    if not model: raise HTTPException(500, 'roofer nie zwrócił dachu dla tego budynku.')
    m = next(iter(model.values()))
    roof_area = sum(f['area'] for f in m['faces'])
    return {'id': b['id'], 'rodzaj': b['rodzaj'], 'unrecorded': unrec, 'lidar': sheets[0], 'overhang': oh,
            'footprint': [list(c) for c in poly.exterior.coords][:-1], 'roofprint': [list(c) for c in roofprint.exterior.coords][:-1],
            'wallArea': poly.area, 'roofArea': roof_area, 'seconds': round(time.time() - t0, 1), **m}
