import json,glob,os,re,collections
S='/private/tmp/claude-501/s/200499008167/scratchpad/'
R=[r for k in range(4) for r in json.load(open(S+f'screen-{k}.json'))]
hit={r['sha'][:10]:r for r in json.load(open(S+'hit.json'))};scan={r['sha'][:10]:r for r in R}
rows=[];bad=0
for c in ['code-injection','command-injection','path-traversal','prototype-pollution','redos']:
  for d in sorted(glob.glob(S+f'sb/src/{c}/*/')):
    try:p=json.load(open(d+'package.json'))
    except Exception:bad+=1;continue
    fc=str(p.get('fixCommit') or '');fv=str(p.get('fixedVersion') or '')
    m=re.search(r'github\.com/([^/]+/[^/]+)/(?:commit|pull/\d+/commits)/([0-9a-f]{7,40})',fc)
    rows.append(dict(cls=c,dir=os.path.basename(d[:-1]),id=p.get('id'),deps=p.get('dependencies'),fixed=fv if re.match(r'^\D{0,2}\d+\.\d+',fv) else '',raw=fv,commit=m and list(m.groups()),fc=fc[:80],test=len(glob.glob(d+'*.test.js'))))
json.dump(rows,open(S+'sb/rows.json','w'),indent=0)
print('unparsed',bad)
C=collections.defaultdict(collections.Counter)
for r in rows:
  k=C[r['cls']];k['n']+=1;k['test']+=r['test']>0;k['fixedVersion']+=bool(r['fixed']);k['commit']+=bool(r['commit']);k['both']+=bool(r['commit'] and r['fixed']);
  if r['commit']:
    s=r['commit'][1][:10];k['in our screen']+=s in scan;k['dvalin rule hits']+=s in hit
for c,k in C.items():print(c,dict(k))
print(collections.Counter(r['raw'][:25] for r in rows if not r['fixed']).most_common(8));print(collections.Counter(r['fc'][:50] for r in rows if not r['commit']).most_common(8))
u=collections.Counter(tuple(r['commit']) for r in rows if r['commit']);print('distinct commits',len(u),'distinct repos',len({k[0].lower() for k in u}))
