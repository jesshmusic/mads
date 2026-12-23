// The agents a chat may include, and the owner's picks for one.
export type ChatTeam = { agents: string[]; roles: Record<string, string> };

const LABELS: Record<string, string> = { claude: 'Claude', codex: 'Codex', gpt: 'GPT', copilot: 'GitHub Copilot' };
export type ChatAgent = { id: string; name: string; role: string; ready: boolean; status: string; canEdit: boolean; canLead: boolean };
/** Agents that can work in this project: on, shared, and with folder access where the project has a folder (GPT reads through MADS). */
export function chatAgents(state: any, project: any): ChatAgent[] {
  return (state.providers ?? []).filter((p: any) => {
    const a = project?.access?.[p.id];
    return a?.enabled && a.share && (p.id === 'gpt' || project.folderless || a.files);
  }).map((p: any) => ({
    id: p.id as string, name: (p.name ?? LABELS[p.id] ?? p.id) as string, role: (project.access[p.id].role ?? '') as string,
    ready: !!state.capabilities?.[p.id]?.available,
    status: state.capabilities?.[p.id]?.blocker ? 'unavailable' : 'not ready',
    // MADS's own edit rule (Broker.canEdit): only Claude and Codex, when the project allows it.
    canEdit: p.id === 'claude' ? !!project.claudeWrites : p.id === 'codex' ? !!project.codexChatWrites : false,
    // Team leads are the built-in agents (routing.ts builtins); others can't run a chat.
    canLead: ['claude', 'codex', 'gpt'].includes(p.id),
  }));
}

/** Composer recipients: the chat's chosen agents when the owner picked them, otherwise every allowed agent. */
export const inChat = <T extends string>(allowed: T[], team?: ChatTeam) => team?.agents?.length ? allowed.filter(a => team.agents.includes(a)) : allowed;
