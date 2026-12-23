import test from 'node:test';
import assert from 'node:assert/strict';
import { stripOperationBlocks, streamingView, extractDetails, noticeLine } from './src/chatBlocks.ts';

const fence = (lang, body) => '```' + lang + '\n' + body + '\n```';

test('operation blocks are hidden; question blocks, schedule blocks and ordinary code stay', () => {
  const text = ['Done.', fence('board', '{"op":"update"}'), fence('question', '{"question":"x"}'), fence('ts', 'const a = 1;'), fence('mads', '[]'), 'Bye'].join('\n');
  const out = stripOperationBlocks(text);
  assert.ok(!out.includes('"op"') && !out.includes('[]'));
  assert.ok(out.includes('```question') && out.includes('const a = 1;') && out.includes('Done.') && out.includes('Bye'));
  assert.equal(stripOperationBlocks('plain text'), 'plain text');
});

test('a hidden fence shown inside another fence is not hidden, and a block still streaming is hidden', () => {
  const example = '````markdown\n' + fence('board', '{}') + '\n````';
  assert.equal(stripOperationBlocks(example), example);
  assert.equal(stripOperationBlocks('Working\n```memory\n{"op":"add"'), 'Working');
});

test('details block: title after the word, body kept; unfinished or empty ones are ignored', () => {
  assert.deepEqual(extractDetails('Short.\n```details Build result\n- 3 files\n```\n'), { title: 'Build result', body: '- 3 files' });
  assert.equal(extractDetails('```details\n```'), undefined);
  assert.equal(extractDetails('```details\nopen'), undefined);
  assert.equal(stripOperationBlocks('Short.\n```details\nmore\n```'), 'Short.');
});

test('MADS notice: first line without its colon; a one-line notice has no details', () => {
  assert.deepEqual(noticeLine('Board changed by Claude:\n- T-1 done\n- T-2 todo'), { line: 'Board changed by Claude', full: true });
  assert.deepEqual(noticeLine('Stopped.'), { line: 'Stopped.', full: false });
});

test('a reply being written never shows block source, at any point; finished questions are listed', () => {
  const q = fence('question', '{"question":"Keep it?",\n"options":["Yes","No"]}');
  const text = ['Intro.', '', q, '', fence('board', '[{"op":"create","title":"T"}]'), '', fence('schedule', '{"op":"create"}'), '', fence('ts', 'const a = 1;'), 'End.'].join('\n');
  for (let i = 1; i <= text.length; i++) assert.doesNotMatch(streamingView(text.slice(0, i)).text, /"op"|"question"|"options"|```(q|b|s)/, text.slice(0, i));
  const end = streamingView(text);
  assert.deepEqual(end.questions.map(x => x.question), ['Keep it?']);
  assert.ok(end.text.startsWith('Intro.') && end.text.includes('const a = 1;') && end.text.endsWith('End.'));
});
