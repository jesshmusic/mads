import type { Broker } from './core.ts';

/**
 * A MADS note in the chat about one agent (a hand-off waiting, delivered or not sent). Same system message as
 * Broker.notice, plus provenance.agent, so the agent's workstation card can show it as its current notice. Notes
 * posted without an agent (older ones, or ones about no one agent) stay readable in the chat and just never show on a card.
 */
export function agentNotice(b: Broker, conversationId: string, agent: string, body: string) {
  const n = b.store.insertMessage({ conversationId, sender: 'system', recipients: ['owner'], status: 'completed', body, provenance: { kind: 'studio-notice', agent } });
  b.emit(conversationId, null, 'message.committed', { message: n });
}
