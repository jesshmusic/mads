const test = require('node:test');
const assert = require('node:assert/strict');
const {feedbackText} = require('./src/feedback.ts');

// Each fixture pairs the raw text with the sensitive fragments that must not survive in the output.
const SECRETS = [
  ['sk-ant-api03-ABCDEFGHIJKLMNOP', ['sk-ant-api03', 'ABCDEFGHIJKLMNOP']],
  ['ghp_0123456789abcdefghijABCDEFGHIJ', ['ghp_', '0123456789']],
  ['Authorization: Bearer abc.def.ghijklmnop', ['abc.def.ghijklmnop']],
  ['password="hunter two spaces"', ['hunter two spaces']],
  ['{"api_key": "plainSecretValue123456"}', ['plainSecretValue123456']],
];

test('secrets are fully removed from both kind and description', () => {
  for (const [raw, fragments] of SECRETS) {
    for (const field of ['desc', 'kind']) {
      const out = field === 'desc'
        ? feedbackText('bug', `Saw this: ${raw}`)
        : feedbackText(raw, 'ok');
      assert.ok(/\[redacted\]/.test(out), `expected redaction (${field}) for: ${raw}`);
      for (const frag of fragments) {
        assert.ok(!out.includes(frag), `leaked "${frag}" (${field}) from: ${raw}\n${out}`);
      }
    }
  }
});

test('emails, URLs and local paths are removed', () => {
  const out = feedbackText('bug', 'Mail sam@example.com or visit https://evil.test/x?t=secret');
  assert.ok(!out.includes('gmail.com') && !out.includes('evil.test') && !out.includes('t=secret'));

  const win = feedbackText('bug', 'See C:\\Users\\Sam and Riley\\log.txt here');
  assert.ok(!win.includes('C:\\Users') && !win.includes('Riley') && !win.includes('log.txt') && win.includes('here'));

  const nix = feedbackText('bug', 'Crash in /home/sam/app/main.ts here');
  assert.ok(!nix.includes('/home/sam') && nix.includes('here'));

  // A path inside an assignment: the assignment rule must not strip the drive prefix and leak the rest.
  const inAssign = feedbackText('bug', 'password=C:\\Users\\Casey Doe\\log.txt');
  assert.ok(!inAssign.includes('Casey') && !inAssign.includes('Doe') && !inAssign.includes('log.txt'));
});

test('injected diagnostics values never reach the output', () => {
  const bad = feedbackText('bug', 'd', {
    version: 'sk-ant-leakedkeyvalue000000',
    agent: 'evil; rm -rf /',
    status: 'C:\\Users\\sam\\secret',
  });
  assert.ok(!bad.includes('leakedkey') && !bad.includes('rm -rf') && !bad.includes('Users'));
});
