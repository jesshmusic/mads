import { hasFeature } from './features.ts';
import { useEffect, useState } from 'react';
import { get, post } from './api.ts';
import { Choice } from './ui/Choice.tsx';
import { Button } from 'antd';

export function ConnectorSetup({ onError }: { onError: (s: string) => void }) {
  const [mode, setMode] = useState<'off' | 'read' | 'post' | null>(null);
  const [profile,setProfile] = useState('');
  const [failure, setFailure] = useState<'preview' | 'unavailable'>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    void get('/api/settings/connector').then(r => {
      if (active) { setMode(r.mode); setProfile(r.profileId); }
    }).catch(error => {
      if (active) setFailure(error.message === 'Not available in preview.' ? 'preview' : 'unavailable');
    });
    return () => { active = false; };
  }, [attempt]);
  if (!mode) return <section className="card">
    <h2>Connector for other apps (MCP)</h2>
    <p role="status">{failure === 'preview'
      ? 'Integrations are disabled in the offline preview. Open Settings → Integrations in the desktop app to manage access.'
      : failure ? 'Couldn’t load integration settings. Check that MADS is connected and try again.' : 'Loading integration settings…'}</p>
    {failure === 'unavailable' && <Button onClick={() => { setFailure(undefined); retry(n => n + 1); }}>Try again</Button>}
  </section>;
  return (
    <section className="card">
      <h2>Connector for other apps (MCP)</h2>
      {profile && <p>Profile ID <code>{profile}</code></p>}
      <div className="meta">Apps on this computer that have the connector key can read status{hasFeature('board')?', sessions and task boards':' and sessions'} in all projects. No agent sign-in is needed. Read and post also lets them send messages{hasFeature('automation')?', start work that uses your plan, and control automation':' and start replies that use your plan'}. Off removes their access.</div>
      <Choice label="Connector" value={mode} options={[['off', 'Off'], ['read', 'Read only'], ['post', 'Read and post']]} onPick={k => void post('/api/settings/connector', { mode: k }).then(r => setMode(r.mode)).catch(e => onError(e.message))} />
      {mode !== 'off' && <div className="meta">Keep MADS open. To check the link, run <code>mads_status</code> in the other app and compare its profile ID with the one above.
        <details><summary>Register with Claude Code</summary>Replace &lt;MADS folder&gt; with your MADS folder (the one that holds app and data, such as C:\MADS). <code>claude mcp add --scope user mads -- "&lt;MADS folder&gt;/app/resources/runtime/node.exe" --disable-warning=ExperimentalWarning "&lt;MADS folder&gt;/app/resources/broker/apps/broker/src/mcp.ts"</code></details></div>}
    </section>);
}
