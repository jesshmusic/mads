// The delivery preview uses the same extraction and clipping as a real turn and reports what is and is not sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.ts';
import { Broker } from './helpers/appBroker.ts';
import { guidancePreview } from '../src/guidancePreview.ts';
import { FACTORY_MADS_MD } from '../src/defaultGuidance.ts';
import { GUIDANCE_LIMIT } from '../src/projectMemory.ts';
import { setAccess } from '../src/privacy.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

function setup() {
  const dir = tempDir('mas-preview-');
  const store = closeLater(new Store(path.join(dir, 'studio.db')));
  const broker = new Broker(store, { projects: [] as any[] } as any, { claude: { agent: 'claude' }, codex: { agent: 'codex' }, gpt: { agent: 'gpt' } } as any, { handoff: path.join(dir, 'handoff'), imports: path.join(dir, 'imports') }, () => {}, () => {});
  broker.configDir = dir;
  return { broker, dir };
}
const grant = (b: Broker, id: string, agent: string, files = true) => setAccess(b, id, { agent, enabled: true, share: true, files, web: false });

test('preview: the guidance shown is what a real turn carries, for each reader', () => {
  const { broker } = setup();
  const { id } = broker.addProject('Notes', '', true);
  for (const a of ['claude', 'gpt']) grant(broker, id, a);
  for (const agent of ['claude', 'gpt']) {
    const p = guidancePreview(broker, id, agent);
    assert.equal(p.state, 'delivered');
    assert.equal(p.reader, agent === 'gpt' ? 'tool' : 'none');
    assert.ok(p.sent.includes('### Collaboration') && p.sent.includes('### Communication'));
    assert.ok(broker.memoryContext(agent, broker.project(id), 'hi', false).instructions.includes(p.sent));
    assert.equal(p.source.folderless, true);
    assert.equal(p.source.file, null);
  }
});

test('preview: over the limit reports the cut and how the rest can be read', () => {
  const { broker, dir } = setup();
  const folder = path.join(dir, 'proj'); fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'MADS.md'), '## Team guidance\n' + 'x'.repeat(GUIDANCE_LIMIT + 50) + '\n## Notes\nN\n');
  const { id } = broker.addProject('Proj', folder, false);
  grant(broker, id, 'claude');
  const p = guidancePreview(broker, id, 'claude');
  assert.equal(p.cut, true);
  assert.equal(p.sent.length, GUIDANCE_LIMIT);
  assert.equal(p.omitted, 50);
  assert.equal(p.reader, 'file');
  assert.equal(p.source.file, path.join(fs.realpathSync.native(folder), 'MADS.md'));
  assert.match(p.reason, /first 8,192/);
  const folderless = broker.addProject('Plain', '', true, 'none');
  grant(broker, folderless.id, 'claude');
  broker.ownerDocument(folderless.id, { text: '## Team guidance\n' + 'y'.repeat(GUIDANCE_LIMIT + 5), expected: broker.projectDocument(folderless.id).revision });
  assert.match(guidancePreview(broker, folderless.id, 'claude').reason, /no folder/);
});

test('preview: withheld, none and cleared states send and show nothing', () => {
  const { broker } = setup();
  const { id } = broker.addProject('Notes', '', true);
  const withheld = guidancePreview(broker, id, 'codex');
  assert.equal(withheld.state, 'withheld');
  assert.equal(withheld.sent, '');
  assert.equal(broker.memoryContext('codex', broker.project(id), 'hi', false).instructions, '');
  grant(broker, id, 'codex');
  assert.equal(guidancePreview(broker, id, 'codex').state, 'delivered');
  broker.ownerDocument(id, { text: '', expected: broker.projectDocument(id).revision });
  const none = guidancePreview(broker, id, 'codex');
  assert.equal(none.state, 'none');
  assert.equal(none.sent, '');
  assert.equal(broker.projectDocument(id).text, '', 'previewing never regenerates guidance');
  broker.ownerDocument(id, { text: '# T\n\n## Notes\nonly notes\n', expected: broker.projectDocument(id).revision });
  assert.equal(guidancePreview(broker, id, 'codex').state, 'none');
  assert.deepEqual(guidancePreview(broker, id, 'codex').headings, ['T', 'Notes']);
  assert.throws(() => guidancePreview(broker, id, 'nobody'));
  assert.ok(FACTORY_MADS_MD);
});
