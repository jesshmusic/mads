// Review verdicts: a rejection is never read as an approval.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReview } from '../src/reviewPolicy.ts';

const block = (v: object) => 'Checked.\n```review\n' + JSON.stringify(v) + '\n```';

test('older review blocks keep their meaning', () => {
  const ok = parseReview(block({ item: 'a', verdict: 'approve', findings: '' }))!;
  assert.equal(ok.verdict, 'approve'); assert.deepEqual(ok.blocking, []);
  const pass = parseReview(block({ verdict: 'pass', findings: 'matches the references' }))!;
  assert.equal(pass.verdict, 'approve'); assert.deepEqual(pass.advisory, ['matches the references']);
  const no = parseReview(block({ changelist: 101, verdict: 'changes', notes: 'Clamp the band to 0..1.' }))!;
  assert.equal(no.verdict, 'changes'); assert.equal(no.changelist, '101'); assert.equal(no.findings, 'Clamp the band to 0..1.');
  assert.equal(parseReview(block({ verdict: 'fail', findings: 'too dark' }))!.verdict, 'changes');
  // A bare "changes" with its findings in prose still sends the work back.
  assert.equal(parseReview(block({ verdict: 'changes' }))!.verdict, 'changes');
  assert.equal(parseReview(JSON.stringify({ item: 'x', verdict: 'approve' }))!.item, 'x');
  // An older block's deeperReasoning is accepted and has no effect on the verdict.
  assert.equal(parseReview(block({ item: 'a', verdict: 'changes', blocking: ['x'], deeperReasoning: true }))!.verdict, 'changes');
});

test('a listed blocking finding is never approved away, and a rare edge case with material impact still blocks', () => {
  const v = parseReview(block({ verdict: 'approve', blocking: ['Unclosed fence in a reply dismisses pending questions: rare, but the owner loses the question'] }))!;
  assert.equal(v.verdict, 'changes');
  assert.equal(v.blocking.length, 1);
});

test('GPT re-review finding 1: a malformed or empty-valued blocking field never approves a rejection', () => {
  for (const blocking of [null, '', [null, ''], {}]) {
    const v = parseReview(block({ verdict: 'changes', blocking, findings: 'Owner data is lost' }))!;
    assert.equal(v.verdict, 'changes', JSON.stringify(blocking));
    assert.match(v.findings, /Owner data is lost/);
  }
  // "changes" with an explicit empty list but rejection text is still a rejection.
  assert.equal(parseReview(block({ verdict: 'changes', blocking: [], findings: 'Owner data is lost' }))!.verdict, 'changes');
  assert.equal(parseReview(block({ verdict: 'fail', blocking: null }))!.verdict, 'changes');
  // Legitimate advisory-only approval is unchanged.
  assert.equal(parseReview(block({ verdict: 'changes', blocking: [], advisory: ['x'] }))!.verdict, 'approve');
  assert.equal(parseReview(block({ verdict: 'approve', blocking: null, findings: 'Looks right' }))!.verdict, 'approve');
});

test('the last review block in a reply decides, so a revised verdict is never overtaken by an earlier one', () => {
  const reply = block({ changelist: 101, verdict: 'approve' }) + '\nOn a second look the clamp is wrong.\n' +
    block({ changelist: 101, verdict: 'changes', blocking: ['band exceeds 1 for negative input'] });
  assert.equal(parseReview(reply)!.verdict, 'changes');
});
