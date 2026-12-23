// MADS-046/047: an uncertain run is confirmed stopped only by process evidence, rechecked until it is.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.ts';
import {recordSpawn,recordBroker,reconcileProcesses,forgetRun,type Proc} from '../src/priorProcesses.ts';

function setup(){
  const db=new Store(':memory:');db.ensureProject('p','p');
  db.run("INSERT INTO conversations (id,project_id,title,created_at) VALUES ('c','p','Chat',?)",new Date().toISOString());
  const run=(id:string,status:string,started:number,ended?:number)=>db.run(
    "INSERT INTO runs (id,conversation_id,agent,status,input_message_id,output_message_id,mode,created_at,started_at,ended_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    id,'c','claude',status,'in-'+id,'out-'+id,'direct',new Date(started).toISOString(),new Date(started).toISOString(),ended?new Date(ended).toISOString():null);
  let procs:Proc[]=[];
  const table=async()=>procs;
  const set=(list:[number,number,number,string?][])=>{procs=list.map(([pid,ppid,created,cmd])=>({pid,ppid,created,cmd:cmd??'node'}))};
  const status=(id:string)=>db.run_(id)!.status;
  return {db,run,table,set,status};
}

test('Rechecked until the run\'s own process tree is gone, including a grandchild that outlives its parent',async()=>{
  const {db,run,table,set,status}=setup();
  const t0=Date.now()-60_000;
  recordBroker(db);
  run('r1','running',t0);
  recordSpawn(db,'r1',100,t0);
  set([[100,1,t0],[101,100,t0+1000]]);
  assert.deepEqual(await reconcileProcesses(db,table),[]);   // live: records the child
  db.run("UPDATE runs SET status='cancel_uncertain',ended_at=? WHERE id='r1'",new Date().toISOString());
  set([[101,100,t0+1000]]);                                  // parent gone, grandchild still running
  assert.deepEqual(await reconcileProcesses(db,table),[]);
  set([[101,999,t0+1000]]);                                  // even reparented, the recorded child is matched
  assert.deepEqual(await reconcileProcesses(db,table),[]);
  assert.equal(status('r1'),'cancel_uncertain');
  set([[101,999,Date.now()]]);                               // same pid, different process (reused)
  assert.deepEqual(await reconcileProcesses(db,table),['r1']);
  assert.equal(status('r1'),'interrupted');
  assert.match(db.run_('r1')!.error??'',/confirmed stopped/);
});

test('A failed process query never confirms; evidence survives further restarts',async()=>{
  const {db,run,set,status}=setup();
  const t0=Date.now()-60_000;
  recordBroker(db,111,new Date(t0-1000).toISOString());
  run('r2','cancel_uncertain',t0,t0+5000);
  recordSpawn(db,'r2',200,t0);
  assert.deepEqual(await reconcileProcesses(db,async()=>undefined),[]);
  recordBroker(db,222);recordBroker(db,333);                 // two more restarts
  assert.equal(JSON.parse(db.getSetting('brokers')!).length,3);
  set([[200,1,t0]]);
  assert.deepEqual(await reconcileProcesses(db,async()=>[{pid:200,ppid:1,created:t0,cmd:'claude'}]),[]);
  assert.deepEqual(await reconcileProcesses(db,async()=>[]),['r2']);
  assert.equal(status('r2'),'interrupted');
});

test('A run that used a shared app-server is confirmed only once that server is gone or replaced',async()=>{
  const {db,run,status}=setup();
  const t0=Date.now()-60_000;
  recordBroker(db,1,new Date(t0-1000).toISOString());
  recordSpawn(db,'warmup',300,t0-500);forgetRun(db,'warmup'); // app-server started in an earlier run
  run('r3','cancel_uncertain',t0,t0+5000);
  const server={pid:300,ppid:1,created:t0-500,cmd:'node codex.js app-server'};
  assert.deepEqual(await reconcileProcesses(db,async()=>[server]),[]);
  const replacement={pid:301,ppid:1,created:t0+9000,cmd:'node codex.js app-server'};
  recordSpawn(db,undefined,301,t0+9000);
  assert.deepEqual(await reconcileProcesses(db,async()=>[replacement]),['r3']);
  assert.equal(status('r3'),'interrupted');
});
