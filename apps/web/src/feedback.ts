// Offline helper for MADS-025 contextual problem reports and feature requests.
// Builds plain text for the clipboard or an exported file from only what the owner typed
// plus a few allowlisted diagnostic values. It never reaches into chat, runs, or settings:
// the only inputs are `kind`, `description` and the optional `diagnostics` passed in.
// Everything that flows through is run through best-effort redaction of common secrets, local
// filesystem paths, emails and URLs. This reduces, but cannot guarantee the absence of, sensitive
// text: an unquoted path with spaces inside a sentence is ambiguous. The report/export UI must
// show the generated text for the owner to review before it is copied or exported.

export type FeedbackDiagnostics = {
  version: string;
  agent?: string;
  status?: string;
};

// Diagnostic values are allowlisted, not just sanitized: anything outside these sets is dropped
// so an attacker-controlled status/agent string can't smuggle data into the report.
const AGENTS = new Set(['claude', 'codex', 'gpt', 'copilot', 'chatgpt']);
const STATUSES = new Set([
  'idle', 'working', 'running', 'blocked', 'error', 'offline', 'online',
  'connected', 'disconnected', 'ready', 'paused', 'stopped', 'unknown',
]);
// Release version only: a dotted numeric with an optional known pre-release tag. Free-form build
// metadata or arbitrary tags (e.g. "1.2.3+customer.private", "1.2.3-PrivateCustomer42") are
// rejected so a version string can't carry data out of the machine.
const VERSION = /^\d+\.\d+(?:\.\d+)?(?:-(?:alpha|beta|rc)(?:\.\d{1,3})?)?$/;

/** Best-effort redaction of common secrets, local paths, emails and URLs. Order matters. */
function sanitize(input: string): string {
  let s = String(input ?? '');

  // 1. Quoted strings that contain a path marker: redact the whole quoted value so a space-containing
  // path inside quotes ("C:\Users\Casey\Private Plan.txt", "C:/Projects/Private Plan.txt") can't leak
  // a tail. The drive marker is guarded by a lookbehind and a (?!/) so a quoted URL's "s://" doesn't
  // register as a drive path.
  s = s.replace(
    /(["'])[^"'\r\n]*?(?:(?<![A-Za-z])[A-Za-z]:[\\/](?!\/)|\\\\|\/(?:home|Users)\/)[^"'\r\n]*\1/g,
    '[path]',
  );

  // 2. Backslash/UNC paths (URL-safe: they use backslashes, not forward slashes). The user-profile
  // segment (right after Users\ / home\) may contain spaces, so it runs to the next separator; deeper
  // segments end at whitespace, leaving following prose intact.
  s = s
    .replace(/\\\\[^\s"'<>|]+/g, '[path]') // UNC
    .replace(/\b[A-Za-z]:\\(?:Users|home|Documents and Settings)\\[^\\\r\n"']+(?:\\[^\s"'<>|]*)*/gi, '[path]')
    .replace(/\b[A-Za-z]:\\(?:[^\\\r\n]+\\)*[^\s"'<>|]*/g, '[path]');

  // 3. URLs — before the forward-slash path rules so "https://" isn't read as a drive path, and so a
  // redacted token inside a URL can't truncate the match. Apostrophes are allowed inside the URL so a
  // path segment like "/team's/private" is consumed whole.
  s = s.replace(/\b(?:https?|ftps?|ssh|git|file|wss?):\/\/[^\s"<>]+/gi, '[url]');

  // 4. Forward-slash Windows drives and Unix paths — before the assignment rule so an assignment can't
  // strip the drive prefix first and leak the rest (password=C:/Users/Casey Doe/log.txt). The
  // user-profile segment may contain spaces, so it runs to the next separator.
  s = s
    .replace(/\b[A-Za-z]:\/(?:Users|home|Documents and Settings)\/[^/\r\n"']+(?:\/[^\s"'<>|]*)*/gi, '[path]') // Forward-slash profile
    .replace(/\b[A-Za-z]:\/(?:[^/\r\n]+\/)*[^\s"'<>|]*/g, '[path]') // Forward-slash Windows drive
    .replace(/(?<![\w.])\/(?:home|Users)\/[^\/\r\n]+(?:\/[^\s"'<>|]*)?/g, '[path]') // Unix home dirs
    .replace(
      /(?<![\w.])\/(?:root|tmp|var|mnt|opt|etc|usr|private|srv|data)(?:\/[^\s"'<>|]*)?/g,
      '[path]',
    ); // Other common Unix roots

  // 5. Authorization/Proxy-Authorization headers carrying a Bearer or Basic credential. "Basic" is
  // only treated as a credential in this header context, so the ordinary word "Basic" survives in
  // prose. A bare "Bearer <token>" is also handled (common in curl/examples); the lookahead requires
  // the value to look like a token (a digit or symbol somewhere) so prose like "Bearer of ..." — a
  // plain word — isn't eaten, while short token-shaped values like "abc.def" still are.
  s = s.replace(
    /\b(?:Proxy-)?Authorization\b"?\s*[:=]\s*(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
    'Authorization: [redacted]',
  );
  s = s.replace(/\bBearer\s+(?=[A-Za-z]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]+/g, 'Bearer [redacted]');

  // 6. key=value / key: value secret assignments, including JSON-style quoted keys and quoted values
  // that contain spaces or escaped quotes. Keep the key for context, drop the whole value.
  s = s.replace(
    /\b(api[_-]?key|secret|token|password|passwd|pwd|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|auth)\b"?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gi,
    (_m, key: string) => `${key}: [redacted]`,
  );

  // 7. Emails.
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');

  // 8. Well-known credential formats (bare, not inside a URL). The token alphabet allows '-'/'_' so
  // prefixed keys such as sk-proj- and sk-ant- are covered.
  s = s
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    // Long hex blobs (session ids, hashes, generic keys).
    .replace(/\b[0-9a-fA-F]{32,}\b/g, '[redacted]');

  return s;
}

/** A short, sanitized category label. Falls back to "feedback" when empty. */
function label(kind: string): string {
  const clean = sanitize(kind).replace(/\s+/g, ' ').trim().slice(0, 60);
  return clean || 'feedback';
}

/**
 * Build the plain-text feedback report. Deterministic and offline: the output contains only the
 * sanitized `kind`/`description` and allowlisted diagnostics, and nothing else (never chat contents).
 */
export function feedbackText(
  kind: string,
  description: string,
  diagnostics?: FeedbackDiagnostics,
): string {
  const lines: string[] = [];
  lines.push(`MADS feedback — ${label(kind)}`);
  lines.push('');
  lines.push(sanitize(description).trim());

  if (diagnostics) {
    const diag: string[] = [];
    const version = sanitize(String(diagnostics.version ?? '')).trim();
    diag.push(`Version: ${VERSION.test(version) ? version : 'unknown'}`);

    const agent = String(diagnostics.agent ?? '').trim().toLowerCase();
    if (AGENTS.has(agent)) diag.push(`Agent: ${agent}`);

    const status = String(diagnostics.status ?? '').trim().toLowerCase();
    if (STATUSES.has(status)) diag.push(`Status: ${status}`);

    lines.push('');
    lines.push('--- Diagnostics ---');
    for (const d of diag) lines.push(d);
  }

  return lines.join('\n');
}
