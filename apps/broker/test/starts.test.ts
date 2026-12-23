// Dispatcher phase 2A (docs/design/UNIFIED_DISPATCHER.md §13; GPT's assessment invariants P2-I1, I4–I8, I12):
// one durable start record and one execution owner per run. Fixture agents only (no provider calls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { Starts } from '../src/starts.ts';
import { codexPolicyFor } from '../src/config.ts';
import type { AgentAdapter, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

async function fixture(){
  const root=tempDir('mads-sessions-');
  const projects=['p','q'].map(id=>{const dir=path.join(root,id);fs.mkdirSync(dir);return {id,name:id,root:dir,exchangePrefix:id.toUpperCase()}});
  const store=closeLater(new Store(path.join(root,'db')));
  const sent:{agent:string;prompt:string;runId:string}[]=[];
  const live={now:0,peak:0};
  const gates:((()=>void)|undefined)[]=[];
  const script={hold:false,reply:(_agent:string,_input:RunInput,_n:number)=>'OK' as string,fail:false};
  const agent=(id:'claude'|'codex'|'gpt'):AgentAdapter=>({
    agent:id,async probe(){return {agent:id,models:Object.values(codexPolicyFor(projects[0] as any).purposes).map((x:any)=>x.model),
      available:true,streaming:true,imageInput:'unsupported',sessionResume:'unsupported',cancel:'native',automatedInvocation:true,notes:[],probedAt:new Date().toISOString()}},
    async *run(input,signal){
      sent.push({agent:id,prompt:input.prompt,runId:input.runId});
      live.now++;live.peak=Math.max(live.peak,live.now);
      try{
        yield {type:'started',model:'fixture'};
        if(script.hold)await new Promise<void>(r=>gates.push(r));
        if(script.fail)throw Error('Provider disconnected');
        if(signal.aborted){yield {type:'interrupted'};return;}
        yield {type:'completed',text:script.reply(id,input,sent.length)};
      }finally{live.now--}
    }
  });
  const make=()=>new Broker(store,{projects} as any,{claude:agent('claude'),codex:agent('codex'),gpt:agent('gpt')},
    {handoff:path.join(root,'handoff'),imports:path.join(root,'imports')},()=>{},()=>{});
  const b=make();await b.probeAll();
  const settle=async()=>{
    for(let i=0;i<1200;i++){
      if(!store.get("SELECT id FROM runs WHERE status IN ('queued','running')"))return;
      await new Promise(r=>setTimeout(r,5));
    }
    throw Error('never settled '+JSON.stringify(b.sessionState()));
  };
  const until=async(ok:()=>boolean)=>{for(let i=0;i<400&&!ok();i++)await new Promise(r=>setTimeout(r,5));assert.ok(ok())};
  const ask=(chat:string,agentId:'claude'|'codex'|'gpt',key:string,body='Check it')=>
    b.postOwnerMessage(chat,{body,recipients:[agentId],mode:'direct',client:'web-ui',idempotencyKey:key});
  return {b,make,store,sent,live,gates,script,settle,until,ask};
}


const state=(store:Store,run:string)=>store.get<{state:string}>('SELECT state FROM starts WHERE run_id=?',run)?.state;
const queuedRun=(store:Store)=>store.get<{id:string,output_message_id:string}>("SELECT id,output_message_id FROM runs WHERE status='queued' AND started_at IS NULL")!;

test('P2-I1: one execution owner per run: repeated restores and a direct execute join it; the slot stays held until it settles',async()=>{
  const {b,store,sent,gates,script,settle,until,ask}=await fixture();
  b.setMaxSessions(1);script.hold=true;
  const chat=b.createConversation('p','A'),other=b.createConversation('q','B');
  ask(chat,'claude','a');await until(()=>sent.length===1);
  ask(other,'codex','b');await until(()=>!!store.get("SELECT 1 FROM runs WHERE status='queued'"));
  const waiting=queuedRun(store).id;
  assert.equal(state(store,waiting),'waiting');
  b.resumeSessionWaiters();b.resumeSessionWaiters();void (b as any).execute(waiting,undefined);
  gates.shift()!();
  await until(()=>sent.length===2);
  await new Promise(r=>setTimeout(r,40));
  b.resumeSessionWaiters();void (b as any).execute(waiting,undefined);
  await new Promise(r=>setTimeout(r,40));
  assert.equal(sent.filter(x=>x.runId===waiting).length,1,'one provider call');
  assert.ok(b.sessions.holds(waiting),'the running owner keeps its slot');
  assert.equal(state(store,waiting),'running');
  script.hold=false;while(gates.length)gates.shift()!();
  await settle();
  assert.equal(state(store,waiting),'settled');assert.equal(b.sessionState().active,0);
});

test('P2-I5: a restart while waiting or preparing resumes the request once; a run past preparation is never replayed',async()=>{
  const {b,make,store,sent,gates,script,until,settle,ask}=await fixture();
  b.setMaxSessions(1);script.hold=true;
  const chat=b.createConversation('p','A'),other=b.createConversation('q','B');
  ask(chat,'claude','a');await until(()=>sent.length===1);
  const started=sent[0].runId;
  ask(other,'codex','b');await until(()=>!!store.get("SELECT 1 FROM runs WHERE status='queued'"));
  const pending=queuedRun(store).id;
  // A crash in preparation: the record says preparing and the wait marker is gone.
  store.run("UPDATE starts SET state='preparing' WHERE run_id=?",pending);
  store.run("DELETE FROM settings WHERE key=?",'sessionWait:'+pending);
  const next=make();
  assert.equal(store.run_(started)?.status,'cancel_uncertain','the started run is not replayed');
  assert.equal(state(store,started),'uncertain');
  assert.equal(store.run_(pending)?.status,'queued','the request in preparation survives');
  await next.probeAll();next.setMaxSessions(2);next.resumeSessionWaiters();
  await until(()=>sent.length===2);
  assert.equal(sent[1].runId,pending);
  script.hold=false;while(gates.length)gates.shift()!();
  await settle();
  assert.equal(sent.filter(x=>x.runId===started).length,1);assert.equal(sent.filter(x=>x.runId===pending).length,1);
});

test('P2-I7, P2-I8: settlement is idempotent across restarts; a stale generation can neither move nor settle a newer owner',async()=>{
  const {b,make,store,sent,gates,script,until,ask}=await fixture();
  script.hold=true;
  const chat=b.createConversation('p','A');
  ask(chat,'claude','a');await until(()=>sent.length===1);
  const run=sent[0].runId;
  make();
  assert.equal(state(store,run),'uncertain');
  store.run("UPDATE runs SET status='interrupted' WHERE id=?",run);   // stop evidence recorded, then a crash before cleanup
  const third=make();make();
  assert.equal(state(store,run),'settled');
  assert.equal(third.sessionState().unconfirmed,0);
  while(gates.length)gates.shift()!();
  const starts=new Starts(store);
  const r2=store.run_(run)!;
  store.run("UPDATE runs SET status='queued', started_at=NULL WHERE id=?",run);
  store.run("UPDATE starts SET state='waiting' WHERE run_id=?",run);
  const g1=starts.own(store.run_(run)!,'p',undefined,undefined)!,g2=starts.own(store.run_(run)!,'p',undefined,undefined)!;
  assert.equal(g2,g1+1);
  assert.equal(starts.move(run,g1,['waiting'],'admitted'),false,'stale generation');
  starts.settle(run,g1);assert.equal(state(store,run),'waiting');
  assert.equal(starts.move(run,g2,['waiting'],'admitted'),true);
  void r2;
});

// ---------- Dispatcher 2B: admission in one transaction ----------
function admissionStore(){
  const root=tempDir('mads-admit-');
  const store=closeLater(new Store(path.join(root,'db')));
  const t=new Date().toISOString();
  store.ensureProject('p','P');
  store.run("INSERT INTO conversations (id,project_id,title,created_at) VALUES ('c','p','C',?)",t);
  const run=(id:string,reservation:string,paths:string[])=>{
    store.run("INSERT INTO reservations (id,project_id,conversation_id,agent,paths,brief,status,created_at) VALUES (?,'p','c','codex',?,'b','active',?)",reservation,JSON.stringify(paths),t);
    const m=store.insertMessage({conversationId:'c',sender:'system' as any,recipients:['codex'],status:'completed',body:'Assign',provenance:{kind:'mads-assign',reservation}} as any);
    store.run("INSERT INTO runs (id,conversation_id,agent,status,input_message_id,output_message_id,mode,created_at) VALUES (?,'c','codex','queued',?,?,'direct',?)",id,m.id,m.id,t);
    return store.run_(id)!;
  };
  return {store,run,starts:new Starts(store)};
}

test('P2-I2: admission takes a slot or nothing; no file paths are reserved',()=>{
  const {run,starts}=admissionStore();
  const a=run('ra','res_a',['Source/**']),b=run('rb','res_b',['source/module.ts']),c=run('rc','res_c',['Docs/readme.md']);
  const ga=starts.own(a,'p',undefined,undefined)!,gb=starts.own(b,'p',undefined,undefined)!,gc=starts.own(c,'p',undefined,undefined)!;
  assert.equal(starts.admit('ra',ga,0),'ok');
  assert.equal(starts.admit('rb',gb,0),'ok','overlapping paths are the agents\' business, not a refusal');
  assert.equal(starts.admit('rc',gc,3),'ok');
  assert.equal(starts.used(),3);
  const d=run('rd','res_d',['Other/x.ts']);const gd=starts.own(d,'p',undefined,undefined)!;
  assert.equal(starts.admit('rd',gd,3),'full','the limit is counted from the records');
  // A stale generation is refused and takes nothing.
  assert.equal(starts.admit('rd',gd-1,0),'gone');
});
