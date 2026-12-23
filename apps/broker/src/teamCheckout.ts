// A driver supplies a branch, never an arbitrary working directory.
// Git owns the checkout lifecycle. MADS only resolves existing worktrees.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function git(root:string,...args:string[]){
  return execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true,
    timeout:4000,stdio:['ignore','pipe','pipe']}).trimEnd();
}
function canonical(dir:string){return fs.realpathSync.native(path.resolve(dir))}
function repository(root:string){
  const top=canonical(git(root,'rev-parse','--show-toplevel'));
  if(top!==canonical(root))throw Error('Use the project repository root.');
  return canonical(git(root,'rev-parse','--path-format=absolute','--git-common-dir'));
}
export function teamCheckouts(root:string){
  try{
    const common=repository(root);
    const result=new Map<string,string>();
    for(const record of git(root,'worktree','list','--porcelain','-z').split('\0\0')){
      const fields=record.split('\0');
      const branch=fields.find(f=>f.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length);
      if(!branch || !fields[0].startsWith('worktree ') || fields.some(f=>f.startsWith('prunable')))continue;
      try{
        const location=canonical(fields[0].slice(9));
        if(location===canonical(root) || location.startsWith(canonical(root)+path.sep) ||
          canonical(root).startsWith(location+path.sep) || repository(location)!==common ||
          git(location,'symbolic-ref','HEAD')!=='refs/heads/'+branch)continue;
        result.set(branch,location);
      }catch{/* Detached, stale or inaccessible checkout. */}
    }
    return result;
  }catch{return new Map<string,string>()}
}

export function teamCheckout(root:string,branch?:string){
  if(!branch)return root;
  const checkout=teamCheckouts(root).get(branch);
  if(!checkout)throw Error('The requested Git branch has no separate checkout in this project.');
  return checkout;
}
