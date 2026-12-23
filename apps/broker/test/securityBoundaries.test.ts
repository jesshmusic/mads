// Genuine safeguards kept by the gatekeeping audit (S10, S17): destructive pushes and agent-settings edits stay denied in
// every mode, agent children get no billing or cloud credentials, and a job takes no shell characters from an agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeAdapter } from '../src/adapters/claude.ts';
import { scrubbedEnv } from '../src/proc.ts';

test('The deny list is exactly force or deleting pushes and edits to Claude settings, in every mode', () => {
  assert.deepEqual([...ClaudeAdapter.ALWAYS_DENIED].sort(), [
    'Bash(*git push* +*)', 'Bash(*git push* -d *)', 'Bash(*git push* -f*)', 'Bash(*git push* --delete*)', 'Bash(*git push* --force*)', 'Bash(*git push* :*)',
    'Bash(*git push* --mirror*)', 'Edit(**/.claude/settings*.json)', 'Write(**/.claude/settings*.json)'].sort(), 'nothing else, in particular no workflow rule');
  for (const [write, auto] of [[false, false], [true, false], [true, true]] as const) {
    const a = ClaudeAdapter.args(undefined, undefined, undefined, write, [], undefined, auto);
    const denied = a.slice(a.indexOf('--disallowedTools') + 1, a.indexOf('--setting-sources'));
    assert.deepEqual(denied, ClaudeAdapter.ALWAYS_DENIED, `write=${write} auto=${auto}`);
  }
  // Plain commit and push stay allowed (owner decision); only the destructive forms are denied.
  assert.ok(ClaudeAdapter.WRITE_ALLOWED.includes('Bash(git push:*)') && ClaudeAdapter.WRITE_ALLOWED.includes('Bash(git commit:*)'));
});

test('Agent children get no API keys, cloud credentials or host-session variables; ordinary variables pass', () => {
  const saved = { ...process.env };
  Object.assign(process.env, { OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 'k', CLAUDECODE: '1', MADS_TEST_PLAIN: 'ok' });
  try {
    const env = scrubbedEnv({ EXTRA: 'x' });
    for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'CLAUDECODE']) assert.equal(env[k], undefined, k);
    assert.equal(env.MADS_TEST_PLAIN, 'ok'); assert.equal(env.EXTRA, 'x'); assert.equal(env.STUDIO_AGENT_DEPTH, '1');
  } finally { for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'CLAUDECODE', 'MADS_TEST_PLAIN']) delete process.env[k]; Object.assign(process.env, saved); }
});
