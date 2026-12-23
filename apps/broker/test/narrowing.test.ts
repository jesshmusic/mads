import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeCommandPrefix } from '../src/config.ts';

test('claudeCommands: the deny list guards a config an agent could edit; an owner-only file may list any plain command', () => {
  assert.equal(safeCommandPrefix('git commit'), false);
  assert.equal(safeCommandPrefix('git commit', true), true);
  assert.equal(safeCommandPrefix('node build.mjs && rm x', true), false, 'the shape check always applies (no shell operators)');
});

