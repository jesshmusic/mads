// Bridge between MADS's own theme (view.ts data attributes and the CSS variables in styles.css) and Ant Design.
// The CSS variables stay the single source of colors: tokens are read from them, so antd controls match the rest of the app.
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { ConfigProvider, theme as antTheme, type ThemeConfig } from 'antd';
import { useView } from '../view.ts';

const FONT = '"Nunito Sans", sans-serif';
// Used only when the variables cannot be read (no DOM). Same values as styles.css.
const FALLBACK = {
  dark: { bg: '#171b22', panel: '#1f2530', card: '#262d39', border: '#3a4352', text: '#e6e9ee', muted: '#a3abb8', danger: '#e07a7a', warn: '#e5c07b', codex: '#8ab4f0', primary: '#2f6b5a' },
  light: { bg: '#f4f5f7', panel: '#ffffff', card: '#f7f8fa', border: '#d4d8df', text: '#1d2330', muted: '#5a6372', danger: '#b83a3a', warn: '#845700', codex: '#2c62b8', primary: '#2f6b5a' },
};

const darkQuery = () => typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined;
const subscribeSystem = (f: () => void) => { const q = darkQuery(); q?.addEventListener('change', f); return () => q?.removeEventListener('change', f); };
const systemDark = () => darkQuery()?.matches ?? true;   // the app's default look is dark

/** The antd theme for the owner's view settings. Pure, so it can be checked without a DOM. */
export function buildTheme(opts: { dark: boolean; scale: number; compact: boolean; reducedMotion: boolean; read?: (name: string) => string }): ThemeConfig {
  const fb = FALLBACK[opts.dark ? 'dark' : 'light'];
  const v = (name: keyof typeof fb) => opts.read?.('--' + name).trim() || fb[name];
  const primary = v('primary');
  return {
    algorithm: [opts.dark ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm, ...(opts.compact ? [antTheme.compactAlgorithm] : [])],
    token: {
      colorPrimary: primary, colorInfo: v('codex'), colorLink: v('codex'), colorError: v('danger'), colorWarning: v('warn'),
      colorBgBase: v('panel'), colorBgContainer: v('card'), colorBgElevated: v('panel'), colorBgLayout: v('bg'),
      colorBorder: v('border'), colorBorderSecondary: v('border'), colorText: v('text'), colorTextSecondary: v('muted'),
      colorTextPlaceholder: v('muted'), colorTextDescription: v('muted'),
      borderRadius: 6, borderRadiusSM: 4, borderRadiusLG: 8,
      fontFamily: FONT, fontSize: Math.round(14 * opts.scale * 10) / 10,
      motion: !opts.reducedMotion,
    },
    components: {
      Tabs: { itemSelectedColor: v('codex'), itemHoverColor: v('codex'), inkBarColor: v('codex') },
      Segmented: { itemSelectedBg: primary, itemSelectedColor: '#fff', trackBg: v('bg'), trackPadding: 3 },
      Button: { colorError: v('danger'), defaultShadow: 'none', primaryShadow: 'none', dangerShadow: 'none', fontWeight: 400, primaryColor: '#fff' },
      Switch: { colorPrimary: primary },
    },
  };
}

/** Wraps the app so antd components follow MADS's theme, text size, spacing and motion settings. */
export function MadsTheme({ children }: { children: ReactNode }) {
  const v = useView();
  const sysDark = useSyncExternalStore(subscribeSystem, systemDark);
  const dark = v.theme === 'system' ? sysDark : v.theme === 'dark';
  const config = useMemo(() => {
    const style = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : undefined;   // view.ts has already applied the theme to <html>
    return buildTheme({ dark, scale: v.textSize / 100, compact: v.density === 'compact', reducedMotion: v.motion === 'reduced', read: style && (n => style.getPropertyValue(n)) });
  }, [dark, v.textSize, v.density, v.motion]);
  return <ConfigProvider theme={config} componentSize="middle">{children}</ConfigProvider>;
}
