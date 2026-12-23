// Isolated browser review. No provider processes, connectors, production scheduler or installed data.
// Besides the sample chats it seeds one frozen snapshot, the session 'Live: build the export feature' (scripts/preview-session.mjs):
// Claude and Codex running (activity line, tool steps, changed files), GPT waiting on an access request (Allow/Deny work),
// a queued and a delivered hand-off note, a lead question, an image in a reply, a failed and a stopped turn, a usage-limit
// notice, board tasks in every column linked to the session, and a production plan (done/running/blocked/replaced) for the
// Checklist and Timeline tabs. Nothing plays over time; restart the preview to reset it. Skip it with --no-live.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'vite';
import {chats,tasks} from './preview-data.mjs';
import {Store} from '../apps/broker/src/store.ts';
import {Broker} from '../apps/broker/src/core.ts';
import {StudioServer} from '../apps/broker/src/server.ts';
import {codexPolicyFor} from '../apps/broker/src/config.ts';
import {markReleaseSeen} from '../apps/broker/src/release.ts';
import {seedLiveSession} from './preview-session.mjs';

const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mads-review-')));
const project={id:'preview',name:'MADS · UI preview',root:dir,exchangePrefix:'DEMO'};
const store=new Store(':memory:');
const models=Object.values(codexPolicyFor(project).purposes).map(p=>p.model);
function fixture(agent){
  return {agent,models,async probe(){return {agent,available:true,streaming:true,models,notes:['Simulated preview agent'],imageInput:'unsupported',cancel:'native',sessionResume:'unsupported',automatedInvocation:true,probedAt:new Date().toISOString()}},
    async *run(i){
      yield {type:'started',model:'preview'};
      const raw=store.get("SELECT body FROM messages WHERE conversation_id=? AND sender='owner' ORDER BY seq DESC LIMIT 1",i.conversationId)?.body??'';
      const text=raw.trim().replace(/^@(?:codex|gpt|claude)\s+/i,'').replace(/^please\s+/i,'');
      const add=text.match(/^(?:add|create|make) (?:a |an |new )*task(?: (?:called|to|for|named))?[: ]+(.{1,190})$/i);
      const move=text.match(/^move ([\w-]+) to (in progress|todo|to do|parked)$/i);
      const status={'in progress':'IN PROGRESS',todo:'TODO','to do':'TODO',parked:'PARKED'};
      const task=add?{op:'create',title:add[1],status:'TODO'}:move?{op:'update',id:move[1].toUpperCase(),status:status[move[2].toLowerCase()]}:null;
      const already=add&&b.board.list(pid).find(t=>t.title.toLowerCase()===add[1].toLowerCase());
      const answer=already?'On the preview board · '+already.id+' '+already.title:task?'Updating the preview board.\n\n```board\n'+JSON.stringify(task)+'\n```':
        /^(?:list|show)(?: me)? (?:the )?(?:files|project files)/i.test(text)?b.projectFiles(pid).files.map(f=>'- '+f.name).join('\n')||'No shared files yet.':
        /^(?:list|show)(?: me)? (?:the )?tasks/i.test(text)?b.board.list(pid).map(t=>'- '+t.id+' · '+t.title+' · '+t.status).join('\n'):
        'Try **Add a task called Check the lighting**, **Show tasks**, or **Show files**. This preview uses simulated agents.';
      yield {type:'completed',text:'**Preview** · '+(i.write?'Can edit project files.':'Source files are read only.')+'\n\n'+answer};
    }};
}
const broker=new StudioServer(()=>b,dir,console.error);
const b=new Broker(store,{projects:[project]},Object.fromEntries(['codex','gpt','claude'].map(a=>[a,fixture(a)])),
  {handoff:path.join(dir,'handoff'),imports:path.join(dir,'imports')},broker.broadcast,()=>{});
const pid=project.id;
for(const title of chats){
  const id=b.createConversation(pid,title);
  b.notice(id,'**Preview conversation** · '+title);
}
// Representative sidebar states for design checks: task chats (one whose title already names its task), a question
// waiting for the owner, an unread reply, a pin and a long title.
const extra=title=>{const id=b.createConversation(pid,title);b.notice(id,'**Preview conversation** · '+title);return id;};
store.setSetting('taskConv:'+pid+':MADS-033',extra('MADS-033 Simplify task details'));
store.setSetting('taskConv:'+pid+':MADS-037',extra('Polish the shared files view'));
const asked=extra('Choose the export format');
store.insertMessage({conversationId:asked,sender:'claude',recipients:[],status:'completed',body:'Two ways to do it.\n\n```question\n{"question":"Which export format?","options":["Markdown","PDF"]}\n```'});
const unread=extra('Review the release notes draft');
store.insertMessage({conversationId:unread,sender:'codex',recipients:[],status:'completed',body:'Draft is ready for review.'});
store.setSetting('convPin:'+extra('Pinned: weekly planning'),new Date().toISOString());
extra('A deliberately long conversation title that must truncate cleanly with an ellipsis in the sidebar');
const conv=b.createConversation(pid,'Development review');
store.setSetting('setupCompletedAt',new Date().toISOString());markReleaseSeen(store);
await b.probeAll();
b.setRoutingOptions({enabled:true,delegate:true,driver:'claude',preset:'Prefer Codex'});
store.setSetting('teamDefault:'+conv,'on');
b.changeBoard(pid,'owner',[
  {op:'create',id:'MADS-033',title:'Simplify task details',priority:'P1',status:'IN PROGRESS',detail:'## What changed\n\n- Centered task view\n- **Click to edit** notes and details\n- Project attachments'},
  {op:'create',id:'MADS-037',title:'Shared project files',priority:'P2',status:'TODO',detail:'View files from any conversation in the project.'}
]);
b.changeBoard(pid,'owner',tasks.map(t=>({op:'create',...t})));
b.saveProjectFile(pid,'Review notes.md',Buffer.from('A sample file shared across this project.\nTry opening it from a new conversation.'),'MADS-033');
b.saveProjectFile(pid,'Milestone.txt',Buffer.from('This is a disposable development workspace. Your installed app is separate.'));
b.postOwnerMessage(conv,{body:'Show me what changed in this milestone.',mode:'direct',recipients:[],idempotencyKey:'start'});
b.notice(conv,'**Development preview** · Sample data and simulated agents. Try **Add a task called Check lighting**, open **MADS-033** in Activity, or select **Files**. Your installed workspace stays separate.');
if(!process.argv.includes('--no-live'))seedLiveSession({b,store,dir,pid});
const heartbeat=setInterval(()=>broker.broadcast(conv,0,'preview.ready',{}),2000);heartbeat.unref();
const target='http://127.0.0.1:'+await broker.listen(0);
const port=Number(process.argv.find(a=>a.startsWith('--port='))?.split('=')[1] ?? (process.argv.includes('--schedules')?5185:process.argv.includes('--review')?5184:5183));
if(!Number.isInteger(port)||port<5183||port>5199)throw new Error('Use a preview port between 5183 and 5199.');
const origin='http://127.0.0.1:'+port;
const vite=await createServer({root:path.resolve('apps/web'),envFile:false,server:{host:'127.0.0.1',port,strictPort:true,cors:false,
  proxy:{'/api':{target,changeOrigin:true,configure(proxy){proxy.on('proxyReq',p=>p.setHeader('origin',target))}}}},
  plugins:[{name:'local-preview',enforce:'pre',transform(source,id){
    if(id.endsWith('/src/api.ts') && port>5184)return source.replace('http://127.0.0.1:5184',origin);
  },configureServer(server){
    server.middlewares.use((req,res,next)=>{
      if(req.url==='/__mads_preview_session'&&req.method==='POST'&&req.headers.origin===origin&&req.headers.host===origin.slice(7)){
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(JSON.stringify({token:broker.mintLaunchToken()}));return;
      }
      const p=req.url.split('?')[0];
      const liveRoute=(req.method==='GET'&&p==='/api/projects/preview/image')||(req.method==='POST'&&/^\/api\/access-requests\/acc_\w+$/.test(p));   // the seeded session's image and Allow/Deny
      const denied=req.headers.host!==origin.slice(7) || (req.headers['sec-fetch-site']==='cross-site' && req.headers['sec-fetch-mode']!=='navigate') || (req.headers.origin && req.headers.origin!==origin) ||
        (p.startsWith('/api') && !liveRoute && (!/^\/api\/(?:session|state|agents|conversations|messages|routing|run-budget|edit-requests|board|projects\/preview|attachments|production|queue|settings|usage|events|runs)(?:\/|$)/.test(p) ||
        /(?:setup|access|open|submit|launch|restore|connector|external|authenticate|import|execute|unattended|jobs\/run|\/image|\/remove|\/reset)/.test(p) ||
        (req.method!=='GET' && req.headers.origin!==origin)));
      if(denied){res.writeHead(403,{'Content-Type':'application/json'});res.end('{"error":"Not available in preview."}');return}
      next();
    });
  },transformIndexHtml(html){return html.replace('<title>MADS','<meta name="mads-preview" content="interactive"><title>Interactive preview · MADS')}}]});
await vite.listen();
console.log('MADS preview ready at '+origin);
