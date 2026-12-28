// For each advisory's fix commit: scan changed source files before and after with Dvalin's own scanner.
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import fs from 'node:fs/promises';import path from 'node:path';
// node screen.mjs WORK_FOLDER SHARD(0-3): reads WORK_FOLDER/all.json (advisories, each with the commits it links to).
const S=process.argv[2],ex=promisify(execFile);
const all=JSON.parse(await fs.readFile(S+'/all.json'));
const by=new Map();for(const a of all)for(const c of a.commits){const m=c.match(/github\.com\/([^/]+\/[^/]+)\/commit\/(\w+)/);const k=m[1]+'@'+m[2];if(!by.has(k))by.set(k,[]);by.get(k).push(a.ghsa_id)}
const N=4,K=+process.argv[3];const jobs=[...by].filter((_,n)=>n%N===K);const out=[];let i=0,done=0,next=Date.now();const t0=Date.now();
const slot=async()=>{const n=Date.now();next=Math.max(next,n)+290;const w=next-n;await new Promise(r=>setTimeout(r,w))}; // ~830/min, below GitHub's 900
const raw=async(r,s,f)=>{const x=await fetch(`https://raw.githubusercontent.com/${r}/${s}/${f.split('/').map(encodeURIComponent).join('/')}`,{signal:AbortSignal.timeout(20000)});return x.ok?x.text():null};
const SC=new URL('./screen-scan.mjs',import.meta.url).pathname;const scan=async d=>JSON.parse((await ex('node',[SC,d],{timeout:15000,maxBuffer:64e6})).stdout);
async function one([k,ids]){const [repo,sha]=k.split('@');const rec={repo,sha,ids};
 try{await slot();const {stdout}=await ex('gh',['api',`/repos/${repo}/commits/${sha}`],{maxBuffer:64e6,timeout:30000});const c=JSON.parse(stdout);
  rec.sha=c.sha;rec.parents=c.parents.map(p=>p.sha);rec.date=c.commit.committer.date;rec.msg=c.commit.message.slice(0,300);
  rec.files=c.files.map(f=>[f.status,f.filename,f.additions,f.deletions]);
  const src=c.files.filter(f=>/\.(c|m)?(j|t)sx?$|\.py$/.test(f.filename)&&!f.filename.split('/').includes('..')&&!/(^|\/)(dist|build|lib-cov|node_modules|vendor|static\/js)\/|\.min\.|bundle/.test(f.filename)&&f.status!=='added');
  if(!src.length||src.length>60||!rec.parents[0]){rec.skip=src.length>60?'large':'nosrc';return rec}
  const d=await fs.mkdtemp(S+'/scr-');
  try{for(const f of src){const old=f.previous_filename??f.filename;const b=await raw(repo,rec.parents[0],old);const h=f.status==='removed'?null:await raw(repo,c.sha,f.filename);
    for(const [n,t,p] of [['b',b,old],['h',h,f.filename]])if(t!=null){const q=path.join(d,n,p);await fs.mkdir(path.dirname(q),{recursive:true});await fs.writeFile(q,t)}}
   await fs.mkdir(d+'/b',{recursive:true});await fs.mkdir(d+'/h',{recursive:true});rec.before=await scan(d+'/b');rec.after=await scan(d+'/h')}
  finally{await fs.rm(d,{recursive:true,force:true})}
 }catch(e){rec.error=String(e.stderr||e.message).slice(0,200)}return rec}
await Promise.all(Array.from({length:8},async()=>{while(i<jobs.length){out.push(await one(jobs[i++]));if(++done%50===0)console.log(done,jobs.length,((Date.now()-t0)/1000|0)+'s')}}));
await fs.writeFile(S+`/screen-${K}.json`,JSON.stringify(out));console.log('done',out.length,'errors',out.filter(r=>r.error).length,((Date.now()-t0)/1000|0)+'s');
