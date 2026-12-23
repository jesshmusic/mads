// Phase 5: the guidance suggestion library produces ordinary Markdown and keeps no hidden state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FACTORY_MADS_MD } from '../broker/src/defaultGuidance.ts';
import { suggestionCategories, allSuggestions, hasSuggestion, insertSuggestion, removeSuggestion } from './src/guidanceSuggestions.ts';

test('twelve categories, each with a few unique suggestions and plain-text wording', () => {
  assert.equal(suggestionCategories.length, 12);
  const ids = allSuggestions().map(x => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(allSuggestions().map(x => x.text)).size, ids.length);
  for (const c of suggestionCategories) assert.ok(c.suggestions.length >= 2 && c.suggestions.length <= 4, c.id);
  for (const x of allSuggestions()) assert.ok(/^[A-Z][^\n]*[.]$/.test(x.text), x.id); // one sentence, no markup or settings syntax
});

test('insertion adds an ordinary Markdown bullet under its category section and keeps customer content byte for byte', () => {
  const [a, b] = allSuggestions();
  const mine = '# My team\n\nBe kind to the build.\n';
  const one = insertSuggestion(mine, a);
  assert.ok(one.startsWith(mine.trimEnd()));
  assert.equal(one, mine.trimEnd() + '\n\n### Collaboration\n\n- ' + a.text + '\n');
  assert.equal(insertSuggestion(one, b), one.trimEnd() + '\n- ' + b.text + '\n');
  assert.equal(insertSuggestion('', a), '### Collaboration\n\n- ' + a.text + '\n');
});

test('an already present suggestion is not inserted twice, however it is formatted', () => {
  const [a] = allSuggestions();
  const typed = 'Notes\n\n* ' + a.text.replace(/ /g, '  ') + '\n';
  assert.ok(hasSuggestion(typed, a));
  assert.equal(insertSuggestion(typed, a), typed);
  const once = insertSuggestion('', a);
  assert.equal(insertSuggestion(once, a), once);
});

test('removal takes out only the inserted line and leaves everything else', () => {
  const a = allSuggestions().find(x => x.id === 'creative-direction'), b = allSuggestions().find(x => x.id === 'creative-alternatives');
  const mine = '# Mine\n\nKeep this.\n';
  const both = insertSuggestion(insertSuggestion(mine, a), b);
  assert.equal(removeSuggestion(both, b), insertSuggestion(mine, a));
  assert.equal(removeSuggestion(removeSuggestion(both, b), a).trimEnd(), mine.trimEnd());
  assert.equal(removeSuggestion(mine, a), mine);
  const edited = mine + '- ' + a.text + ' Also on Fridays.\n';
  assert.equal(removeSuggestion(edited, a), edited); // customer-edited wording is theirs
});

test('no hidden state: same inputs give the same outputs and nothing is retained', () => {
  const [a] = allSuggestions();
  const first = insertSuggestion('Hi\n', a);
  removeSuggestion(first, a);
  assert.equal(insertSuggestion('Hi\n', a), first);
  assert.equal(insertSuggestion(removeSuggestion(first, a), a), first);
});

test('a suggestion lands under its matching ### section of the factory guidance, not at the end', () => {
  const by = id => allSuggestions().find(x => x.id === id);
  const g = FACTORY_MADS_MD.slice(FACTORY_MADS_MD.indexOf('## Team guidance'), FACTORY_MADS_MD.indexOf('## Notes'));
  const sectionOf = (text, needle) => { const at = text.indexOf(needle); return text.slice(0, at).split('\n').filter(l => l.startsWith('### ')).pop(); };
  for (const [id, heading] of [['independent-fast', '### Collaboration'], ['delegate-clean-split', '### Collaboration'], ['test-report', '### Working together'], ['comm-brief', '### Communication']]) {
    const out = insertSuggestion(g, by(id));
    assert.equal(sectionOf(out, by(id).text), heading, id);
    assert.ok(hasSuggestion(out, by(id)));
    assert.equal(removeSuggestion(out, by(id)).trimEnd(), g.trimEnd(), id + ' removes cleanly');
  }
  // Collaboration bullet sits right after the last existing Collaboration bullet, before the next heading.
  const out = insertSuggestion(g, by('independent-fast'));
  assert.ok(out.indexOf(by('independent-fast').text) < out.indexOf('### Working together'));
  assert.match(out, /previous results\.\n- Work independently[^\n]*\n\n### Working together/);
});

test('a category with no matching section gets a new ### section at the end, removed again with its last bullet', () => {
  const by = id => allSuggestions().find(x => x.id === id);
  const g = FACTORY_MADS_MD.slice(FACTORY_MADS_MD.indexOf('## Team guidance'), FACTORY_MADS_MD.indexOf('## Notes'));
  const out = insertSuggestion(g, by('research-cite'));
  assert.ok(out.trimEnd().endsWith('### Research and citations\n\n- ' + by('research-cite').text));
  assert.equal(removeSuggestion(out, by('research-cite')).trimEnd(), g.trimEnd());
});
