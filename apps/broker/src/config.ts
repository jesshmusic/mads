// Per-device configuration. Nothing machine-specific lives in shared logic: project roots, executables and the data
// directory come from <dataDir>/studio.config.json (created on first run) or environment variables.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CodexPolicy } from './adapters/codex.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface ProjectConfig {
  privateDefaults?: boolean;
  folderless?: boolean;
  missing?: boolean;
  permissions?: Partial<Record<string,import('./privacy.ts').Access>>;
  id: string; name: string;
  /** Explicit local approvals for chat's game-tool checks. No servers are discovered from provider settings. */
  toolSetupMcp?: unknown[];
  root: string;                 // absolute, per device
  claudeCwd?: string;           // relative to root (default: root)
  codexCwd?: string;            // relative to root (default: root), e.g. Docs/ai-collaboration for ExampleGame
  collabConfig?: string;        // relative path to collab_config.json (for codex_model_policy)
  exchangePrefix: string;       // e.g. RV, MAS
  /** Extra command prefixes Claude may run in this project, e.g. "node tools/tasks-board/board.mjs". Validated below. */
  claudeCommands?: string[];
  /** GPT may read this project's files (read-only tools). Default on (owner decision, 2026-12-12); false turns it off. */
  gptFiles?: boolean;
  /** GPT may search the web (research lead). Default on; false turns it off. */
  gptWeb?: boolean;
  existingExchangeDirs?: string[]; // relative dirs whose subfolder names are exchange IDs already used by the ZIP flow (read only)
  // Where this project's Work exchange folders are written: absolute, or relative to root. Default <dataDir>/handoff.
  // Point it at a dedicated folder that a ChatGPT local project has access to (owner's choice; see docs/research).
  handoffDir?: string;
  resolvedHandoffRoot?: string;  // set by loadConfig, never read from the file
}
export interface StudioConfig { projects: ProjectConfig[]; port?: number;
  distribution?: import('./capabilities.ts').Distribution;
  agents?: readonly import('./agentRoster.ts').AgentRegistration[];
}

export function dataDir(): string {
  const d = process.env.STUDIO_DATA_DIR ? path.resolve(process.env.STUDIO_DATA_DIR) : path.join(REPO_ROOT, '.studio-data');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** appHost: the standalone app starts with no projects (the owner adds one in the UI); dev starts with this repo. */
export function loadConfig(dir: string, appHost = false): StudioConfig {
  const f = path.join(dir, 'studio.config.json');
  if (!fs.existsSync(f)) {
    const def: StudioConfig = { projects: appHost ? [] : [{ id: 'multi-agent-studio', name: 'Multi-Agent Studio', privateDefaults:true, gptFiles:false, gptWeb:false, root: REPO_ROOT, exchangePrefix: 'MAS' }] };
    fs.writeFileSync(f, JSON.stringify(def, null, 2));
  }
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8')) as StudioConfig;
  for (const p of cfg.projects) {
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(p.id)) throw new Error(`bad project id ${p.id}`);
    if (!/^[A-Z]{2,6}$/.test(p.exchangePrefix)) throw new Error(`bad exchange prefix for ${p.id}`);
    for (const c of p.claudeCommands ?? []) if (!safeCommandPrefix(c, configOutsideProject(dir, p.root))) throw new Error(`claudeCommands for ${p.id}: not allowed: ${c}`);
    if (p.folderless) {
      p.root = path.join(dir,'chat-workspaces',p.id);
      fs.mkdirSync(p.root,{recursive:true});
    }
    try {
      p.root = fs.realpathSync.native(p.root);
      p.missing = !fs.statSync(p.root).isDirectory();
    } catch { p.missing = true; }
    if (!p.missing) p.resolvedHandoffRoot = handoffRootFor(p, dir);
  }
  return cfg;
}

/** A plain command prefix: no shell operators or wildcards, and never commit, push, Perforce or deletion. */
export function safeCommandPrefix(c: string, ownerOnlyFile = false): boolean {
  // The named-command deny list exists for a config file an agent could edit (inside the project). A file only the owner can
  // reach (the installed data folder) may list any plain command; the shape check always applies.
  return /^[A-Za-z0-9][A-Za-z0-9 ._\/-]{1,120}$/.test(c) && (ownerOnlyFile || !/\b(git\s+(commit|push|add|reset|checkout|rebase|merge|tag)|rm|del|rmdir|Remove-Item|curl|wget)\b/i.test(c));
}
/** True when the config folder is not inside the project, so an agent working in the project cannot edit it. */
function configOutsideProject(dir: string, root: string): boolean {
  try { const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(dir)); return rel.startsWith('..') || path.isAbsolute(rel); } catch { return false; }
}

/**
 * The project's exchange root. A ChatGPT local project may be granted this folder (or a folder containing it), so it must
 * never contain the Studio's data directory: studio.db holds the request digests the importer trusts, and broker.json the
 * launch secret. It must also be a dedicated folder, not the project root itself.
 */
/** Write the project list back (the app edits it through the UI; nobody edits the file by hand). */
export function saveConfig(dir: string, cfg: StudioConfig) {
  const out = { ...cfg, projects: cfg.projects.map(({ resolvedHandoffRoot, missing, ...p }) => p) };
  const f = path.join(dir, 'studio.config.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(out, null, 2)); fs.renameSync(f + '.tmp', f);
}

export function handoffRootFor(p: ProjectConfig, dir: string): string {
  const def = path.join(fs.realpathSync.native(dir), 'handoff');
  if (!p.handoffDir) return def;
  const abs = path.resolve(p.root, p.handoffDir);   // absolute paths stay as they are
  let real = abs;
  try { real = fs.realpathSync.native(abs); } catch { /* created at first publish */ }
  const norm = (x: string) => process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() : x;
  const under = (a: string, b: string) => norm(a) === norm(b) || norm(a).startsWith(norm(b) + path.sep);
  const data = fs.realpathSync.native(dir);
  if (under(data, real)) throw new Error(`handoffDir for ${p.id} contains the Studio data directory (would expose studio.db and broker.json)`);
  if (under(real, data) && !under(real, def)) throw new Error(`handoffDir for ${p.id} is inside the Studio data directory but not under its handoff folder`);
  if (norm(real) === norm(p.root)) throw new Error(`handoffDir for ${p.id} must be a dedicated folder, not the project root`);
  return real;
}

/** Same purpose table as ExampleGame's collab_config.json; a project's own policy wins. */
export const DEFAULT_POLICY: CodexPolicy = {
  defaultPurpose: 'routine',
  purposes: {
    architecture: { model: 'gpt-6.2-astra', effort: 'high' },
    'implementation-review': { model: 'gpt-6.2-astra', effort: 'high' },
    'chatgpt-eval': { model: 'gpt-6.2-astra', effort: 'high' },
    'package-prep': { model: 'gpt-6.2-astra', effort: 'high' },
    geometry: { model: 'gpt-6.2-astra', effort: 'high' },
    routine: { model: 'gpt-6.2-sol', effort: 'medium' },
    simple: { model: 'gpt-6.2-sol', effort: 'low' },
  },
};

export function codexPolicyFor(p: ProjectConfig): CodexPolicy {
  if (!p.collabConfig) return DEFAULT_POLICY;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(p.root, p.collabConfig), 'utf8'));
    const purposes: CodexPolicy['purposes'] = {};
    for (const [k, v] of Object.entries<any>(j?.codex_model_policy?.purposes ?? {})) if (v?.model && v?.effort) purposes[k] = { model: v.model, effort: v.effort };
    return Object.keys(purposes).length ? { purposes, defaultPurpose: purposes.routine ? 'routine' : Object.keys(purposes)[0] } : DEFAULT_POLICY;
  } catch { return DEFAULT_POLICY; }
}

export function cwdFor(p: ProjectConfig, rel?: string): string {
  if (!rel) return p.root;
  const abs = fs.realpathSync.native(path.join(p.root, rel));
  if (!(abs + path.sep).startsWith(p.root + path.sep) && abs !== p.root) throw new Error(`cwd escapes project root: ${rel}`);
  return abs;
}
