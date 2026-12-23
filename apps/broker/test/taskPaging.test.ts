// MADS-045 on-demand task paging (shared adapter contract). Pure functions only; no adapter, process or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaskPageRequests, serveTaskPages, MAX_TASK_PAGES_PER_TURN } from '../src/taskPaging.ts';

const block = (body: string) => '```read-task\n' + body + '\n```';

test('serve: assembles a follow-up from readTask, marks pages served, and never serves the same page twice', () => {
  const reads: [string, number][] = [];
  const read = (id: string, offset: number) => { reads.push([id, offset]); return `PAGE(${id}@${offset})`; };
  const served = new Set<string>();
  const first = serveTaskPages([{ id: 'MADS-045', offset: 0 }], read, served, MAX_TASK_PAGES_PER_TURN);
  assert.equal(first.servedCount, 1);
  assert.equal(first.hitBudget, false);
  assert.match(first.message!, /No handoffs or changes were sent/);
  assert.match(first.message!, /Requested task detail/);
  assert.match(first.message!, /read-task MADS-045 offset 0:\nPAGE\(MADS-045@0\)/);
  assert.match(first.message!, /Continue\. Request another page/);
  // The same request again yields nothing (loop guard); a new offset is served.
  const again = serveTaskPages([{ id: 'MADS-045', offset: 0 }, { id: 'MADS-045', offset: 16000 }], read, served, MAX_TASK_PAGES_PER_TURN);
  assert.equal(again.servedCount, 1);
  assert.match(again.message!, /offset 16000:\nPAGE\(MADS-045@16000\)/);
  assert.doesNotMatch(again.message!, /offset 0:/);
  assert.deepEqual(reads, [['MADS-045', 0], ['MADS-045', 16000]]);
});

test('quoted examples and invalid identifiers never cause a follow-up request',()=>{
  const example=block('{"id":"T-2"}');
  for(const s of ['~~~~md\n'+example+'\n~~~~','> '+example.replaceAll('\n','\n> '),
    block(JSON.stringify({id:'T-4\nnew message'})),example+'bad close'])
    assert.deepEqual(parseTaskPageRequests(s),[]);
  assert.equal(serveTaskPages([{id:'T-2',offset:0}],()=>'result',new Set(),1).hitBudget,true);
});