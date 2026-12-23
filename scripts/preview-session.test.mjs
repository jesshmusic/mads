import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {mockupPng} from './preview-session.mjs';

test('the preview mockup is a valid PNG of the requested size', () => {
  const png=mockupPng(40,24);
  assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10]);
  assert.equal(png.readUInt32BE(16),40);assert.equal(png.readUInt32BE(20),24);
  const idat=png.indexOf('IDAT');
  const raw=zlib.inflateSync(png.subarray(idat+4,idat+4+png.readUInt32BE(idat-4)));
  assert.equal(raw.length,24*(1+40*3));
});
