// Copy to a new location only. Reject links and verify every byte, including hidden files.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {Writable} from 'node:stream';
import {pathToFileURL} from 'node:url';

async function digest(file) {
  const hash=createHash('sha256');
  await pipeline(fs.createReadStream(file),new Writable({write(chunk,_,cb){hash.update(chunk);cb()}}));
  return hash.digest('hex');
}
export async function mirror(from,to,copy=true) {
  const src=fs.lstatSync(from);
  if(src.isSymbolicLink())throw Error('Unexpected link in source');
  if(copy){
    if(src.isDirectory())fs.mkdirSync(to);
    else fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
  }
  const dest=fs.lstatSync(to);
  if(dest.isSymbolicLink() || dest.isDirectory()!==src.isDirectory())throw Error('Unexpected destination');
  if(src.isDirectory()){
    for(const name of fs.readdirSync(from))await mirror(path.join(from,name),path.join(to,name),copy);
    if(JSON.stringify(fs.readdirSync(from).sort())!==JSON.stringify(fs.readdirSync(to).sort()))throw Error('Directory contents changed');
  } else if(!src.isFile() || src.size!==dest.size || await digest(from)!==await digest(to))throw Error('File verification failed');
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [action,from,to]=process.argv.slice(2);
  if(!['copy','verify'].includes(action) || !from || !to || !path.relative(from,to).startsWith('..') && !path.isAbsolute(path.relative(from,to)))
    throw Error('Expected independent paths');
  await mirror(from,to,action==='copy');
}
