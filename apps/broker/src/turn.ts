// One agent turn, as chat sees it. runLaunch.ts prepares and runs every turn and calls these steps on the way. Chat needs
// none of them, so each does nothing here. Pro's turn (pro/turn.ts) extends this class with tasks, jobs, schedules and
// production work; this file and its callers never load Pro code (docs/distribution/FREE_PRO_SPLIT.md).
import type { Broker } from './core.ts';
import type { ProjectConfig } from './config.ts';
import type { AgentId, ModelSettings, RunInput } from './contracts.ts';
import type { MessageRow, RunRow } from './store.ts';
import type { Role } from './routing.ts';

export type TurnFacts = {
  run: RunRow; agent: AgentId; project: ProjectConfig; conv: { id: string; project_id: string; title: string };
  /** The message this turn answers and what it recorded; the owner message the work descends from and what that recorded. */
  source?: MessageRow; inProv: any; initiating?: MessageRow; origin: any;
  team: any; task: any; teamEditor: boolean; quotation: boolean; independent: boolean; automated: boolean;
};
export type LibraryFile = { id: string; task: string | null };

export class Turn {
  /** A focused packet (a plan, a work item or a review) instead of a conversation turn. */
  production = false;
  /** Whether packet work may edit the project: with any adapter's own workspace, and in the Codex sandbox. Undefined for chat. */
  packetWrites?: boolean;
  packetImplements?: boolean;
  /** The recorded assignment a packet belongs to. */
  assignmentId?: string;
  /** The turn reads its own plan allowance, so chat does not refresh the meters after it. */
  metered = false;
  protected readonly b: Broker; protected readonly f: TurnFacts;
  constructor(b: Broker, f: TurnFacts) { this.b = b; this.f = f; }

  /** Why the assigned work can no longer start, before anything is prepared. */
  withdrawn(): string | undefined { return undefined; }
  /** Why it may not run as assigned, after access was checked. */
  refused(): string | undefined { return undefined; }
  role(): Role | undefined { return this.f.task?.capability; }
  /** Model choices saved for this work outside the conversation. */
  models(_role: Role): { taskId?: string; recommendation?: ModelSettings; override?: ModelSettings } { return {}; }

  // Instructions, in the order the agent reads them. An empty string adds nothing.
  identity(): string { return ''; }
  async tools(_edit: boolean): Promise<string> { return ''; }
  duties(_edit: boolean): string { return ''; }
  /** Adds read tools to the input and returns their instructions. `live` is false once the turn was stopped. */
  reads(_input: RunInput, _live: () => boolean): string { return ''; }
  briefing(_edit: boolean, _prompt: string): string { return ''; }
  offers(): string { return ''; }
  /** What the delivery line says about work elsewhere in the project. */
  work(): object { return {}; }
  /** Shared files this turn's work needs, and a note about any left out. */
  files<T extends LibraryFile>(_library: T[], _words: string): { files: T[]; note?: string } { return { files: [] }; }

  // What happens as it runs.
  begin() {}
  /** The provider started. Throws to stop a turn whose work changed meanwhile. */
  started(_stop: () => void, _stopped: () => boolean) {}
  async spent(): Promise<void> {}
  /** Extra facts recorded with the reply. */
  record(_answer: string): Record<string, unknown> { return {}; }
  /** Requests in the reply. `editor` is set when the turn could edit; `allowed` is false when the agent lost its access. */
  act(_answer: string, _editor: 'codex' | 'claude' | undefined, _allowed: boolean) {}
  /** After every other effect of the reply. `chat` is false for a connector's single reply. */
  finish(_answer: string, _editor: 'codex' | 'claude' | undefined, _assigns: boolean) {}
  conversations(_answer: string) {}
  close() {}
  failed(_error: string) {}
}
