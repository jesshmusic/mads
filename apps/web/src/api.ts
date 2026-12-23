// Broker client. The bearer lives only in memory (Codex C-052): a reload needs a fresh link from `npm run open`.
let bearer: string | null = null;

/** The standalone app's bridge (preload.cjs). Absent in a normal browser tab. */
export interface StudioHost { kind: 'app'; version: string; frame?: 'overlay' | 'inset'; menu?(at: { x: number; y: number }): Promise<void>; titleBar?(c: { color: string; symbol: string }): Promise<void>; reveal?(): Promise<void>; newSession(): Promise<{ token: string }>; chooseFolder(o: { title: string }): Promise<string | null>; providerLogin?(id:string): Promise<'unsupported'|'busy'|'missing'|'finished'|'failed'|'cancelled'|'timeout'>; openExternal(url: string): Promise<void> }
export const host: StudioHost | undefined = (window as any).studioHost;

// Preview tickets exist only on the disposable loopback fixture server.
const preview=['http://127.0.0.1:5183','http://127.0.0.1:5184'].includes(location.origin) &&
  (!!document.querySelector('meta[name="mads-preview"]')||document.title.startsWith('Interactive preview · MADS'));
const earlierPreview=location.origin==='http://127.0.0.1:5182' && document.title.startsWith('Preview · MADS');
let connecting:Promise<boolean>|undefined;
export function bootstrap():Promise<boolean>{
  return connecting??=connect().finally(()=>{connecting=undefined});
}
async function connect(): Promise<boolean> {
  // React Fast Refresh can re-run the bootstrap effect in this same document.
  // Reuse its in-memory session when the one-time link has already been consumed.
  if(bearer&&!location.hash)return true;
  // In the app, the shell mints the one-time token itself: no link, and a reload simply signs in again.
  let token: string | undefined;
  if(preview){
    const response=await fetch('/__mads_preview_session',{method:'POST',cache:'no-store'});
    if(!response.ok)return false;
    token=(await response.json()).token;
  }
  else if (host) token = (await host.newSession().catch(() => null))?.token;
  else {
    const m = location.hash.match(/^#t=([A-Za-z0-9_\-]+)$/);
    history.replaceState(null, '', location.pathname);           // remove the one-time token from the address bar at once
    token=m?.[1];
  }
  if(!token && earlierPreview){location.replace('http://127.0.0.1:5183/');return false}
  if (!token) return false;
  const r = await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!r.ok) return false;
  bearer = (await r.json()).bearer;
  return true;
}

export class ApiError extends Error {}

/** Report a UI-side failure. In the app, console errors go to app.log (main.cjs); in a browser tab, to the console. */
export const reportError = (what: string, e: unknown) => console.error(`[MADS] ${what}: ${(e as any)?.message ?? String(e)}`);
addEventListener('error', e => reportError('script error', `${e.message} (${e.filename}:${e.lineno})`));
addEventListener('unhandledrejection', e => { if (!(e.reason instanceof ApiError)) reportError('unhandled', e.reason); });
/** fetch, with a request that never reached the engine ("Failed to fetch") logged with its method and path. */
const send = async (p: string, init: RequestInit) => {
  // A GET that fails to connect is retried twice (a dropped connection or an engine restart), then reported.
  for (let i = 0; ; i++) {
    try { return await fetch(p, init); } catch (e: any) {
      if (e?.name === 'AbortError') throw e;
      if ((init.method ?? 'GET') === 'GET' && i < 2) { await new Promise(r => setTimeout(r, i ? 1500 : 300)); continue; }
      reportError(`${init.method ?? 'GET'} ${p.split('?')[0]} did not reach the engine`, e);
      throw new ApiError(offlineText);
    }
  }
};
/** What the window shows when the engine cannot be reached. */
export const offlineText = "Can't reach MADS (it may be restarting). Retrying…";

/** The broker no longer knows this tab's sign-in (it restarted): tell the app once, instead of an error on every refresh. */
const signedOut = (r: Response) => { if (r.status === 401 && bearer) { bearer = null; if (host || earlierPreview) location.reload(); else dispatchEvent(new Event('studio-signed-out')); } };

// A new one-time link opened in the same tab only changes the hash: start over with it.
addEventListener('hashchange', () => { if (/^#t=/.test(location.hash)) location.reload(); });

export async function get<T = any>(p: string): Promise<T> {
  const r = await send(p, { headers: { authorization: `Bearer ${bearer}` } });
  signedOut(r);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status >= 500) reportError(`${p.split('?')[0]} HTTP ${r.status}`, j.error ?? ''); throw new ApiError(j.error ?? `MADS could not complete that (error ${r.status}). Try again.`); }
  return j as T;
}

export async function post<T = any>(p: string, body: unknown = {}): Promise<T> {
  const r = await send(p, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', 'x-studio-client': 'web-ui' }, body: JSON.stringify(body) });
  signedOut(r);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status >= 500) reportError(`${p.split('?')[0]} HTTP ${r.status}`, j.error ?? ''); throw new ApiError(j.error ?? `MADS could not complete that (error ${r.status}). Try again.`); }
  return j as T;
}

export async function download(p: string, name: string) {
  const r = await send(p, { headers: { authorization: `Bearer ${bearer}` } });
  if(!r.ok)throw new ApiError('File unavailable. It may have been deleted.');
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** NDJSON event stream with replay cursor; reconnects with backoff from the last sequence seen. */
export function subscribe(conv: string, after: () => number, onEvent: (e: any) => void, onStatus: (s: string) => void): () => void {
  let stopped = false; let ac: AbortController | null = null; let delay = 500;
  const loop = async () => {
    while (!stopped) {
      ac = new AbortController();
      try {
        const r = await fetch(`/api/conversations/${conv}/events?after=${after()}`, { headers: { authorization: `Bearer ${bearer}` }, signal: ac.signal });
        if (r.status === 401) { stopped = true; onStatus('signed out: open a new launch link'); return; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        onStatus('live'); delay = 500;
        const rd = r.body!.getReader(); const dec = new TextDecoder(); let buf = '';
        while (true) {
          const { value, done } = await rd.read(); if (done) break;
          buf += dec.decode(value, { stream: true }); let i;
          while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) { const e = JSON.parse(l); if (e.type !== 'ping') onEvent(e); } }
        }
      } catch (e: any) { if (stopped || e?.name === 'AbortError') return; if (delay === 500) reportError(`live updates for ${conv} dropped`, e); }
      if (stopped) return;
      onStatus('reconnecting'); await new Promise(r => setTimeout(r, delay)); delay = Math.min(delay * 2, 8000);
    }
  };
  void loop();
  return () => { stopped = true; ac?.abort(); };
}

/** Upload one file as an attachment of a conversation. */
export async function upload(conv: string, file: File, project?:string, task?:string): Promise<{ id: string; name: string; mime: string; kind: 'image' | 'text' | 'file'; size: number }> {
  const r = await send(project ? `/api/projects/${project}/files`+(task?"?task="+encodeURIComponent(task):"") : `/api/conversations/${conv}/attachments`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name || 'pasted.png'), 'x-studio-client': 'web-ui' }, body: file });
  signedOut(r);
  if (!r.ok) throw new ApiError((await r.json().catch(() => ({}))).error ?? `the file could not be uploaded (error ${r.status}). Try again.`);
  return r.json();
}

/** An image fetched with the bearer, as an object URL (img tags can't send the bearer). Cached per path. */
const blobs = new Map<string, Promise<string | null>>();
export function blobUrl(p: string): Promise<string | null> {
  if (!blobs.has(p)) blobs.set(p, fetch(p, { headers: { authorization: `Bearer ${bearer}` } })
    .then(async r => { if (!r.ok) return null; const b = await r.blob(); return b.type.startsWith('image/') ? URL.createObjectURL(b) : null; }).catch(() => null));
  return blobs.get(p)!;
}

export async function filePreviewBlob(p: string) {
  const r = await send(p, { headers: { authorization: 'Bearer ' + bearer } });
  return r.ok ? r.blob() : null;
}

export async function filePreview(p:string,kind:string){
  if(kind==='image'){
    const src=await blobUrl(p);
    if(src)return src;
  }else{
    const r=await send(p,{headers:{authorization:'Bearer '+bearer}});
    if(r.ok)return (await r.blob()).slice(0,200000).text();
  }
  throw new ApiError('File unavailable. It may have been deleted.');
}
export function forgetFile(p:string){
  void blobs.get(p)?.then(src=>{if(src)URL.revokeObjectURL(src)});
  blobs.delete(p);
}
