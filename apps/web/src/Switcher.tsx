// Quick switcher (conversation list research, option B). Ctrl+K (Cmd+K on Mac) or the sidebar's
// "Find a chat" opens it. Empty: the previous chat, then pins and recents. Typing searches this project's titles, linked
// task IDs and message text (All projects only when chosen, and every result names its project). A message hit opens at
// that message. The last query and highlighted chat come back when it reopens; nothing here changes a draft or a run.
// A native modal dialog: the rest of the window is inert while it is open, Escape works anywhere in it, and focus goes
// back to whatever opened it.
import {Button, Input, type InputRef} from 'antd';
import { Dialog } from './ui/Dialog.tsx';
import { useEffect, useRef, useState } from 'react';
import { ArchiveIcon, ArrowDownIcon, ArrowUpIcon, HistoryIcon, ListTodoIcon, MessageSquareIcon, PinIcon, SearchIcon, TextSearchIcon } from 'lucide-react';
import { Icon } from './icons.tsx';
import { get } from './api.ts';
import { ago, type ListConv } from './ConversationList.tsx';

type Hit = { conversationId: string; projectId: string; title: string; match: 'task' | 'title' | 'message'; taskId?: string; seq?: number; excerpt?: string };
type Item = Hit & { why?: 'previous' | 'pinned' | 'recent'; when?: string };
type Scope = 'project' | 'all';
const memory = new Map<string, { query: string; scope: Scope; item?: string }>();   // per project, this session only
const itemKey = (it: Item) => it.conversationId + ':' + (it.seq ?? '');

function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
}

export function Switcher({ isDraft, projectId, projects, convs, labels, previous, current, onOpen, onClose }: {
  isDraft?: (id:string)=>boolean; projectId: string; current?: string | null; projects: { id: string; name: string }[]; convs: ListConv[]; labels: Map<string, string>; previous?: string | null;
  onOpen: (conversationId: string, projectId: string, seq?: number) => void; onClose: () => void;
}) {
  const saved = memory.get(projectId);
  const [query, setQuery] = useState(saved?.query ?? '');
  const [scope, setScope] = useState<Scope>(saved?.scope ?? 'project');
  const [picked, setPicked] = useState<string | undefined>(saved?.item);   // the highlighted chat, by identity, not position
  // Results belong to the exact project, scope and query they were asked for; anything else is never shown or opened.
  const [found, setFound] = useState<{ key: string; hits?: Hit[]; error?: string } | null>(null);
  const input = useRef<InputRef>(null), list = useRef<HTMLUListElement>(null);
  const q = query.trim(), searchKey = projectId + '\n' + scope + '\n' + q;
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  useEffect(() => {
    if (!q) return;
    let live = true;
    const t = setTimeout(() => {
      get<{ results: Hit[] }>(`/api/conversations/search?q=${encodeURIComponent(q)}&` + (scope === 'all' ? 'all=1' : 'project=' + encodeURIComponent(projectId)))
        .then(r => { if (live) setFound({ key: searchKey, hits: r.results }); })
        .catch(e => { if (live) setFound({ key: searchKey, error: e.message }); });
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [searchKey]);

  const label = (c: { id: string; title: string }) => labels.get(c.id) ?? c.title;
  const live = convs.filter(c => !c.archived);
  const prev = previous && previous !== current ? live.find(c => c.id === previous) : undefined;
  const pinned = live.filter(c => c.pinnedAt && c.id !== prev?.id).sort((x, y) => x.pinnedAt!.localeCompare(y.pinnedAt!));
  const unpinned = live.filter(c => !c.pinnedAt && c.id !== prev?.id);
  // Older drafts still need to be reachable without remembering a title.
  const recent = unpinned.filter((c, index) => index < 8 || isDraft?.(c.id));
  const asItem = (c: ListConv, why: Item['why']): Item => ({ conversationId: c.id, projectId: c.project_id, title: label(c), match: 'title',
    taskId: c.taskId, why, when: ago(c.lastActivity ?? c.created_at) });
  const result = found?.key === searchKey ? found : null;
  // Titles as the sidebar shows them; untitled sessions ("New session 2") are matched here by that label too.
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = (result?.hits ?? []).map(h => h.match === 'message' ? h : { ...h, title: labels.get(h.conversationId) ?? h.title });
  const byLabel = !q || !result ? [] : live.filter(c => labels.has(c.id) && !hits.some(h => h.conversationId === c.id) && words.every(w => label(c).toLowerCase().includes(w))).map(c => asItem(c, undefined));
  const items: Item[] = q ? [...byLabel, ...hits] : [...(prev ? [asItem(prev, 'previous')] : []), ...pinned.map(c => asItem(c, 'pinned')), ...recent.map(c => asItem(c, 'recent'))];
  const at = Math.max(0, items.findIndex(it => itemKey(it) === picked));
  const archived = new Set(convs.filter(c => c.archived).map(c => c.id));
  const project = (id: string) => projects.find(p => p.id === id)?.name ?? id;
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [at, items.length]);
  const remember = () => memory.set(projectId, { query, scope, item: items[at] ? itemKey(items[at]) : undefined });
  const open = (item: Item | undefined) => {
    if (!item) return;
    remember();
    onOpen(item.conversationId, item.projectId, item.match === 'message' ? item.seq : undefined);
  };
  const close = () => { remember(); onClose(); };
  const step = (by: number) => { const to = items[Math.max(0, Math.min(items.length - 1, at + by))]; if (to) setPicked(itemKey(to)); };

  return <Dialog title="Find a session" hideTitle className="switcher" width={560} top="12vh" onClose={close} onEscape={() => { if (query) setQuery(''); else close(); }}>
    <div className="switcher-body">
      <label className="switcher-search"><Icon icon={SearchIcon} size={20} />
        <Input variant="borderless" ref={input} role="combobox" aria-expanded="true" aria-controls="switcher-results" aria-activedescendant={items[at] ? 'switcher-' + at : undefined}
          aria-label="Find a session by title, task ID or message text" placeholder="Find a session by title, task or message…" value={query}
          onChange={e => { setQuery(e.currentTarget.value); setPicked(undefined); }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); }
            else if (e.key === 'Enter') { e.preventDefault(); open(items[at]); }
          }} />
      </label>
      <div className="switcher-scope" role="radiogroup" aria-label="Search scope">
        <Button role="radio" aria-checked={scope === 'project'} onClick={() => { setScope('project'); setPicked(undefined); }}>{project(projectId)}</Button>
        <Button role="radio" aria-checked={scope === 'all'} onClick={() => { setScope('all'); setPicked(undefined); }}>All projects</Button>
      </div>
      <ul id="switcher-results" ref={list} role="listbox" aria-label="Sessions">
        {items.map((it, i) => <li key={itemKey(it)} id={'switcher-' + i} role="option" aria-selected={i === at}
          className={i === at ? 'on' : ''} onMouseMove={() => setPicked(itemKey(it))} onClick={() => open(it)}>
          <Icon icon={it.why === 'previous' ? HistoryIcon : it.why === 'pinned' ? PinIcon : archived.has(it.conversationId) ? ArchiveIcon : it.match === 'message' ? TextSearchIcon : it.taskId ? ListTodoIcon : MessageSquareIcon} />
          <span className="switcher-main">
            <span className="switcher-title">{(scope === 'all' || it.projectId !== projectId) && q && <span className="switcher-project">{project(it.projectId)} / </span>}
              {isDraft?.(it.conversationId) && <span className="draft-label">Draft </span>}
              <Highlight text={labels.get(it.conversationId) ?? it.title} query={it.match === 'title' ? q : ''} />
              {it.taskId && <span className="conv-task"><Highlight text={it.taskId} query={it.match === 'task' ? q : ''} /></span>}</span>
            {it.excerpt && <span className="switcher-excerpt meta"><Highlight text={it.excerpt} query={q} /></span>}
          </span>
          <span className="meta switcher-why">{it.why === 'previous' ? 'Previous' : archived.has(it.conversationId) ? 'Archived' : it.when ?? (it.match === 'message' ? 'Message' : '')}</span>
        </li>)}
        {q && !result && <li className="meta switcher-empty" aria-live="polite">Searching…</li>}
        {q && result?.hits && !items.length && <li className="meta switcher-empty">No sessions match “{q}”{scope === 'project' ? ' in this project' : ''}.</li>}
        {!q && !items.length && <li className="meta switcher-empty">No sessions yet.</li>}
        {result?.error && <li className="meta switcher-empty" role="alert">{result.error}</li>}
      </ul>
      <div className="meta switcher-keys"><kbd><Icon icon={ArrowUpIcon} size={12} label="Up" /></kbd><kbd><Icon icon={ArrowDownIcon} size={12} label="Down" /></kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> {query ? 'clear' : 'close'}</div>
    </div>
  </Dialog>;
}
