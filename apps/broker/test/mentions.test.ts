import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressedAgents } from '../src/mentions.ts';

test('addressedAgents: a leading address list selects agents; @all and multiple addresses are kept', () => {
  assert.deepEqual(addressedAgents('@Claude fix the bug'), ['claude']);
  assert.deepEqual(addressedAgents('@Claude @Codex please review'), ['claude', 'codex']);
  assert.deepEqual(addressedAgents('@Claude, @Codex: review this'), ['claude', 'codex']);
  assert.deepEqual(addressedAgents('@Claude and @GPT, take a look'), ['claude', 'gpt']);
  assert.deepEqual(addressedAgents('@ChatGPT note for Work'), ['chatgpt']);
  assert.deepEqual(addressedAgents('@all status?'), ['all']);
  assert.deepEqual(addressedAgents('@all @Codex'), ['all', 'codex']);
  // An address block across lines; dedupe; a period after the name is not a domain.
  assert.deepEqual(addressedAgents('@Claude\n@Codex\nlet us go'), ['claude', 'codex']);
  assert.deepEqual(addressedAgents('@Claude @claude'), ['claude']);
  assert.deepEqual(addressedAgents('@Claude. fix it'), ['claude']);
});

test('addressedAgents: incidental, quoted, code and email @names never select anyone', () => {
  assert.deepEqual(addressedAgents('Why did @Claude do that?'), []);
  assert.deepEqual(addressedAgents('Please ask @Codex to check it'), []);
  assert.deepEqual(addressedAgents('Hey @Claude and @Codex, thoughts?'), []);   // not at the very start
  assert.deepEqual(addressedAgents('I agree with @Claude here.'), []);
  assert.deepEqual(addressedAgents('> @Codex said this earlier'), []);
  assert.deepEqual(addressedAgents('`@Claude` is a literal mention'), []);
  assert.deepEqual(addressedAgents('```\n@Codex\n```'), []);
  assert.deepEqual(addressedAgents('email me at bob@codex.com about it'), []);
  assert.deepEqual(addressedAgents('@codex.com is the domain'), []);
  assert.deepEqual(addressedAgents('@claude-bot handles that'), []);
  assert.deepEqual(addressedAgents(''), []);
});
