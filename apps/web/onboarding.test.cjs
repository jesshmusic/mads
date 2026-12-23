const test=require('node:test');
const assert=require('node:assert/strict');
const ts=require('typescript');
const fs=require('node:fs');
const React=require('react');
function component(name,imports={}){
  const fileName=__dirname+'/src/'+name+'.tsx';
  const {outputText}=ts.transpileModule(fs.readFileSync(fileName,'utf8'),{fileName,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const exports={};
  new Function('exports','require',outputText)(exports,id=>imports[id]??(id==='./ui/Pick.tsx'?{Pick:()=>null,plainOptions:x=>x}:id.startsWith('./ui/')?{Dialog:()=>null,Pop:()=>null}:id==='./Controls.tsx'?component('Controls',{'./icons.tsx':iconsStub}):id==='./readiness.ts'?require('./src/readiness.ts'):id.startsWith('../../broker/')?require('../'+id.slice(6)):require(id)));
  return exports;
}
const iconsStub={BackButton:({onClick,label='Back',title})=>React.createElement('button',{type:'button',className:'back-btn','aria-label':label,title:title??label,onClick},'Back'),Icon:()=>null};
const connectionModule=component('Connections',{'./api.ts':{post:()=>assert.fail('unexpected connection')},'./icons.tsx':iconsStub});
const {saveSetup}=component('Wizard',{'./Connections.tsx':connectionModule,'./icons.tsx':iconsStub,'./api.ts':{post:()=>assert.fail('unexpected call')}});
test('Personal chat has no file access, editing, or outgoing message',async()=>{
  const calls=[];
  await saveSetup({name:'Personal chats',root:'',folderless:true,agents:[{id:'claude',selected:true,grant:'chat'},{id:'gpt',selected:false,grant:'off'}]},{},async(url,body)=>{calls.push([url,body]);return {id:'new'}});
  assert.deepEqual(calls.map(c=>c[0]),['/api/projects','/api/privacy','/api/privacy','/api/conversations','/api/setup/complete']);
  assert.equal(calls[1][1].share,true);
  assert.equal(calls[1][1].files,false);
  assert.equal(calls[2][1].enabled,false);
  assert.equal('handoffs' in calls[3][1],false);
});
test('Project grants the reviewed file sharing and retries without duplicating saved records',async()=>{
  const plan={name:'Sample',root:'C:/Example',folderless:false,agents:[{id:'claude',grant:'read',selected:true},{id:'codex',grant:'read',selected:true},{id:'gpt',grant:'chat',selected:true}]};
  const saved={},calls=[];
  let fail=true;
  async function send(url,body){
    calls.push([url,body]);
    if(url==='/api/setup/complete'&&fail){fail=false;throw Error('temporary error')}
    return {id:url==='/api/projects'?'p':'c'};
  }
  await assert.rejects(saveSetup(plan,saved,send),/temporary/);
  await saveSetup(plan,saved,send);
  for(const path of ['/api/projects','/api/conversations'])assert.equal(calls.filter(c=>c[0]===path).length,1);
  assert.ok(calls.find(([,b])=>b.agent==='claude')[1].files);
  assert.ok(calls.find(([,b])=>b.agent==='codex')[1].files);
  assert.ok(!calls.some(([url])=>/claude-writes|codex-chat-writes/.test(url)));
  assert.ok(!calls.some(([url])=>/agent-handoffs/.test(url)));
  assert.equal(calls.find(([url,b])=>b.agent==='gpt')[1].files,false);
});
