import { parseAddressList } from './mentions.ts';

export interface AgentAliasEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
}

export const AGENT_HANDLE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const reservedAgentHandle = (handle: string) => ['owner', 'system', 'all', 'chatgpt'].includes(handle);
const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function createAgentAliases(entries: readonly AgentAliasEntry[]) {
  const ids = new Set(entries.map(entry => entry.id));
  const aliases = new Map<string, Set<string>>();
  for (const entry of entries) {
    for (const label of [entry.name, ...entry.aliases].map(normalize)) {
      const matches = aliases.get(label) ?? new Set<string>();
      matches.add(entry.id);
      aliases.set(label, matches);
    }
  }

  /** Stable IDs take precedence. A vendor name shared by several registered agents is ambiguous. */
  const resolve = (value: string): string | undefined => {
    const key = normalize(value);
    if (reservedAgentHandle(key)) return;
    if (ids.has(key)) return key;
    const matches = aliases.get(key);
    if (matches?.size === 1) return matches.values().next().value;
  };

  /** Only a leading list of handles is an address. Unknown handles stay visible to the caller. */
  const addressed = (body: string): { ids: string[]; unresolved: string[] } => {
    const ids = new Set<string>();
    const unresolved = new Set<string>();
    for (const handle of parseAddressList(body)) {
      const id = AGENT_HANDLE.test(handle) ? resolve(handle) : undefined;
      if (id) ids.add(id);
      else unresolved.add(handle);
    }
    return { ids: [...ids], unresolved: [...unresolved] };
  };

  return { resolve, addressed };
}
