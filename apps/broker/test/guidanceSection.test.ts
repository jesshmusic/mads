// Restore and clear change only the Team guidance section; Notes and everything else stay. Pure text functions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearGuidance, replaceGuidance, editGuidance, teamGuidance } from '../src/guidanceSection.ts';
import { DEFAULT_GUIDANCE, FACTORY_MADS_MD } from '../src/defaultGuidance.ts';

const doc = '# Project\n\nIntro line.\n\n## Team guidance\n\nMy rule.\n\n### Mine\n\n- one\n\n## Notes\n\nKeep this note.\n\n## Other\n\nStays.\n';

test('restore replaces only the guidance section and keeps Notes and other sections', () => {
  const out = replaceGuidance(doc, DEFAULT_GUIDANCE);
  assert.equal(teamGuidance(out), teamGuidance(FACTORY_MADS_MD));
  assert.ok(out.startsWith('# Project\n\nIntro line.\n\n## Team guidance'));
  assert.ok(out.endsWith('## Notes\n\nKeep this note.\n\n## Other\n\nStays.\n'));
  assert.ok(!out.includes('My rule'));
  assert.equal(replaceGuidance(out, DEFAULT_GUIDANCE), out, 'restoring twice changes nothing');
});

test('clear removes the guidance section and its subsections, keeps Notes, and never regenerates', () => {
  const out = clearGuidance(doc);
  assert.equal(out, '# Project\n\nIntro line.\n\n## Notes\n\nKeep this note.\n\n## Other\n\nStays.\n');
  assert.equal(teamGuidance(out), '');
  assert.equal(clearGuidance(out), out, 'clearing again changes nothing');
  assert.equal(clearGuidance(''), '', 'empty stays empty');
  assert.equal(clearGuidance('## Notes\nN\n'), '## Notes\nN\n', 'no section: untouched');
  assert.equal(clearGuidance('## Team guidance\nA\n'), '', 'a document that was only guidance becomes empty');
});

test('restore adds the section before Notes when the document has none, and handles empty and CRLF documents', () => {
  const out = replaceGuidance('# T\n\n## Notes\n\nN\n', DEFAULT_GUIDANCE);
  assert.match(out, /^# T\n\n## Team guidance\n[\s\S]*Avoid unnecessary exchanges and circular delegation\.\n\n## Notes\n\nN\n$/);
  assert.equal(replaceGuidance('', DEFAULT_GUIDANCE).trim(), DEFAULT_GUIDANCE.trim());
  assert.equal(replaceGuidance('# T\n\nSome text\n', '## Team guidance\n\nX\n'), '# T\n\nSome text\n\n## Team guidance\n\nX\n');
  const crlf = replaceGuidance('# T\r\n\r\n## Team guidance\r\nold\r\n\r\n## Notes\r\nN\r\n', '## Team guidance\n\nnew\n');
  assert.equal(crlf, '# T\r\n\r\n## Team guidance\r\n\r\nnew\r\n\r\n## Notes\r\nN\r\n');
});

test('a heading inside a code fence is not the end of the section, and a fenced fake heading is not the section', () => {
  const fenced = '## Team guidance\nA\n```\n## Notes\n```\nB\n## Notes\nN\n';
  assert.equal(clearGuidance(fenced), '## Notes\nN\n');
  assert.equal(clearGuidance('```\n## Team guidance\nx\n```\n'), '```\n## Team guidance\nx\n```\n');
});

test('editGuidance changes only the body and creates the section when missing', () => {
  const out = editGuidance(doc, b => b + '\n\n- two');
  assert.match(out, /- one\n\n- two\n\n## Notes\n\nKeep this note\./);
  assert.equal(editGuidance('## Notes\nN\n', () => 'New.'), '## Team guidance\n\nNew.\n\n## Notes\nN\n');
});
