// What's new: every version has notes, and skipped versions are shown together until dismissed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { currentRelease, markReleaseSeen, releases, releaseState } from '../src/release.ts';
import { tempDir, closeLater } from './helpers/tmp.ts';

test('the version in package.json has release notes, listed first', () => {
  const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  assert.equal(releases[0].version, version, 'add an entry to release.ts with every version bump');
  assert.equal(new Set(releases.map(r => r.version)).size, releases.length, 'one entry per version');
  for (const r of releases) assert.ok(r.notes.length && r.notes.every(n => n.title && n.detail), r.version);
  assert.deepEqual(currentRelease, releases[0]);
});

test('versions skipped since the last start are all new, and one dismissal clears them', () => {
  const store = closeLater(new Store(path.join(tempDir('mas-release-'), 'studio.db')));
  const all = ['1.0.2', '1.0.1', '1.0.0'].map(version => ({ version, notes: [{ title: version, detail: 'Change.' }] }));
  markReleaseSeen(store, all.slice(2));
  const before = releaseState(store, all[0], all);
  assert.equal(before.unseen, true);
  assert.deepEqual(before.history.map(r => r.unseen), [true, true, false]);
  markReleaseSeen(store, all);
  const after = releaseState(store, all[0], all);
  assert.equal(after.unseen, false);
  assert.ok(after.history.every(r => !r.unseen));
  assert.equal(releaseState(store, { version: '1.0.3', notes: [] }, all).unseen, false, 'a version without notes opens nothing');
});
