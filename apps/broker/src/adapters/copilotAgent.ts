// GitHub Copilot as a MADS agent. One read-only Copilot ACP session per project and grant set
// (CopilotAdapter is bound to one root); this wrapper picks the right one for each turn. Read-only enforcement and
// sign-in checks stay in CopilotAdapter and fail closed: until they pass, Copilot is listed with its reason.
import path from 'node:path';
import type { AgentAdapter, AgentEvent, Capabilities, RunInput } from '../contracts.ts';
import { CopilotAdapter, type CopilotOptions } from './copilot.ts';

export class CopilotAgent implements AgentAdapter {
  readonly agent = 'copilot' as const;
  readonly taskPaging = true;
  private sessions = new Map<string, CopilotAdapter>();
  private roots: () => string[];
  private options: Omit<CopilotOptions, 'projectRoot' | 'grants'>;
  constructor(roots: () => string[], options: Omit<CopilotOptions, 'projectRoot' | 'grants'> = {}) {
    this.roots = roots; this.options = options;
  }
  /** The session for one project root and grant set, created on first use. */
  session(projectRoot: string, grants: string[] = []): CopilotAdapter {
    const root = path.resolve(projectRoot);
    const extra = [...new Set(grants.map(g => path.resolve(g)))].sort();
    const key = [root, ...extra].join('\0');
    let s = this.sessions.get(key);
    if (!s) { s = new CopilotAdapter({ ...this.options, projectRoot: root, grants: extra }); this.sessions.set(key, s); }
    return s;
  }
  async probe(): Promise<Capabilities> {
    const root = this.roots()[0] ?? process.cwd();
    const { readOnlyVerified: _, ...caps } = await this.session(root).probe();
    return caps;
  }
  run(input: RunInput, signal: AbortSignal): AsyncIterable<AgentEvent> {
    return this.session(input.projectRoot, input.extraRoots).run(input, signal);
  }
  async shutdown() { await Promise.all([...this.sessions.values()].map(s => s.shutdown())); }
}
