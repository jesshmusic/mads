// Deterministic tests for the Work folder bridge. The "responses" here are test fixtures written by this test,
// never presented as ChatGPT output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { publishRequest, scanResponse, checkName, containedPath, sha256, evidenceRefusal } from '../src/handoff.ts';
import { tempDir } from './helpers/tmp.ts';

function tmp() { return tempDir('mas-test-'); }

async function setup(id = 'MAS-TEST-R001') {
  const root = tmp(); const proj = path.join(root, 'proj'); fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const pub = await publishRequest({ exchangeId: id, handoffRoot: path.join(root, 'handoff'), title: 'T', conversationMarkdown: '# c',
    questions: ['Is it sound?'], evidence: [{ rel: 'shot.png', bytes: fs.readFileSync(path.join(proj, 'shot.png')) }], projectName: 'P' });
  return { root, pub, imports: path.join(root, 'imports'), id };
}
// A complete fixture response by default: the three contract files (answering the request's one question), all declared.
function respond(dir: string, id: string, sha: string, extra: Record<string, string> = {}, ready: object = {}) {
  const base: Record<string, string> = { 'READ_FIRST.md': `# ${id}\nverdict`, 'REVIEW_FINDINGS.md': 'fixture findings', 'ANSWERS.md': `## ${id}-Q01\nfixture answers` };
  for (const [k, v] of Object.entries(base)) if (!(k in extra)) fs.writeFileSync(path.join(dir, k), v);
  for (const [k, v] of Object.entries(extra)) { fs.mkdirSync(path.dirname(path.join(dir, k)), { recursive: true }); fs.writeFileSync(path.join(dir, k), v); }
  fs.writeFileSync(path.join(dir, 'RESPONSE_READY.json'), JSON.stringify({ exchangeId: id, requestManifestSha256: sha, status: 'complete', files: [...new Set([...Object.keys(base), ...Object.keys(extra)])], ...ready }));
}

test('publish is atomic and complete', async () => {
  const { pub } = await setup();
  const names = fs.readdirSync(pub.requestDir).sort();
  assert.deepEqual(names, ['CONVERSATION.md', 'READ_FIRST.md', 'REQUEST_MANIFEST.json', 'evidence']);
  const ready = JSON.parse(fs.readFileSync(path.join(pub.folder, 'READY.json'), 'utf8'));
  assert.equal(ready.requestManifestSha256, sha256(fs.readFileSync(path.join(pub.requestDir, 'REQUEST_MANIFEST.json'))));
  assert.ok(!fs.readdirSync(pub.folder).some(n => n.startsWith('.request-staging')));
  await assert.rejects(publishRequest({ exchangeId: 'MAS-TEST-R001', handoffRoot: path.dirname(pub.folder), title: 'x', conversationMarkdown: '', questions: [], evidence: [], projectName: 'P' }), /already exists/);
});

test('valid response imports once; duplicate is a no-op; different second response is refused', async () => {
  const { pub, imports, id } = await setup();
  respond(pub.responseDir, id, pub.requestSha, { 'ANSWERS.md': 'a', 'attachments/fig.png': 'png' });
  const r = await scanResponse({ exchangeId: id, responseDir: pub.responseDir, expectedRequestSha: pub.requestSha, importsRoot: imports });
  assert.equal(r.status, 'imported', r.detail);
  assert.equal(r.files!.length, 4);
  assert.match(r.readFirst!, /verdict[\s\S]*fixture findings[\s\S]*File: ANSWERS\.md/, 'chat body carries all three contract files');
  for (const f of r.files!) assert.equal(sha256(fs.readFileSync(f.storedAt)), f.sha256);
  const again = await scanResponse({ exchangeId: id, responseDir: pub.responseDir, expectedRequestSha: pub.requestSha, importsRoot: imports, previousResponseSha: r.responseSha });
  assert.equal(again.status, 'duplicate');
  fs.writeFileSync(path.join(pub.responseDir, 'ANSWERS.md'), 'changed');
  const diff = await scanResponse({ exchangeId: id, responseDir: pub.responseDir, expectedRequestSha: pub.requestSha, importsRoot: imports, previousResponseSha: r.responseSha });
  assert.equal(diff.status, 'rejected'); assert.match(diff.detail, /a different response \(digest [0-9a-f]{12}…\) is in the folder; the imported one is kept/); assert.match(diff.candidateSha!, /^[0-9a-f]{64}$/);
});

const rejects: [string, (d: string, id: string, sha: string) => void, RegExp][] = [
  ['stale request digest', (d, id) => respond(d, id, 'f'.repeat(64)), /stale or mismatched/],
  ['executable type', (d, id, sha) => respond(d, id, sha, { 'run.ps1': 'x' }), /file type not allowed/],
  ['declared hash mismatch', (d, id, sha) => respond(d, id, sha, { 'ANSWERS.md': 'a' }, { files: ['READ_FIRST.md', 'REVIEW_FINDINGS.md', { path: 'ANSWERS.md', sha256: '0'.repeat(64) }] }), /hash mismatch/],
  ['undeclared extra file', (d, id, sha) => respond(d, id, sha, { 'NOTES.md': 'x' }, { files: ['READ_FIRST.md', 'REVIEW_FINDINGS.md', 'ANSWERS.md'] }), /not declared.*NOTES\.md/],
];
for (const [name, make, re] of rejects) {
  test(`rejects: ${name}`, async () => {
    const { pub, imports, id } = await setup();
    make(pub.responseDir, id, pub.requestSha);
    const r = await scanResponse({ exchangeId: id, responseDir: pub.responseDir, expectedRequestSha: pub.requestSha, importsRoot: imports });
    assert.equal(r.status, 'rejected'); assert.match(r.detail, re);
    assert.ok(!fs.existsSync(path.join(imports, id)), 'nothing imported');
  });
}

test('rejects a junction/symlink planted in the response folder', async () => {
  const { pub, imports, id, root } = await setup();
  const outside = path.join(root, 'secret'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'x.md'), 'secret');
  fs.symlinkSync(outside, path.join(pub.responseDir, 'attachments'), process.platform === 'win32' ? 'junction' : 'dir');
  respond(pub.responseDir, id, pub.requestSha);
  const r = await scanResponse({ exchangeId: id, responseDir: pub.responseDir, expectedRequestSha: pub.requestSha, importsRoot: imports });
  assert.equal(r.status, 'rejected'); assert.match(r.detail, /link or junction/);
});

test('rejects a hard-linked file', async () => {
  const { pub, imports, id, root } = await setup();
  const outside = path.join(root, 'outside.md'); fs.writeFileSync(outside, 'secret');
  fs.linkSync(outside, path.join(pub.responseDir, 'ANSWERS.md'));
  respond(pub.responseDir, id, pub.requestSha);
  const r = await scanResponse({ exchangeId: id, responseDir: pub.responseDir, expectedRequestSha: pub.requestSha, importsRoot: imports });
  assert.equal(r.status, 'rejected'); assert.match(r.detail, /hard-linked/);
});

test('name and containment checks', async () => {
  for (const bad of ['..', 'a:b.md', 'CON', 'nul.txt', 'x.md.', 'x ', 'PROGRA~1', '.hidden', 'é.md']) assert.throws(() => checkName(bad), Error, bad);
  for (const ok of ['READ_FIRST.md', 'fig 1.png', 'a_b-c.json']) assert.doesNotThrow(() => checkName(ok));
  const root = tmp(); fs.mkdirSync(path.join(root, 'd')); fs.writeFileSync(path.join(root, 'd', 'f.txt'), 'x');
  await assert.rejects(containedPath(root, '../x'), /traversal/);
  await assert.rejects(containedPath(root, path.resolve('/etc/passwd')), /absolute/);
  assert.equal(await containedPath(root, 'd/f.txt'), path.join(fs.realpathSync.native(root), 'd', 'f.txt'));
});

test('a configured handoff folder may not expose the Studio data directory or be the project root', async () => {
  const { handoffRootFor } = await import('../src/config.ts');
  const root = fs.realpathSync.native(tmp()); const data = path.join(root, 'proj', '.studio-data'); fs.mkdirSync(data, { recursive: true });
  const p = (handoffDir?: string) => ({ id: 'p', name: 'P', root: path.join(root, 'proj'), exchangePrefix: 'PP', handoffDir });
  assert.equal(handoffRootFor(p(), data), path.join(data, 'handoff'));
  assert.equal(handoffRootFor(p('exchanges/studio'), data), path.join(root, 'proj', 'exchanges', 'studio'));
  assert.equal(handoffRootFor(p(path.join(root, 'shared')), data), path.join(root, 'shared'));
  assert.throws(() => handoffRootFor(p('.'), data), /contains the Studio data directory|not the project root/);
  assert.throws(() => handoffRootFor(p(root), data), /contains the Studio data directory/);
  assert.throws(() => handoffRootFor(p('.studio-data/other'), data), /not under its handoff folder/);
});

// ---- MAS-ARCH-R001 F02/F04 ----
const scan = (x: Awaited<ReturnType<typeof setup>>, more: object = {}) => scanResponse({ exchangeId: x.id, responseDir: x.pub.responseDir,
  expectedRequestSha: x.pub.requestSha, importsRoot: x.imports, requestDir: x.pub.requestDir, ...more });

for (const [name, tamper] of [
  ['a modified request file', (d: string) => fs.appendFileSync(path.join(d, 'CONVERSATION.md'), 'x')],
  ['an added request file', (d: string) => fs.writeFileSync(path.join(d, 'evidence', 'new.md'), 'x')],
] as [string, (d: string) => void][]) {
  test(`import refuses a request changed after publication: ${name}`, async () => {
    const x = await setup();
    respond(x.pub.responseDir, x.id, x.pub.requestSha);
    tamper(x.pub.requestDir);
    const r = await scan(x);
    assert.equal(r.status, 'rejected'); assert.match(r.detail, /request changed after publication/);
  });
}

test('a different second response is imported only when the owner accepted that exact digest', async () => {
  const x = await setup();
  respond(x.pub.responseDir, x.id, x.pub.requestSha);
  const first = await scan(x);
  fs.writeFileSync(path.join(x.pub.responseDir, 'REVIEW_FINDINGS.md'), 'revised findings');
  const refused = await scan(x, { previousResponseSha: first.responseSha });
  assert.equal(refused.status, 'rejected'); assert.match(refused.detail, /accept this revised response/);
  const wrong = await scan(x, { previousResponseSha: first.responseSha, acceptRevisionSha: 'a'.repeat(64) });
  assert.equal(wrong.status, 'rejected', 'a different digest than the one accepted is not imported');
  fs.writeFileSync(path.join(x.pub.responseDir, 'REVIEW_FINDINGS.md'), 'revised findings');   // unchanged candidate
  const rev = await scan(x, { previousResponseSha: first.responseSha, acceptRevisionSha: refused.candidateSha });
  assert.equal(rev.status, 'imported', rev.detail); assert.equal(rev.supersedes, first.responseSha); assert.equal(rev.responseSha, refused.candidateSha);
});

test('a previewed package is published byte for byte, or not at all', async () => {
  const { buildRequest, savePackage, loadPackage, writeRequest } = await import('../src/handoff.ts');
  const root = tmp(); const proj = path.join(root, 'proj'); fs.mkdirSync(proj); fs.writeFileSync(path.join(proj, 'a.md'), 'original');
  const pkg = await buildRequest({ exchangeId: 'MAS-TEST-R010', handoffRoot: path.join(root, 'h'), title: 'T', conversationMarkdown: '# c', questions: ['q'],
    evidence: [{ rel: 'a.md', bytes: fs.readFileSync(path.join(proj, 'a.md')) }], projectName: 'P' });
  const pv = path.join(root, 'preview'); await savePackage(pv, pkg);
  fs.writeFileSync(path.join(proj, 'a.md'), 'changed after preview');   // the source changing later does not matter
  const pub = await writeRequest(path.join(root, 'h'), await loadPackage(pv, pkg.requestSha));
  assert.equal(fs.readFileSync(path.join(pub.requestDir, 'evidence', 'a.md'), 'utf8'), 'original');
  assert.equal(pub.requestSha, pkg.requestSha);
  fs.writeFileSync(path.join(pv, 'evidence', 'a.md'), 'tampered');
  await assert.rejects(loadPackage(pv, pkg.requestSha), /stored preview file changed/);
  await assert.rejects(loadPackage(pv, 'b'.repeat(64)), /does not match the approved digest/);
});

test('evidence refusal: private locations and secret files never leave the machine', () => {
  for (const bad of ['.studio-data/studio.db', '.git/config', 'sub/.git/HEAD', 'node_modules/x/index.js', '.env', '.env.local', 'cfg/auth.json',
    'keys/server.pem', 'id_ed25519', 'C:\\Users\\x\\.ssh\\config', '.codex/auth.json', 'credentials.json', 'credentials-backup.json', 'aws_credentials', 'client_secret.json'])
    assert.ok(evidenceRefusal(bad), bad);
  for (const ok of ['docs/review/a.md', 'apps/broker/src/core.ts', 'environment.md', 'docs/keys.md']) assert.equal(evidenceRefusal(ok), undefined, ok);
});

test('B: evidence is captured from an anchored root; changes, links, hard links, wrong spelling and a moved root are refused', async () => {
  const { anchorRoot, captureEvidence } = await import('../src/handoff.ts');
  const root = tmp(); const proj = path.join(root, 'proj'); fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'docs', 'a.md'), 'approved');
  const anchor = anchorRoot(proj);
  assert.equal(typeof anchor.ino, 'bigint');
  // A stable file is captured as bytes, with its canonical relative path.
  const v = await captureEvidence(anchor, 'docs/a.md');
  assert.equal(v.bytes.toString(), 'approved'); assert.equal(v.rel, 'docs/a.md');
  // Not a file, outside, traversal, absolute, missing.
  await assert.rejects(captureEvidence(anchor, 'docs'), /not a regular file/);
  await assert.rejects(captureEvidence(anchor, '../x'), /traversal/);
  await assert.rejects(captureEvidence(anchor, path.join(root, 'x')), /absolute/);
  await assert.rejects(captureEvidence(anchor, 'docs/none.md'), /not found/);
  // Size limit: exactly at the limit passes, one byte over is refused.
  fs.writeFileSync(path.join(proj, 'docs', 'b.md'), 'x'.repeat(10));
  assert.equal((await captureEvidence(anchor, 'docs/b.md', 10)).bytes.length, 10);
  await assert.rejects(captureEvidence(anchor, 'docs/b.md', 9), /too large/);
  // A hard-linked file is refused.
  fs.linkSync(path.join(proj, 'docs', 'b.md'), path.join(proj, 'docs', 'b2.md'));
  await assert.rejects(captureEvidence(anchor, 'docs/b2.md'), /hard-linked/);
  // A link or junction anywhere on the path is refused.
  fs.mkdirSync(path.join(root, 'outside')); fs.writeFileSync(path.join(root, 'outside', 'a.md'), 'secret');
  fs.symlinkSync(path.join(root, 'outside'), path.join(proj, 'j'), 'junction');
  await assert.rejects(captureEvidence(anchor, 'j/a.md'), /link or junction/);
  // Wrong case on a case-insensitive file system: refused, with the exact spelling to use.
  if (process.platform === 'win32') await assert.rejects(captureEvidence(anchor, 'DOCS/a.md'), /canonical spelling.*docs\/a\.md/);
  // The project root swapped for another folder: every capture stops until it is re-approved.
  fs.renameSync(proj, path.join(root, 'proj-old')); fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'docs', 'a.md'), 'other');
  await assert.rejects(captureEvidence(anchor, 'docs/a.md'), /project folder changed/);
});

test('B: a change at any stage of a capture discards the whole capture (deterministic pauses)', async () => {
  const { anchorRoot, captureEvidence } = await import('../src/handoff.ts');
  const fresh = () => {
    const root = tmp(); const proj = path.join(root, 'proj'); fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'docs', 'a.md'), 'approved'); return { root, proj, anchor: anchorRoot(proj) };
  };
  const swapParent = (root: string, proj: string) => {   // the folder is replaced by another holding a same-named file
    fs.renameSync(path.join(proj, 'docs'), path.join(root, 'docs-old' + Math.random()));
    fs.mkdirSync(path.join(proj, 'docs')); fs.writeFileSync(path.join(proj, 'docs', 'a.md'), 'attacker');
  };
  for (const stage of ['validated', 'opened', 'read'] as const) {
    const a = fresh();
    await assert.rejects(captureEvidence(a.anchor, 'docs/a.md', undefined, async s => { if (s === stage) swapParent(a.root, a.proj); }), /changed/, `parent swap at ${stage}`);
    const b = fresh();
    await assert.rejects(captureEvidence(b.anchor, 'docs/a.md', undefined, async s => { if (s === stage) fs.appendFileSync(path.join(b.proj, 'docs', 'a.md'), '!'); }), /changed|short read/, `in-place edit at ${stage}`);
  }
});
