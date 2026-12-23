// Display-time safety for generated content. Owner messages, agent output, diagram specs and clipboard data are untrusted input.
// Rendering never grants authority: nothing here executes code, reads files or follows a link on its own.
import DOMPurify from 'dompurify';

/** http(s), mailto and in-app relative links only. javascript:, data:, file:, vbscript: and the like are refused. */
export function safeHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const h = href.trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return undefined;   // any other scheme
  return h.startsWith('//') ? undefined : h;
}

/** Sanitized SVG: no script, event handlers, foreignObject, external references or unsafe styles. Used before insertion AND before export. */
export function sanitizeSvg(svg: string): string {
  const clean = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'], FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'image'],
    FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'srcdoc'], ALLOW_DATA_ATTR: false, ALLOW_UNKNOWN_PROTOCOLS: false, RETURN_DOM_FRAGMENT: false,
  }) as string;
  // Stylesheets inside the SVG may style it but never fetch anything.
  return clean.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) =>
    '<style>' + css.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, 'none') + '</style>');
}

/** Bounds for untrusted specs: refuse before an expensive layout rather than freezing the window. */
export const LIMITS = { sourceChars: 200_000, dataRows: 20_000, treeDepth: 40, treeNodes: 20_000, diagramNodes: 1500 };
export const tooLarge = (source: string, max = LIMITS.sourceChars) => source.length > max ? `This block is too large to draw here (${source.length.toLocaleString()} characters; the limit is ${max.toLocaleString()}). Showing the source.` : '';
