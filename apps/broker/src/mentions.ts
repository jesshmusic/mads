import { live as teamAgents, type Live } from './routing.ts';
import type { AgentId } from './contracts.ts';
// One address parser for the whole broker. A leading list of @handles — and only a leading
// list — selects recipients. The same tokenizer drives the built-in `addressedAgents` and the
// registered-roster `createAgentAliases().addressed` (see agentAliases.ts); only the resolver differs.

// A single @handle. The boundary lookahead stops a handle running into a domain (`@codex.com`),
// a path (`@reef/file`), an email (`bob@codex.com` never starts an address because it is not at a
// boundary start), another address glued on (`@reef@other`) or any trailing letter/digit/mark/`_`.
const ADDRESS = /^@([a-z0-9][a-z0-9-]*)(?![\p{L}\p{N}\p{M}_@/\\-]|\.[\p{L}\p{N}])/iu;
// What may sit between two addresses in the list: whitespace, commas/semicolons/colons, "and", "&", "+".
const SEPARATOR = /^(?:\s*(?:,|;|:|&|\+|\band\b)\s*|\s+)/i;
// Only the connector envelope may precede an address; a quote, code span or any other prefix does not.
const ENVELOPE = /^\*Sent through the MADS connector\.\*\s*/i;

/**
 * The ordered raw handles of the leading address list (lowercased, as written, not resolved).
 * Unknown handles do not end the list: the scan continues past them so a real address that
 * follows a typo'd one is still found. Resolution and filtering are the caller's job.
 */
export function parseAddressList(body: string): string[] {
  let rest = body.trimStart().replace(ENVELOPE, '');
  const handles: string[] = [];
  let match = ADDRESS.exec(rest);
  while (match) {
    handles.push(match[1].toLowerCase());
    const after = rest.slice(match[0].length);
    const sep = SEPARATOR.exec(after);
    if (!sep) break;                       // no separator → the address list has ended
    rest = after.slice(sep[0].length);
    match = ADDRESS.exec(rest);
  }
  return handles;
}

// The built-in team identities this broker ships with. The registered roster uses its own set.
const BUILT_IN = ['claude', 'codex', 'gpt', 'chatgpt', 'all'] as const;

/** Built-in selection: the leading address list filtered to known team identities, in order, deduped. */
export function addressedAgents(body: string): string[] {
  const found: string[] = [];
  for (const handle of parseAddressList(body))
    if ((BUILT_IN as readonly string[]).includes(handle) && !found.includes(handle)) found.push(handle);
  return found;
}

// Agent-to-agent requests. Any explicit @handle in an agent's reply asks that teammate to take
// part, wherever it appears (owner decision, 2026-12-15). Plain names are references. Quoted
// lines, fenced code and inline code are material, not requests. Same rules as the owner's
// composer (apps/web/src/recipients.ts).
function mentionText(body: string): string {
  let fence = '';
  return body.split('\n').map(line => {
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = '';
      return '';
    }
    if (mark) { fence = mark; return ''; }
    if (/^\s*>/.test(line)) return '';
    return line.replace(/`+[^`]*(?:`+|$)/g, ' ');
  }).join('\n');
}
const MENTION = /(?:^|[\s([{,;:!?&+*_])@([a-z0-9][a-z0-9-]*)(?![\p{L}\p{N}\p{M}_@/\\-]|\.[\p{L}\p{N}])/giu;

/** Every explicit @handle outside quotes and code, lowercased, in order, deduped. */
export function mentionedHandles(body: string): string[] {
  const found: string[] = [];
  for (const m of mentionText(body.replace(ENVELOPE, '')).matchAll(MENTION)) {
    const h = m[1].toLowerCase();
    if (!found.includes(h)) found.push(h);
  }
  return found;
}

/** Built-in identities mentioned anywhere in an agent's reply. */
export function mentionedAgents(body: string): string[] {
  return mentionedHandles(body).filter(h => (BUILT_IN as readonly string[]).includes(h));
}

/** The built-in agents an explicit @mention in a reply addresses (never the author). */
export function handoffTargets(text: string, from: AgentId): AgentId[] {
  return mentionedAgents(text).filter((id): id is Live => teamAgents.includes(id as Live) && id !== from);
}
