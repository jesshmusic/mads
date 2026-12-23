// Phase 4: onboarding choices reflect the project's real state and never overwrite what the customer has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChoice, currentGuidance, defaultChoice, guidanceChange, hasOwnContent, offeredChoices, standardExplanation } from './src/guidanceChoices.ts';
import { teamGuidance } from '../broker/src/guidanceSection.ts';
import { DEFAULT_GUIDANCE, FACTORY_MADS_MD } from '../broker/src/defaultGuidance.ts';

const state = (over = {}) => ({ text: '', pending: false, nativeFiles: [], folderless: false, standard: DEFAULT_GUIDANCE, ...over });

test('a new project with no document: standard is recommended and there is nothing to keep', () => {
  const s = state();
  assert.deepEqual(offeredChoices(s), ['standard', 'customize', 'none']);
  assert.equal(defaultChoice(s), 'standard');
  assert.equal(currentGuidance(s), 'none');
  const out = applyChoice('standard', s);
  assert.equal(teamGuidance(out), teamGuidance(FACTORY_MADS_MD));
  assert.match(out, /^# MADS\n\n## Team guidance/);
  assert.equal(applyChoice('none', s), '', 'no guidance writes nothing');
  assert.equal(applyChoice('keep', s), '');
});

test('a new folderless project already holds the factory text: that is not "existing" content', () => {
  const s = state({ text: FACTORY_MADS_MD, folderless: true });
  assert.equal(currentGuidance(s), 'standard');
  assert.equal(hasOwnContent(s), false);
  assert.equal(defaultChoice(s), 'standard');
  assert.ok(!offeredChoices(s).includes('keep'));
  assert.equal(applyChoice('standard', s), FACTORY_MADS_MD, 'choosing standard again changes nothing');
  assert.equal(teamGuidance(applyChoice('none', s)), '');
  assert.match(applyChoice('none', s), /## Notes/);
});

test('an existing MADS.md is preserved by default and standard replaces only its guidance section', () => {
  const text = '# Team\n\n## Team guidance\n\nBe terse.\n\n## Notes\n\nKeep me.\n';
  const s = state({ text });
  assert.equal(defaultChoice(s), 'keep');
  assert.deepEqual(offeredChoices(s), ['standard', 'customize', 'keep', 'none']);
  assert.equal(applyChoice('keep', s), text);
  const std = applyChoice('standard', s);
  assert.ok(std.includes('## Notes\n\nKeep me.') && !std.includes('Be terse.') && std.startsWith('# Team'));
  assert.deepEqual(guidanceChange(text, std), { replaced: true, added: false, removed: false });
  const none = applyChoice('none', s);
  assert.equal(none, '# Team\n\n## Notes\n\nKeep me.\n');
  assert.deepEqual(guidanceChange(text, none), { replaced: false, added: false, removed: true });
});

test('a document with Notes but no guidance keeps its Notes when guidance is added', () => {
  const s = state({ text: '# Mine\n\n## Notes\n\nOnly notes.\n' });
  assert.equal(defaultChoice(s), 'keep');
  const out = applyChoice('standard', s);
  assert.ok(out.endsWith('## Notes\n\nOnly notes.\n'));
  assert.deepEqual(guidanceChange(s.text, out), { replaced: false, added: true, removed: false });
});

test('native instruction files alone offer keep, but standard stays the default', () => {
  const s = state({ nativeFiles: ['AGENTS.md'] });
  assert.deepEqual(offeredChoices(s), ['standard', 'customize', 'keep', 'none']);
  assert.equal(defaultChoice(s), 'standard');
  assert.equal(applyChoice('keep', s), '', 'keep never writes or changes native files');
});

test('customize writes the customer text as the guidance; blank text means none; pending offers only keep', () => {
  const s = state({ text: '## Notes\nN\n' });
  assert.equal(applyChoice('customize', s, '- Be kind.\n'), '## Team guidance\n\n- Be kind.\n\n## Notes\nN\n');
  assert.equal(applyChoice('customize', s, '   '), '## Notes\nN\n');
  const p = state({ text: '# Old\n', pending: true });
  assert.deepEqual(offeredChoices(p), ['keep']);
  assert.equal(defaultChoice(p), 'keep');
});

test('the standard line is only "already uses" when the project really has the standard guidance', () => {
  assert.match(standardExplanation(state({ text: FACTORY_MADS_MD })), /already uses the standard/);
  assert.doesNotMatch(standardExplanation(state()), /already uses/);
  assert.doesNotMatch(standardExplanation(state({ folderless: true })), /already uses/);
  const custom = state({ text: '# MADS\n\n## Team guidance\n\nAlways write tests first.\n' });
  assert.doesNotMatch(standardExplanation(custom), /already uses/);
  assert.match(standardExplanation(custom), /Replaces/);
  assert.doesNotMatch(standardExplanation(state({ nativeFiles: ['CLAUDE.md'] })), /already uses/);
});
