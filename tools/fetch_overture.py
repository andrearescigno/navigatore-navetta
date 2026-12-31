"""Scarica da Overture Maps (S3 pubblico) i dati di Carpi, uno strato per file .parquet.

Uso: python tools/fetch_overture.py <cartella>
"""
import sys, re, io, pathlib, concurrent.futures as cf, urllib.parse
import requests, pyarrow as pa, pyarrow.parquet as pq, pyarrow.compute as pc
HOST='https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/'
REL='2026-12-16.0'
W,S,E,N=10.810,44.722,10.915,44.812
OUT=pathlib.Path(sys.argv[1]); OUT.mkdir(parents=True,exist_ok=True)
LAYERS=['transportation/segment','buildings/building','addresses/address','base/land_use','base/water','base/land','places/place','divisions/division']
s=requests.Session(); s.mount('https://',requests.adapters.HTTPAdapter(pool_maxsize=32,max_retries=4))
class F(io.RawIOBase):
    def __init__(f,key,size): f.k=key; f.n=size; f.p=0
    def seekable(f): return True
    def readable(f): return True
    def tell(f): return f.p
    def seek(f,o,w=0): f.p=o if w==0 else (f.p+o if w==1 else f.n+o); return f.p
    def read(f,n=-1):
        if n<0: n=f.n-f.p
        if n==0: return b''
        r=s.get(HOST+f.k,headers={'Range':f'bytes={f.p}-{f.p+n-1}'},timeout=120); r.raise_for_status(); f.p+=len(r.content); return r.content
def ls(prefix):
    out=[];tok=None
    while True:
        u=HOST+'?list-type=2&prefix='+prefix+('&continuation-token='+urllib.parse.quote(tok,safe='') if tok else '')
        x=s.get(u,timeout=60).text
        out+=[(k,int(z)) for k,z in re.findall(r'<Key>([^<]+)</Key>.*?<Size>(\d+)</Size>',x) if k.endswith('.parquet')]
        m=re.search(r'<NextContinuationToken>([^<]+)',x)
        if not m: return out
        tok=m.group(1)
def hits(ks):
    k,z=ks; pf=pq.ParquetFile(F(k,z)); md=pf.metadata
    names=[md.schema.column(i).path for i in range(md.num_columns)]
    ix={c:names.index('bbox.'+c) for c in('xmin','xmax','ymin','ymax')}
    g=[]
    for r in range(md.num_row_groups):
        st={c:md.row_group(r).column(i).statistics for c,i in ix.items()}
        if any(v is None or not v.has_min_max for v in st.values()): g.append(r); continue
        if st['xmin'].min<=E and st['xmax'].max>=W and st['ymin'].min<=N and st['ymax'].max>=S: g.append(r)
    return k,z,g
def rd(a):
    k,z,r=a; t=pq.ParquetFile(F(k,z),pre_buffer=True).read_row_group(r)
    b=t['bbox'].combine_chunks()
    m=pc.and_(pc.and_(pc.less_equal(b.field('xmin'),E),pc.greater_equal(b.field('xmax'),W)),pc.and_(pc.less_equal(b.field('ymin'),N),pc.greater_equal(b.field('ymax'),S)))
    return t.filter(m)
for layer in LAYERS:
    theme,typ=layer.split('/')
    with cf.ThreadPoolExecutor(16) as ex: h=[x for x in ex.map(hits,ls(f'release/{REL}/theme={theme}/type={typ}/')) if x[2]]
    with cf.ThreadPoolExecutor(6) as ex: ts=[t for t in ex.map(rd,[(k,z,r) for k,z,g in h for r in g]) if t.num_rows]
    t=pa.concat_tables(ts,promote_options='default')
    pq.write_table(t,OUT/f'{typ}.parquet'); print(typ,t.num_rows,'righe',flush=True)
