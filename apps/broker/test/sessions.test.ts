// MADS-047: Max concurrent sessions. Fixture agents only (no provider calls).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {Store} from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import {codexPolicyFor} from '../src/config.ts';
import type {AgentAdapter, RunInput} from '../src/contracts.ts';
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

test('Idle conversations hold no sessions; the limit is shared across projects and the fourth waits, then starts by itself',async()=>{
  const {b,sent,live,gates,script,settle,until,ask}=await fixture();
  const chats=Array.from({length:10},(_,i)=>b.createConversation(i<5?'p':'q','Chat '+i));
  assert.equal(b.sessionState().active,0,'ten idle conversations');
  b.setMaxSessions(3);
  script.hold=true;
  ask(chats[0],'claude','a');ask(chats[1],'codex','b');ask(chats[5],'gpt','c');ask(chats[6],'claude','d');
  await until(()=>sent.length===3);
  await new Promise(r=>setTimeout(r,30));
  assert.equal(sent.length,3);assert.equal(b.sessionState().active,3);
  assert.equal(b.sessionState().waiting.length,1);
  assert.equal(b.sessionState().waiting[0].title,'Chat 6');
  gates.shift()!();
  await until(()=>sent.length===4);
  script.hold=false;while(gates.length)gates.shift()!();
  await settle();
  assert.equal(live.peak,3);assert.equal(b.sessionState().active,0);
});

test('Limit 1: A → B → A and A → B → C → B → A complete in order without deadlock or lost replies',async()=>{
  for(const chain of [['@GPT find the version','Version 123','Used version 123'],
    ['@Claude please review','@GPT verify the API','Result 321','Reviewed 321','Closed']]){
    const {b,sent,live,script,settle,ask}=await fixture();
    b.setMaxSessions(1);
    const chat=b.createConversation('p','Chain');
    script.reply=(_a,_i,n)=>chain[n-1]??'Unexpected';
    ask(chat,'codex','chain');await settle();
    assert.deepEqual(sent.map(s=>s.agent),chain.length===3?['codex','gpt','codex']:['codex','claude','gpt','claude','codex']);
    assert.match(sent.at(-1)!.prompt,chain.length===3?/Version 123/:/Reviewed 321/);
    assert.equal(live.peak,1);assert.equal(b.sessionState().active,0);
  }
});

test('Provider failures release their session; after a restart an unconfirmed run keeps its slot and waiting requests resume for their recipient',async()=>{
  const {b,make,store,sent,script,settle,until,ask,gates}=await fixture();
  b.setMaxSessions(1);script.fail=true;
  const chat=b.createConversation('p','Fail');
  ask(chat,'claude','f1');await settle();ask(chat,'codex','f2');await settle();
  assert.equal(sent.length,2,'a failed run does not keep its slot');
  assert.equal(b.sessionState().active,0);
  script.fail=false;script.hold=true;
  const other=b.createConversation('q','Other');
  ask(chat,'claude','h1');ask(other,'gpt','h2');
  await until(()=>sent.length===3);
  const inFlight=sent[2].runId;
  const waitingRun=store.get<{id:string,output_message_id:string}>("SELECT id,output_message_id FROM runs WHERE status='queued' AND started_at IS NULL")!;
  const waitingFor=()=>JSON.parse(store.message(waitingRun.output_message_id)!.provenance).waitingFor;
  assert.equal(waitingFor(),'Waiting for an available session');
  const next=make();await next.probeAll();next.resumeSessionWaiters();
  assert.equal(store.run_(inFlight)?.status,'cancel_uncertain');
  assert.equal(store.run_(waitingRun.id)?.status,'queued','a request waiting for a session survives the restart');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(sent.length,3,'the unconfirmed run still holds the only slot');
  assert.deepEqual([next.sessionState().unconfirmed,next.sessionState().waiting.length],[1,1]);
  assert.equal(next.maxSessions(),1,'the setting survives restart');
  // The cut-off run's providers are confirmed gone: its slot frees and the waiting request starts for GPT.
  const {reconcileProcesses}=await import('../src/priorProcesses.ts');
  next.processesConfirmed(await reconcileProcesses(store,async()=>[]));
  assert.equal(store.run_(inFlight)?.status,'interrupted');
  await until(()=>sent.length===4);
  assert.deepEqual([sent[3].agent,sent[3].runId],['gpt',waitingRun.id]);
  assert.equal(waitingFor(),undefined);
  while(gates.length)gates.shift()!();
});
