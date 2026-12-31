"""Dai dati Overture (cartella di .parquet) ricava la mappa e la rete stradale di Carpi.

Uso: python tools/build_map.py <cartella-parquet>
Scrive public/data/map.json (da disegnare) e public/data/roads.json (per calcolare i percorsi).
"""
import sys, json, math, heapq, collections, pathlib
import pyarrow.parquet as pq
from shapely import wkb, box
from shapely.geometry import LineString, Polygon, mapping
from shapely.ops import unary_union

SRC = pathlib.Path(sys.argv[1])
OUT = pathlib.Path(__file__).resolve().parent.parent / 'public' / 'data'
# Solo la parte di Carpi con gli indirizzi dei giri, più circa 1 km per poter ricalcolare.
W, S, E, N = 10.822, 44.730, 10.908, 44.808
AREA = box(W, S, E, N)
KX, KY = 111320 * math.cos(math.radians(44.77)), 111132

def rows(name): return pq.read_table(SRC / f'{name}.parquet').to_pylist()
def dist(a, b): return math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY)
def length(c): return sum(dist(a, b) for a, b in zip(c, c[1:]))
# Overture chiama così i due tratti della Statale 413 a sud di Carpi: i civici ufficiali dicono Romana Sud.
RENAME = {'Strada Nazionale per Carpi Nord': 'Strada Statale Romana Sud', 'Via Modena Carpi': 'Strada Statale Romana Sud'}
def name_of(r): n = ((r.get('names') or {}).get('primary') or '').strip(); return RENAME.get(n, n)

# ---------------------------------------------------------------- rete stradale
DRIVABLE = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service'}
# velocità medie in km/h, tarate sui tempi di Google Maps per le strade dei giri
SPEED = {'motorway': 100, 'trunk': 75, 'primary': 54, 'secondary': 50, 'tertiary': 40, 'unclassified': 34, 'residential': 25, 'living_street': 12, 'service': 12}
# strade classificate residenziali ma di scorrimento: Google Maps le percorre a più di 40 km/h
SPEED_ROAD = {'Via Vasco Da Gama': 40}
CAR = {'motor_vehicle', 'car', 'vehicle'}

def covers(between, at): return between is None or between[0] <= at <= between[1]

def access(r, at):
    """(avanti, indietro, privata) per un'auto nel punto `at` del segmento."""
    fwd = bwd = True; private = False
    for x in r['access_restrictions'] or []:
        w = x['when'] or {}
        if not covers(x['between'], at) or w.get('vehicle'): continue
        mode = w.get('mode')
        if mode and not CAR & set(mode): continue
        limited = bool(w.get('recognized') or w.get('using'))
        if x['access_type'] == 'denied':
            if limited: continue
            if w.get('heading') != 'backward': fwd = False
            if w.get('heading') != 'forward': bwd = False
        elif x['access_type'] in ('allowed', 'designated'):
            if limited: private = True
            if w.get('heading') != 'backward': fwd = True
            if w.get('heading') != 'forward': bwd = True
    return fwd, bwd, private

def cut(coords, a, b):
    """Il tratto fra due frazioni della lunghezza."""
    tot = length(coords); a *= tot; b *= tot; out = []; run = 0
    for p, q in zip(coords, coords[1:]):
        d = dist(p, q)
        if run + d >= a and not out:
            t = (a - run) / d if d else 0; out.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t))
        if out and run + d >= b:
            t = (b - run) / d if d else 0; out.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)); return out
        if out and run + d > a: out.append(q)
        run += d
    return out + [coords[-1]] if len(out) < 2 else out

segs = [r for r in rows('segment') if r['subtype'] == 'road']
nodes, node_xy, edges, by_seg = {}, [], [], collections.defaultdict(list)
def node(cid, p):
    if cid not in nodes: nodes[cid] = len(node_xy); node_xy.append(p)
    return nodes[cid]

for r in segs:
    g = wkb.loads(r['geometry'])
    flags = {v for f in r['road_flags'] or [] for v in f['values']}
    if r['class'] not in DRIVABLE or not g.intersects(AREA): continue
    if flags & {'is_abandoned', 'is_under_construction', 'is_indoor'}: continue
    coords = [(x[0], x[1]) for x in g.coords]
    ref = next((x['ref'] for x in r['routes'] or [] if x['ref']), '')
    cs = sorted(r['connectors'], key=lambda c: c['at'])
    for a, b in zip(cs, cs[1:]):
        if b['at'] - a['at'] < 1e-9: continue
        mid = (a['at'] + b['at']) / 2
        fwd, bwd, private = access(r, mid)
        if not fwd and not bwd: continue
        limit = next((s['max_speed']['value'] for s in r['speed_limits'] or [] if s['max_speed'] and covers(s['between'], mid) and not s['when']), 0)
        c = cut(coords, a['at'], b['at'])
        e = dict(a=node(a['connector_id'], c[0]), b=node(b['connector_id'], c[-1]), fwd=fwd, bwd=bwd, private=private, name=name_of(r), ref=ref,
                 cls=r['class'], sub=r['subclass'] or '', link='is_link' in flags, limit=limit, geom=c, len=length(c), ring=False, seg=r['id'], ca=a['connector_id'], cb=b['connector_id'])
        by_seg[r['id']].append(len(edges)); edges.append(e)

# Rotatorie: Overture non riporta il senso unico implicito di junction=roundabout, quindi si riconoscono
# dalla forma (anelli piccoli e tondi) e si forza il senso antiorario, com'è in Italia.
out = collections.defaultdict(list)
for i, e in enumerate(edges):
    if e['len'] < 200 and e['sub'] not in ('parking_aisle', 'driveway'):
        if e['fwd']: out[e['a']].append((i, e['b']))
        if e['bwd']: out[e['b']].append((i, e['a']))
def coords_dir(i, frm): c = edges[i]['geom']; return c if edges[i]['a'] == frm else c[::-1]
def ring_through(i, u, v):
    """Il giro più corto che percorre l'arco i da u a v, se è una rotatoria antioraria."""
    e = edges[i]; best, prev, q = {v: 0}, {}, [(0, v)]
    while q:
        d, n = heapq.heappop(q)
        if n == u or d > 400: break
        for j, m in out[n]:
            nd = d + edges[j]['len']
            if j != i and nd < best.get(m, 1e9): best[m] = nd; prev[m] = (j, n); heapq.heappush(q, (nd, m))
    if u != v and u not in prev or best.get(u, 0) + e['len'] > 400: return None
    chain, n = [], u
    while n != v: j, p = prev[n]; chain.append((j, p)); n = p
    path = [(i, u)] + chain[::-1]
    pts = [p for j, f in path for p in coords_dir(j, f)[:-1]]
    if len(pts) < 8: return None
    pol = Polygon([(x * KX, y * KY) for x, y in pts])
    return path if pol.is_valid and pol.exterior.is_ccw and 4 * math.pi * pol.area / pol.length ** 2 > .88 else None
rings = []
for i, e in enumerate(edges):
    for u, v in ([(e['a'], e['b'])] if e['fwd'] else []) + ([(e['b'], e['a'])] if e['bwd'] else []):
        path = None if e['ring'] or e['len'] >= 200 else ring_through(i, u, v)
        if path:
            rings.append((round(edges[i]['geom'][0][1], 5), round(edges[i]['geom'][0][0], 5), round(sum(edges[j]['len'] for j, _ in path)), edges[i]['name'], edges[i]['cls'], len(path)))
            for j, f in path: edges[j].update(ring=True, fwd=edges[j]['a'] == f, bwd=edges[j]['a'] != f)
print('rotatorie', len(rings), *rings, sep='\n  ')

# svolte vietate: (arco di arrivo, nodo, arco di uscita)
bans, skipped = set(), 0
def edge_at(seg, cid, entering, heading):
    """Archi del segmento che toccano il connettore, nel verso richiesto."""
    r = []
    for i in by_seg.get(seg, []):
        e = edges[i]
        end, start = (e['cb'], e['ca']) if heading == 'forward' else (e['ca'], e['cb'])
        if (end if entering else start) == cid: r.append(i)
    return r
for r in segs:
    for p in r['prohibited_transitions'] or []:
        w = p['when'] or {}
        if w.get('vehicle') or (w.get('mode') and not CAR & set(w['mode'])): continue
        if len(p['sequence']) != 1: skipped += 1; continue
        q = p['sequence'][0]
        for h in [w['heading']] if w.get('heading') else ['forward', 'backward']:
            for i in edge_at(r['id'], q['connector_id'], True, h):
                for j in edge_at(q['segment_id'], q['connector_id'], False, p['final_heading']): bans.add((i, nodes[q['connector_id']], j))

names = sorted({e['name'] for e in edges} | {e['ref'] for e in edges}); ni = {n: i for i, n in enumerate(names)}
I = lambda v: round(v * 1e6)
def pack(c):
    o, px, py = [], 0, 0
    for x, y in c: x, y = I(x), I(y); o += [x - px, y - py]; px, py = x, y
    return o
roads = dict(bbox=[W, S, E, N], names=names, nodes=[v for p in node_xy for v in (I(p[0]), I(p[1]))],
    # a, b, nome, sigla, velocità media, limite, bandiere (1 avanti, 2 indietro, 4 rotatoria, 8 privata, 16 servizio, 32 rampa), geometria
    edges=[[e['a'], e['b'], ni[e['name']], ni[e['ref']], min(e['limit'] + 4 if e['limit'] else 99, SPEED_ROAD.get(e['name'], SPEED[e['cls']])) if e['limit'] < 60 else round(e['limit'] * .9), e['limit'],
            e['fwd'] | e['bwd'] << 1 | e['ring'] << 2 | e['private'] << 3 | (e['cls'] == 'service') << 4 | e['link'] << 5, pack(e['geom'])] for e in edges],
    bans=[list(b) for b in sorted(bans)])
OUT.mkdir(parents=True, exist_ok=True)
(OUT / 'roads.json').write_text(json.dumps(roads, ensure_ascii=False, separators=(',', ':')))
print('nodi', len(node_xy), 'archi', len(edges), 'rotatorie (archi)', sum(e['ring'] for e in edges), 'svolte vietate', len(bans), 'saltate', skipped)

# ---------------------------------------------------------------- mappa da disegnare
def rnd(c): return [rnd(x) for x in c] if isinstance(c[0], (list, tuple)) else [round(c[0], 6), round(c[1], 6)]
def feat(g, **p): m = mapping(g); return {'type': 'Feature', 'properties': p, 'geometry': {'type': m['type'], 'coordinates': rnd(m['coordinates'])}}
def polys(g):
    g = g.intersection(AREA)
    return [x for x in getattr(g, 'geoms', [g]) if x.geom_type in ('Polygon', 'MultiPolygon') and not x.is_empty]
def lines(g):
    g = g.intersection(AREA)
    return [x for x in getattr(g, 'geoms', [g]) if x.geom_type == 'LineString' and not x.is_empty]
layers = collections.defaultdict(list)
KIND = {'park': 'park', 'dog_park': 'park', 'garden': 'park', 'playground': 'park', 'recreation_ground': 'park', 'grass': 'grass', 'meadow': 'grass',
        'residential': 'urban', 'commercial': 'urban', 'industrial': 'industrial', 'works': 'industrial', 'school': 'school', 'kindergarten': 'school', 'college': 'school',
        'cemetery': 'cemetery', 'pitch': 'pitch', 'track': 'pitch', 'plaza': 'plaza', 'pedestrian': 'plaza', 'hospital': 'hospital', 'vineyard': 'grass', 'orchard': 'grass'}
for r in rows('land_use'):
    k = KIND.get(r['class']); g = wkb.loads(r['geometry'])
    if k:
        for p in polys(g):
            layers['land'].append(feat(p.simplify(.000005), k=k))
            if k in ('park', 'school', 'cemetery', 'hospital') and name_of(r): layers['poi'].append(feat(p.representative_point(), n=name_of(r), k=k, r=1))
for r in rows('land'):
    if r['class'] in ('forest', 'wood', 'scrub'):
        for p in polys(wkb.loads(r['geometry'])): layers['land'].append(feat(p, k='park'))
for r in rows('water'):
    g = wkb.loads(r['geometry'])
    for p in polys(g) if 'Polygon' in g.geom_type else []: layers['water'].append(feat(p))
    for l in lines(g) if 'Line' in g.geom_type and r['class'] in ('canal', 'river', 'stream') else []: layers['canal'].append(feat(l))
for r in rows('building'):
    g = wkb.loads(r['geometry'])
    if g.intersects(AREA):
        h = r['height'] or (r['num_floors'] or 0) * 3.2 or 6.5
        for p in getattr(g, 'geoms', [g]): layers['building'].append(feat(p, h=round(h, 1)))
RANK = {'motorway': 5, 'trunk': 5, 'primary': 4, 'secondary': 4, 'tertiary': 3, 'unclassified': 2, 'residential': 2, 'living_street': 2, 'service': 1, 'pedestrian': 1}
for r in segs:
    flags = {v for f in r['road_flags'] or [] for v in f['values']}
    if flags & {'is_abandoned', 'is_under_construction', 'is_indoor'}: continue
    k = RANK.get(r['class'], 0); g = wkb.loads(r['geometry'])
    if not k and r['class'] not in ('footway', 'path', 'cycleway', 'steps', 'track'): continue
    ref = next((x['ref'] for x in r['routes'] or [] if x['ref'] and not x['ref'].startswith('E ')), '')
    for l in lines(g):
        p = dict(k=k)
        if k and name_of(r): p['n'] = name_of(r)
        if ref and k >= 3: p['ref'] = ref
        if 'is_bridge' in flags: p['b'] = 1
        layers['road'].append(feat(l, **p))
for r in rows('segment'):
    if r['subtype'] == 'rail':
        for l in lines(wkb.loads(r['geometry'])): layers['rail'].append(feat(l))
for r in rows('division'):
    if name_of(r): layers['place'].append(feat(wkb.loads(r['geometry']), n=name_of(r), k=r['class'] or r['subtype']))
layers['place'] = [f for f in layers['place'] if W < f['geometry']['coordinates'][0] < E and S < f['geometry']['coordinates'][1] < N]
POI = {'restaurant': 'food', 'pizza_restaurant': 'food', 'italian_restaurant': 'food', 'bar': 'food', 'cafe': 'food', 'coffee_shop': 'food', 'pub': 'food', 'ice_cream_shop': 'food',
       'supermarket': 'shop', 'grocery_store': 'shop', 'shopping_mall': 'shop', 'gas_station': 'fuel', 'hospital': 'hospital', 'pharmacy': 'hospital', 'hotel': 'hotel',
       'museum': 'sight', 'castle': 'sight', 'theatre': 'sight', 'movie_theater': 'sight', 'catholic_church': 'sight', 'church_cathedral': 'sight', 'train_station': 'transit', 'gym': 'sight', 'stadium': 'sight'}
for r in rows('place'):
    c = (r['taxonomy'] or {}).get('primary') or r['basic_category']; g = wkb.loads(r['geometry'])
    if c in POI and r['confidence'] >= .93 and r['operating_status'] != 'permanently_closed' and g.within(AREA) and len(name_of(r)) <= 32:
        layers['poi'].append(feat(g, n=name_of(r), k=POI[c], r=2 if POI[c] in ('shop', 'fuel', 'hospital', 'transit', 'sight') else 3))
# civici ufficiali: servono come numeri sulla mappa e per cercare un indirizzo senza internet
SMALL = {'Di', 'Da', 'De', 'Del', 'Della', 'Delle', 'Dei', 'Degli', 'Dello', 'E', 'In', 'A', 'Al', 'Alla', 'Per'}
def nice(s): return ' '.join(w.lower() if i and w in SMALL else w for i, w in enumerate(s.title().replace("'S ", "'s ").split()))
seen, streets = set(), collections.defaultdict(list)
for r in rows('address'):
    g = wkb.loads(r['geometry']); n = (r['number'] or '') + (f"/{r['unit']}" if r['unit'] else ''); key = (r['street'], n, round(g.x, 4), round(g.y, 4))
    if g.within(AREA) and r['number'] and key not in seen: seen.add(key); streets[nice(r['street'])] += [n, round(g.x * 1e5), round(g.y * 1e5)]
(OUT / 'addresses.json').write_text(json.dumps(dict(sorted(streets.items())), ensure_ascii=False, separators=(',', ':')))
print('vie', len(streets), 'civici', len(seen))
data = {k: {'type': 'FeatureCollection', 'features': v} for k, v in layers.items()}
(OUT / 'map.json').write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
print({k: len(v) for k, v in layers.items()}, round((OUT / 'map.json').stat().st_size / 1e6, 1), 'MB')
