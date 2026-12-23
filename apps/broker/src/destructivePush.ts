// The one definition of the retained destructive-push boundary: a push that forces, deletes or mirrors.
// Claude's permission deny rules and the check on agent-supplied job arguments are both built from these forms, so they
// cannot drift apart. Plain commit and push stay allowed; this is not a list of words, only the push forms below.
import path from 'node:path';

/** Each form: the Claude Code permission pattern after "git push", and whether one argument of the push is that form. */
const FORMS: { pattern: string; arg: (t: string) => boolean }[] = [
  { pattern: '* --force*', arg: t => t === '--force' || /^--force-(with-lease|if-includes)(=|$)/.test(t) },
  { pattern: '* -f*', arg: t => /^-[A-Za-z]*f[A-Za-z]*$/.test(t) },   // -f, or a cluster of short options that includes it (-fu)
  { pattern: '* --delete*', arg: t => t === '--delete' },
  { pattern: '* -d *', arg: t => t === '-d' || /^-[A-Za-z]*d[A-Za-z]*$/.test(t) },
  { pattern: '* --mirror*', arg: t => t === '--mirror' },
  { pattern: '* +*', arg: t => t.startsWith('+') },              // +refspec forces that ref
  { pattern: '* :*', arg: t => t.startsWith(':') },              // :ref deletes that ref
];
/** The deny rules for Claude's Bash tool. */
export const DESTRUCTIVE_PUSH_DENY: string[] = FORMS.map(f => `Bash(*git push${f.pattern})`);

/** Whether a command line is a git push (global options such as -C <dir> or -c k=v may come first). */
export function isGitPush(argv: string[]): boolean {
  if (!argv.length || path.basename(argv[0]).replace(/\.exe$/i, '').toLowerCase() !== 'git') return false;
  let i = 1;
  while (i < argv.length && argv[i].startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(argv[i]) ? 2 : 1;
  return argv[i] === 'push';
}
/** The first of the given arguments that is a destructive push option or refspec (a whole argument; a branch name that merely contains "--force" is an ordinary name), when `full` (the whole command) is a git push. */
export function destructivePushArg(full: string[], args: string[]): string | undefined {
  if (!args.length || !isGitPush(full)) return undefined;
  return args.find(a => FORMS.some(f => f.arg(a)));
}
