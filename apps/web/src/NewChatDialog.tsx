// New chat: the owner picks the agents for a conversation and each one's role in it.
// Conversations agents open for tasks are created by MADS without this dialog.
import { useState } from 'react';
import { Button, Checkbox } from 'antd';
import { isConnected } from './agentFilter.ts';
import { Dialog } from './ui/Dialog.tsx';
import { chatAgents, type ChatTeam } from './chatTeam.ts';

// Roles the owner picks from: any combination, e.g. Lead + Implementer. Saved as "Lead, Implementer".
export const CHAT_ROLES = ['Lead', 'Implementer', 'Reviewer', 'Researcher'];
/** Implementer only for agents that can edit this project (GPT and Copilot are read-only); Lead only for agents that can lead. */
export const rolesFor = (canEdit: boolean, canLead = true) => CHAT_ROLES.filter(r => (canEdit || r !== 'Implementer') && (canLead || r !== 'Lead'));
/** A saved role: the listed roles it names, plus any other text kept whole (a project role may contain commas). */
export function splitRole(value: string): { picked: string[]; other: string } {
  const parts = value.split(',').map(p => p.trim()).filter(Boolean);
  const known = (p: string) => CHAT_ROLES.find(r => r.toLowerCase() === p.toLowerCase());
  return { picked: CHAT_ROLES.filter(r => parts.some(p => known(p) === r)), other: parts.filter(p => !known(p)).join(', ') };
}
export const joinRole = (picked: string[], other: string) => [...CHAT_ROLES.filter(r => picked.includes(r)), ...(other ? [other] : [])].join(', ');

type OpenSettings = (page: 'Permissions' | 'Agents') => void;
export function AgentAccessAction({state, onSettings, primary=false}: {state:any; onSettings:OpenSettings; primary?:boolean}) {
  const connected = state.providers.some(isConnected);
  return <Button type={primary ? 'primary' : 'link'} onClick={()=>onSettings(connected ? 'Permissions' : 'Agents')}>
    {connected ? 'Review project access' : 'Connect an agent'}
  </Button>;
}

export function NewChatDialog({ state, project, initial, editing = false, sessionTitle, onSettings, onDone, onClose }: {
  sessionTitle?: string; onSettings: OpenSettings;
  state: any; project: any; initial?: ChatTeam; editing?: boolean;
  onDone: (team: ChatTeam) => Promise<void>; onClose: () => void;
}) {
  const agents = chatAgents(state, project);
  const [picked, setPicked] = useState<string[]>(() => initial?.agents.filter(a => agents.some(x => x.id === a)) ?? agents.map(a => a.id));
  const [roles, setRoles] = useState<Record<string, string>>(() => ({ ...Object.fromEntries(agents.map(a => [a.id, a.role])), ...(initial?.roles ?? {}) }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // One lead per chat (MADS-083): giving one agent Lead takes it from the others.
  const toggleRole = (id: string, role: string) => setRoles(all => {
    const { picked, other } = splitRole(all[id] ?? '');
    const adding = !picked.includes(role);
    const next = { ...all, [id]: joinRole(adding ? [...picked, role] : picked.filter(r => r !== role), other) };
    if (adding && role === 'Lead') for (const a of Object.keys(next)) if (a !== id) { const s = splitRole(next[a] ?? ''); next[a] = joinRole(s.picked.filter(r => r !== 'Lead'), s.other); }
    return next;
  });
  const dropOther = (id: string) => setRoles(all => ({ ...all, [id]: joinRole(splitRole(all[id] ?? '').picked, '') }));
  const toggle = (id: string, on: boolean) => setPicked(p => on ? [...p, id].sort((a, b) => agents.findIndex(x => x.id === a) - agents.findIndex(x => x.id === b)) : p.filter(x => x !== id));
  const explicitLead = picked.find(id => splitRole(roles[id] ?? '').picked.includes('Lead'));
  const submit = async () => {
    if (!picked.length || busy) return;
    setBusy(true); setError('');
    try { await onDone({ agents: picked, roles: Object.fromEntries(picked.map(a => [a, (roles[a] ?? '').trim()]).filter(([, r]) => r)) }); }
    catch (e: any) { setError(e.message); setBusy(false); }
  };
  return <Dialog title={editing ? 'Agents in this session' : 'New session'} className="new-chat" width={672} onClose={() => { if (!busy) onClose(); }}
    footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button>
      {!agents.length ? <AgentAccessAction state={state} primary onSettings={onSettings}/> : <Button type="primary" autoFocus disabled={busy || !picked.length} onClick={() => void submit()}>{busy ? 'Saving…' : editing ? 'Save' : 'Start session'}</Button>}</>}>
    {editing && <strong style={{overflowWrap:"anywhere"}}>{sessionTitle}</strong>}
    {!!agents.length && <p className="meta">Select participants and one lead to coordinate replies. Choose any roles that apply. File access comes from the project.</p>}
    <div className="new-chat-body">
      {agents.length ? agents.map(a => <div className="new-chat-agent" key={a.id}>
        <div><Checkbox checked={picked.includes(a.id)} disabled={busy} onChange={e => toggle(a.id, e.target.checked)}>
          <strong className={a.id}>{a.name}</strong>{!a.ready && <span className="meta"> · {a.status}</span>}</Checkbox>
          <div className="meta">{project.folderless ? 'Chat only' : a.canEdit ? 'Can edit files' : 'Read only'}</div>
        </div>
        {(() => { const { picked: on, other } = splitRole(roles[a.id] ?? ''); const off = busy || !picked.includes(a.id);
          return <div className="role-chips" role="group" aria-label={a.name + ' roles'}>
            {[...new Set([...rolesFor(a.canEdit, a.canLead), ...on])].filter(r => r !== 'Lead').map(r => <button key={r} type="button" className="role-chip" aria-pressed={on.includes(r)} disabled={off}
              onClick={() => toggleRole(a.id, r)}>{r}</button>)}
            {other && <button type="button" className="role-chip" aria-pressed title={other + ' (click to remove)'} disabled={off}
              onClick={() => dropOther(a.id)}>{other.length > 24 ? other.slice(0, 24) + '…' : other}</button>}
          </div>; })()}
        {a.canLead && <label className="session-lead">
          <input type="radio" name="session-lead" aria-label={a.name + ' leads'} disabled={busy || !picked.includes(a.id)}
            checked={explicitLead === a.id} onChange={() => toggleRole(a.id, 'Lead')} /> Lead
        </label>}
      </div>) : <p>{state.providers.some(isConnected)
        ? <>No agent has the access needed to reply in <strong>{project.name}</strong>. Choose an agent and review what to share.</>
        : 'Connect an agent first. You choose what to share with it before starting a session.'}</p>}
      {!!agents.length && <label className="session-lead">
        <input type="radio" name="session-lead" disabled={busy} checked={!explicitLead}
          onChange={() => explicitLead && toggleRole(explicitLead, 'Lead')} /> Use the default lead
      </label>}
      {agents.length > 0 && !picked.length && <p className="meta" role="status">Select at least one agent to continue.</p>}
      {error && <p className="meta warn" role="alert">{error}</p>}
    </div>
  </Dialog>;
}
