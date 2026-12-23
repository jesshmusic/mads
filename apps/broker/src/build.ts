// MADS-069: desktop packaging and launch share the same definition of the payload.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Store } from './store.ts';

type Source = { commit: string | null; dirty: boolean; builtAt: string; repo: string | null; commits: { sha: string }[] };
type BuildInfo = Pick<Source, 'commit' | 'dirty' | 'builtAt'> & { digest: string; checkout: string; revisions: string[] };
export type InstalledBuild = Omit<BuildInfo, 'revisions' | 'checkout' | 'digest'> & {
  installedAt: string; digest?: string; included?: string[]; unknown?: string[];
  // Pre-manifest entries used commit messages. Keep the original records but never present those guesses.
  tasks?: string[]; changes?: string[]; complete?: boolean;
};
type DoneTask = { id: string; status: string; statusNote?: string | null };

const KEY = 'installedBuilds';
const MANIFEST = 'broker/build.json';
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const checkoutId = (root: string) => createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex');

// Hash the exact installed files, including untracked inputs copied into the package. Lengths
// delimit both names and contents. Stream large binaries in bounded chunks at startup.
function payloadDigest(resources: string) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  function visit(name: string) {
    if (name === MANIFEST) return;
    const file = path.join(resources, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) visit(name + '/' + child);
      return;
    }
    if (!stat.isFile()) throw Error('Unexpected desktop payload entry');
    hash.update(JSON.stringify([name, stat.size]));
    const fd = fs.openSync(file, 'r');
    try {
      let size = 0;
      for (let n; (n = fs.readSync(fd, buffer)) > 0; size += n) hash.update(buffer.subarray(0, n));
      if (size !== stat.size) throw Error('Desktop payload changed while hashing');
    } finally { fs.closeSync(fd); }
  }
  for (const name of ['broker', 'web', 'app.asar', 'runtime', '../MADS.exe']) visit(name);
  return hash.digest('hex');
}

/** Called after the packaged files have passed verification, before the verified copy. */
export function stampDesktop(resources: string, before: string, source: Source) {
  const dirty = source.dirty || !source.commit || before !== source.commit;
  const info: BuildInfo = {
    digest: payloadDigest(resources), builtAt: source.builtAt, checkout: source.repo ? checkoutId(source.repo) : '',
    commit: before === 'dirty' || before === source.commit ? source.commit : null, dirty,
    revisions: dirty ? [] : source.commits.map(c => c.sha),
  };
  fs.writeFileSync(path.join(resources, MANIFEST), JSON.stringify(info), { flag: 'wx' });
  return info;
}

export function readBuildInfo(resources: string): BuildInfo | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(resources, MANIFEST), 'utf8'));
    if (!raw || typeof raw.builtAt !== 'string' || !Number.isFinite(Date.parse(raw.builtAt)) ||
        typeof raw.checkout !== 'string' || typeof raw.dirty !== 'boolean' ||
        (raw.commit !== null && !SHA.test(raw.commit)) || !Array.isArray(raw.revisions) ||
        !raw.revisions.every((sha: unknown) => typeof sha === 'string' && SHA.test(sha)) ||
        (!raw.dirty && (!raw.commit || raw.revisions[0] !== raw.commit)) ||
        raw.digest !== payloadDigest(resources)) return undefined;
    return raw;
  } catch { return undefined; }
}

// A DONE note can explicitly record "Commit: abc1234" or "Implementation commits: abc1234, def5678".
// Every listed revision must resolve uniquely. A dirty build or missing evidence proves no absence.
function taskEvidence(info: BuildInfo, tasks: DoneTask[]) {
  const included: string[] = [], unknown: string[] = [];
  for (const task of tasks) {
    if (task.status !== 'DONE') continue;
    const refs = [...(task.statusNote ?? '').matchAll(/^[ \t]*(?:implementation )?commits?:[ \t]*(.+)$/gim)]
      .flatMap(m => m[1].trim().replace(/\.$/, '').toLowerCase().split(/\s*,\s*/));
    const confirmed = !info.dirty && refs.length && refs.every(ref =>
      /^[a-f0-9]{7,64}$/.test(ref) && info.revisions.filter(sha => sha.startsWith(ref)).length === 1);
    (confirmed ? included : unknown).push(task.id);
  }
  return { included, unknown };
}

function history(store: Store): InstalledBuild[] {
  try { const list = JSON.parse(store.getSetting(KEY) ?? '[]'); return Array.isArray(list) ? list : []; }
  catch { return []; }
}

/** Publish only build identity and explicit evidence. Older history can contain paths and subjects. */
export function buildState(store: Store, current?: InstalledBuild) {
  const installedBuilds = history(store).slice(0, 5).map(({ commit, dirty, builtAt, installedAt, digest, included }) =>
    ({ commit, dirty, builtAt, installedAt, digest, included }));
  return { currentBuild: current ?? null, installedBuilds };
}

/** Packaged Electron alone sets the recovery directory and runs broker/ beside web/. */
export function desktopResources(appHost: boolean, recovery: string | undefined, repo: string, webDist: string) {
  return appHost && recovery && path.basename(repo) === 'broker' && path.resolve(webDist) === path.resolve(repo, '../web')
    ? path.dirname(repo) : undefined;
}

/** The desktop host has authenticated. Wait for the broker to listen and successfully send
 * ready over IPC before recording anything. Browser and unpackaged Electron runs have no resources. */
export async function finishBuildStartup(store: Store, resources: string | undefined, ready: () => Promise<void>,
  projects: { id: string; root: string }[], tasksFor: (id: string) => DoneTask[]) {
  await ready();
  if (!resources) return;
  const info = readBuildInfo(resources);
  if (!info) return;
  const project = projects.find(p => p.root && checkoutId(p.root) === info.checkout);
  const evidence = taskEvidence(info, project ? tasksFor(project.id) : []);
  const { commit, dirty, builtAt, digest } = info;
  const list = history(store);
  const last = list[0];
  const restart = last?.digest === digest && last.builtAt === builtAt;
  const build: InstalledBuild = { commit, dirty, builtAt, digest, ...evidence,
    installedAt: restart ? last.installedAt : new Date().toISOString() };
  // A rollback/reinstall is another observation of a payload. Never turn its ancestry into new deliveries.
  if (!restart) store.setSetting(KEY, JSON.stringify([build, ...list].slice(0, 20)));
  return { root: project?.root ?? '', build };
}

export function installedBuildLine(build: InstalledBuild | undefined): string {
  if (!build) return 'Installed MADS build unknown.';
  const revision = build.commit ? 'commit ' + build.commit.slice(0, 7) : 'unknown revision';
  const tasks = build.included?.length ? ' Confirmed included tasks: ' + build.included.join(', ') + '.' : '';
  return 'Installed MADS build: ' + revision + (build.dirty ? ' (uncommitted or mixed source)' : '') +
    (build.digest ? ', payload ' + build.digest.slice(0, 12) : '') + ', built ' + build.builtAt + ', installed ' +
    build.installedAt + '.' + tasks + ' Inclusion of other tasks is unknown.';
}
