import { Button, Input } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { get, post } from './api.ts';
import { GuidanceSuggestions } from './GuidanceSuggestions.tsx';
import { insertSuggestion, removeSuggestion } from './guidanceSuggestions.ts';
import { applyChoice, defaultChoice, guidanceChange, offeredChoices, standardExplanation, type Choice } from './guidanceChoices.ts';
import { teamGuidance } from '../../broker/src/guidanceSection.ts';
import './InstructionSetup.css';

type Guide = { id: string; name: string; canSave: boolean };
type Summary = { folder?: string | null; memory: { exists: boolean; pending: boolean; guidanceLimit?: number }; files: { name: string; exists: boolean }[]; defaultGuidance?: string };
type Doc = { text: string; revision: string; pending: boolean };
type SetupProgress = { chat?: string; message?: { body: string; recipients: string[]; mode: 'direct'; idempotencyKey: string } };

export async function startInstructionSetup(project: string, initialChat: string | null | undefined, guide: Guide,
  files: string[], pending: boolean, saved: SetupProgress, send = post) {
  saved.chat ??= initialChat ?? (await send<{ id: string }>('/api/conversations', {
    projectId: project, title: 'Agent instructions',
  })).id;
  const url = `/api/conversations/${saved.chat}`;
  if (!saved.message) {
    if (initialChat) await send(`${url}/title`, { title: 'Agent instructions' });
    const body = [
      'Help me set up this project’s MADS.md. Ask me a few questions about how I want agents to work, then show me a draft in this conversation.',
      files.length ? `MADS found ${files.join(', ')}. Review the guidance you can access with me and preserve it.` : '',
      pending ? 'Preserve my existing Rules and Notes. The draft should account for the memory migration preview.' : '',
      'Ask me to confirm the draft before making any changes. Preserve existing content and bring any conflicts back to me.',
      guide.canSave && !pending
        ? 'After I confirm, save only the approved changes to MADS.md using a memory block.'
        : 'After I confirm, give me the approved Markdown to save in Settings → Project → Agent Instructions & Memory.',
    ].filter(Boolean).join('\n\n');
    saved.message = { body, recipients: [guide.id], mode: 'direct', idempotencyKey: `instructions-${crypto.randomUUID()}` };
  }
  await send(`${url}/messages`, saved.message);
  return { chat: saved.chat, agent: saved.message.recipients[0] };
}

const TITLES: Record<Choice, string> = {
  standard: 'Use the standard guidance',
  customize: 'Customize how agents work',
  keep: 'Keep my existing instructions',
  none: 'No additional guidance',
};

export function InstructionSetup({ project, conversation, guide, onGuided, onManual, onSkip, onDone }: {
  project: { id: string; name: string };
  conversation?: string | null;
  guide?: Guide;
  onGuided: (conversation: string, agent: string) => Promise<void>;
  onManual: () => void;
  onSkip: () => void;
  /** Called after a choice was applied; defaults to onSkip. */
  onDone?: () => void;
}) {
  const [summary, setSummary] = useState<Summary>();
  const [doc, setDoc] = useState<Doc>();
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [sendError, setSendError] = useState('');
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Choice>();
  const [custom, setCustom] = useState<string>();
  const [saveError, setSaveError] = useState('');
  const sending = useRef(false);
  const progress = useRef<SetupProgress>({});
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    setLoadError('');
    Promise.all([get<Summary>(`/api/projects/${project.id}/instructions`), get<Doc>(`/api/projects/${project.id}/document`)])
      .then(([s, d]) => { if (active) { setSummary(s); setDoc(d); } })
      .catch((error: Error) => { if (active) setLoadError(error.message); });
    return () => { active = false; };
  }, [project.id, attempt]);

  const state = summary && doc ? {
    text: doc.pending ? '' : doc.text, pending: doc.pending, folderless: !summary.folder,
    nativeFiles: summary.files.filter(f => f.exists).map(f => f.name), standard: summary.defaultGuidance ?? '',
  } : undefined;
  const offered = state ? offeredChoices(state) : [];
  const picked: Choice | undefined = choice && offered.includes(choice) ? choice : state ? defaultChoice(state) : undefined;
  const files = summary?.files.filter(file => file.exists).map(file => file.name) ?? [];
  if (summary?.memory.exists && !summary.memory.pending) files.unshift('MADS.md');
  const start = async () => {
    if (!summary || !guide || sending.current) return;
    sending.current = true;
    setBusy(true);
    setSendError('');
    try {
      const { chat, agent } = await startInstructionSetup(project.id, conversation, guide, files, summary.memory.pending, progress.current);
      await onGuided(chat, agent);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      sending.current = false;
    }
  };

  const ownText = custom ?? (state ? teamGuidance(state.text) || teamGuidance(state.standard) : '');
  const next = state && picked ? applyChoice(picked, state, ownText) : '';
  const change = state ? guidanceChange(state.text, next) : undefined;
  const writes = !!state && next !== state.text;
  const apply = async () => {
    if (!state || !doc || !picked || busy) return;
    setSaveError('');
    if (!writes) { (onDone ?? onSkip)(); return; }
    setBusy(true);
    try {
      await post(`/api/projects/${project.id}/document`, { text: next, expected: doc.revision });
      (onDone ?? onSkip)();
    } catch (error) {
      setSaveError((error instanceof Error ? error.message : String(error)) + ' Nothing was changed. Check again to see the latest version.');
    } finally { setBusy(false); }
  };

  const explain = (c: Choice) => {
    if (!state) return '';
    switch (c) {
      case 'standard': return standardExplanation(state);
      case 'customize': return 'Start from the standard wording or your own, add optional suggestions, and edit freely.';
      case 'keep': return state.pending ? 'Your existing rules and notes stay as they are. You can review and adopt them in Settings.' : `Your current instructions${state.nativeFiles.length ? ` (${state.nativeFiles.join(', ')})` : ''} stay exactly as they are. Nothing is changed or added.`;
      case 'none': return 'Agents get no shared guidance from MADS. They still follow their own instructions and your messages.';
    }
  };

  return <main className="wizard quick-start gsetup">
    <div className="wizard-panel">
      <h1 ref={heading} tabIndex={-1}>How should agents work together?</h1>
      <p>Shared guidance is a short note every agent in {project.name} reads before each turn. It shapes how they cooperate. It does not give them any access; that is set in Privacy &amp; Data. You can change it later in Settings.</p>
      {!state && !loadError && <p role="status">Checking this project…</p>}
      {loadError && <p role="alert">{loadError} <Button onClick={() => setAttempt(value => value + 1)}>Retry</Button></p>}
      {state && picked && <>
        <fieldset className="gsetup-choices" disabled={busy}>
          <legend className="sr-only">Guidance for {project.name}</legend>
          {offered.map(c => <label key={c} className={'gsetup-choice' + (picked === c ? ' on' : '')}>
            <input type="radio" name="guidance-choice" checked={picked === c} onChange={() => { setChoice(c); setSaveError(''); }} />
            <span><strong>{TITLES[c]}</strong>{c === defaultChoice(state) && <span className="tag gsetup-rec"> Recommended</span>}
              <span className="meta gsetup-why">{explain(c)}</span></span>
          </label>)}
        </fieldset>

        {(picked === 'standard' || picked === 'customize') && <details className="gsetup-detail"><summary>View the standard guidance</summary>
          <pre className="gsetup-text">{state.standard.replace(/^## Team guidance\s*/, '').trim()}</pre></details>}
        {picked === 'customize' && <div className="gsetup-detail">
          <label htmlFor="gsetup-text">Guidance for your agents</label>
          <Input.TextArea id="gsetup-text" autoSize={{minRows:6,maxRows:20}} className="pmem-editor" value={ownText} onChange={e => setCustom(e.target.value)} spellCheck />
          {summary?.memory.guidanceLimit ? <p className="meta pmem-count" role="status" aria-live="polite">
            {ownText.trim() ? <>Team guidance: {ownText.length.toLocaleString()} of {summary.memory.guidanceLimit.toLocaleString()} characters are sent each turn.</> : 'There is no Team guidance, so no shared guidance is sent.'}
            {ownText.length > summary.memory.guidanceLimit && <strong className="pmem-over"> Over the limit by {(ownText.length - summary.memory.guidanceLimit).toLocaleString()}: {summary.folder ? 'agents are told to read the rest in MADS.md.' : 'this project has no folder, so only GPT can read the rest. Shorten it.'}</strong>}
          </p> : null}
          <details><summary>Add optional suggestions</summary>
            <GuidanceSuggestions guidance={ownText} disabled={busy}
              onInsert={(_t, x) => setCustom(insertSuggestion(ownText, x))} onRemove={(_t, x) => setCustom(removeSuggestion(ownText, x))} />
          </details>
          {guide && <div className="row"><Button disabled={busy || !summary} onClick={() => void start()}>{busy ? 'Opening session…' : `Ask ${guide.name} to help draft it`}</Button>
            <span className="meta">Opens a chat where you review the draft before anything is saved.</span></div>}
          {!guide && <p className="meta">No connected agent can help draft this right now. You can write it yourself.</p>}
        </div>}

        {change && writes && <div className="pmem-banner" role="status">
          {change.replaced && <>This replaces your current guidance. Your notes and other sections are kept.
            <details><summary>See your current guidance</summary><pre className="gsetup-text">{teamGuidance(state.text)}</pre></details></>}
          {change.added && <>This adds guidance to your project{state.folderless ? '.' : <>, creating or updating <code>MADS.md</code> in your project folder.</>}</>}
          {change.removed && <>This removes the guidance section. Your notes and other sections are kept.</>}
          {!change.replaced && !change.added && !change.removed && <>This saves your edits.</>}
        </div>}
        {sendError && <p role="alert">{sendError}</p>}
        {saveError && <p role="alert">{saveError} <Button onClick={() => setAttempt(value => value + 1)}>Check again</Button></p>}
        <div className="row">
          <Button type="primary" className="primary" disabled={busy} onClick={() => void apply()}>{writes ? 'Save and continue' : 'Continue'}</Button>
          <Button disabled={busy} onClick={onSkip}>Skip for now</Button>
          {files.length > 0 && guide && picked !== 'customize' && <Button disabled={busy} onClick={() => void start()}>Review with {guide.name}</Button>}
          <Button className="link" disabled={busy} onClick={onManual}>Open in Settings</Button>
        </div>
      </>}
    </div>
  </main>;
}
