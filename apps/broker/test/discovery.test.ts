import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {inventory,discovered,confirmPerforce} from '../src/changeDiscovery.ts';
import {proposals} from '../src/team.ts';
import { tempDir } from './helpers/tmp.ts';
const temp=()=>tempDir('mads-evidence-');
test('Perforce discovery checks pre-run bytes against fixture have revision and fails closed on server error',async()=>{
 const root=temp();fs.mkdirSync(path.join(root,'tools'));
 fs.writeFileSync(path.join(root,'.p4config'),'fixture');
 const file='tools/sample.py',abs=path.join(root,file);
 fs.writeFileSync(abs,'original');
 const before=await inventory(root,[]);fs.writeFileSync(abs,'replacement');
 const after=await inventory(root,[]);
 await confirmPerforce(before,after,[abs],[],async()=> 'original');
 assert.equal(discovered(before,after,[abs],[]).diff?.changes[0].after,'replacement');
 await confirmPerforce(before,after,[abs],[],async()=>{throw Error('offline')});
 const d=discovered(before,after,[abs],[]);
 assert.equal(d.diff,undefined);assert.ok(d.summary.inspection);
});
test('Proposal scopes may name discovered sources without authorizing hidden, remote or protected files',()=>{
 const block=(f:string)=>'\x60\x60\x60team\n'+JSON.stringify([{id:'part',scope:[f],effort:2,dependencies:[],capability:'implementation',deliverable:'Fix bug',acceptance:'tests'}])+'\n\x60\x60\x60';
 assert.equal(proposals(block('src/discovered.ts'),'Fix the bug',true).length,1);
 for(const f of ['tools/houdini/tests/','art/rock.png','x/**']) assert.equal(proposals(block(f),'Fix the bug',true).length,1,f);   // folders, binaries and globs
 for(const f of ['.studio-data/notes.txt','../x.ts','auth.json','connector.json','C:/bad.ts','private_key.txt'])
   assert.throws(()=>proposals(block(f),'Fix the bug',true));
});
