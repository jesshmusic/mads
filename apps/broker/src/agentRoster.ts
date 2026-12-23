import { AGENT_HANDLE, createAgentAliases, reservedAgentHandle } from './agentAliases.ts';
import type { AgentAdapter, Capabilities } from './contracts.ts';

export type RosterRole = 'Engineer' | 'Reviewer' | 'Researcher' | 'Planner' | 'Designer';
const roles: readonly RosterRole[] = ['Engineer', 'Reviewer', 'Researcher', 'Planner', 'Designer'];

export interface AgentRegistration {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly roles?: readonly RosterRole[];
  readonly canLead?: boolean;
}

export interface RegisteredAgent extends AgentRegistration {
  readonly aliases: readonly string[];
  readonly roles: readonly RosterRole[];
  readonly canLead: boolean;
}

/** Reuse the current transport contract while the broker migrates from its built-in ID union. */
export interface RosterAdapter extends Omit<AgentAdapter, 'agent' | 'probe'> {
  readonly agent: string;
  probe(): Promise<Omit<Capabilities, 'agent'> & { agent: string }>;
}
export type RosterAdapterFactory = (registration: RegisteredAgent) => RosterAdapter;

export type RosterCommunication =
  | { kind: 'direct'; conversationId: string; text: string; recipients?: readonly string[] }
  | { kind: 'handoff'; conversationId: string; from: string; text: string }
  | { kind: 'return'; conversationId: string; from: string; handoff: RosterDelivery };

export interface RosterDelivery {
  readonly kind: RosterCommunication['kind'];
  readonly conversationId: string;
  readonly from: string;
  readonly recipients: readonly string[];
}

/** The broker supplies current project access and provider readiness for each proposed delivery. */
export type RosterDeliveryCheck = (delivery: RosterDelivery, recipient: RegisteredAgent) => boolean;
export type RosterDeliveryResult =
  | { ok: true; delivery: RosterDelivery }
  | { ok: false; reason: 'unknown-sender' | 'unresolved-recipient' | 'no-recipient' | 'self-address' | 'invalid-return' | 'denied'; handles?: string[] };

function label(value: string): string {
  if (typeof value !== 'string' || /[\p{C}\u2028\u2029]/u.test(value) || !value.trim() || value.length > 100)
    throw new Error('Agent names and aliases must be nonempty single-line labels of at most 100 characters.');
  return value.trim();
}

/**
 * Build one roster from explicit registrations and host-supplied adapter factories.
 * Role labels are routing metadata; grants and provider readiness are checked by callers.
 */
export function createAgentRoster(registrations: readonly AgentRegistration[], factories: ReadonlyMap<string, RosterAdapterFactory>) {
  const ids = new Set<string>();
  const entries = registrations.map((entry): RegisteredAgent => {
    if (typeof entry.id !== 'string' || !AGENT_HANDLE.test(entry.id) || reservedAgentHandle(entry.id))
      throw new Error('Expected a non-reserved lowercase agent ID using letters, digits, or hyphens.');
    if (ids.has(entry.id)) throw new Error(`Duplicate agent ID: ${entry.id}`);
    ids.add(entry.id);
    if (!factories.has(entry.kind)) throw new Error(`No adapter registered for kind: ${entry.kind}`);
    const offeredRoles = [...new Set(entry.roles ?? ['Reviewer'] as const)];
    if (!offeredRoles.length || offeredRoles.some(role => !roles.includes(role))) throw new Error(`Invalid roles for ${entry.id}`);
    return Object.freeze({
      id: entry.id, kind: entry.kind, name: label(entry.name),
      aliases: Object.freeze([...new Set((entry.aliases ?? []).map(label))]),
      roles: Object.freeze(offeredRoles), canLead: entry.canLead === true,
    });
  });
  const aliases = createAgentAliases(entries);
  const registered = new Map<string, RegisteredAgent>(entries.map(entry => [entry.id, entry]));
  const adapters = new Map<string, RosterAdapter>();
  for (const entry of entries) {
    const source = factories.get(entry.kind)!(entry);
    const adapter: RosterAdapter = {
      agent: entry.id,
      displayName: entry.name,
      aliases: entry.aliases,
      get delivery() { return source.delivery; },
      get productionWorkspace() { return source.productionWorkspace; },
      get stateless() { return source.stateless; },
      get taskPaging() { return source.taskPaging; },
      async probe() { return { ...await source.probe(), agent: entry.id }; },
      run(input, signal) { return source.run(input, signal); },
    };
    adapters.set(entry.id, adapter);
  }
  /**
   * Resolve one trusted broker request into canonical recipients. A return uses the broker's
   * retained handoff delivery. Model text cannot nominate a different recipient for it.
   */
  function routeCommunication(request: RosterCommunication, canDeliver: RosterDeliveryCheck): RosterDeliveryResult {
    const { kind, conversationId } = request;
    const from = kind === 'direct' ? 'owner' : request.from;
    if (kind !== 'direct' && !registered.has(from)) return { ok: false, reason: 'unknown-sender' };
    let recipients: string[];
    if (kind === 'return') {
      const prior = request.handoff;
      if (prior.kind !== 'handoff' || prior.conversationId !== conversationId ||
          !prior.recipients.includes(from) || !registered.has(prior.from))
        return { ok: false, reason: 'invalid-return' };
      recipients = [prior.from];
    } else if (kind === 'direct' && request.recipients !== undefined) {
      const unresolved = request.recipients.filter(id => !registered.has(id));
      if (unresolved.length) return { ok: false, reason: 'unresolved-recipient', handles: [...new Set(unresolved)] };
      recipients = [...new Set(request.recipients)];
    } else {
      const { ids, unresolved } = aliases.addressed(request.text);
      if (unresolved.length) return { ok: false, reason: 'unresolved-recipient', handles: unresolved };
      recipients = ids;
    }
    if (!recipients.length) return { ok: false, reason: 'no-recipient' };
    if (recipients.includes(from)) return { ok: false, reason: 'self-address' };
    const delivery = Object.freeze({ kind, conversationId, from, recipients: Object.freeze(recipients) });
    if (!recipients.every(id => canDeliver(delivery, registered.get(id)!) === true)) return { ok: false, reason: 'denied' };
    return { ok: true, delivery };
  }

  return {
    entries: Object.freeze(entries),
    get: (id: string) => registered.get(id),
    adapter: (id: string) => adapters.get(id),
    resolveAlias: aliases.resolve,
    addressedAgents: aliases.addressed,
    routeCommunication,
  };
}
