export function taskIds(text: string): string[];
export function buildInfo(repo: string, now?: Date, limit?: number): {
  commit: string | null; dirty: boolean; builtAt: string; repo: string | null;
  commits: { sha: string; subject: string; tasks: string[] }[];
};
