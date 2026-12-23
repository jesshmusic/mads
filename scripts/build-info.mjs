// Called only by the desktop rebuild. No build metadata goes into the web bundle.
import childProcess from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { stampDesktop } from '../apps/broker/src/build.ts';

// Kept for callers of the text utility. A mention is never evidence of delivery.
export function taskIds(text) {
  return [...new Set(String(text ?? '').match(/\b[A-Z][A-Z0-9]{1,11}-\d{1,5}\b/g) ?? [])];
}

export function buildInfo(repo, now = new Date(), limit) {
  const git = (...args) => childProcess.execFileSync('git', args, {
    cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024,
  }).trim();
  const builtAt = now.toISOString();
  try {
    const commit = git('rev-parse', 'HEAD');
    const dirty = !!git('status', '--porcelain', '--untracked-files=normal');
    const revisions = dirty || limit === 0 ? '' : git('rev-list', ...(limit ? ['-' + limit] : []), commit);
    const commits = revisions.split(/\s+/).filter(Boolean).map(sha => ({ sha, subject: '', tasks: [] }));
    return { commit, dirty, builtAt, repo: git('rev-parse', '--show-toplevel'), commits };
  } catch {
    return { commit: null, dirty: true, builtAt, repo, commits: [] };
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, resources, before] = process.argv.slice(2);
  if (action === 'before') {
    const source = buildInfo(process.cwd(), new Date(), 0);
    console.log(source.dirty ? 'dirty' : source.commit);
  } else if (action === 'stamp' && resources && before) {
    stampDesktop(resources, before, buildInfo(process.cwd()));
  } else throw Error('Expected before or stamp <resources> <pre-build revision>');
}
