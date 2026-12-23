import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChecklist, inProgressChecklists } from './src/taskChecklist.ts';

test('parses task-list lines, ignoring fenced code and plain bullets', () => {
  const notes = 'Goal\n- [ ] Mask tuning\n- [x] Dripstone pass 2\n* [X] Capital X counts\n1. [ ] Numbered\n- plain bullet\n```\n- [ ] inside a fence\n```\n  - [ ]   Indented\n- [] no space\n- [ ]';
  assert.deepEqual(parseChecklist(notes), [
    { text: 'Mask tuning', done: false }, { text: 'Dripstone pass 2', done: true }, { text: 'Capital X counts', done: true },
    { text: 'Numbered', done: false }, { text: 'Indented', done: false }]);
  assert.deepEqual(parseChecklist(undefined), []);
  assert.equal(parseChecklist('- [ ] a\n'.repeat(500)).length, 200);
});

test('only in-progress tasks that have a checklist show, this session first', () => {
  const t = (id, status, notes = '') => ({ id, status, notes });
  const got = inProgressChecklists([t('A', 'IN PROGRESS', '- [ ] x'), t('B', 'TODO', '- [ ] y'), t('C', 'IN PROGRESS'), t('D', 'IN PROGRESS', '- [x] z'), t('E', 'IN PROGRESS')], new Set(['C', 'B']));
  assert.deepEqual(got.map(x => x.task.id), ['A', 'D']);   // B is not in progress; C and E have no list
});

test('withChecklist replaces the task-list lines in place and keeps the rest of the detail', async () => {
  const { withChecklist } = await import('./src/taskChecklist.ts');
  assert.equal(withChecklist('Plan\n- [ ] a\n- [x] b\nNotes', [{ text: 'a', done: true }, { text: 'c', done: false }]), 'Plan\n- [x] a\n- [ ] c\nNotes');
  assert.equal(withChecklist('Just text', [{ text: 'one', done: false }]), 'Just text\n\n- [ ] one');
  assert.equal(withChecklist('', [{ text: 'one', done: false }]), '- [ ] one');
  assert.equal(withChecklist('x\n- [ ] a', []), 'x');
  assert.equal(withChecklist('```\n- [ ] sample\n```\n- [ ] real', [{ text: 'r', done: false }]), '```\n- [ ] sample\n```\n- [ ] r');   // a list inside a code fence is an example, not a step
});
