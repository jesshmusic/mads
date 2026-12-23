import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePostMessage} from '../src/contracts.ts';
import {live,defaults,chooseRoute,windowInfo,capacity,share,savedOptions,validOptions,type Routing} from '../src/routing.ts';
const state=():Routing=>({options:{...defaults,enabled:true},candidates:live.map(id=>({id,ready:true,files:true,web:id==='gpt',edit:id!=='gpt',busy:false,points:0}))});

test('Team is opt-in, distinct from direct and manual rounds, and cannot carry client-supplied authority',()=>{
  const req={team:'auto',body:'Question',recipients:[],idempotencyKey:'team-test',routing:{edit:true}};
  assert.equal(parsePostMessage(req).routing,undefined);
  for(const patch of [{recipients:['codex']},{body:'@GPT hello'},{mode:'discussion'},{team:'write'}])
    assert.throws(()=>parsePostMessage({...req,...patch}));
  assert.equal(chooseRoute({...state(),options:defaults},'hello'),undefined);
});
test('Only settings and availability influence ordinary chat routing',()=>{
  const s=state();s.options.delegate=true;s.options.driver='codex';
  s.options.assignments={...s.options.assignments,design:['gpt','codex']};
  s.options.skills=[{name:'storage',agents:['claude']}];
  for(const mode of ['auto','plan','edit'] as const){
    const baseline=chooseRoute(s,'hello',mode)!;
    assert.equal(baseline.agent,'codex');assert.equal(baseline.edit,mode==='edit');
    assert.equal(baseline.coordinate,false);
    for(const prompt of ['Design an attachment library','Compare architectural trade-offs',
      'Review the storage migration then redesign it','- one\n- two','This is broken. Can you sort it out?',
      'Why did @Claude do that?', 'No code changes please','Fix interactive Houdini network']){
      assert.deepEqual(chooseRoute(s,prompt,mode),baseline,prompt);
    }
  }
  s.options.calls=1;s.candidates[0].points=20;
  assert.equal(chooseRoute(s,'Fix storage','edit')?.agent,'codex');
});
test('Conversation mode and grants govern editing regardless of wording',()=>{
  const s=state();
  s.options.driver='codex';
  for(const body of ['Can you fix the Allocation fields?', 'Could you please simplify Team settings?',
    'Investigate the issue and implement a solution.', 'Fix this', 'Make the inputs wider', 'Please update the tests. Can you run them too?']){
    assert.equal(chooseRoute(s,body,'edit')?.edit,true,body);
    assert.equal(chooseRoute(s,body,'plan')?.edit,false,body);
  }
  for(const body of ['Hello','How can I fix this?', 'Can you explain the code?', 'Investigate why it failed',
    'We need to quickly implement MADS-032. Claude may run out of usage.', 'Implement MADS-032. Do not edit any other files.', 'Fix the bug. Do not touch anything else.', 'Fix the UI. Do not edit README.md.', 'That still looks wrong', 'ReadOnlyIssue.md attached']){
    assert.equal(chooseRoute(s,body,'edit')?.edit,true,body);
    assert.equal(chooseRoute(s,body,'plan')?.edit,false,body);
  }
  for(const body of ['Write a plan for the change','Review the implementation and fix anything you find','Explain the project']){
    assert.equal(chooseRoute(s,body,'edit')?.edit,true,body);
    assert.equal(chooseRoute(s,body,'plan')?.edit,false,body);
  }
  for(const body of ['> Fix all the files','`Fix the layout`'])
    assert.equal(chooseRoute(s,body,'edit')?.edit,true,body);
  s.candidates.forEach(c=>c.edit=false);
  const chat=chooseRoute(s,'Can you fix the allocation inputs?','edit');
  assert.equal(chat?.agent,'codex');
  assert.equal(chat?.edit,false);
});
test('Reset proximity, unknown data, protected windows and shared limits',()=>{
 const s=state(),[a,b,g]=s.candidates;
 s.options.preset='Usage-aware';
 const now=Date.now(),hr=3600000;
 a.week=a.short=windowInfo(40,now+hr,now);
 b.week=b.short=windowInfo(40,now+5*hr,now);
 assert.ok(share(s.options,[a,b],now)>.5);
 b.week=b.short=windowInfo(10,now+hr,now);
 assert.ok(share(s.options,[a,b],now)<.5);
 b.short=undefined;
 assert.equal(share(s.options,[a,b],now),.5);
 a.week=g.week=windowInfo(100,now+hr,now);
 assert.equal(chooseRoute(s,'Research sources')?.agent,'claude');
 assert.equal(chooseRoute(s,'Fix parser','edit')?.agent,'claude');
 assert.equal(capacity(a,s.options,now+2*hr).known,false);
 b.week=windowInfo(92,now+72*hr);
 assert.equal(chooseRoute(s,'Fix parser','edit'),undefined);
 assert.equal(chooseRoute(s,'Fix interactive Houdini network','edit')?.agent,undefined);
 assert.equal(chooseRoute(s,'Fix interactive Houdini network','plan')?.edit,undefined);
});test('Old saved Team options with the removed corrections quota still load and save',()=>{
  const saved=savedOptions(JSON.stringify({corrections:3,calls:12}));
  assert.equal(Object.hasOwn(saved,'corrections'),false);
  assert.equal(validOptions({...defaults,...saved}),true);
  assert.equal(validOptions({...defaults,corrections:3} as any),false,'the field itself is no longer a setting');
  assert.equal(validOptions({...defaults,calls:500,minutes:2000,parallel:6}),true,'C-103 B13: no ceiling on calls, minutes or agents at once');
  assert.equal(validOptions({...defaults,parallel:0}),false,'a value that cannot work is still invalid');
});
