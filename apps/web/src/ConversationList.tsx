// The left sidebar's conversation list (conversation list research, option B). Every chat in the
// project scrolls in one list, newest activity first, with owner pins on top. Each row shows what needs the owner,
// active work, the task being worked on, unread replies and last activity. The search box opens the wider switcher
// (Switcher.tsx). The row menu renames, pins, opens the linked task and archives (reversible; never cancels work).
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {Button, Dropdown, Input, Space} from 'antd';
import type { MenuProps } from 'antd';
import { ArchiveIcon, CheckIcon, XIcon, ArchiveRestoreIcon, FolderInputIcon, CalendarClockIcon, EllipsisIcon, KanbanIcon, ListTodoIcon, MessageSquareIcon,
  MessageSquareWarningIcon, UsersIcon, PencilIcon, PinIcon, PinOffIcon, SearchIcon, SlidersHorizontalIcon } from 'lucide-react';
import { Icon, type IconSpec } from './icons.tsx';
import { post } from './api.ts';
import { holdOrder } from './listOrder.ts';
import { toggle, range, prune } from './listSelection.ts';
import { extraTasks } from './taskOrder.ts';
import { hasFeature } from './features.ts';
import type { RunActivity } from '../../broker/src/contracts.ts';

export type ListConv = { id: string; project_id: string; title: string; created_at: string; taskId?: string; lastActivity?: string;
  pinnedAt?: string | null; archived?: boolean; unread?: boolean; needsYou?: boolean; scheduled?: boolean; active?: boolean };
type Filter = 'all' | 'needs' | 'working' | 'task' | 'scheduled' | 'archived';
type Sort = 'activity' | 'created';
const FILTERS: [Filter, string][] = [['all', 'All sessions'], ['needs', 'Needs you'], ['working', 'Working'], ['task', 'Task sessions'], ['scheduled', 'Scheduled'], ['archived', 'Archived']];

/** Short last-activity label: now, 5m, 3h, Mon, Dec 3. The tooltip has the full local 12-hour time. */
export function ago(iso: string | undefined, now = Date.now()) {
  if (!iso) return '';
  const t = Date.parse(iso), mins = Math.floor((now - t) / 60000);
  if (!Number.isFinite(t)) return '';
  if (mins < 1) return 'now';
  if (mins < 60) return mins + 'm';
  if (mins < 24 * 60) return Math.floor(mins / 60) + 'h';
  const d = new Date(t);
  return mins < 6 * 24 * 60 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const fullTime = (iso?: string) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', hour12: true }) : '';

type Row = ListConv & { label: string; working: boolean; tasks: string[] };
/** Pins first (in pin order), then the rest by the chosen sort; archived chats only in the Archived view. */
export function arrange(convs: ListConv[], labels: Map<string, string>, runs: RunActivity[], filter: Filter, sort: Sort): Row[] {
  const rows: Row[] = convs.map(c => {
    const mine = runs.filter(r => r.conversationId === c.id);
    const active = [...new Set(mine.flatMap(r => r.tasks ?? []))];
    return { ...c, label: labels.get(c.id) ?? c.title, working: mine.length > 0, tasks: active.length ? active : c.taskId ? [c.taskId] : [] };
  });
  const shown = rows.filter(r => filter === 'archived' ? r.archived : filter === 'needs' ? r.needsYou : r.archived ? false
    : filter === 'working' ? r.working || r.active : filter === 'task' ? r.tasks.length > 0 : filter === 'scheduled' ? r.scheduled : true);
  const key = (r: Row) => sort === 'created' ? r.created_at : r.lastActivity ?? r.created_at;
  const by = (x: Row, y: Row) => key(y).localeCompare(key(x)) || (x.id < y.id ? -1 : 1);
  const pins = filter === 'all' ? shown.filter(r => r.pinnedAt).sort((x, y) => x.pinnedAt!.localeCompare(y.pinnedAt!)) : [];
  return [...pins, ...shown.filter(r => !pins.includes(r)).sort(by)];
}

/** Moves focus to the checked (or first) item of the menu that just opened, for menus opened without the keyboard on the button. */
function focusMenu(selector: string) {
  setTimeout(() => { const m = document.querySelector(selector); (m?.querySelector<HTMLElement>('.ant-dropdown-menu-item-selected, .ant-dropdown-menu-item:not(.ant-dropdown-menu-item-disabled)'))?.focus(); }, 0);
}

function mark(r: Row): { icon: IconSpec | null; label: string; cls: string; named?: boolean } {
  if (r.needsYou) return { icon: MessageSquareWarningIcon, label: 'Needs you', cls: 'needs', named: true };
  if (r.working) return { icon: null, label: 'Working', cls: 'working' };
  if (r.pinnedAt) return { icon: PinIcon, label: 'Pinned', cls: 'pin' };
  if (r.scheduled) return { icon: CalendarClockIcon, label: 'Scheduled', cls: 'scheduled' };
  if (r.tasks.length) return { icon: ListTodoIcon, label: 'Task session', cls: 'task' };
  return { icon: MessageSquareIcon, label: '', cls: 'plain' };
}

export function ConversationRows({ isDraft, convs, labels, runs, selected, onSelect, onTeam, onTask, onFind, refresh, onError, projects = [], onMoved }: {
  isDraft?: (id:string)=>boolean; convs: ListConv[]; labels: Map<string, string>; runs: RunActivity[]; selected: string | null;
  /** Other projects a chat can move to (UC12), and what to do once one has moved. */
  projects?: { id: string; name: string }[]; onMoved?: (id: string, projectId: string) => void;
  onSelect: (id: string) => void; onTeam: (id: string) => void; onTask: (taskId: string) => void; onFind: () => void; refresh: () => Promise<void>; onError: (s: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('activity');
  const [menu, setMenu] = useState<string | null>(null);
  const [viewMenu, setViewMenu] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // Multi-select (client-only): Ctrl/Cmd+click toggles, Shift+click selects a range from the last clicked row.
  const [picked, setPicked] = useState<readonly string[]>([]);
  const anchor = useRef<string | null>(null);
  const [bulk, setBulk] = useState(false);
  const viewItems: MenuProps['items'] = [
    { type: 'group', label: 'Sort', children: ([['activity', 'Last activity'], ['created', 'Newest created']] as [Sort, string][]).map(([k, l]) => ({ key: 'sort:' + k, label: l, role: 'menuitemradio', 'aria-checked': sort === k })) },
    { type: 'group', label: 'Show', children: FILTERS.filter(([k]) => (k !== 'task' || hasFeature('board')) && (k !== 'scheduled' || hasFeature('scheduling'))).map(([k, l]) => ({ key: 'show:' + k, label: l, role: 'menuitemradio', 'aria-checked': filter === k })) },
  ];
  // Rows hold their order while the pointer or focus is in the list or a row menu is open, so a poll that changes last
  // activity cannot move another chat under the pointer. Status, unread and task chips still update; the new order
  // applies once the owner leaves the list or acts from a row menu.
  const [pointerIn, setPointerIn] = useState(false), [focusIn, setFocusIn] = useState(false);
  const order = useRef<string[]>([]);
  let rows = arrange(convs, labels, runs, filter, sort);
  if (!(pointerIn || focusIn || menu) || !order.current.length) order.current = rows.map(r => r.id);
  else {
    order.current = holdOrder(order.current, rows.map(r => r.id));   // new chats join at the end and keep that place
    const pos = new Map(order.current.map((id, i) => [id, i])); rows = [...rows].sort((x, y) => pos.get(x.id)! - pos.get(y.id)!);
  }
  const rowIds = rows.map(r => r.id).join('\n');
  // Rows that leave the list (filter change, archived, moved) leave the selection too.
  useEffect(() => { setPicked(p => prune(p, rowIds ? rowIds.split('\n') : [])); }, [rowIds]);
  const waiting = convs.filter(c => c.needsYou);
  const needs = waiting.length;
  const direct = needs === 1 && filter !== 'needs';
  const needsText = needs === 1 ? '1 session needs you' : needs + ' sessions need you';
  const needsLabel = needsText + ' · ' + (direct ? 'Open ' + (labels.get(waiting[0].id) || waiting[0].title)
    : filter === 'needs' ? 'Show all sessions' : 'Show waiting sessions');
  const visible = convs.filter(c => !c.archived).length;
  // Keep the open chat in view when the list re-sorts (activity moves rows).
  useEffect(() => { list.current?.querySelector<HTMLElement>('.conv[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  // The bottom fade shows only while more rows are below the visible part of the list. Rechecked on scroll, on resize
  // (window, sidebar, text scale) and whenever the rows change (filter, project, new chats).
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const el = list.current; if (!el) return;
    const check = () => {
      setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
      el.parentElement?.style.setProperty('--conv-scrollbar', (el.offsetWidth - el.clientWidth) + 'px');
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = new ResizeObserver(check); ro.observe(el);
    return () => { el.removeEventListener('scroll', check); ro.disconnect(); };
  }, []);
  useEffect(() => {
    const el = list.current; if (el) setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  });

  const act = async (fn: () => Promise<unknown>) => { setMenu(null); try { await fn(); order.current = []; await refresh(); return true; } catch (e: any) { onError(e.message); return false; } };
  const rename = (id: string, title: string) => act(() => post(`/api/conversations/${id}/title`, { title })).then(() => setRenaming(null));
  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('button.conv') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
    if (to === null || at < 0) return;
    e.preventDefault(); items[Math.max(0, Math.min(items.length - 1, to))]?.focus();
  };
  const clearPicked = () => { setPicked([]); anchor.current = null; };
  const click = (e: MouseEvent, id: string) => {
    const ids = rows.map(r => r.id);
    const from = anchor.current;
    if (e.shiftKey) setPicked(p => range(p, ids, from, id));
    else if (e.ctrlKey || e.metaKey) setPicked(p => toggle(p, id));
    else { if (picked.length) clearPicked(); onSelect(id); return; }
    anchor.current = id;
  };
  // Same route and meaning as the row menu's Archive (Restore in the Archived view), one session at a time; every
  // failure is reported by name and the failed sessions stay selected.
  const archiveAll = async () => {
    const todo = rows.filter(r => picked.includes(r.id)); if (!todo.length || bulk) return;
    setBulk(true); setMenu(null);
    const failed: { r: Row; why: string }[] = [];
    for (const r of todo) { try { await post(`/api/conversations/${r.id}/archive`, { archived: !r.archived }); } catch (e: any) { failed.push({ r, why: e.message }); } }
    order.current = [];
    try { await refresh(); } catch (e: any) { onError(e.message); }
    setPicked(failed.map(f => f.r.id)); setBulk(false);
    if (failed.length) onError(`Could not ${filter === 'archived' ? 'restore' : 'archive'} ${failed.length} of ${todo.length} sessions: ` + failed.map(f => `${f.r.label} (${f.why})`).join('; '));
  };
  const listKeys = (e: KeyboardEvent<HTMLUListElement>) => {
    const onRow = (e.target as HTMLElement).closest?.('button.conv');
    if (e.key === 'Escape' && picked.length && onRow) { e.preventDefault(); clearPicked(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && onRow) { e.preventDefault(); setPicked(rows.map(r => r.id)); }
    else if ((e.ctrlKey || e.metaKey) && e.key === ' ' && onRow) { const id = (e.target as HTMLElement).closest('li')?.dataset.id; if (id) { e.preventDefault(); setPicked(p => toggle(p, id)); anchor.current = id; } }
    else move(e);
  };
  const openMenu = (id: string) => (e: MouseEvent | KeyboardEvent) => {
    if ('key' in e && !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return;
    e.preventDefault(); setMenu(id);
  };

  return <>
    <div className="section conversation-heading">
      <span className="conv-heading-title"><span className="conv-label" title="Sessions">Sessions</span><span className="conv-count" title={`${visible} sessions${filter !== 'all' ? ' · showing ' + FILTERS.find(f => f[0] === filter)![1] : ''}`}>{visible}</span></span>
      {needs > 0 && <Button data-keep-rail={direct ? undefined : true} className="needs-filter" aria-pressed={direct ? undefined : filter === 'needs'}
        aria-label={needsLabel} title={needsLabel}
        onClick={() => {
          if (direct) { setFilter('all'); onSelect(waiting[0].id); }
          else setFilter(filter === 'needs' ? 'all' : 'needs');
        }}><Icon icon={MessageSquareWarningIcon} size={14} /><span>{needs}<span className="needs-label">{needs === 1 ? ' session needs you' : ' sessions need you'}</span></span></Button>}
      <Dropdown open={viewMenu} onOpenChange={o => { setViewMenu(o); if (o) focusMenu('.conv-view-dropdown'); }} trigger={['click']} placement="bottomRight" rootClassName="conv-dropdown conv-view-dropdown"
        menu={{ items: viewItems, selectable: true, multiple: true, selectedKeys: ['sort:' + sort, 'show:' + filter], 'aria-label': 'Sort and filter sessions',
          onClick: ({ key }) => { const [kind, v] = key.split(':'); if (kind === 'sort') setSort(v as Sort); else setFilter(v as Filter); setViewMenu(false); } }}>
        <Button data-keep-rail className="icon-only conv-view" aria-label="Sort and filter sessions" title="Sort and filter sessions"><Icon icon={SlidersHorizontalIcon} /></Button>
      </Dropdown>
    </div>
    <Button className="activity-search conversation-search conv-find" title="Find a session (Ctrl+K)" aria-keyshortcuts="Control+K" onClick={onFind}>
      <Icon icon={SearchIcon} /><span>Find a session…</span><kbd aria-hidden="true">Ctrl K</kbd>
    </Button>
    {filter !== 'all' && <div className="meta conv-filter-note">{FILTERS.find(f => f[0] === filter)![1]} · <Button data-keep-rail className="link" onClick={() => setFilter('all')}>Show all</Button></div>}
    <div className={'convs-wrap' + (moreBelow ? ' more-below' : '')}>
    <ul className="convs" ref={list} aria-label="Sessions" onKeyDown={listKeys}
      onPointerEnter={() => setPointerIn(true)} onPointerLeave={() => setPointerIn(false)}
      onFocus={() => setFocusIn(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusIn(false); }}>
      {rows.map((r, i) => {
        const m = mark(r), on = selected === r.id, when = ago(r.lastActivity ?? r.created_at), extra = extraTasks(r.label, r.tasks);
        const tip = [r.label, m.label, r.working && m.cls !== 'working' ? 'Working' : '', r.unread ? 'New replies' : '',
          r.tasks.length ? 'Task ' + r.tasks.join(', ') : '', r.archived ? 'Archived' : '', 'Last activity ' + fullTime(r.lastActivity ?? r.created_at)].filter(Boolean).join(' · ');
        return <li key={r.id} data-id={r.id} className={(r.pinnedAt && i === 0 && filter === 'all' ? 'pin-first ' : '') + (menu === r.id ? 'menu-open' : '')}>
          {renaming?.id === r.id ? <Input size="small" className="conv-rename" autoFocus aria-label={`Rename ${r.label}`} value={renaming.title}
            onChange={e => setRenaming({ id: r.id, title: e.currentTarget.value })}
            onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter' && renaming.title.trim()) void rename(r.id, renaming.title.trim()); if (e.key === 'Escape') setRenaming(null); }}
            onBlur={() => setRenaming(null)} />
          : <Button className={'conv' + (on ? ' on' : '') + (picked.includes(r.id) ? ' picked' : '') + (r.unread ? ' unread' : '')} aria-current={on ? 'true' : undefined} aria-pressed={picked.length ? picked.includes(r.id) : undefined} aria-busy={r.working}
            aria-describedby={"session-info-"+r.id} title={tip} onClick={e => click(e, r.id)} onContextMenu={openMenu(r.id)} onKeyDown={openMenu(r.id)}>
            <span className={'conv-mark conv-mark--' + m.cls}>{m.icon ? <Icon icon={m.icon} label={m.named ? m.label : undefined} /> : <span className="spinner" aria-hidden="true" />}</span>
            <span className="conv-title">{isDraft?.(r.id) && <span className="draft-label">Draft </span>}{r.label}</span>
            {extra.length > 0 && <span className="conv-taskid">{extra[0]}{extra.length > 1 ? ` +${extra.length - 1}` : ''}</span>}
            <span className="conv-when">{r.unread && <span className="unread-dot" />}{when}</span>
          </Button>}
          <span hidden id={"session-info-"+r.id}>{tip.slice(r.label.length + 3)}</span>
          <Dropdown open={menu === r.id} onOpenChange={o => { setMenu(o ? r.id : null); if (o) focusMenu('.conv-row-dropdown'); }} trigger={['click']} placement="bottomRight" rootClassName="conv-dropdown conv-row-dropdown"
            menu={{ items: picked.length > 1 && picked.includes(r.id) ? [{ key: 'archive-all', icon: <Icon icon={filter === 'archived' ? ArchiveRestoreIcon : ArchiveIcon} />, label: (filter === 'archived' ? 'Restore ' : 'Archive ') + picked.length + ' sessions' }] : rowItems(r, projects, !!r.taskId), 'aria-label': `Actions for ${r.label}`, onClick: ({ key }) => {
              if (key === 'archive-all') void archiveAll();
              else if (key === 'rename') { setMenu(null); setRenaming({ id: r.id, title: r.title }); }
              else if (key === 'pin') void act(() => post(`/api/conversations/${r.id}/pin`, { pinned: !r.pinnedAt }));
              else if (key === 'team') { setMenu(null); onTeam(r.id); }
              else if (key === 'task') { setMenu(null); onTask(r.taskId!); }
              else if (key === 'archive') void act(() => post(`/api/conversations/${r.id}/archive`, { archived: !r.archived }));
              else if (key.startsWith('move:')) { const pid = key.slice(5); void act(() => post(`/api/conversations/${r.id}/move`, { projectId: pid })).then(ok => { if (ok) onMoved?.(r.id, pid); }); }
            } }}>
            <Button data-keep-rail data-more={r.id} className="icon-only conv-more" aria-label={`More for ${r.label}`} title="More"><Icon icon={EllipsisIcon} /></Button>
          </Dropdown>
        </li>;
      })}
      {!rows.length && <li className="meta">{filter === 'all' ? 'No sessions yet.' : 'No sessions here.'}</li>}
    </ul>
    </div>
  </>;
}

/** The row actions menu. The broker decides moves (moveConversation); these are the cases the list already knows about. */
function rowItems(row: Row, projects: { id: string; name: string }[], hasTask: boolean): MenuProps['items'] {
  const moveBlocked = row.working || row.active || row.tasks.length > 0;   // a waiting question or approval: the broker says which
  const moveWhy = row.tasks.length ? 'A task session stays with its project' : 'Finish the work in this session first';
  return [
    { key: 'team', icon: <Icon icon={UsersIcon} />, label: 'Session agents' },
    { key: 'rename', icon: <Icon icon={PencilIcon} />, label: 'Rename' },
    { key: 'pin', icon: <Icon icon={row.pinnedAt ? PinOffIcon : PinIcon} />, label: row.pinnedAt ? 'Unpin' : 'Pin' },
    ...(hasTask ? [{ key: 'task', icon: <Icon icon={KanbanIcon} />, label: 'Open task ' + row.taskId }] : []),
    { key: 'archive', icon: <Icon icon={row.archived ? ArchiveRestoreIcon : ArchiveIcon} />, label: row.archived ? 'Restore' : 'Archive' },
    ...(projects.length ? [{ type: 'group' as const, label: 'Move to', children: projects.map(p => ({ key: 'move:' + p.id, icon: <Icon icon={FolderInputIcon} />, label: p.name, disabled: moveBlocked, title: moveBlocked ? moveWhy : undefined })) }] : []),
  ];
}
