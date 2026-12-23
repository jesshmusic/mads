import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../src/routing.ts';
import { checkedChange, proposal, teamCommand } from '../src/teamChanges.ts';

test('Only complete and scoped Team commands run directly',()=>{
  assert.deepEqual(teamCommand('/team project lead claude'),{scope:'project',patch:{driver:'claude'}});
  assert.deepEqual(teamCommand('/team global lead codex'),{scope:'global',patch:{driver:'codex'}});
  assert.deepEqual(teamCommand('/team project workload 65%'),{scope:'project',patch:{preset:'Custom',codexShare:65}});
  assert.deepEqual(teamCommand('/team project delegation on'),{scope:'project',patch:{delegate:true}});
  for(const input of ['make claude the project lead','@gpt, please set codex as the driver globally','/team global workload 101%','/team global lead claude please','make codex lead','make codex project lead globally','> make claude project lead','do not enable team globally','disable delegation globally?', 'give codex file access for this project'])
    assert.equal(teamCommand(input),undefined,input);
});
test('Team suggestions reject grants, invented targets, invalid roles, hidden fields and ambiguous blocks',()=>{
  const wrap=(data:string)=>'```team-settings\n'+data+'\n```';
  for(const data of ['{}','null','{"project":"other"}','{"__proto__":{}}','{"permissions":true}','{"codexShare":101}','{"driver":"other"}','{"skills":[{"name":"UE","agents":["codex"],"hidden":true}]}','{"assignments":{}}']){
    assert.equal(proposal(wrap(data),defaults),undefined,data);
  }
  assert.equal(proposal(wrap('{"reserve":7,"project":"another"}'),defaults),undefined);
  const valid=wrap('{"reserve":7}');
  assert.equal(proposal(valid+'\n'+valid,defaults),undefined);
  assert.equal(proposal(valid+'\nmore',defaults),undefined);
  assert.deepEqual(proposal(valid+'\n',defaults),checkedChange('project',defaults,{reserve:7}));
});