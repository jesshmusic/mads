import { useEffect, useState } from 'react';
import { host, post } from './api.ts';

/** Starts OpenAI's sign-in in a new tab and watches for the result. Shared by Settings and the startup overlay. */
export function useGptSignIn(state: any, refresh: () => Promise<void>, onError: (s: string) => void) {
  const g = state.gpt;
  const [busy, setBusy] = useState('');
  const [signInUrl, setSignInUrl] = useState('');
  // While the owner is signing in (in another tab), look for the result every 2 seconds.
  useEffect(() => { if (!g?.signInPending) return; const iv = setInterval(refresh, 2000); return () => clearInterval(iv); }, [g?.signInPending]);
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); try { await fn(); await refresh(); } catch (e: any) { onError(e.message); await refresh(); } finally { setBusy(''); }
  };
  // The tab is opened during the click itself (browsers block tabs opened after a network wait), then pointed at
  // OpenAI's page. If it is blocked anyway, the link is shown to click. The Studio never sees the password.
  const signIn = () => {
    // The app opens OpenAI's page in the system browser (never an embedded window).
    if (host) return act('signin', async () => { const { url } = await post('/api/gpt/signin'); setSignInUrl(url); await host!.openExternal(url); });
    const tab = window.open('about:blank', '_blank');
    let sent = false;
    return act('signin', async () => {
      const { url } = await post('/api/gpt/signin');
      setSignInUrl(url);
      if (tab) { tab.opener = null; tab.location.href = url; sent = true; }
    }).finally(() => { if (!sent) tab?.close(); });   // never leave a blank tab behind on failure
  };
  return { g, busy, act, signIn, signInUrl };
}
