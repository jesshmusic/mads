// View preferences: kept on this device (localStorage) and applied to <html> as data attributes and CSS variables.
import { useSyncExternalStore } from 'react';

export interface ViewPrefs {
  theme: 'system' | 'dark' | 'light';
  textSize: 90 | 100 | 115 | 130;
  density: 'comfortable' | 'compact';
  width: 'full' | 'readable';
  enterSends: boolean;          // false: Ctrl+Enter sends
  clock: '12' | '24';
  details: 'hidden' | 'shown'; // reply details behind the (i) button, or always shown
  notify: boolean;             // desktop notification when a reply finishes while the window is in the background
  motion: 'system' | 'reduced';
  // Rich content
  highlight: boolean;          // syntax highlighting in code blocks
  codeWrap: boolean;           // wrap long code lines (off: scroll sideways, exact columns)
  codeLines: boolean;          // line numbers in code blocks
  diagrams: boolean;           // draw diagrams, charts and notation (off: show their source)
  liveMarkdown: boolean;       // the composer formats Markdown as you type
  composerToolbar: boolean;    // formatting commands in the + menu
  composerSource: boolean;     // the composer starts in Markdown source mode
}
export const DEFAULT_VIEW: ViewPrefs = { theme: 'system', textSize: 100, density: 'comfortable', width: 'full', enterSends: true, clock: '12', details: 'hidden', notify: false, motion: 'system',
  highlight: true, codeWrap: false, codeLines: false, diagrams: true, liveMarkdown: true, composerToolbar: true, composerSource: false };
const KEY = 'studio-view';

let prefs: ViewPrefs = (() => { try { return { ...DEFAULT_VIEW, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULT_VIEW }; } })();
const subs = new Set<() => void>();

function apply() {
  const r = document.documentElement;
  r.dataset.theme = prefs.theme; r.dataset.density = prefs.density; r.dataset.width = prefs.width; r.dataset.motion = prefs.motion;
  r.style.setProperty('--scale', String(prefs.textSize / 100));
}
apply();

export function setView(p: Partial<ViewPrefs>) {
  prefs = { ...prefs, ...p }; localStorage.setItem(KEY, JSON.stringify(prefs)); apply();
  if (p.notify && 'Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
  subs.forEach(f => f());
}
export function useView(): ViewPrefs { return useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f); }, () => prefs); }
export const viewNow = () => prefs;

/** A time in the owner's chosen clock. */
export const timeText = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: prefs.clock === '12' });

// Read only for migration. The broker owns model preferences after the first saved import.
export function legacyClaudeModelPreferences(conversations: readonly {id:string}[]) {
  const sources = [{ keys: ['studio-claude-defaults','studio-claude-opts'], conversation: undefined as string | undefined },
    ...conversations.map(({id}) => ({ keys: ['studio-claude-opts:' + id], conversation: id }))];
  return sources.flatMap(({keys, conversation}) => {
    try {
      const raw = keys.map(key=>localStorage.getItem(key)).find(Boolean);
      if (!raw) return [];
      const saved = JSON.parse(raw);
      const model = ['default','fable','opus','sonnet','haiku'].includes(saved?.model) ? saved.model : undefined;
      const effort = ['default','low','medium','high','xhigh','max'].includes(saved?.effort) ? saved.effort : undefined;
      return model || effort ? [{keys, conversation, preferences:{model,effort}}] : [];
    } catch { return []; }
  });
}

// Tooltips (.tip[data-tip]) and message details (.info-wrap) open on click or Enter, and close on a click elsewhere or Escape.
if (typeof document !== 'undefined') {
  let tip:HTMLDivElement|undefined;
  let anchor:Element|undefined;
  let hovered=false;            // opened by the pointer (closes when it leaves); a click pins it
  let watch:MutationObserver|undefined;
  const usageTip='.usage .tip[data-tip], .meter.tip';
  const hide=()=>{tip?.remove();watch?.disconnect();tip=undefined;anchor=undefined;watch=undefined;hovered=false;};
  const place=()=>{
    if(!tip||!anchor)return;
    if(!anchor.isConnected)return hide();
    const rect=anchor.getBoundingClientRect(), gap=8;
    const w=document.documentElement.clientWidth,h=document.documentElement.clientHeight;
    const zoom=Number(getComputedStyle(document.documentElement).zoom)||1;
    const above=rect.top-gap*2,below=h-rect.bottom-gap*2;
    Object.assign(tip.style,{maxWidth:Math.min(340,(w-gap*2)/zoom)+'px',maxHeight:Math.max(0,above,below)/zoom+'px'});
    const size=tip.getBoundingClientRect();
    const top=below>=size.height||below>=above?rect.bottom+gap:rect.top-size.height-gap;
    const left=Math.max(gap,Math.min(w-size.width-gap,rect.right-size.width));
    tip.style.left=left/zoom+'px';
    tip.style.top=Math.max(gap,top)/zoom+'px';
  };
  const closeAll = (keep?: Element | null) => {
    if(anchor!==keep)hide();
    document.querySelectorAll('.tip.open, .info-wrap.open').forEach(e => { if (e !== keep) e.classList.remove('open'); });
  };
  const toggle = (t: Element | null) => {
    closeAll(t);
    if(!t?.matches(usageTip)){t?.classList.toggle('open');return}
    if(anchor===t){ if(hovered){hovered=false;return} return hide(); }
    hide();
    anchor=t;
    tip=document.createElement('div');
    tip.className='usage-tooltip';
    tip.setAttribute('role','tooltip');
    tip.textContent=t.getAttribute('data-tip');
    document.body.append(tip);
    watch=new MutationObserver(()=>{if(tip&&anchor){tip.textContent=anchor.getAttribute('data-tip');place();}});
    watch.observe(t,{attributes:true,attributeFilter:['data-tip']});
    place();
  };
  document.addEventListener('mouseover',e=>{
    const t=(e.target as Element).closest?.(usageTip);
    if(t && anchor!==t && (!anchor || hovered)){closeAll();toggle(t);hovered=true;}
  });
  document.addEventListener('mouseout',e=>{
    if(!hovered||!anchor)return;
    const to=e.relatedTarget as Element|null;
    if(to && (anchor.contains(to) || to.closest?.('.usage-tooltip')))return;
    const from=e.target as Element;
    if(from.closest?.(usageTip)===anchor || from.closest?.('.usage-tooltip'))hide();   // leaving the bar or its tooltip
  });
  window.addEventListener('resize',place);
  document.addEventListener('scroll',e=>{if(e.target!==tip)hide()},true);
  document.addEventListener('click', e => {
    const el = e.target as Element;
    if (el.closest('.info-pop,.usage-tooltip')) return;                      // clicks inside the details stay open (text can be selected)
    const t = el.closest('.tip[data-tip], .info-wrap'); toggle(t);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeAll(); return; }
    const t = (e.target as Element).closest?.('.tip[data-tip], .info-wrap');
    if (t && (e.key === 'Enter' || e.key === ' ') && t === e.target) { e.preventDefault(); toggle(t); }
  });
}

/** Claude setting: Enter (Return) while Claude is busy queues the message and sends it now (stops Claude's current reply). */
export function enterSendsNow(): boolean { return localStorage.getItem('studio-enter-sends-now') !== 'off'; }   // default on
export function setEnterSendsNow(on: boolean) { localStorage.setItem('studio-enter-sends-now', on ? 'on' : 'off'); }
