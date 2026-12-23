// Tests for the first-run provider catalog (MADS-020 / MADS-026): only registered agents appear, and fail-closed modes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentCatalog } from '../src/agentCatalog.ts';

const byId = (c: ReturnType<typeof buildAgentCatalog>, id: string) => c.agents.find(a => a.id === id);

test('Absent providers are not mapped: only real registered agents appear', () => {
  const soloClaude = buildAgentCatalog(['claude']);
  assert.deepEqual(soloClaude.agents.map(a => a.id), ['claude']);
  const noGpt = buildAgentCatalog(['claude', 'codex']);
  assert.deepEqual(noGpt.agents.map(a => a.id), ['claude', 'codex']);
  assert.equal(byId(noGpt, 'gpt'), undefined, 'an unregistered provider is absent, not stubbed');
  assert.deepEqual(buildAgentCatalog([]).agents, [], 'no providers, no agents');
});

test('Fail closed: an editor that is not automatable drops to read-only and cannot lead', () => {
  // A known editor whose probed capability does not positively confirm automated invocation is withheld editing and lead.
  const cat = buildAgentCatalog(['claude', 'codex'], id => id !== 'codex');
  assert.deepEqual(byId(cat, 'claude')!.modes, ['read-only', 'auto'], 'the automatable editor keeps its range');
  const codex = byId(cat, 'codex')!;
  assert.deepEqual(codex.modes, ['read-only'], 'non-automatable editor collapses to read-only');
  assert.equal(codex.canLead, false, 'and cannot lead');
  assert.equal(codex.roles[0], 'Engineer', 'its identity roles remain for read-only assignment');
});

test('Fail closed: an unknown future provider is mapped minimally and never widened', () => {
  // Even if the predicate claims the unknown provider is automatable, it must not inherit editing modes or the lead.
  const cat = buildAgentCatalog(['claude', 'future-bot'], () => true);
  assert.deepEqual(cat.agents.map(a => a.id), ['claude', 'future-bot'], 'known first, then unknown');
  const bot = byId(cat, 'future-bot')!;
  assert.deepEqual(bot.modes, ['read-only'], 'unknown provider is read-only');
  assert.equal(bot.canLead, false);
  assert.deepEqual(bot.aliases, [], 'no invented vendor names');
  assert.equal(bot.name, 'future-bot', 'falls back to its raw ID as the label');
  assert.ok(bot.roles.length >= 1 && !bot.roles.includes('Engineer'), 'only safe, non-implementing roles');
});

