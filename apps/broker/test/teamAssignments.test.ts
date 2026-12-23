// Phase 3C: assignments carry only what the work needs. Review and research do not require file or web access
// unless the assignment says so; effort and acceptance are optional; owner choices and provider limits still hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../src/routing.ts';
import { proposals, helper, teamInstructions } from '../src/team.ts';

const block = (...items: object[]) => '```team\n' + JSON.stringify(items) + '\n```';
const cand = (id: string, o: object = {}) => ({ id, ready: true, files: true, edit: true, web: true, busy: false, points: 0, ...o });
const state = (cs: any[]) => ({ options: { ...defaults, enabled: true }, candidates: cs }) as any;

test('an assignment needs only id, capability, deliverable and scope; effort and acceptance default quietly', () => {
  const [a] = proposals(block({ id: 'r1', capability: 'review', deliverable: 'Review the pasted diff', scope: [] }), '', false);
  assert.equal(a.effort, 1);
  assert.equal(a.acceptance, '');
  assert.deepEqual(a.dependencies, []);
  const [b] = proposals(block({ id: 'r2', capability: 'research', deliverable: 'x', scope: [], effort: 3, acceptance: 'cited', web: true }), '', false);
  assert.equal(b.effort, 3);
  assert.equal(b.web, true);
});

test('malformed optional values and necessary fields are still rejected', () => {
  const bad = (t: object) => assert.throws(() => proposals(block({ id: 'a', capability: 'review', deliverable: 'x', scope: [], ...t }), '', false));
  bad({ effort: 0 }); bad({ effort: 'big' }); bad({ acceptance: 5 }); bad({ web: 'yes' }); bad({ dependencies: 'a' }); bad({ deliverable: ' ' });
  assert.throws(() => proposals(block({ id: 'a', capability: 'implementation', deliverable: 'x', scope: [] }), 'goal', true));
});

test('review and research can go to an agent without file or web access', () => {
  const s = state([cand('claude', { files: false, web: false })]);
  s.options.assignments = { ...s.options.assignments, research: ['claude'] };
  const approved = ['claude'];
  const review = proposals(block({ id: 'r', capability: 'review', deliverable: 'x', scope: ['a.ts'] }), '', false)[0];
  assert.equal(helper(s, review, 'codex', 'codex', approved), 'claude');
  const research = proposals(block({ id: 's', capability: 'research', deliverable: 'x', scope: [] }), '', false)[0];
  assert.equal(helper(s, research, 'codex', 'codex', approved), 'claude');
});

test('web access is required only when the assignment asks for it, and the owner order decides otherwise', () => {
  const s = state([cand('claude', { web: false }), cand('gpt', { web: true })]);
  const approved = ['claude', 'gpt'];
  s.options.assignments = { ...s.options.assignments, research: ['claude', 'gpt'] };
  const plain = proposals(block({ id: 's', capability: 'research', deliverable: 'x', scope: [] }), '', false)[0];
  assert.equal(helper(s, plain, 'codex', 'codex', approved), 'claude');
  const needs = proposals(block({ id: 's', capability: 'research', deliverable: 'x', scope: [], web: true }), '', false)[0];
  assert.equal(helper(s, needs, 'codex', 'codex', approved), 'gpt');
  assert.equal(helper(state([cand('claude', { web: false })]), needs, 'codex', 'codex', ['claude']), undefined);
});

test('technical and owner limits remain: unready, reserved, unapproved and editing assignments', () => {
  const approved = ['claude'];
  const impl = proposals(block({ id: 'i', capability: 'implementation', deliverable: 'x', scope: ['a.ts'] }), 'goal', true)[0];
  assert.equal(helper(state([cand('claude', { files: false })]), impl, 'codex', 'codex', approved), undefined);
  const design = proposals(block({ id: 'd', capability: 'design', deliverable: 'x', scope: ['a.ts'] }), '', false)[0];
  assert.equal(helper(state([cand('claude', { files: false })]), design, 'codex', 'codex', approved), undefined);
  const review = proposals(block({ id: 'r', capability: 'review', deliverable: 'x', scope: [] }), '', false)[0];
  assert.equal(helper(state([cand('claude', { ready: false })]), review, 'codex', 'codex', approved), undefined);
  assert.equal(helper(state([cand('claude')]), review, 'codex', 'codex', []), undefined, 'not approved for this route');
});

test('the Team instructions list only the necessary fields as required', () => {
  assert.match(teamInstructions, /Optional: dependencies/);
  assert.doesNotMatch(teamInstructions, /acceptance|effort \(a positive number/i, 'the parser still accepts them, but agents are not told to supply them');
});
