// The theme the owner actually sees: "system" follows the OS. Renderers draw with MADS's CSS variables so diagrams and charts match.
import { useSyncExternalStore } from 'react';

const dark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
export function effectiveTheme(): 'dark' | 'light' {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t !== 'light' && dark()) ? 'dark' : 'light';
}
function subscribe(f: () => void) {
  const mo = new MutationObserver(f); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined; mq?.addEventListener('change', f);
  return () => { mo.disconnect(); mq?.removeEventListener('change', f); };
}
export const useEffectiveTheme = () => useSyncExternalStore(subscribe, effectiveTheme);

/** A resolved CSS variable (colors only), with a fallback for contexts without the stylesheet. */
export const cssColor = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
export function palette() {
  return { bg: cssColor('--bg', '#171b22'), card: cssColor('--card', '#262d39'), border: cssColor('--border', '#3a4352'), text: cssColor('--text', '#e6e9ee'),
    muted: cssColor('--muted', '#a3abb8'), claude: cssColor('--claude', '#e0a07a'), codex: cssColor('--codex', '#8ab4f0'), gpt: cssColor('--gpt', '#c3a6f0'),
    chatgpt: cssColor('--chatgpt', '#6fc2aa'), font: getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif' };
}
