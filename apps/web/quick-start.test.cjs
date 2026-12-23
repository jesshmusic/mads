// Integration coverage for MADS-020 single-screen onboarding (owner authorization, 2026-12-15).
// This drives the *real* local broker end to end: the production StudioServer on loopback, a real Broker over an in-memory
// Store in a disposable temp profile, and synthetic (never live) agent adapters. It exercises the genuine saveQuickStart
// export from src/QuickStart.tsx — the same code the onboarding screen runs — by letting its HTTP calls hit the real
// /api endpoints with a real launch token and bearer, then asserts the broker's own state. No production code is changed.
const test=require('node:test');
const assert=require('node:assert/strict');
const ts=require('typescript');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../broker/src/store.ts');
const pro=!process.env.MADS_TEST_CORE&&fs.existsSync(__dirname+'/../broker/src/pro/broker.ts');
const Broker=pro?require('../broker/src/pro/broker.ts').ProBroker:require('../broker/src/core.ts').Broker;
const {StudioServer}=require('../broker/src/server.ts');
const {access}=require('../broker/src/privacy.ts');

// Load the real saveQuickStart from the .tsx via the same TypeScript transpile loader onboarding.test.cjs uses. Only
// saveQuickStart is needed, so the module's view/UI imports are stubbed; the default `post` is replaced with a stub that
// fails loudly, proving saveQuickStart only talks to the broker through the injected send.
function load(name,imports={}){
  const fileName=__dirname+'/src/'+name+'.tsx';
  const {outputText}=ts.transpileModule(fs.readFileSync(fileName,'utf8'),{fileName,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const exports={};
  new Function('exports','require',outputText)(exports,id=>imports[id]??(id.startsWith('./ui/')?{Dialog:()=>null,Pop:()=>null}:require(id)));
  return exports;
}
const anyIcons=new Proxy({},{get:()=>()=>null});
const {saveQuickStart}=load('QuickStart',{
  './Connections.tsx':{agentLabels:{claude:'Claude',codex:'Codex',gpt:'GPT'},Connections:()=>null},
  './logo/MadsLogo.tsx':{MadsWordmark:()=>null},
  './AccessPanel.tsx':{AccessPanel:()=>null},
  './Controls.tsx':{Button:()=>null},'./ui/IconButton.tsx':{IconButton:()=>null},'./ui/Pick.tsx':{Pick:()=>null,plainOptions:x=>x},
  './icons.tsx':anyIcons,
  './features.ts':{hasFeature:()=>pro},
  './api.ts':{host:undefined,post:()=>{throw new Error('saveQuickStart used the default post instead of the injected send')}},
});
const {startInstructionSetup}=load('InstructionSetup',{
  './Controls.tsx':{Button:()=>null},'./GuidanceSuggestions.tsx':{GuidanceSuggestions:()=>null},'./guidanceSuggestions.ts':{},'./guidanceChoices.ts':{},'../../broker/src/guidanceSection.ts':{},'./InstructionSetup.css':{},
  './api.ts':{get:()=>assert.fail('unexpected read'),post:()=>assert.fail('unexpected post')},
});

// A synthetic adapter: it records any run() call so a test can prove nothing was dispatched. It is never a live agent.
class Fake{
  constructor(agent){this.agent=agent;this.sent=[];if(agent==='claude'||agent==='codex')this.productionWorkspace='project';}
  async probe(){return {agent:this.agent,available:true,blocker:undefined,streaming:true,imageInput:'unsupported',
    sessionResume:'verified',cancel:'native',automatedInvocation:true,notes:[],models:undefined,generation:1,probedAt:new Date().toISOString()};}
  async *run(input){this.sent.push(input);yield {type:'completed',text:this.reply?.(input)??`${this.agent} should not have run`};}
}

async function harness(){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mas-quickstart-')));
  const store=new Store(path.join(dir,'studio.db'));
  const adapters={claude:new Fake('claude'),codex:new Fake('codex'),gpt:new Fake('gpt')};
  // No configDir: the profile is purely in this temp dir and nothing is persisted to a studio.config.json.
  const cfg={projects:[]};
  const broker=new Broker(store,cfg,adapters,{handoff:path.join(dir,'handoff'),imports:path.join(dir,'imports')},()=>{},()=>{});
  const server=new StudioServer(()=>broker,path.join(dir,'web'),()=>{});
  const port=await server.listen(0);
  const origin='http://127.0.0.1:'+port;
  const token=server.mintLaunchToken();
  const sess=await fetch(origin+'/api/session',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({token})});
  const {bearer}=await sess.json();
  // The send saveQuickStart receives: a real cross-checked HTTP call (exact Origin, bearer) to the production server.
  const send=async(url,body)=>{
    const res=await fetch(origin+url,{method:'POST',headers:{'content-type':'application/json',origin,authorization:'Bearer '+bearer},body:JSON.stringify(body??{})});
    const json=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(json.error||('HTTP '+res.status));
    return json;
  };
  const quiet=()=>{
    assert.deepEqual(store.all('SELECT * FROM runs'),[],'no agent runs were created');
    assert.deepEqual(store.all('SELECT * FROM messages'),[],'no messages were posted');
    for(const id of ['claude','codex','gpt'])assert.equal(adapters[id].sent.length,0,id+' was never dispatched');
  };
  return {dir,store,broker,adapters,send,quiet,close:()=>new Promise(r=>server.server.close(()=>r()))};
}

test('MADS-067: guided setup sends one visible owner request and edits memory only after the owner replies',async()=>{
  const h=await harness(),saved={};
  try{
    const root=fs.mkdtempSync(path.join(h.dir,'guidance-'));
    fs.writeFileSync(path.join(root,'MADS.md'),'# Existing project memory\n');
    fs.writeFileSync(path.join(root,'AGENTS.md'),'# Existing agent instructions\n');
    await saveQuickStart({name:'Imported workspace',root,board:true,driver:'claude',members:[
      {id:'claude',selection:{role:'Engineer',mode:'auto'}},
    ]},saved,h.send);
    h.quiet();
    h.adapters.claude.reply=()=>h.adapters.claude.sent.length===1 ? 'Would you like to add release notes?' :
      '```memory\n{"op":"add","text":"Write release notes for owner-visible changes."}\n```';
    const progress={},guide={id:'claude',name:'Claude',canSave:true};
    const files=['MADS.md','AGENTS.md'];
    const start=send=>startInstructionSetup(saved.project,saved.conversation,guide,files,false,progress,send);
    await assert.rejects(start(async(url,body)=>{
      const value=await h.send(url,body);
      if(url.endsWith('/messages'))throw Error('response lost');
      return value;
    }),/response lost/);
    assert.deepEqual(await start(h.send),{chat:saved.conversation,agent:'claude'});
    const settle=async()=>{
      for(let i=0;i<200;i++){
        if(!h.store.get("SELECT id FROM runs WHERE status IN ('queued','running')"))return;
        await new Promise(resolve=>setTimeout(resolve,5));
      }
      assert.fail('guided conversation did not settle');
    };
    await settle();
    const ownerMessages=h.store.all("SELECT sender,body,recipients FROM messages WHERE sender='owner'");
    assert.equal(ownerMessages.length,1);
    assert.deepEqual(JSON.parse(ownerMessages[0].recipients),['claude']);
    assert.match(ownerMessages[0].body,/MADS found MADS\.md, AGENTS\.md/);
    assert.match(ownerMessages[0].body,/confirm the draft before making any changes/);
    assert.equal(fs.readFileSync(path.join(root,'MADS.md'),'utf8'),'# Existing project memory\n');
    await h.send(`/api/conversations/${saved.conversation}/messages`,{
      body:'Yes, add the approved instruction.',recipients:['claude'],mode:'direct',idempotencyKey:'guided-confirmation',
    });
    await settle();
    assert.match(fs.readFileSync(path.join(root,'MADS.md'),'utf8'),/^# Existing project memory[\s\S]*Write release notes/);
    assert.equal(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8'),'# Existing agent instructions\n');
    assert.equal(h.adapters.claude.sent.length,2);
  }finally{await h.close();}
});

test('Folder project: lead, roles, file access, board kept, team chat, no outgoing work',async()=>{
  const h=await harness();
  try{
    const root=fs.realpathSync.native(fs.mkdtempSync(path.join(h.dir,'folderA-')));
    await saveQuickStart({name:'Field Journal',root,board:true,driver:'claude',members:[
      {id:'claude',selection:{role:'Engineer',mode:'auto'}},
      {id:'codex',selection:{role:'Reviewer',mode:'read-only'}},
      {id:'gpt'}, // not selected -> nonparticipant
    ]},{},h.send);

    const projects=h.store.all('SELECT * FROM projects');
    assert.equal(projects.length,1,'exactly one project');
    const pid=h.broker.cfg.projects[0].id;
    const p=h.broker.project(pid);
    assert.equal(p.folderless,false);
    assert.equal(p.root.toLowerCase(),root.toLowerCase(),'linked to the chosen folder');

    const claude=access(p,'claude'),codex=access(p,'codex'),gpt=access(p,'gpt');
    assert.deepEqual([claude.enabled,claude.share,claude.files,claude.role],[true,true,true,'Engineer']);
    assert.deepEqual([codex.enabled,codex.share,codex.files,codex.role],[true,true,true,'Reviewer']);
    assert.deepEqual([gpt.enabled,gpt.share,gpt.files],[false,false,false],'GPT nonparticipant stays off');

    // MADS-066: shared engineers can edit; there is no per-agent Ask or read-only mode.
    assert.equal(h.broker.chatMode(pid,'claude'),'auto');
    assert.equal(h.broker.chatMode(pid,'codex'),'auto');

    const opts=h.broker.routingOptions(pid);
    assert.equal(opts.enabled,true);
    assert.equal(opts.driver,'claude','the chosen lead drives');
    assert.equal(opts.delegate,true,'a 2+ agent team enables delegation');

    if(pro)assert.equal(h.broker.board.enabled(pid),true,'board kept on when requested');

    const convs=h.store.all('SELECT * FROM conversations WHERE project_id=?',pid);
    assert.equal(convs.length,1,'one first chat');
    assert.ok(h.store.getSetting('setupCompletedAt'),'onboarding marked complete');

    h.quiet();
  }finally{await h.close()}
});

test('Folderless chat: single lead, files off, board off, no hand-offs, no outgoing work',async()=>{
  const h=await harness();
  try{
    await saveQuickStart({name:'Personal chats',root:'',board:false,driver:'claude',members:[
      {id:'claude',selection:{role:'Engineer',mode:'read-only'}},
      {id:'codex'},
      {id:'gpt'},
    ]},{},h.send);

    const pid=h.broker.cfg.projects[0].id;
    const p=h.broker.project(pid);
    assert.equal(p.folderless,true,'started without a folder');

    const claude=access(p,'claude');
    assert.deepEqual([claude.enabled,claude.share,claude.files],[true,true,false],'shared but no file access when folderless');
    assert.equal(access(p,'codex').enabled,false,'unselected Codex off');
    assert.equal(access(p,'gpt').enabled,false,'unselected GPT off');
    // Folderless forces read only regardless of any requested mode.
    assert.equal(h.broker.chatMode(pid,'claude'),'read-only');
    assert.equal(h.store.getSetting('chatMode:'+pid+':claude'),undefined,'no file-access escalation attempted');

    const opts=h.broker.routingOptions(pid);
    assert.equal(opts.driver,'claude');
    assert.equal(opts.delegate,false,'a solo team does not delegate');
    if(pro)assert.equal(h.broker.board.enabled(pid),false,'optional board turned off');

    const conv=h.store.all('SELECT * FROM conversations WHERE project_id=?',pid)[0];

    h.quiet();
  }finally{await h.close()}
});
