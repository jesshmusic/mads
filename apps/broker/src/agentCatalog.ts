// Provider catalog for first-run onboarding (MADS-020 / MADS-026, owner directive 2026-12-15).
// A small versioned description of the agents MADS can offer in the empty team picker, derived from the providers actually
// registered on this device and their probed capabilities. It grants nothing: it only reports stable identities, human
// labels, vendor aliases, the file-access modes each agent supports, default role order, and whether it can lead.
//
// Fail-closed is the rule. An agent appears only if it is really registered. Only agents this catalog version recognizes
// get editing modes or the lead; an unknown future provider, or a known agent whose capabilities do not positively confirm
// automated invocation, collapses to read-only with no lead. New capability shapes we do not branch on can never widen it.

export const CATALOG_VERSION = 1;

export type CatalogMode = 'read-only' | 'auto';
export interface CatalogAgent {
  id: string;
  name: string;
  aliases: string[];
  modes: CatalogMode[];
  roles: string[];
  canLead: boolean;
}
export interface AgentCatalog {
  version: number;
  agents: CatalogAgent[];
}

type Known = { name: string; aliases: string[]; editor: boolean; lead: boolean; roles: string[] };

// Roles offered per agent, default first. Engineer leads the list for the code engineers; GPT leads with Researcher and is
// never offered Engineer (it cannot implement). These mirror the web role options so the picker and broker agree.
const ENGINEER_ROLES = ['Engineer', 'Reviewer', 'Researcher', 'Planner', 'Designer'];
const RESEARCH_ROLES = ['Researcher', 'Reviewer', 'Planner', 'Designer'];

// Known providers, in the order the picker shows them. IDs are stable and must not change (grants and settings key on them).
const KNOWN: Record<string, Known> = {
  claude: { name: 'Claude Code', aliases: ['Claude', 'Anthropic'], editor: true, lead: true, roles: ENGINEER_ROLES },
  codex: { name: 'Codex', aliases: ['OpenAI Codex', 'OpenAI'], editor: true, lead: true, roles: ENGINEER_ROLES },
  gpt: { name: 'GPT', aliases: ['ChatGPT', 'OpenAI'], editor: false, lead: true, roles: RESEARCH_ROLES },
  // Read-only Copilot ACP session: reviews and research, never edits or leads.
  copilot: { name: 'GitHub Copilot', aliases: ['Copilot', 'GitHub'], editor: false, lead: false, roles: ['Reviewer', 'Researcher'] },
};
const ORDER = ['claude', 'codex', 'gpt', 'copilot'];

// The minimal, safe entry for a registered provider this catalog version does not recognize: read-only, cannot lead.
const SAFE_ROLES = ['Reviewer'];

/**
 * Build the catalog from the set of registered provider IDs and a predicate reporting whether each can be automatically
 * invoked (derived from its probed capabilities). Unprobed agents are treated as invocable so the picker stays usable
 * before a probe; an agent that reports it is not automatable is failed closed to read-only.
 */
export function buildAgentCatalog(registered: Iterable<string>, automatable: (id: string) => boolean = () => true): AgentCatalog {
  const present = new Set<string>();
  for (const id of registered) if (typeof id === 'string' && id) present.add(id);
  // Known providers first in their fixed order, then any unrecognized registered IDs (sorted) as failing-closed entries.
  const ids = [...ORDER.filter(id => present.has(id)), ...[...present].filter(id => !Object.hasOwn(KNOWN,id)).sort()];
  const agents = ids.map(id => {
    const k = Object.hasOwn(KNOWN,id) ? KNOWN[id] : undefined;
    const invocable = automatable(id) === true;
    if (!k) return { id, name: id, aliases: [], modes: ['read-only'] as CatalogMode[], roles: [...SAFE_ROLES], canLead: false };
    const modes: CatalogMode[] = k.editor && invocable ? ['read-only', 'auto'] : ['read-only'];
    return { id, name: k.name, aliases: [...k.aliases], modes, roles: [...k.roles], canLead: k.lead && invocable };
  });
  return { version: CATALOG_VERSION, agents };
}
