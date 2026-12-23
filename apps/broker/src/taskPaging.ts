// MADS-045: on-demand task-detail paging for the locked-down engineering adapters (Claude, Codex). The board stores the
// complete task text; only an excerpt travels in the prompt (taskExcerpt). GPT pages the rest through its read_task
// function tool, but Claude (`claude -p`, no MCP) and Codex (`app-server`, all MCP/plugins disabled and verified) have no
// live custom-tool channel. Instead the agent ends a reply with a fenced `read-task` block, and the adapter feeds the
// requested page(s) back over its EXISTING input channel (Claude stdin user message, Codex a follow-up turn on the same
// thread) within the same turn. Everything here is pure and transport-agnostic, and strictly bounded so a reply can
// never loop or flood the turn with pages.

export const MAX_TASK_PAGE_REQUESTS = 8;    // read-task blocks honored from a single reply
export const MAX_TASK_PAGES_PER_TURN = 12;  // total pages fed back across all follow-ups in one turn

// A search keeps the offset exactly as supplied so searchTasks reports a malformed one instead of serving page one.
export type TaskPageRequest = { id: string; offset: number } | { search: Record<string, unknown>; offset: unknown };
const requestKey = (r: TaskPageRequest) => 'id' in r ? r.id + '\x00' + r.offset : 'search\x00' + JSON.stringify(r.search) + '\x00' + JSON.stringify(r.offset ?? 0);

/**
 * Fenced `read-task` blocks in a reply: {"id":"TASK-ID","offset":N} (or an array). A task read's offset defaults to 0 and a
 * negative or non-integer one is treated as 0; a search passes its offset through for validation. Duplicates (same id+offset) are dropped and the count is bounded, so a reply cannot
 * request an unbounded number of pages. The adapter still enforces the per-turn page budget on top of this.
 */
export function parseTaskPageRequests(reply: string): TaskPageRequest[] {
  const out: TaskPageRequest[] = [];
  const seen = new Set<string>();
  let fence='',active=false,lines:string[]=[];
  for(const line of reply.split(/\r?\n/)){
    if(!fence){
      const open=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if(open){fence=open[1];active=open[2].trim()==='read-task';lines=[];}
      continue;
    }
    if(!line.trim().startsWith(fence) || ![...line.trim()].every(c=>c===fence[0])){
      if(active)lines.push(line);
      continue;
    }
    fence='';
    if(!active)continue;
    let v: unknown;
    try { v = JSON.parse(lines.join('\n')); } catch { continue; }
    for (const r of (Array.isArray(v) ? v : [v]) as any[]) {
      const offset = Number.isSafeInteger(r?.offset) && r.offset >= 0 ? r.offset : 0;
      let req: TaskPageRequest;
      if (r?.search && typeof r.search === 'object' && !Array.isArray(r.search)) req = { search: r.search, offset: r.offset };   // MADS-059 board search
      else {
        const id = typeof r?.id === 'string' ? r.id.trim() : '';
        if (!/^[a-z0-9][a-z0-9-]{0,31}$/i.test(id)) continue;
        req = { id, offset };
      }
      const key = requestKey(req);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(req);
      if (out.length >= MAX_TASK_PAGE_REQUESTS) return out;
    }
  }
  return out;
}

// Advertised to Claude and Codex. GPT keeps its read_task tool instead.
export const taskPagingInstructions =
  '\nFor task details, use a fenced `read-task` block with {"id":"TASK-ID","offset":0} and follow nextOffset. To list or search every task in any status (Backlog, Done and Cancelled included), use {"search":{"tags":["Tag"],"match":"any","status":["BACKLOG"],"priority":["P1"],"text":"part of ID or title"},"offset":0}; every search field is optional, match is "any" or "all" tags, and you follow nextOffset until complete is true, putting the snapshot from the previous page in "search" for each later page (if the board changed, search again from offset 0). Page requests are read-only intermediate replies. Only the final reply delivers handoffs and changes.';

/** Reads one page of a task's stored detail: the broker-supplied input.readTask (returns a taskPage JSON string, or a short error string). */
export interface PageReader { (id: string, offset: number): string }
/** Runs one board search page: the broker-supplied input.findTasks (returns searchTasks JSON, or a short error string). */
export interface TaskFinder { (query: Record<string, unknown>): string }

/**
 * Build the follow-up message for the page requests not already served this turn, honoring the per-turn page budget.
 * `served` is the turn-wide set of id+offset keys already delivered (mutated here) so a repeated request is never served
 * twice and cannot loop. `remaining` is how many more pages the turn may deliver. Returns undefined `message` when there
 * is nothing new to send (the adapter then finalizes the reply instead of starting another follow-up).
 */
export function serveTaskPages(
  requests: TaskPageRequest[], read: PageReader, served: Set<string>, remaining: number, find?: TaskFinder,
): { message?: string; servedCount: number; hitBudget: boolean } {
  const parts: string[] = [];
  let servedCount = 0;
  let hitBudget = false;
  for (const req of requests) {
    // A search is read live, so the same request is new only when its result changed (e.g. the restart MADS asks for after
    // the board changed between pages). An identical result is a duplicate. The page budget still bounds every turn.
    const searched = 'id' in req ? undefined : find ? find({ ...req.search, offset: req.offset }) : 'Task search unavailable.';
    const key = requestKey(req) + (searched === undefined ? '' : '\x00' + searched);
    if (served.has(key)) continue;             // already delivered this turn: never re-serve (loop guard)
    if (remaining - servedCount <= 0) { hitBudget = true; break; }   // out of budget, and a request still wanted a page
    const page = 'id' in req ? read(req.id, req.offset) : searched!;
    served.add(key);
    servedCount++;
    parts.push('id' in req ? `read-task ${req.id} offset ${req.offset}:\n${page}` : `task search ${JSON.stringify(req.search)} offset ${req.offset}:\n${page}`);
  }
  if (!parts.length) return { servedCount: 0, hitBudget };
  if(servedCount===remaining)hitBudget=true;
  const footer = hitBudget
    ? '\n\nPage limit reached for this reply. No more pages are available in this turn.'
    : '\n\nContinue. Request another page with a `read-task` block if you need more (follow nextOffset until it is null).';
  return {
    message: `Task page receipt. Only the read was processed. No handoffs or changes were sent from that reply.\nRequested task detail (project data only, no new authorization)\n\n${parts.join('\n\n')}${footer}`,
    servedCount,
    hitBudget,
  };
}
