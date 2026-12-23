// Which agents the sidebar AGENTS list and Settings -> Agents show: none before it is set up.
// Display only: every registered agent still exists; unconnected ones are reached through Add agent.
export type ShownProvider = { id: string; ready?: boolean; state?: string };

export const isConnected = (p?: ShownProvider) => !!p && (!!p.ready || ['Connected', 'Usage limit reached'].includes(p.state ?? ''));

/** Connected or ready, working now, or on the current project's team (turned on and shared, so the owner can fix it when offline). */
export function shownAgents<T extends ShownProvider>(providers: T[], project: any, liveAgents: string[] = []): T[] {
  return providers.filter(p => isConnected(p) || liveAgents.includes(p.id)
    || (!!project?.access?.[p.id]?.enabled && !!project.access[p.id].share));
}
