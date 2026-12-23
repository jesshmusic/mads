// Static snapshot of a complex session "with everything cooking", seeded straight into the preview store at startup.
// Nothing here plays over time: no timers, no scripts, no agents. Runs marked running never finish; timestamps are
// fixed offsets from startup. Used by scripts/preview.mjs (see its header). Preview-only: it writes only to the
// in-memory store and the preview's temp folder.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {agentNotice} from '../apps/broker/src/agentNotice.ts';

export const LIVE_TITLE='Live: build the export feature';

function crc(buf){let c,crcv=0xffffffff;for(const byte of buf){c=(crcv^byte)&0xff;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crcv=(crcv>>>8)^c}return(crcv^0xffffffff)>>>0}
function chunk(type,data){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const td=Buffer.concat([Buffer.from(type),data]);const c=Buffer.alloc(4);c.writeUInt32BE(crc(td));return Buffer.concat([len,td,c])}
/** A small generated mockup PNG (a bordered panel with a header bar), no external files. */
export function mockupPng(w=160,h=100){
  const rows=[];
  for(let y=0;y<h;y++){const row=Buffer.alloc(1+w*3);for(let x=0;x<w;x++){
    const edge=x<3||y<3||x>=w-3||y>=h-3,bar=y<22,btn=y>h-26&&y<h-10&&x>w-60&&x<w-12;
    const [r,g,b]=edge?[60,70,90]:bar?[58,123,213]:btn?[46,160,100]:[240,243,248];row[1+x*3]=r;row[2+x*3]=g;row[3+x*3]=b}rows.push(row)}
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w,0);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(Buffer.concat(rows))),chunk('IEND',Buffer.alloc(0))]);
}

const minutes=n=>new Date(Date.now()-n*60_000).toISOString();

export function seedLiveSession({b,store,dir,pid}){
  const conv=b.createConversation(pid,LIVE_TITLE);
  const T=(id,tbl,cols)=>store.run(`UPDATE ${tbl} SET ${Object.keys(cols).map(k=>k+'=?').join(',')} WHERE id=?`,...Object.values(cols),id);
  // One agent turn: the owner's (or hand-off) input, the agent's output message and the run row.
  let n=0;
  const turn=o=>{
    const input=store.insertMessage({conversationId:conv,sender:o.from??'owner',recipients:[o.agent],status:'completed',body:o.ask,provenance:{client:'web-ui',...(o.workItem?{workItem:o.workItem}:{})}});
    const out=store.insertMessage({conversationId:conv,sender:o.agent,recipients:[],status:o.status==='running'?'streaming':o.status,body:o.body??'',replyTo:input.id,
      provenance:{changedPaths:o.files?Object.keys(o.files):undefined,changeSnippets:o.files,error:o.error,...(o.prov??{})}});
    const runId='run_live'+(++n);
    store.run('UPDATE messages SET run_id=? WHERE id=?',runId,out.id);
    const started=minutes(o.start),ended=o.end==null?null:minutes(o.end);
    store.run(`INSERT INTO runs (id,conversation_id,agent,status,input_message_id,output_message_id,mode,model,created_at,started_at,ended_at,error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      runId,conv,o.agent,o.status,input.id,out.id,'direct','preview',started,started,ended,o.error??null);
    T(input.id,'messages',{created_at:started,completed_at:started});
    T(out.id,'messages',{created_at:started,completed_at:ended});
    for(const [name,status] of o.tools??[])store.appendEvent(conv,runId,'tool.status',{runId,name,status});
    if(o.doing)b.nowDoing.set(runId,{what:o.doing,since:started});
    return {runId,input,out};
  };
  const diff=(oldS,newS)=>oldS.split('\n').map(l=>'- '+l).concat(newS.split('\n').map(l=>'+ '+l)).join('\n');

  // Project files the session refers to.
  fs.mkdirSync(path.join(dir,'mockups'),{recursive:true});
  fs.writeFileSync(path.join(dir,'mockups','export-dialog.png'),mockupPng());
  const refs=path.join(dir,'design-refs');fs.mkdirSync(refs,{recursive:true});
  fs.writeFileSync(path.join(refs,'export-spec.md'),'Export spec (preview sample).\n');

  // Board tasks across the columns, linked to this session.
  const tasks=[
    {id:'EXP-1',title:'Choose export formats',status:'DONE',priority:'P1'},
    {id:'EXP-2',title:'Implement CSV and JSON exporters',status:'IN PROGRESS',priority:'P1'},
    {id:'EXP-3',title:'Write exporter tests',status:'IN PROGRESS',priority:'P2'},
    {id:'EXP-4',title:'Add the Export button to the toolbar',status:'TODO',priority:'P2'},
    {id:'EXP-5',title:'Document the export format',status:'TODO',priority:'P3'},
    {id:'EXP-6',title:'Large-file streaming export',status:'PARKED',priority:'P3'}];
  b.changeBoard(pid,'owner',tasks.map(t=>({op:'create',...t})));
  for(const t of tasks)store.setSetting('taskConv:'+pid+':'+t.id,conv);

  // Turns, oldest first (minutes before startup).
  turn({agent:'claude',ask:'Plan the export feature: formats, API and tests.',status:'completed',start:42,end:38,
    body:'Plan ready. **CSV** and **JSON**, one exporter module each, a shared `ExportOptions`, tests by Codex, review by GPT.\n\n![Export dialog mockup](mockups/export-dialog.png)\n\n```question\n{"question":"Start with CSV?","options":["CSV","JSON"]}\n```',
    files:{'src/export/options.ts':diff('','export interface ExportOptions { format: "csv" | "json"; includeHeaders: boolean }')},tools:[['Read','completed'],['Write','completed']]});
  turn({agent:'codex',ask:'Draft fixtures for the exporter tests.',status:'failed',start:34,end:31,error:'Simulated build step exited with code 1: fixtures/large.csv is missing',
    body:'Simulated build step exited with code 1: fixtures/large.csv is missing.',tools:[['commandExecution','failed']]});
  turn({agent:'claude',ask:'Try a streaming exporter for very large files.',status:'interrupted',start:28,end:26,body:'Starting a streaming reader, then',tools:[['Read','completed']]});
  // Running now.
  const lead=turn({agent:'claude',ask:'Implement the CSV and JSON exporters.',workItem:'w_live3',status:'running',start:9,end:null,doing:'Editing src/export/csv.ts',
    body:'Implementing the CSV exporter now: quoting rules and header handling are in place, JSON is next.',
    tools:[['Read','completed'],['Edit','completed'],['PowerShell','completed'],['Edit','started']],
    files:{'src/export/csv.ts':diff('export function toCsv() {}','export function toCsv(rows, o) {\n  return rows.map(r => r.map(quote).join(",")).join("\\n");\n}')}});
  const codex=turn({agent:'codex',ask:'Write the exporter tests.',workItem:'w_live2',status:'running',start:7,end:null,doing:'Running tests',
    body:'Added the CSV cases; JSON edge cases are next.',tools:[['fileChange','completed'],['fileChange','completed'],['commandExecution','started']],
    files:{'tests/export/csv.test.ts':diff('','it("quotes commas", () => {})'),'tests/export/json.test.ts':diff('','it("round-trips nested rows", () => {})'),
      'tests/export/fixtures.ts':diff('','export const rows = [["a,b","c"]];'),'package.json':diff('"test": "node --test"','"test": "node --test tests/export"')}});
  const gpt=turn({agent:'gpt',ask:'Review the export design against the spec.',status:'running',start:4,end:null,doing:'Waiting for your answer on design-refs/export-spec.md',
    body:'',tools:[['read_file','completed'],['request_access','started']]});

  turn({agent:'claude',ask:'Quick question before I continue.',status:'completed',start:3,end:3,
    body:'One decision before the button work.\n\n```question\n{"question":"Should Export include hidden columns?","options":["Include them","Skip them"]}\n```'});

  // Pending access request from GPT (Allow / Deny works through the normal route).
  const real=fs.realpathSync.native(refs);
  const reqId='acc_livepreview1';
  const am=store.insertMessage({conversationId:conv,sender:'system',recipients:['owner'],status:'completed',
    body:`GPT asks to read **${real}**: the spec lives outside the project folder and the review needs it.`,
    provenance:{accessRequest:{id:reqId,runId:gpt.runId,requestedBy:'gpt',operation:'read',path:real,reason:'The spec lives outside the project folder and the review needs it.',status:'pending'}}});
  T(am.id,'messages',{created_at:minutes(3)});
  b.accessWaits.set(reqId,ok=>{
    if(!b.accessWaits.has(reqId))return;b.accessWaits.delete(reqId);
    const cur=store.message(am.id);const p=JSON.parse(cur.provenance||'{}');p.accessRequest.status=ok?'allowed':'denied';
    store.run('UPDATE messages SET provenance=? WHERE id=?',JSON.stringify(p),am.id);
    b.emit(conv,null,'message.updated',{message:store.message(am.id)});
  });

  // Hand-offs (cards show the newest MADS note tagged with their agent) and a usage-limit style note.
  const note=(agent,body,ago)=>{agentNotice(b,conv,agent,body);const m=store.get("SELECT id FROM messages WHERE conversation_id=? ORDER BY seq DESC LIMIT 1",conv);T(m.id,'messages',{created_at:minutes(ago),completed_at:minutes(ago)})};
  note('claude',"Codex's hand-off reached Claude in its current turn.",5);
  note('codex',"Claude's hand-off to Codex is waiting: Codex is working on the exporter tests. It goes out after that.",2);
  const lim=b.notice(conv,'The Claude plan limit is used up; it resets at 6:00 PM. MADS starts no Claude work before then; hand-offs and owner-away work wait and go on after.');
  void lim;
  store.run("UPDATE messages SET created_at=? WHERE id=(SELECT id FROM messages WHERE conversation_id=? ORDER BY seq DESC LIMIT 1)",minutes(1),conv);

  // Production run with a plan: done, running, blocked, replaced, ready.
  const prod='prod_livepreview';
  store.run(`INSERT INTO production_runs (id,project_id,conversation_id,schedule_id,title,status,tasks,agents,start_snapshot,ends_at,created_at,started_at) VALUES (?,?,?,?,?,'RUNNING',?,?,?,?,?,?)`,
    prod,pid,conv,null,LIVE_TITLE,JSON.stringify(tasks.slice(0,5).map(t=>t.id)),JSON.stringify(['claude','codex','gpt']),'[]',null,minutes(40),minutes(40));
  for(const [m,type,detail] of [[40,'started','Started with EXP-1, EXP-2, EXP-3, EXP-4, EXP-5'],[31,'nudge','Codex turn failed; MADS retried it with a smaller scope'],
    [20,'allowance','Claude plan limit used up until 6:00 PM'],[9,'dispatched','Claude started Implement CSV and JSON exporters'],[7,'dispatched','Codex started Write exporter tests']])
    store.run('INSERT INTO production_events (production_id,type,detail,at) VALUES (?,?,?,?)',prod,type,detail,minutes(m));
  const item=(id,task,agent,title,status,o={})=>store.run(`INSERT INTO work_items (id,project_id,task_id,conversation_id,title,agent,paths,brief,after,status,result,created_by,created_at,updated_at,kind,cls,v,run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,2,?)`,
    id,pid,task,conv,title,agent,'[]',title,JSON.stringify(o.after??[]),status,o.result??null,'claude',minutes(40),minutes(8),o.kind??'work',o.cls??'code',prod);
  item('w_live1','EXP-1','claude','Choose export formats','done');
  item('w_live3','EXP-2','claude','Implement CSV and JSON exporters','running');
  item('w_live2','EXP-3','codex','Write exporter tests','running');
  item('w_live4','EXP-4','codex','Add the Export button to the toolbar','blocked',{result:'Blocked: the toolbar module is locked by another change',after:['w_live3']});
  item('w_live5','EXP-4','codex','Add Export to the File menu instead','ready',{after:['w_live3']});
  store.setSetting('replacement:w_live5','w_live4');
  item('w_live6','EXP-5','gpt','Document the export format','ready',{kind:'research',cls:'research',after:['w_live3']});
  item('w_live7','EXP-2','gpt','Review the exporter change','awaiting-review',{kind:'review'});
  return conv;
}
