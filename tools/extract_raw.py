import UnityPy,re,struct,json,sys,collections
env=UnityPy.load(sys.argv[1])
G=re.compile(rb'(\x20\x00\x00\x00([0-9a-f]{32})|\x24\x00\x00\x00([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))')
def norm(g):
    g=g.replace('-','');return f'{g[:8]}-{g[8:12]}-{g[12:16]}-{g[16:20]}-{g[20:]}'
def lpstr(b,start,end):
    out=[]
    for m in re.finditer(rb'([\x01-\x7f])\x00\x00\x00',b[start:end]):
        p=start+m.end(); L=m.group(1)[0]; s=b[p:p+L]
        if len(s)==L and all(32<=c<127 for c in s): out.append((start+m.start(),s.decode()))
    return out
COL=re.compile(r'(Black|White|Blue|Green|Grey|Gray|Orange|Pink|Purple|Red|Teal|Yellow|Brown|Blonde|Ginger|Gold|Silver|RoseGold|Navy|Denim|Pastel|Light|Mustard|Rainbow)',re.I)
def label(s,item):
    s=s.split('/')[-1]; s=re.sub(r'^(M_|T_)','',s); s=re.sub(r'_Sprite$','',s)
    m=re.search(r'Pattern ?(\d+)',s)
    if m: return 'Pattern '+m.group(1)
    parts=s.split('_')
    return parts[-1] if len(parts)>1 else s
SKIP_SCRIPTS=set()
items=[]
for o in env.objects:
    if o.type.name!='MonoBehaviour' or not o.serialized_type: continue
    sidx=o.serialized_type.script_type_index
    if sidx in SKIP_SCRIPTS: continue
    b=o.get_raw_data(); ms=list(G.finditer(b))
    if not ms: continue
    n=struct.unpack_from('<i',b,28)[0]
    if not 0<n<200: continue
    name=b[32:32+n].decode('utf8','replace')
    g=ms[0]
    if g.end()+8>len(b): continue
    mask=struct.unpack_from('<Q',b,g.end())[0]
    if mask==0: continue
    bits=[i for i in range(64) if mask>>i&1]
    ss=[s for _,s in lpstr(b,32+n,g.start())]
    opts=[]
    for m in G.finditer(b,g.end()+8):
        p=m.end()
        if p+20>len(b) or b[p:p+4]!=b'\0\0\0\0': continue
        rgba=struct.unpack_from('<4f',b,p+4)
        if not all(0<=c<=1.0001 for c in rgba): continue
        after=[s for _,s in lpstr(b,p+20,min(len(b),p+120))]
        mat=after[0] if after else ''
        opts.append(dict(index=len(opts),label=label(mat,name),material=mat,rgba=[round(c,4) for c in rgba]))
    items.append(dict(name=name,guid=norm((g.group(2) or g.group(3)).decode()),slots=bits,
        icon=next((s for s in ss if '/' in s),None),
        locKey=next((s for s in ss if re.match(r'(Character_|Cosmetic_|Charm_|Custom_)',s) and not s.endswith('_Desc')),None),
        options=opts,script=sidx))
json.dump(items,open(sys.argv[2],'w'),indent=1)
print(len(items),collections.Counter(tuple(i['slots']) for i in items))
