// Isolated tests for the project memory storage layer (MADS-024). A temp sqlite Store and a temp project folder; no
// broker, no real board, no live files outside the temp directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { emptyMemory, addItem, type Memory } from '../src/memory.ts';
import { readDocument, saveDocument, memorySection, StaleError, MD_FILENAME } from '../src/projectMemory.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

function tmp(): string {
  return tempDir('mas-pmem-');
}
function setup(withRoot: boolean) {
  const dir = tmp();
  const store = closeLater(new Store(path.join(dir, 'studio.db')));
  const root = withRoot ? (fs.mkdirSync(path.join(dir, 'proj'), { recursive: true }), path.join(dir, 'proj')) : undefined;
  return { dir, store, root };
}
function legacyWith(items: { kind: 'rule' | 'note'; by: string; text: string; title?: string; file?: string }[]): Memory {
  const m = emptyMemory();
  for (const i of items) addItem(m, i.kind, i.by, { text: i.text, title: i.title, file: i.file });
  return m;
}

test('folderless: legacy items become a pending migration preview, and saving stores it in sqlite', () => {
  const { store, root } = setup(false);
  const legacy = legacyWith([
    { kind: 'rule', by: 'owner', text: 'Concise, American spelling.' },
    { kind: 'note', by: 'claude', text: 'feedback.ts is the sanitizer.', title: 'Sanitizer' },
  ]);
  const preview = readDocument(store, 'p', root, legacy);
  assert.equal(preview.pending, true);
  assert.match(preview.text, /## Rules/);
  assert.match(preview.text, /Concise, American spelling\./);
  assert.match(preview.text, /## Notes/);
  assert.match(preview.text, /\*\*Sanitizer\*\* — feedback\.ts is the sanitizer\./);
  assert.match(preview.text, /_\(— claude\)_/); // attribution preserved for the agent note

  const saved = saveDocument(store, 'p', root, legacy, 'owner', preview.revision, '# Project memory\n\nEdited by owner.\n');
  assert.equal(saved.pending, false);
  assert.equal(saved.history.length, 2);
  assert.equal(saved.history[1].text, preview.text);
  assert.equal(saved.history[0].by, 'owner');

  // A later read ignores the legacy items now that there is a saved document.
  const after = readDocument(store, 'p', root, legacy);
  assert.equal(after.pending, false);
  assert.equal(after.text, '# Project memory\n\nEdited by owner.\n');
  assert.equal(after.revision, saved.revision);
});

test('folder project: migration preview writes MADS.md only on save', () => {
  const { store, root } = setup(true);
  const legacy = legacyWith([{ kind: 'rule', by: 'owner', text: 'Keep MADS out of ExampleGame.' }]);
  const preview = readDocument(store, 'p', root, legacy);
  assert.equal(preview.pending, true);
  assert.equal(fs.existsSync(path.join(root!, MD_FILENAME)), false); // nothing written for a preview

  const saved = saveDocument(store, 'p', root, legacy, 'owner', preview.revision, preview.text);
  assert.equal(saved.pending, false);
  const onDisk = fs.readFileSync(path.join(root!, MD_FILENAME), 'utf8');
  assert.equal(onDisk, saved.text);
  assert.match(onDisk, /Keep MADS out of ExampleGame\./);

  const after = readDocument(store, 'p', root, legacy);
  assert.equal(after.text, onDisk);
  assert.equal(after.pending, false);
});

test('stale save is rejected and never overwrites (same document, two edits)', () => {
  const { store, root } = setup(true);
  const legacy = emptyMemory();
  const r1 = readDocument(store, 'p', root, legacy).revision;
  saveDocument(store, 'p', root, legacy, 'owner', r1, 'first\n');
  // A second save that still uses the old revision is a concurrent overwrite.
  assert.throws(() => saveDocument(store, 'p', root, legacy, 'codex', r1, 'second\n'), (e: unknown) => {
    assert.ok(e instanceof StaleError);
    assert.equal(e.current.text, 'first\n');
    return true;
  });
  assert.equal(fs.readFileSync(path.join(root!, MD_FILENAME), 'utf8'), 'first\n');
});

test('an external edit to MADS.md between read and save is detected as stale', () => {
  const { store, root } = setup(true);
  const legacy = emptyMemory();
  const doc = readDocument(store, 'p', root, legacy);
  saveDocument(store, 'p', root, legacy, 'owner', doc.revision, 'saved by MADS\n');
  const read = readDocument(store, 'p', root, legacy);
  // Someone edits the file directly in an editor.
  fs.writeFileSync(path.join(root!, MD_FILENAME), 'changed outside MADS\n');
  assert.throws(() => saveDocument(store, 'p', root, legacy, 'owner', read.revision, 'from MADS\n'), StaleError);
});

test('a MADS.md symlink is refused rather than followed', () => {
  const { store, root, dir } = setup(true);
  const outside = path.join(dir, 'outside.md');
  fs.writeFileSync(outside, '# secret elsewhere\n');
  try {
    fs.symlinkSync(outside, path.join(root!, MD_FILENAME));
  } catch {
    return; // symlink creation needs privileges on Windows; skip when unavailable
  }
  assert.throws(() => readDocument(store, 'p', root, emptyMemory()), /symbolic link/);
});

test('Memory ignores native instruction files and refuses hard links',()=>{
 const {store,root}=setup(true);
 const rules=path.join(root!,'AGENTS.md');
 fs.writeFileSync(rules,'Local scope.');
 fs.linkSync(rules,path.join(root!,MD_FILENAME));
 assert.throws(()=>readDocument(store,'p',root,emptyMemory()),/regular/);
 assert.equal(fs.readFileSync(rules,'utf8'),'Local scope.');
});

// --- Isolated-workspace writes (MADS-024) ---------------------------------------------------------------------------
// Each project keeps its own MADS.md (folder) or sqlite document (folderless). A save to one project's workspace never
// reads from, writes to, or shares revision/version state with another, and the atomic write leaves no stray files.

test('isolated writes: a completed overwrite keeps only a managed original and no staging files', () => {
  const { store, root } = setup(true);
  const legacy = emptyMemory();
  let rev = readDocument(store, 'p', root, legacy).revision;
  rev = saveDocument(store, 'p', root, legacy, 'owner', rev, 'one\n').revision;   // create
  rev = saveDocument(store, 'p', root, legacy, 'owner', rev, 'two\n').revision;
  assert.deepEqual(fs.readdirSync(root!).sort(), ['.studio-data', MD_FILENAME]);
  const recovery = path.join(root!, '.studio-data', 'instruction-recovery');
  assert.equal(fs.readFileSync(path.join(recovery, '.gitignore'), 'utf8'), '*\n');
  const versions = fs.readdirSync(recovery).filter(name => name !== '.gitignore');
  assert.equal(versions.length, 1);
  assert.match(versions[0], /\.original$/);
  assert.equal(fs.readFileSync(path.join(recovery, versions[0]), 'utf8'), 'one\n');
  assert.equal(fs.readFileSync(path.join(root!, MD_FILENAME), 'utf8'), 'two\n');
});

test('MADS-067: a handle opened before replacement can write after saving and the edit appears in history', () => {
  const { store, root } = setup(true);
  const file = path.join(root!, MD_FILENAME);
  const legacy = emptyMemory();
  fs.writeFileSync(file, 'Original\n');
  const expected = readDocument(store, 'p', root, legacy).revision;
  const outsider = fs.openSync(file, 'r+');
  try {
    saveDocument(store, 'p', root, legacy, 'owner', expected, 'Saved by MADS\n');
    fs.ftruncateSync(outsider, 0);
    fs.writeSync(outsider, 'After publication\n', 0);
  } finally { fs.closeSync(outsider); }
  assert.equal(fs.readFileSync(file, 'utf8'), 'Saved by MADS\n');
  assert.ok(readDocument(store, 'p', root, legacy).history.some(entry =>
    entry.by === 'Recovered project file' && entry.text === 'After publication\n'));
});

test('MADS-067: a failure before publication restores only when the destination is free', () => {
  for (const replaced of [false, true]) {
    const { store, root } = setup(true);
    const live = path.join(root!, MD_FILENAME);
    fs.writeFileSync(live, 'Original\n');
    const legacy = emptyMemory();
    const expected = readDocument(store, 'p', root, legacy).revision;
    const link = fs.linkSync;
    fs.linkSync = (from, to) => {
      if (to === live && String(from).endsWith('.tmp')) {
        if (replaced) fs.writeFileSync(live, 'Outside replacement\n', { flag: 'wx' });
        throw new Error('Publication failed');
      }
      link(from, to);
    };
    try {
      assert.throws(() => saveDocument(store, 'p', root, legacy, 'owner', expected, 'Draft\n'),
        replaced ? /displaced file was retained/ : /Publication failed/);
    } finally { fs.linkSync = link; }
    assert.equal(fs.readFileSync(live, 'utf8'), replaced ? 'Outside replacement\n' : 'Original\n');
    assert.ok(replaced ? readDocument(store, 'p', root, legacy).history.some(h => h.text === 'Original\n') :
      fs.lstatSync(live).nlink === 1);
  }
});

test('MADS-067: a linked recovery directory cannot move project files outside the root', () => {
  const { store, root, dir } = setup(true);
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root!, '.studio-data'), 'junction');
  const live = path.join(root!, MD_FILENAME);
  fs.writeFileSync(live, 'Original\n');
  const legacy = emptyMemory();
  const doc = readDocument(store, 'p', root, legacy);
  assert.equal(doc.text, 'Original\n');
  assert.throws(() => saveDocument(store, 'p', root, legacy, 'owner', doc.revision, 'Draft\n'), /recovery folder/);
  assert.equal(fs.readFileSync(live, 'utf8'), 'Original\n');
  assert.deepEqual(fs.readdirSync(outside), []);
});

// Providers with shared memory access can request bounded sections through the broker.
// These tests cover section selection and pagination. The integration tests cover grants and revisions.

test('project memory reader: a named heading returns only that section (case-insensitive) up to the next heading', () => {
  const text = '# Project memory\n\n## Team guidance\nBe concise. American spelling.\n\n## Notes\nUnrelated.\n';
  const sec = memorySection(text, 'team guidance');
  assert.match(sec, /## Team guidance/);
  assert.match(sec, /Be concise/);
  assert.doesNotMatch(sec, /Unrelated/);   // the Notes section is not leaked
});

test('project memory reader: a long section is paginated with a resumable continues marker', () => {
  const big = '## Big\n' + 'x'.repeat(13000) + '\n';
  const first = memorySection(big, 'Big', 0);
  assert.ok(first.includes('[Continues at offset 12000]'));
  assert.equal(first.length, 12000 + '\n[Continues at offset 12000]'.length);
  const second = memorySection(big, 'Big', 12000);
  assert.doesNotMatch(second, /Continues at offset/);   // the tail fits, so no further marker
  // The two slices reconstruct the whole section exactly.
  const whole = first.replace(/\n\[Continues at offset 12000\]$/, '') + second;
  assert.equal(whole, '## Big\n' + 'x'.repeat(13000) + '\n');
});
