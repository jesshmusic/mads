// Long chats: continue in a new chat with an editable summary, and named checkpoints. No agent runs.
import { useEffect, useState } from 'react';
import { Button, Input } from 'antd';
import { Dialog } from './ui/Dialog.tsx';
import { get, post } from './api.ts';

export type Checkpoint = { id: string; name: string; seq: number; summary: string; at: string };

/** Review and edit the summary, then create the new chat. The original chat stays and is linked from the summary. */
export function ContinueDialog({ convId, onClose, onCreated, onError }: { convId: string; onClose: () => void; onCreated: (id: string) => void; onError: (m: string) => void }) {
  const [title, setTitle] = useState(''); const [summary, setSummary] = useState(''); const [archive, setArchive] = useState(false);
  const [ready, setReady] = useState(false); const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(20000); const [omitted, setOmitted] = useState(0);
  useEffect(() => {
    let off = false;
    get(`/api/conversations/${convId}/continue-draft`).then(d => { if (!off) { setTitle(d.title); setSummary(d.summary); setLimit(d.limit ?? 20000); setOmitted(d.omitted ?? 0); setReady(true); } }).catch(e => { onError(e.message); onClose(); });
    return () => { off = true; };
  }, [convId]);
  const create = async () => {
    setBusy(true);
    try { const r = await post(`/api/conversations/${convId}/continue`, { title, summary, archiveOriginal: archive }); onCreated(r.id); }
    catch (e: any) { onError(e.message); setBusy(false); }
  };
  return <Dialog title="Continue in a new chat" onClose={onClose} width={640} footer={<>
    <Button onClick={onClose}>Cancel</Button>
    <Button type="primary" disabled={!ready || busy || !summary.trim() || summary.length > limit} onClick={() => void create()}>Create chat</Button></>}>
    <p className="meta">A new chat starts with this summary. Your original chat and its history stay available and searchable. Nothing is sent to an agent.</p>
    <label>Title<Input value={title} maxLength={120} onChange={e => setTitle(e.target.value)} /></label>
    <label>Summary (edit freely)<Input.TextArea value={summary} rows={14} disabled={!ready} onChange={e => setSummary(e.target.value)} /></label>
    <div className={'meta' + (summary.length > limit ? ' warn' : '')} aria-live="polite">{summary.length.toLocaleString()} of {limit.toLocaleString()} characters{omitted ? ` · ${omitted} older line${omitted === 1 ? '' : 's'} left out of the draft to fit (the original chat has them)` : ''}</div>
    <label className="row"><input type="checkbox" checked={archive} onChange={e => setArchive(e.target.checked)} /> Archive the original chat</label>
  </Dialog>;
}

export function CheckpointDialog({ convId, reading, onClose, onSaved, onError }: { convId: string; /** The message at the top of the screen, when it is not the newest. */ reading?: number; onClose: () => void; onSaved: () => void; onError: (m: string) => void }) {
  const [name, setName] = useState(''); const [summary, setSummary] = useState(''); const [busy, setBusy] = useState(false); const [here, setHere] = useState(reading !== undefined);
  const save = async () => {
    setBusy(true);
    try { await post(`/api/conversations/${convId}/checkpoints`, { name, summary, ...(here && reading !== undefined && { seq: reading }) }); onSaved(); onClose(); }
    catch (e: any) { onError(e.message); setBusy(false); }
  };
  return <Dialog title="Name a checkpoint" onClose={onClose} width={520} footer={<>
    <Button onClick={onClose}>Cancel</Button>
    <Button type="primary" disabled={busy || !name.trim()} onClick={() => void save()}>Save checkpoint</Button></>}>
    <p className="meta">Marks this point in the chat. Checkpoints show above the earlier messages and are included when you continue in a new chat.</p>
    <label>Name<Input value={name} maxLength={80} onChange={e => setName(e.target.value)} placeholder="Dispatcher complete" /></label>
    {reading !== undefined && <label className="row"><input type="checkbox" checked={here} onChange={e => setHere(e.target.checked)} /> Mark message {reading} (where you are reading) instead of the newest message</label>}
    <label>Summary (optional)<Input.TextArea value={summary} rows={4} maxLength={4000} onChange={e => setSummary(e.target.value)} /></label>
  </Dialog>;
}

/** The collapsed earlier history: checkpoints and the link to the chat this one continued. Shown above "Earlier messages". */
export function EarlierHistory({ checkpoints, continuedFrom, onOpen, onJump, onRemove }: { checkpoints: Checkpoint[]; continuedFrom: string | null; onOpen: (id: string) => void; onJump: (seq: number) => void; onRemove: (id: string) => void }) {
  if (!checkpoints.length && !continuedFrom) return null;
  return <section className="earlier-history" aria-label="Earlier conversation">
    {continuedFrom && <div className="meta">Continued from another chat · <Button type="link" size="small" className="link" onClick={() => onOpen(continuedFrom)}>Open it</Button></div>}
    {checkpoints.length > 0 && <details><summary>{checkpoints.length} checkpoint{checkpoints.length === 1 ? '' : 's'}</summary>
      <ul>{checkpoints.map(c => <li key={c.id}><strong>{c.name}</strong> <span className="meta">· message {c.seq} · {c.at.slice(0, 10)}</span>
        {c.summary && <div className="meta">{c.summary}</div>}
        <Button type="link" size="small" className="link" onClick={() => onJump(c.seq)}>Go to message</Button>
        <Button type="link" size="small" className="link" onClick={() => onRemove(c.id)}>Remove</Button></li>)}</ul></details>}
  </section>;
}

export type InChatHit = { seq: number; id: string; sender: string; at: string; excerpt: string };
/** Search this chat's whole history. Results are server-side matches with their position; choosing one opens that part of the chat. */
export function ChatSearch({ convId, onJump, onClose }: { convId: string; onJump: (seq: number) => void; onClose: () => void }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<InChatHit[]>([]); const [truncated, setTruncated] = useState(false); const [at, setAt] = useState(-1); const [err, setErr] = useState('');
  useEffect(() => {
    if (!q.trim()) { setHits([]); setAt(-1); setErr(''); return; }
    let off = false;
    const t = setTimeout(() => get(`/api/conversations/${convId}/search?q=${encodeURIComponent(q)}`).then(r => { if (!off) { setHits(r.hits ?? []); setTruncated(!!r.truncated); setAt(-1); setErr(''); } }).catch(e => { if (!off) setErr(e.message); }), 300);
    return () => { off = true; clearTimeout(t); };
  }, [q, convId]);
  const step = (d: number) => { if (!hits.length) return; const n = (at + d + hits.length) % hits.length; setAt(n); onJump(hits[n].seq); };
  return <section className="chat-search" aria-label="Search this chat">
    <div className="row">
      <Input autoFocus allowClear value={q} placeholder="Search this chat" aria-label="Search this chat" onChange={e => setQ(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') onClose(); else if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
      <Button disabled={!hits.length} onClick={() => step(-1)} aria-label="Previous result">Newer</Button>
      <Button disabled={!hits.length} onClick={() => step(1)} aria-label="Next result">Older</Button>
      <Button onClick={onClose}>Close</Button>
    </div>
    {err && <div className="meta warn">{err}</div>}
    {q.trim() && !err && <div className="meta" aria-live="polite">{hits.length ? `${hits.length}${truncated ? '+' : ''} match${hits.length === 1 ? '' : 'es'}, newest first` : 'No matches'}</div>}
    {hits.length > 0 && <ul>{hits.slice(0, 50).map((h, i) => <li key={h.id}><Button type="link" className={'link' + (i === at ? ' active' : '')} onClick={() => { setAt(i); onJump(h.seq); }}>
      #{h.seq} · {h.sender} · {h.at.slice(0, 10)} — {h.excerpt}</Button></li>)}</ul>}
  </section>;
}
