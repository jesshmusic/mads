import test from 'node:test';
import assert from 'node:assert/strict';
import { shortModel, lineText, summaryText, summaryLabel } from './src/modelSummary.ts';

const claude = { id: 'claude', name: 'Claude', model: 'Sonnet', effort: 'Low' };
const codex = { id: 'codex', name: 'Codex', model: 'gpt-5.6-luna', effort: 'Low' };
const gpt = { id: 'gpt', name: 'GPT', model: 'gpt-5.6-luna', effort: 'High' };

test('model names drop only the shared gpt version prefix', () => {
  assert.equal(shortModel('gpt-5.6-luna'), 'luna');
  assert.equal(shortModel('Sonnet'), 'Sonnet');
  assert.equal(shortModel('default'), 'default');
});
test('one recipient reads as a single dotted line', () => {
  assert.equal(lineText(claude), 'Claude · Sonnet · Low');
  assert.equal(summaryText([claude]), 'Claude · Sonnet · Low');
});
test('several recipients are one compact summary that tells Codex and GPT apart', () => {
  assert.equal(summaryText([claude, codex, gpt]), 'Claude · Sonnet Low | Codex · luna Low | GPT · luna High');
});
test('the label always carries the full model names', () => {
  assert.equal(summaryLabel([claude, codex]), 'Model and effort: Claude, Sonnet, Low; Codex, gpt-5.6-luna, Low');
});
