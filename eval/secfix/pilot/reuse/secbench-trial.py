import json,random,subprocess as sp,os,shutil,sys,re,glob,collections
from concurrent.futures import ThreadPoolExecutor
S='/private/tmp/claude-501/s/200499008167/scratchpad/';N=S+'rt/n16/node'
rows=[r for r in json.load(open(S+'sb/rows.json')) if r['commit'] and r['fixed']]
random.seed(20261228);by=collections.defaultdict(list)
for r in rows:by[r['cls']].append(r)
n=int(sys.argv[1]);pick=[r for c in sorted(by) for r in random.sample(by[c],n)]
if len(sys.argv)>2:pick=[r for r in pick if r['dir'] in sys.argv[2:]]
def sh(c,cwd=None,t=100,env=None):
  try:p=sp.run(c,cwd=cwd,timeout=t,env=env,capture_output=True,text=True,errors='replace',stdin=sp.DEVNULL);return p.returncode,p.stdout+p.stderr
  except sp.TimeoutExpired:return 124,'TIMEOUT'
G=dict(os.environ,GIT_TERMINAL_PROMPT='0')
def one(r):
  W=os.path.realpath(S+'sb/run/')+'/'+r['dir'];shutil.rmtree(W,ignore_errors=True);os.makedirs(W);name=list(r['deps'])[0];out=dict(case=r['cls']+'/'+r['dir'],pkg=name)
  repo,sha=r['commit'];src=S+f"sb/src/{r['cls']}/{r['dir']}";g=W+'/git'
  c,o=sh(['git','clone','-q','--filter=blob:none',f'https://github.com/{repo}.git',g],t=90,env=G)
  if c:return {**out,'base':'clone failed: '+o[-100:]}
  c,o=sh(['git','rev-parse',sha+'^{commit}',sha+'^1'],g,env=G)
  if c:return {**out,'base':'commit missing'}
  out['files']=len(sh(['git','diff','--name-only',sha+'^1',sha],g,60,G)[1].split())
  for side,ref in (('base',sha+'^1'),('head',sha)):
    D=f'{W}/{side}/{r["dir"]}';M=f'{D}/node_modules/{name}';os.makedirs(D+'/tmp')
    for p in (W,W+'/'+side,D):shutil.copy(S+'sb/src/flag.html',p)
    for f in glob.glob(src+'/*'):
      if os.path.isfile(f):shutil.copy(f,D)
    os.makedirs(os.path.dirname(M),exist_ok=True);c,o=sh(['git','worktree','add','-q','--detach',M,ref],g,60,G)
    if c:out[side]='checkout '+o[-80:];continue
    if r['cls']=='redos':shutil.copy(S+'sb/src/redos/utils.js',f'{W}/{side}/utils.js')
    os.makedirs(D+'/node_modules/sleep',exist_ok=True);open(D+'/node_modules/sleep/index.js','w').write('const w=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);exports.sleep=n=>w(n*1000);exports.msleep=w;')
    day=sh(['git','log','-1','--format=%cI',sha],g,30,G)[1].strip()
    pj=json.load(open(M+'/package.json'));out[side+'_tests']=(pj.get('scripts') or {}).get('test','-')[:50]
    c,o=sh(['npm','install','--ignore-scripts','--omit=dev','--no-audit','--no-fund','--no-package-lock','--before='+day,'--legacy-peer-deps'],M,100)
    inst=c
    prof=f'(version 1)(allow default)(deny network*)(allow network* (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))(deny file-write*)(allow file-write* (subpath "{D}") (subpath "/dev"))(deny file-read* (subpath "/Users"))'
    t=[os.path.basename(x) for x in glob.glob(D+'/*.test.js')]
    c,o=sh(['sandbox-exec','-p',prof,N,S+'sb/jest/node_modules/jest/bin/jest.js','--rootDir',D,'--cacheDirectory',D+'/tmp','--forceExit','--testTimeout','20000','--testPathIgnorePatterns','/node_modules/','--runTestsByPath',*[D+'/'+x for x in t]],D,60,dict(PATH=S+'rt/n16:/usr/bin:/bin:/usr/sbin:/sbin',HOME=D,TMPDIR=D+'/tmp'))
    miss=re.search(r"Cannot find module '[^']*'|SyntaxError[^\n]*|command not found[^\n]*|TypeError[^\n]*|EPERM[^\n]*|not permitted[^\n]*",o)
    m=re.search(r'Tests:\s+(.*)',o)
    out[side]=('exploit works' if c==0 else 'timeout' if c==124 else 'blocked')+(f' (install {inst})' if inst else '')+(' | '+(m[1] if m else 'no tests line'))+(' | '+miss[0][:110] if miss and c else '')
    open(f'{W}/{side}.log','w').write(o)
  return out
with ThreadPoolExecutor(7) as ex:res=list(ex.map(one,pick))
json.dump(res,open(S+'sb/trial2.json','w'),indent=1)
for r in res:print(r['case'],'| files',r.get('files'),'| test:',r.get('base_tests'),'\n    base:',r.get('base'),'\n    head:',r.get('head'))
