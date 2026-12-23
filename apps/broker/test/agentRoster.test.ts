import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRoster, type AgentRegistration, type RosterAdapterFactory } from '../src/agentRoster.ts';
import type { AgentAdapter, AgentId, RunInput } from '../src/contracts.ts';

function transport(agent: AgentId, reply: (input: RunInput) => string, checks: AbortSignal[]): AgentAdapter {
  return {
    agent,
    delivery: 'parallel',
    async probe() {
      return { agent: this.agent, available: true, streaming: true, imageInput: 'unsupported',
        sessionResume: 'unsupported', cancel: 'native', automatedInvocation: true, notes: [], probedAt: 'fixture' };
    },
    async *run(input, signal) {
      checks.push(signal);
      yield { type: 'started', providerSession: input.runId };
      yield { type: 'completed', text: reply(input) };
    },
  };
}

test('communication refuses unresolved, self-directed, or unauthorized deliveries', () => {
  const factories = new Map<string, RosterAdapterFactory>([['fixture', () => transport('codex', () => '', [])]]);
  const roster = createAgentRoster([
    { id: 'one', name: 'One', kind: 'fixture', aliases: ['shared'] },
    { id: 'two', name: 'Two', kind: 'fixture', aliases: ['shared'] },
    { id: 'three', name: 'Three', kind: 'fixture' },
  ], factories);
  const conversationId = 'c1';
  const allow = () => true;
  const noPolicy = () => assert.fail('An invalid delivery reached the authorization check');
  assert.deepEqual(roster.routeCommunication({kind: 'handoff', from: 'codex', conversationId, text: '@one'}, noPolicy),
    {ok: false, reason: 'unknown-sender'});
  assert.deepEqual(roster.routeCommunication({kind: 'handoff', from: 'one', conversationId, text: '@one @two'}, noPolicy),
    {ok: false, reason: 'self-address'});
  assert.deepEqual(roster.routeCommunication({kind: 'handoff', from: 'one', conversationId, text: '> @two'}, noPolicy),
    {ok: false, reason: 'no-recipient'});
  assert.deepEqual(roster.routeCommunication({kind: 'handoff', from: 'one', conversationId, text: '@shared @three @unknown'}, noPolicy),
    {ok: false, reason: 'unresolved-recipient', handles: ['shared', 'unknown']});
  assert.deepEqual(roster.routeCommunication({kind: 'direct', conversationId, text: '@two', recipients: ['one', 'one']}, allow), {
    ok: true, delivery: {kind: 'direct', conversationId, from: 'owner', recipients: ['one']},
  });
  assert.deepEqual(roster.routeCommunication({kind: 'direct', conversationId, text: '@one @two'}, (_, recipient) => recipient.id === 'one'),
    {ok: false, reason: 'denied'});

  const handoff = roster.routeCommunication({kind: 'handoff', from: 'one', conversationId, text: '@two'}, allow);
  assert.equal(handoff.ok, true);
  assert.deepEqual(roster.routeCommunication({kind: 'return', from: 'three', conversationId, handoff: handoff.delivery}, noPolicy),
    {ok: false, reason: 'invalid-return'});
  assert.deepEqual(roster.routeCommunication({kind: 'return', from: 'two', conversationId: 'other', handoff: handoff.delivery}, noPolicy),
    {ok: false, reason: 'invalid-return'});
  assert.deepEqual(roster.routeCommunication({kind: 'return', from: 'two', conversationId, handoff: handoff.delivery}, () => false),
    {ok: false, reason: 'denied'});
});

test('an empty roster injects no default agents and invalid registrations are refused before any factory runs', () => {
  let calls = 0;
  const factories = new Map<string, RosterAdapterFactory>([['fixture', () => {
    calls++;
    return transport('codex', () => '', []);
  }]]);
  const entry: AgentRegistration = { id: 'reef', name: 'Reef', kind: 'fixture' };
  assert.deepEqual(createAgentRoster([], factories).entries, []);
  assert.throws(() => createAgentRoster([entry, entry], factories), /Duplicate agent ID/);
  assert.throws(() => createAgentRoster([entry, { ...entry, id: 'system' }], factories), /non-reserved/);
  assert.throws(() => createAgentRoster([entry, { ...entry, id: 'other', kind: 'unknown' }], factories), /No adapter registered/);
  assert.throws(() => createAgentRoster([entry, { ...entry, id: 'other', aliases: ['\n@reef'] }], factories), /single-line labels/);
  assert.equal(calls, 0);
});
