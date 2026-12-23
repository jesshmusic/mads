import { useEffect, useState } from 'react';
import { get } from './api.ts';
import { Pick } from './ui/Pick.tsx';

// What the chosen agent's next turn would carry from the saved shared guidance. The server uses the same extraction and
// clipping as a real turn. This is not a record of an earlier turn, and it never shows provider or MADS internal prompts.
type Preview = {
  agent: string; state: 'delivered' | 'none' | 'withheld' | 'unavailable'; reason: string;
  source: { folderless: boolean; file: string | null; location: string };
  sent: string; chars: number; limit: number; cut: boolean; omitted: number;
  reader: 'tool' | 'file' | 'none'; headings: string[]; legacyPending: boolean; technical: string[];
};
const n = (x: number) => x.toLocaleString();

export function GuidancePreview({ projectId, agents, version, unsaved }: {
  projectId: string; agents: { id: string; name?: string }[]; version: number; unsaved: boolean;
}) {
  const [agent, setAgent] = useState(agents[0]?.id ?? '');
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!agent) return;
    let alive = true; setError('');
    get<Preview>(`/api/projects/${projectId}/guidance-preview?agent=${encodeURIComponent(agent)}`)
      .then(r => { if (alive) setData(r); }).catch((e: Error) => { if (alive) { setData(null); setError(e.message); } });
    return () => { alive = false; };
  }, [projectId, agent, version]);
  if (!agents.length) return null;
  return <section className="gprev" aria-label="Delivery preview">
    <h3>What an agent receives</h3>
    <label className="gprev-pick">Preview for{' '}
      <Pick label="Preview for" value={agent} onPick={setAgent} options={agents.map(a => ({ value: a.id, label: a.name ?? a.id }))} /></label>
    <p className="meta">Based on the saved version{unsaved ? '; you have unsaved changes, so save to preview them' : ''}. This shows the next turn, not an earlier one.</p>
    {error && <p role="alert">{error}</p>}
    {data && <div aria-live="polite">
      <p className={data.state === 'delivered' ? '' : 'pmem-banner pmem-warn'}>{data.reason}</p>
      {data.state === 'delivered' && <>
        <pre className="gprev-text" tabIndex={0} aria-label="Guidance sent">{data.sent}</pre>
        <p className="meta">{n(Math.min(data.chars, data.limit))} of {n(data.chars)} characters sent (limit {n(data.limit)} per turn).
          {data.cut && <strong> {n(data.omitted)} characters are cut off.</strong>}</p>
      </>}
      <p className="meta">Source: {data.source.folderless ? data.source.location : <code>{data.source.location}</code>}</p>
      {data.legacyPending && <p className="meta">Your older Rules and Notes are also sent until you save this project’s shared memory for the first time.</p>}
      {data.headings.length > 0 && data.reader !== 'none' && <p className="meta">Other sections the agent can ask for: {data.headings.join(', ')}. They are not sent automatically.</p>}
      <details><summary>Technical instructions MADS adds separately</summary>
        <ul className="meta">{data.technical.map(t => <li key={t}>{t}</li>)}</ul>
        <p className="meta">These describe how MADS works. They are not your guidance and do not grant permissions.</p>
      </details>
    </div>}
  </section>;
}
