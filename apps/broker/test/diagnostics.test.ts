import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from '../src/diagnostics.ts';

test('Failures distinguish recovery paths without reflecting provider text',()=>{
  for(const [error,category] of Object.entries({
    'authentication expired':'Authentication','usage limit reached':'Usage limit','unexpected reply':'Adapter error'
  })){
    const failure=diagnose(error+' private-example https://private-example.local');
    assert.equal(failure.category,category);
    assert.doesNotMatch(JSON.stringify(failure),/private-example/);
  }
});
