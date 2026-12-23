const test = require('node:test');
const assert = require('node:assert/strict');
const {resolveMentions} = require('./src/recipients.ts');

test("owner's three cases: no mention or an incomplete one goes to the lead; complete mentions go to those agents", () => {
  const a=['claude','codex','gpt'];
  assert.equal(resolveMentions('Fix the parser',a,a),null);                       // 1: no mention -> lead
  assert.deepEqual(resolveMentions('@Codex fix the parser',a,a).recipients,['codex']);   // 2: complete mention
  assert.deepEqual(resolveMentions('@Claude @GPT look',a,a).recipients,['claude','gpt']);
  assert.equal(resolveMentions('@Cod fix the parser',a,a),null);                  // 3: incomplete -> lead
  assert.equal(resolveMentions('@Copilot review this',['claude','codex'],['claude','codex'],['claude','codex','copilot']),null);   // off here -> lead
  assert.equal(resolveMentions('@codex please',['claude'],['claude']),null);      // not in this session -> lead
  assert.deepEqual(resolveMentions('@Claude @Codex',['claude'],['claude']).recipients,['claude']);   // the complete one counts
});
test('all targets only connected agents with access', () => {
  assert.deepEqual(resolveMentions('@all',['claude','gpt'],['claude','codex']).recipients,['claude']);
  assert.equal(resolveMentions('@all',[],[]),null);   // nobody to send to: the lead
});
test('literal quotes, code and escaped mentions stay out of the recipient list', () => {
  const a=['claude','codex'], v=['claude','codex'];
  assert.deepEqual(resolveMentions('> @Codex said this\n@Claude fix it',a,v).recipients,['claude']);
  assert.equal(resolveMentions('\x60example @Claude\x60 and \\@Codex',a,v),null);
  assert.equal(resolveMentions('~~~ts\n@Codex\n~~~\n> @Claude',a,v),null);
  assert.deepEqual(resolveMentions('*Sent through the MADS connector.*\n@Codex take this',a,v).recipients,['codex']);
  assert.deepEqual(resolveMentions('@Claude then check @Codex later',a,v).recipients,['claude','codex']);
});

