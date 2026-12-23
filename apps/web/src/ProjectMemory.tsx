import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import { Tabs } from 'antd';
import remarkGfm from 'remark-gfm';
import { get, post } from './api.ts';
import { GuidanceSuggestions } from './GuidanceSuggestions.tsx';
import { insertSuggestion, removeSuggestion } from './guidanceSuggestions.ts';
import { clearGuidance, editGuidance, replaceGuidance, teamGuidance } from '../../broker/src/guidanceSection.ts';
import './ProjectMemory.css';

const GFM = [remarkGfm];
// No external resource loads from memory Markdown: links render as plain text and images as their alt text only.
const MD_PARTS = {
  a: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  img: ({ alt }: { alt?: string }) => <span className="meta">{alt ? `[image: ${alt}]` : '[image]'}</span>,
};

type HistEntry = { text: string; at: string; by: string };
type Doc = { text: string; revision: string; pending: boolean; history: HistEntry[]; exists?: boolean };

const when = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? at : d.toLocaleString(); };

/**
 * Markdown editor for one project file: MADS.md by default, or an agent instruction file (MADS-067) through `file`.
 * Every save is revision-checked; a change made elsewhere is shown as a conflict and the owner's draft is kept.
 */
export function ProjectMemory({ p, onError, file, onSaved, defaultText, guidanceLimit, hasFolder, onDirty }: { p: { id: string; name: string }; onError: (s: string) => void; file?: string; onSaved?: () => void; defaultText?: string; guidanceLimit?: number; hasFolder?: boolean; onDirty?: (dirty: boolean) => void }) {
  const url = file ? `/api/projects/${p.id}/instructions/${file}` : `/api/projects/${p.id}/document`;
  const label = file ?? 'project memory';
  const [doc, setDoc] = useState<Doc | null>(null);
  const [draft, setDraft] = useState('');
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [replacement,setReplacement] = useState<{text:string;label:string}|null>(null);
  const [failed,setFailed]=useState('');
  const [attempt,retry]=useState(0);
  const [conflict, setConflict] = useState(false);
  const [undo, setUndo] = useState<{ text: string; what: string } | null>(null);
  const [suggesting, setSuggesting] = useState(false);

  // Load the document when the selected project changes. An in-flight load for a previous project is ignored.
  useEffect(() => {
    let alive = true; setFailed('');setDoc(null); setNote(''); setConflict(false);
    get(url)
      .then((r: Doc) => { if (!alive) return; setDoc(r); setDraft(r.text); })
      .catch((e: any) => { if (alive) setFailed(e.message); });
    return () => { alive = false; };
  }, [url,attempt]);
  useEffect(() => { onDirty?.(!!doc && draft !== doc.text); }, [doc, draft]);
  if(failed)return <p role="alert">{failed} <button onClick={()=>retry(attempt+1)}>Retry</button></p>;

  if (!doc) return <div className="board-src pmem"><strong>{p.name}</strong><p>Loading…</p></div>;

  const dirty = draft !== doc.text;
  const history = doc.history ?? [];

  const save = async () => {
    setBusy(true);
    try {
      const r = await post<Doc>(url, { text: draft, expected: doc.revision });
      setDoc(r); setDraft(r.text); setConflict(false); setUndo(null);
      setNote(r.pending ? '' : 'Saved.'); onSaved?.();
    } catch (e: any) {
      // Keep the owner's draft either way. If the saved version moved on, show it as a conflict rather than overwriting.
      try {
        const latest = await get<Doc>(url);
        if (latest.revision !== doc.revision) {
          setDoc(latest); setConflict(true);
          const by = latest.history?.[0]?.by;
          setNote(`The saved ${file ?? 'memory'} changed${by && !file ? ` (last saved by ${by})` : ''} while you were editing. Your edits are kept below — review the latest version, then Save again to replace it.`);
        } else { setNote(e.message); }
      } catch { setNote(e.message); }
    } finally { setBusy(false); }
  };

  const replaceDraft=(text:string,label:string)=>{
    if(dirty){setReplacement({text,label});return;}
    setDraft(text);setTab('write');setNote(label);
  };
  const discard=()=>replaceDraft(doc.text,'');
  // Restore, clear and suggestions change only the Team guidance section of the draft. Nothing is saved until Save.
  const guidance = teamGuidance(draft);
  const hasSection = clearGuidance(draft) !== draft;
  const isStandard = !!defaultText && teamGuidance(defaultText).replace(/\s+/g, ' ') === guidance.replace(/\s+/g, ' ');
  const changeGuidance = (next: string, what: string) => {
    setUndo({ text: draft, what }); setDraft(next); setTab('write'); setNote(''); setReplacement(null);
  };
  const restoreStandard = () => changeGuidance(replaceGuidance(draft, defaultText ?? ''), 'Team guidance set to the standard text. Notes and other sections are unchanged.');
  const clear = () => changeGuidance(clearGuidance(draft), 'Team guidance cleared. Notes and other sections are unchanged. Agents will get no shared guidance.');
  const inGuidance = (change: (g: string) => string) => { setDraft(editGuidance(draft, change)); setUndo(null); setTab('write'); setNote(''); };
  const restore=(h:HistEntry)=>replaceDraft(h.text,'Earlier version loaded. Save to restore it.');
  return (
    <div className="board-src pmem">
      {!file && <strong>{p.name}</strong>}
      {replacement && <div className="pmem-banner" role="alert">
        Replace your unsaved draft?
        <button onClick={()=>setReplacement(null)}>Keep editing</button>
        <button onClick={()=>{
          setDraft(replacement.text);setTab('write');setConflict(false);setNote(replacement.label);setReplacement(null);
        }}>Replace draft</button>
      </div>}

      {doc.pending && (
        <div className="pmem-banner">
          This is a one-time <b>migration preview</b> built from your existing rules and notes. Nothing is saved yet — review and edit it below, then <b>Save</b> to adopt it as this project's memory.
        </div>
      )}
      {conflict && <div className="pmem-banner pmem-warn">{note}</div>}

      <Tabs className="pmem-tabs" aria-label="Editor and preview" activeKey={tab} onChange={k => setTab(k as 'write' | 'preview')} destroyInactiveTabPane
        tabBarExtraContent={<span className="meta pmem-state">{doc.pending ? 'Migration preview' : dirty ? 'Unsaved changes' : 'Saved'}</span>}
        items={[{ key: 'write', label: 'Write', children: <textarea className="pmem-editor" aria-label={`${p.name} ${label}`} value={draft} readOnly={busy} onChange={e => {setDraft(e.target.value);setUndo(null);if(!conflict)setNote('');setReplacement(null)}} spellCheck placeholder={file ? `# ${file}\n\nInstructions for the agents that read this file.` : '# Project memory\n\nGuidance, decisions, rules and notes shared across sessions.'} /> },
          { key: 'preview', label: 'Preview', children: <div className="pmem-preview board-md">{draft.trim() ? <Markdown skipHtml remarkPlugins={GFM} components={MD_PARTS}>{draft}</Markdown> : <span className="meta">Nothing to preview.</span>}</div> }]} />

      <div className="row pmem-actions">
        <button className="pmem-save" disabled={busy || !!replacement || !(dirty || doc.pending)} onClick={() => void save()}>{doc.pending ? 'Save as project memory' : file && !doc.exists ? `Create ${file}` : 'Save'}</button>
        <button disabled={busy || !dirty} onClick={discard}>Discard changes</button>
        {!file && defaultText && <>
          <button disabled={busy || !!replacement || isStandard} title="Replaces only the Team guidance section of the draft with the standard text. Notes and other sections stay."
            onClick={restoreStandard}>{hasSection ? 'Restore standard guidance' : 'Add standard guidance'}</button>
          <button disabled={busy || !!replacement || !hasSection} title="Removes the Team guidance section from the draft. Notes and other sections stay."
            onClick={clear}>Clear guidance</button>
          <button aria-expanded={suggesting} disabled={busy || !!replacement} onClick={() => setSuggesting(v => !v)}>{suggesting ? 'Hide suggestions' : 'Add suggestions'}</button>
        </>}
        {note && !conflict && <span className="meta">{note}</span>}
      </div>

      {!file && undo && <div className="pmem-banner" role="status">{undo.what} Nothing is saved until you press Save.
        <button onClick={() => { setDraft(undo.text); setUndo(null); }}>Undo</button></div>}
      {!file && guidanceLimit ? <p className="meta pmem-count" role="status" aria-live="polite">
        {guidance ? <>Team guidance in this draft: {guidance.length.toLocaleString()} of {guidanceLimit.toLocaleString()} characters are sent each turn.</> : 'This draft has no Team guidance, so no shared guidance is sent.'}
        {guidance.length > guidanceLimit && <strong className="pmem-over"> Over the limit by {(guidance.length - guidanceLimit).toLocaleString()}: {hasFolder ? 'agents are told to read the rest in MADS.md.' : 'this project has no folder, so only GPT can read the rest. Shorten it.'}</strong>}
      </p> : null}
      {!file && suggesting && <GuidanceSuggestions guidance={guidance} disabled={busy}
        onInsert={(_t, x) => inGuidance(g => insertSuggestion(g, x))} onRemove={(_t, x) => inGuidance(g => removeSuggestion(g, x))} />}

      {conflict && (
        <details className="pmem-latest">
          <summary>View the latest saved version</summary>
          <div className="pmem-preview board-md">{doc.text.trim() ? <Markdown skipHtml remarkPlugins={GFM} components={MD_PARTS}>{doc.text}</Markdown> : <span className="meta">(empty)</span>}</div>
        </details>
      )}

      {history.length > 0 && (
        <div className="pmem-history">
          <h4>History <span className="meta">{history.length} saved {history.length === 1 ? 'version' : 'versions'}</span></h4>
          <ul>
            {history.map((h, i) => (
              <li key={`${h.at}-${i}`}>
                <span className="pmem-hwho">{h.by}</span>
                <span className="meta pmem-hwhen">{when(h.at)}</span>
                <span className="meta pmem-hlen">{h.text.length.toLocaleString()} chars</span>
                <button disabled={busy} className="pmem-restore" onClick={() => restore(h)} title="Load this version into the editor">Restore</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
