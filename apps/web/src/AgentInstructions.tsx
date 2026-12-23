import { useEffect, useState } from 'react';
import { get } from './api.ts';
import { ProjectMemory } from './ProjectMemory.tsx';
import { GuidancePreview } from './GuidancePreview.tsx';

// MADS-067: Settings > Project > Agent Instructions & Memory. The project's own files are the source of truth; this
// shows where each one is, which agents read it and how it reaches them, and edits it in place.
type Summary = {
  folder: string | null;
  memory: { file: string | null; exists: boolean; pending?: boolean; chars: number; guidanceChars: number; guidanceLimit: number; guidanceCut: boolean; error?: string };
  files: { name: string; path: string; exists: boolean; bytes: number; error?: string }[];
  gptLimit: number;
  defaultGuidance?: string;
  agents: { id: string; name?: string; files: boolean }[];
};
const n = (x: number) => x.toLocaleString();
const READERS: Record<string, string> = {
  'AGENTS.md': 'Codex reads it on its own. MADS sends it to GPT. Claude Code doesn’t load it automatically; point to it from CLAUDE.md if Claude should follow it.',
  'CLAUDE.md': 'Claude Code reads it on its own. MADS sends it to GPT. Codex doesn’t load it automatically; point to it from AGENTS.md if Codex should follow it.',
};

export function AgentInstructions({ p, onError, shown }: { p: { id: string; name: string }; onError: (s: string) => void; shown?: string[] }) {
  const [s, setS] = useState<Summary | null>(null);
  const [failed, setFailed] = useState('');
  const [tick, refresh] = useState(0);
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    let alive = true; setFailed('');
    get<Summary>(`/api/projects/${p.id}/instructions`).then(r => { if (alive) setS(r); }).catch((e: any) => { if (alive) setFailed(e.message); });
    return () => { alive = false; };
  }, [p.id, tick]);
  const reload = () => refresh(t => t + 1);
  if (failed) return <div className="board-src pmem"><strong>{p.name}</strong><p role="alert">{failed} <button onClick={reload}>Retry</button></p></div>;
  if (!s) return <div className="board-src pmem"><strong>{p.name}</strong><p>Loading…</p></div>;
  const withheld = s.agents.filter(a => !a.files).map(a => a.name ?? a.id);
  const m = s.memory;
  return (
    <div className="board-src pmem agent-instructions">
      <strong>{p.name}</strong>
      {withheld.length > 0 && <p className="meta">Privacy &amp; Data doesn’t share this project’s files with {withheld.join(' and ')}, so those agents don’t receive these instructions.</p>}

      <h3>Shared guidance and notes</h3>
      <p className="meta">
        {m.file ? <>Kept in <code>{m.file}</code>.</> : 'Kept by MADS with this project, which has no folder.'} Agents read it through MADS. Instructions are not permissions: what an agent can open or change is set in Privacy &amp; Data.
      </p>
      <ul className="meta pmem-sources">
        <li><b>Team guidance</b> (the <code>## Team guidance</code> section): how you want agents to work together. {m.guidanceChars ? <>It is {n(m.guidanceChars)} characters and is sent at the start of every turn.</> : 'None is set, so nothing is sent.'}</li>
        <li><b>Notes and other sections</b>: reference for agents. They are not sent automatically; agents read them when needed.</li>
        {s.folder && <li><b>AGENTS.md and CLAUDE.md</b>: instructions for particular agents, read by those agents on their own. MADS does not control or inspect any other instructions an agent has.</li>}
        <li><b>Added by MADS</b>: technical notes on how MADS works, plus current settings. You cannot edit these here and they grant nothing.</li>
      </ul>
      {m.error && <p role="alert">{m.error}</p>}
      {m.guidanceCut && <p className="pmem-banner pmem-warn" role="status">Team guidance is {n(m.guidanceChars)} characters. Each turn includes the first {n(m.guidanceLimit)}. {s.folder ? <>Agents are told to read the rest in MADS.md.</> : <>This project has no folder, so only GPT can read the rest, with its memory tool. Shorten it so nothing important is past the limit.</>}</p>}
      <ProjectMemory p={p} onError={onError} onSaved={reload} defaultText={s.defaultGuidance} guidanceLimit={m.guidanceLimit} hasFolder={!!s.folder} onDirty={setUnsaved} />
      <GuidancePreview projectId={p.id} agents={shown?s.agents.filter(a=>shown.includes(a.id)):s.agents} version={tick} unsaved={unsaved} />

      {s.folder ? s.files.map(f => (
        <details key={f.name} className="pmem-file">
          <summary><b>{f.name}</b> <span className="meta">{f.error ? 'can’t be opened' : f.exists ? `${n(f.bytes)} bytes` : 'not created yet'}</span></summary>
          <p className="meta"><code>{f.path}</code>. {READERS[f.name]} GPT gets AGENTS.md and CLAUDE.md together, up to {n(s.gptLimit)} bytes, when the project’s files are shared with it, and can read the rest with its file tools.</p>
          {f.error ? <p role="alert">{f.error} <button onClick={reload}>Check again</button></p> : <ProjectMemory p={p} onError={onError} file={f.name} onSaved={reload} />}
        </details>
      )) : <p className="meta">AGENTS.md and CLAUDE.md live in a project folder. This project has none, so only MADS.md applies.</p>}
    </div>
  );
}
