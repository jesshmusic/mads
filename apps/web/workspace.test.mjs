import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function component(name, imports = {}) {
  const fileName = new URL('./src/' + name + '.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName: fileName.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, id => imports[id] ??
    (id.startsWith('../../broker/') ? require('../' + id.slice(6)) : require(id)));
  return exports;
}
const data = component('WorkspaceData');
const at = minute => '2026-12-17T15:' + String(minute).padStart(2, '0') + ':00.000Z';
const snapshot = () => structuredClone(data.emptySnapshot);
const production = (id, conversation, work = [], status = 'RUNNING') => ({
  id, conversation_id: conversation, title: 'Search work', status,
  tasks: ['T-1'], created_at: at(0), started_at: at(0), events: [], work,
});
const item = (id, status, kind = 'implementation') => ({ id, title: 'Item ' + id, task: 'T-1', status, agent: 'codex', kind });

test('latest verdict decides the badge and places unresolved reviews first', () => {
  const record = (key, seq, verdict) => ({ key, message: { seq }, verdict: { verdict } });
  const first = record('csv', 1, 'changes');
  const approved = record('json', 2, 'approve');
  const groups = data.reviewGroups([first, approved]);
  assert.deepEqual(groups, [[first], [approved]]);
  const running = [{ status: 'running', started_at: at(4) }];
  const summary = data.reviewSummary(groups, running);
  assert.equal(summary.count, 3);
  assert.equal(summary.outcome, 'changes');
  assert.match(summary.label, /1 needs changes, 1 in progress, 1 approved/);
  const corrected = data.reviewGroups([first, approved, record('csv', 3, 'approve')]);
  assert.equal(corrected[0][0], first);
  assert.equal(data.reviewSummary(corrected, []).outcome, 'approved');
  assert.equal(data.reviewSummary(corrected, running).outcome, 'running');
  assert.equal(data.reviewSummary(corrected, [{ status:'queued' }]).outcome, 'queued');
});

test('session status prefers a live run, then its latest recorded result, never a matching title', () => {
  const ended = production('a1', 'a', [], 'COMPLETED_WITH_BLOCKERS');
  const paused = production('a2', 'a', [], 'PAUSED');
  const other = production('b1', 'b');
  assert.equal(data.sessionProduction([other, ended, paused], 'a'), paused);
  assert.equal(data.sessionProduction([other, ended], 'a'), ended);
  assert.equal(data.sessionProduction([other], 'a'), undefined);
});

test('conversation scope uses its own production, linked tasks, assignments and jobs', () => {
  const s = snapshot();
  const other = { id: 'T-2', title: 'Other', status: 'TODO' };
  s.board = { tasks: [{ id: 'T-1', title: 'Search', status: 'TODO' }, other], conversations: { 'T-1': 'a', 'T-2': 'b' } };
  s.production = [production('pb', 'b', [{ ...item('other', 'ready'), task: 'T-2' }]), production('pa', 'a', [item('a-item', 'ready')])];
  s.work.workflows = [{ id: 'wa', conversation: 'a' }, { id: 'wb', conversation: 'b' }];
  s.work.waiting = [{ id: 'a', workflow: 'wa', title: 'Wait' }, { id: 'b', workflow: 'wb', title: 'Other wait', conversation: 'b' }];
  s.jobs = [
    { id: 'j1', conversation_id: 'a', task_id: 'T-1' },
    { id: 'j2', conversation_id: 'b', task_id: 'T-1' },
    { id: 'j3', task_id: 'T-1' },
    { id: 'j4', task_id: 'T-2' },
  ];
  const scope = data.scopeWorkspace(s, 'a');
  assert.equal(scope.production.id, 'pa');
  assert.deepEqual(scope.tasks.map(t => t.id), ['T-1']);
  assert.deepEqual(scope.assignments.map(a => a.id), ['a']);
  assert.deepEqual(scope.jobs.map(j => j.id), ['j1', 'j3']);
  assert.equal(data.scopeWorkspace(s, 'new').production, undefined);
});

test('workstations: one desk per team agent in a stable order, idle included; the strip keeps only agents without one', () => {
  const run = (id, agent, created, extra = {}) => ({ id, agent, status: 'completed', input_message_id: 'm', output_message_id: 'o', created_at: at(created), started_at: at(created), ended_at: at(created + 1), ...extra });
  const runs = [
    run('r1', 'codex', 1),
    run('r2', 'codex', 3, { status: 'running', ended_at: null }),
    run('r3', 'claude', 2),
    run('r4', 'claude', 4),
  ];
  const assignments = [
    { id: 'as_run_r2', assignee: 'codex', title: 'Shown', state: 'Running' },
    { id: 'w1', assignee: 'gpt', title: 'Look', state: 'waiting' },
    { id: 'w2', assignee: 'copilot', title: 'Elsewhere', state: 'waiting' },
    { id: 'w3', assignee: 'owner', title: 'Yours', state: 'waiting' },
  ];
  const { desks, waiting } = data.agentDesks(runs, ['codex', 'claude', 'gpt'], 'claude', assignments);
  assert.deepEqual(desks.map(d => [d.agent, d.lead, d.run?.id, d.running, d.next?.id]), [
    ['claude', true, 'r4', 0, undefined],     // lead first; its latest finished turn
    ['codex', false, 'r2', 1, undefined],     // its running turn, not the newer-by-id finished one
    ['gpt', false, undefined, 0, 'w1'],       // idle, still shown, with its waiting work on the card
  ]);
  assert.deepEqual(waiting.map(a => a.id), ['w2']);
  // No runs yet: every team agent still has a desk, in the same order.
  assert.deepEqual(data.agentDesks([], ['codex', 'claude', 'gpt'], 'claude', []).desks.map(d => d.agent), ['claude', 'codex', 'gpt']);
});

test('a permission wait affects exactly one turn and does not obscure independent work', () => {
  const turn = (id, minute) => ({ id, agent: 'gpt', status: 'running', created_at: at(minute), started_at: at(minute) });
  const blocked = turn('access', 4), working = turn('review', 2);
  const desk = runs => data.agentDesks(runs, ['gpt'], 'gpt', [], new Set(['access'])).desks[0];
  assert.equal(desk([blocked]).run.id, 'access');
  assert.equal(desk([blocked, working]).run.id, 'review');
  assert.equal(desk([working, blocked]).run.id, 'review');
  assert.equal(desk([blocked, working]).running, 2);
  assert.equal(data.agentDesks([working, blocked], ['gpt'], 'gpt', []).desks[0].run.id, 'access');
});

test('timeline entries carry a kind and agent, and split at the owner boundary', () => {
  const s = snapshot();
  const run = (id, status, created, extra = {}) => ({ id, agent: 'claude', status, input_message_id: 'm', output_message_id: 'o', created_at: at(created), started_at: at(created), ended_at: at(created + 1), ...extra });
  s.runs = [run('r1', 'completed', 1), run('r2', 'failed', 3), run('r3', 'cancelled', 5), run('r4', 'queued', 7, { started_at: null, ended_at: null }), run('r5', 'running', 8, { ended_at: null })];
  const entries = data.timelineEntries(s, data.scopeWorkspace(s, 'a'));
  const kind = id => entries.find(e => e.id === id)?.kind;
  assert.equal(kind('r1:start'), 'started');
  assert.equal(kind('r1:end'), 'finished');
  assert.equal(kind('r2:end'), 'failed');
  assert.equal(kind('r3:end'), 'cancelled');
  assert.equal(kind('r4:queue'), 'queued');
  assert.equal(entries.find(e => e.id === 'r1:end').agent, 'claude');
  const split = data.splitTimeline(entries, Date.parse(at(4)));
  assert.ok(split.before.every(e => Date.parse(e.at) < Date.parse(at(4))));
  assert.ok(split.after.length && split.after.every(e => Date.parse(e.at) >= Date.parse(at(4))));
  assert.equal(data.splitTimeline(entries).after.length, 0);
  assert.deepEqual(data.liveAgents(s.runs), ['claude']);
  assert.deepEqual(data.liveAgents([run('x', 'completed', 1)]), []);
});

test('checklist step status only marks running items in process when a run is on them', () => {
  assert.equal(data.stepStatus('done', false), 'finish');
  assert.equal(data.stepStatus('blocked', false), 'error');
  assert.equal(data.stepStatus('running', true), 'process');
  assert.equal(data.stepStatus('running', false), 'wait');
  assert.equal(data.stepStatus('superseded', false), 'wait');
});
