// Evidence for a single primary-workspace lease. No index refresh, checkout, sync or
// submission. Manifests stay in memory. Only attributed text changes go to a reviewer.
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setImmediate} from 'node:timers/promises';
import {scrubbedEnv} from './proc.ts';
import {findP4,p4Env,vcsKind} from './vcs.ts';
import {sha} from './pathUtil.ts';

const execute=promisify(execFile);
const privateName=/(?:^|\/)(?:\.|node_modules(?:\/|$)|vendor\/|id_rsa|id_ed25519|auth\.json|connector\.json)|secret|token|credential|password|private.key|\.pem$|\.key$|\.pfx$/i;
const source=/\.(?:[cm]?[jt]sx?|py|cpp|cxx|cc|c|hpp|h|cs|css|scss|html|rs|go|java|kt|swift|md|txt|lua|sql|toml|vue|svelte|xml|json|yaml|yml|sh|ps1)$/i;
/** Secrets, hidden folders and MADS data: never in an assignment scope. */
export const privatePath=(file:string)=>privateName.test(file);
export function safeSource(file:string){
  return file.length<300 && !privateName.test(file) && source.test(file) &&
    file.split('/').every(part=>/^[\w-][\w .-]*$/.test(part) && !/[. ]$/.test(part));
}
type Entry={stamp:string;body?:string;hash?:string;protected:boolean};
export type Manifest={entries:Map<string,Entry>;dirty:Set<string>;kind:ReturnType<typeof vcsKind>;head?:string;limited:boolean;root:string};
async function git(root:string,...args:string[]){
  const {stdout}=await execute('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false',...args],{
    cwd:root,env:scrubbedEnv(),windowsHide:true,timeout:12000,maxBuffer:4*1024*1024,encoding:'utf8'});
  return stdout;
}
function readSource(file:string){
  const data=fs.readFileSync(file);
  if(data.includes(0) || data.length>64000)return;
  const body=data.toString('utf8');
  if(body.includes('\ufffd') || /-----BEGIN .*PRIVATE KEY-----|(?:password|api[_-]?key|token|secret)\s*[:=]\s*["']?[\w/+.-]{8,}|(?:sk-|ghp_)[\w-]{20,}/i.test(body))return;
  return body;
}
export async function inventory(root:string,named:string[]):Promise<Manifest>{
  const m:Manifest={root,entries:new Map(),dirty:new Set(),kind:vcsKind(root),limited:false};
  let count=0,bytes=0;
  const wanted=new Set(named);
  const add=(rel:string)=>{
    if(++count>24000)throw Error('inventory limit');
    const file=path.join(root,rel);
    const stats=fs.lstatSync(file,{bigint:true});
    const blocked=privateName.test(rel) || stats.isSymbolicLink() || stats.nlink>1n;
    const entry:Entry={stamp:[stats.size,stats.mtimeNs,stats.ctimeNs,stats.ino,stats.mode].join('-'),protected:blocked};
    m.entries.set(rel,entry);
    if(blocked || !safeSource(rel) || !stats.isFile() || stats.size>64000n || m.dirty.has(rel) ||
      bytes+Number(stats.size)>16*1024*1024 || fs.realpathSync.native(file)!==file)return;
    // Never inspect a pre-existing user edit reported by source control.
    if(m.kind==='perforce' && !wanted.has(rel) && !/^(?:src|source|tools|scripts|plugins|tests|config)\//i.test(rel))return;
    bytes+=Number(stats.size);
    entry.body=readSource(file);
    if(entry.body!==undefined)entry.hash=sha(entry.body);
  };
  try{
    if(fs.realpathSync.native(root)!==root)throw Error('noncanonical root');
    if(m.kind==='git'){
      m.head=(await git(root,'rev-parse','--verify','HEAD')).trim();
      const changes=await git(root,'status','--porcelain=v1','-z','--no-renames','--untracked-files=all');
      for(const item of changes.split('\0'))if(item)m.dirty.add(item.slice(3));
    }
    const dirs=[''];
    while(dirs.length){
      const dir=dirs.pop()!;
      for(const d of fs.readdirSync(path.join(root,dir),{withFileTypes:true})){
        const rel=dir?dir+'/'+d.name:d.name;
        if(d.isDirectory()){
          if(!privateName.test(rel))dirs.push(rel);
        }else if(!/^studio\.db(?:-wal|-shm)?$/.test(rel))add(rel);
        if(count && count%200===0)await setImmediate();
      }
    }
  }catch{m.limited=true;}
  return m;
}
// An existing Perforce file is attributable only if the captured bytes match
// its have revision. A server failure makes the evidence incomplete, never clean.
export async function confirmPerforce(before:Manifest,after:Manifest,reported:string[],named:string[],
  readHave=async(root:string,file:string)=>{
    const p4=findP4();if(!p4)throw Error('P4 unavailable');
    const {stdout}=await execute(p4,['print','-q',path.join(root,file)+'#have'],{
      cwd:root,env:p4Env(root),timeout:5000,windowsHide:true,maxBuffer:65536,encoding:'utf8'});
    return stdout;
  }){
  if(before.kind!=='perforce')return;
  const files=new Set([...named,...reported.map(f=>path.relative(before.root,path.resolve(before.root,f)).split(path.sep).join('/'))]);
  const changed=[...before.entries].filter(([f,a])=>files.has(f)&&a.body!==undefined&&a.stamp!==after.entries.get(f)?.stamp);
  if(changed.length>12){before.limited=true;return;}
  for(const [file,a] of changed){
    try{if(a.body!==await readHave(before.root,file))before.dirty.add(file);}
    catch{before.dirty.add(file);}
  }
}
export function discovered(before:Manifest,after:Manifest,reported:string[],named:string[]){
  const attributed=new Set([...named,...reported.map(f=>path.relative(before.root,path.resolve(before.root,f)).split(path.sep).join('/'))]);
  const changes:{file:string;before:string|null;after:string|null;kind:string}[]=[];
  let withheld=0,bytes=0;
  const limited=before.limited || after.limited || before.root!==after.root || before.head!==after.head || before.kind!==after.kind;
  for(const file of new Set([...before.entries.keys(),...after.entries.keys()])){
    const a=before.entries.get(file),b=after.entries.get(file);
    if(a && b && (a.hash && b.hash ? a.hash===b.hash : a.stamp===b.stamp))continue;
    if(limited || !attributed.has(file) || !safeSource(file) || before.dirty.has(file) ||
       a?.protected || b?.protected || (a && a.body===undefined) || (b && b.body===undefined && after.kind!=='git' && (a || after.kind!=='perforce'))){
      withheld++;continue;
    }
    // A newly dirty Git file was intentionally skipped by inventory. Read it only
    // after checking attribution, both roots, link identity and the byte limit.
    let next=b?.body;
    if(b && next===undefined){
      try{
        const abs=path.join(after.root,file),stat=fs.lstatSync(abs);
        if(!stat.isFile() || stat.nlink!==1 || stat.size>64000 || fs.realpathSync.native(abs)!==abs)throw Error();
        next=readSource(abs);
      }catch{}
      if(next===undefined){withheld++;continue;}
    }
    if((bytes+=(a?.body?.length??0)+(next?.length??0))>64000 || changes.length>=32){withheld++;continue;}
    changes.push({file,before:a?.body??null,after:next??null,kind:!a?'added':!b?'deleted':'modified'});
  }
  const renames=changes.filter(x=>x.kind==='deleted').flatMap(d=>{
    const matches=changes.filter(x=>x.kind==='added' && x.after===d.before);
    return matches.length===1 && changes.filter(x=>x.kind==='deleted'&&x.before===d.before).length===1?[{from:d.file,to:matches[0].file}]:[];
  });
  const inspection=limited || withheld>0 || (!!changes.length && before.kind==='none' && !reported.length);
  const diff=changes.length?{base:sha(JSON.stringify(changes.map(x=>[x.file,x.before]))),revision:sha(JSON.stringify(changes.map(x=>[x.file,x.after]))),changes,renames}:undefined;
  return {diff,summary:{inspection,limited,withheld,kind:before.kind,revision:diff?.revision,
    files:changes.map(({file,kind})=>({file,kind})),renames,preexisting:before.dirty.size}};
}
