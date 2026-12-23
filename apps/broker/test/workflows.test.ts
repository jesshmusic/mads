import { capacity } from '../src/routing.ts';
import { TEXT_EXT } from '../src/evidenceOps.ts';
import { ATTACH_TEXT_MAX, ATTACH_TEXT_TOTAL, ATTACH_IMAGE_EACH_MAX } from '../src/attachments.ts';
// Dispatcher phase 1 (docs/design/UNIFIED_DISPATCHER.md §4, §8.4, §13): the store's tables and the read-only work picture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { codexPolicyFor } from '../src/config.ts';
import type { AgentAdapter, RunInput } from '../src/contracts.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

async function fixture(access?:any,reply?:{image?:string,text:string}){
  const root=tempDir('mads-work-');
  const project={id:'p',name:'Project',root,exchangePrefix:'PT'};
  const store=closeLater(new Store(path.join(root,'db')));
  let release=()=>{};const gate={wait:false};
  const agent=(id:'claude'|'codex'|'gpt'):AgentAdapter=>({
    agent:id,async probe(){return {agent:id,models:Object.values(codexPolicyFor(project as any).purposes).map((x:any)=>x.model),
      available:true,streaming:true,imageInput:'unsupported',sessionResume:'unsupported',cancel:'native',automatedInvocation:true,notes:[],probedAt:new Date().toISOString()}},
    async *run(_input:RunInput,signal){
      yield {type:'started',model:'fixture'};
      if(gate.wait)await new Promise<void>(r=>{release=r;signal.addEventListener('abort',()=>r())});
      if(signal.aborted){yield {type:'interrupted'};return;}
      if(reply?.image)yield {type:'image',data:reply.image};
      yield {type:'completed',text:reply?.text??'Done'};
    }
  });
  const b=new Broker(store,{projects:[project]} as any,{claude:agent('claude'),codex:agent('codex'),gpt:agent('gpt')},
    {handoff:path.join(root,'handoff'),imports:path.join(root,'imports')},()=>{},()=>{},access);
  if(!access)await b.probeAll();
  return {b,store,gate,release:()=>release(),root};
}
const wait=async(f:()=>boolean)=>{for(let i=0;i<400&&!f();i++)await new Promise(r=>setTimeout(r,5));};

test('only the owner, the asker or 30 minutes close a question', async () => {
  const {b,store} = await fixture();
  const chat = b.createConversation('p','Chat');
  const question = '```question\n{"question":"Which format?","options":["CSV","JSON"]}\n```';
  const say = (sender: any, body: string) => store.insertMessage({conversationId:chat, sender, recipients:['owner'], status:'completed', body});
  const pending = () => b.pendingQuestions().map(q => q.messageId);
  const first = say('claude', question);
  say('claude', 'Meanwhile, more progress.');
  say('codex', 'Review finished.');
  say('owner', 'Unrelated.');
  assert.deepEqual(pending(), [first.id]);
  say('codex', '```question-withdrawn\n```');
  assert.deepEqual(pending(), [first.id]);
  say('claude', '```question-withdrawn\n```');
  assert.deepEqual(pending(), []);
  const second = say('claude', question);
  b.dismissQuestion(second.id);
  assert.deepEqual(pending(), []);
  assert.throws(() => b.dismissQuestion(second.id), /already closed/);
  const old = say('claude', question);
  store.run('UPDATE messages SET created_at=?,completed_at=NULL WHERE id=?', new Date(Date.now() - 31 * 60_000).toISOString(), old.id);
  assert.deepEqual(pending(), []);
});

test('The dispatcher tables exist, and an assignment can have only one live attempt',async()=>{
  const {store}=await fixture();
  for(const t of ['workflows','assignments','attempts','deliveries','outputs','revisions','claims'])
    assert.ok(store.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?",t),t);
  const at=new Date().toISOString();
  store.run("INSERT INTO attempts (id,assignment_id,project_id,agent,status,claimed_at) VALUES ('a1','as1','p','claude','running',?)",at);
  assert.throws(()=>store.run("INSERT INTO attempts (id,assignment_id,project_id,agent,status,claimed_at) VALUES ('a2','as1','p','claude','claimed',?)",at));
  store.run("UPDATE attempts SET status='completed' WHERE id='a1'");
  store.run("INSERT INTO attempts (id,assignment_id,project_id,agent,status,claimed_at) VALUES ('a2','as1','p','claude','claimed',?)",at);
});

const at=()=>new Date().toISOString();


test('the last day of the week spends the allowance the thresholds would hold back', () => {
  const now = Date.now(), hour = 3_600_000;
  const at = (short: number, week: number, reset: number) => capacity({id:'claude',ready:true,files:true,edit:true,web:false,busy:false,points:0,
    short:{remaining:short,reset:now+hour},week:{remaining:week,reset:now+reset}}, {reserve:5,specialist:10}, now);
  assert.equal(at(50, 9, 72*hour).specialist, true);
  assert.deepEqual([at(50, 9, 20*hour).specialist, at(50, 3, 20*hour).reserved], [false, false]);
  assert.equal(at(50, 0, 20*hour).reserved, true);
  assert.equal(at(3, 50, 20*hour).reserved, true);
});

test('text, drawing and image limits follow what the agents accept', () => {
  assert.ok(TEXT_EXT.test('profiles.svg'));
  assert.deepEqual([ATTACH_TEXT_MAX, ATTACH_TEXT_TOTAL, ATTACH_IMAGE_EACH_MAX], [500_000, 700_000, 7_500_000]);
});

test('a generated picture and an SVG drawing are saved and attached to the reply', async () => {
  const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>";
  const png = Buffer.from([0x89,0x50,0x4e,0x47,1,2,3]).toString('base64');
  const {b,store} = await fixture(undefined,{image:png,text:'Here.\n\n```shared-file\n'+JSON.stringify({name:'profiles.svg',text:svg})+'\n```'});
  const chat = b.createConversation('p','Chat');
  b.postOwnerMessage(chat,{body:'Draw it',recipients:['codex'],mode:'direct',idempotencyKey:'draw-1'} as any);
  const attached = () => store.all<{provenance:string}>("SELECT provenance FROM messages WHERE sender='codex'").flatMap(m => JSON.parse(m.provenance||'{}').attachments ?? []);
  await wait(() => attached().length === 2);
  assert.deepEqual(attached().map((a:any) => [a.name.replace(/-\w{6}-/,'-'), a.kind]), [['image-1.png','image'],['profiles.svg','text']]);
});
