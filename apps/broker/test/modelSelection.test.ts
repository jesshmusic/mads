import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyModelEdits, keepMineModelEdit, queueModelEdit, recoverFailedModelSave, settleModelEdits, type ModelEdit } from '../src/modelResolve.ts';

// Round 5 (Codex msg 127): reconciliation state space. One draft field A is edited twice (the second edit while the
// first save is in flight), another window may change A and always changes field B, and the save succeeds or fails
// (then is retried). Conflicts are resolved with Keep mine or Use theirs. Uses the same helpers as the editor.
test('repro round 5: the owner\'s latest choice survives overlapping saves, resets, conflicts and failed saves', () => {
  type V = string | null;
  const A = { cap: 'implementation', agent: 'codex', field: 'effort' as const };
  const B = { cap: 'review', agent: 'codex', field: 'effort' as const };
  const get = (m: any, c: typeof A | typeof B): V => m[c.cap]?.[c.agent]?.[c.field] ?? null;
  const put = (m: any, c: typeof A | typeof B, v: V) => applyModelEdits(m, [{ ...c, value: v, expected: null }], false).merged;
  const same = (a: any, b: any) => a.cap === b.cap && a.agent === b.agent && a.field === b.field;
  let cases = 0;
  for (const v0 of [null, 'low'] as V[]) for (const a1 of [null, 'low', 'high'] as V[]) for (const a2 of [null, 'low', 'high', 'medium'] as V[])
  for (const w of [undefined, null, 'low', 'medium'] as (V | undefined)[]) for (const fail of [false, true]) for (const theirs of [false, true]) {
    if (a1 === v0) continue;
    const label = JSON.stringify({ v0, a1, a2, w, fail, theirs });
    let server = put(put({}, A, v0), B, 'low');
    const base = server;
    let edits = queueModelEdit([], [], base, A, a1);
    const inflight = edits;
    edits = queueModelEdit(edits, inflight, base, A, a2);                       // second edit during the save
    server = put(server, B, 'high');                                            // other window, unrelated field
    if (w !== undefined) server = put(server, A, w);                            // other window, same field
    let conflicts: ReturnType<typeof settleModelEdits>['conflicts'] = [];
    let raised = 0;
    const send = (sent: ModelEdit[]) => {
      const r = applyModelEdits(server, sent); server = r.merged;
      const s = settleModelEdits(edits, sent, r.conflicts);
      edits = s.edits; raised += s.conflicts.length;
      conflicts = [...conflicts.filter(c => !s.conflicts.some(x => same(x, c))), ...s.conflicts];
    };
    if (fail) edits = recoverFailedModelSave(edits); else send(inflight);       // failure leaves the server unchanged
    for (let i = 0; i < 6 && (edits.length || conflicts.length); i++) {
      if (edits.length) send(edits);                                            // retry / follow-up save
      else { const c = conflicts.shift()!; if (!theirs) edits = keepMineModelEdit(edits, c); }
    }
    assert.equal(edits.length + conflicts.length, 0, label + ' settles');
    assert.equal(get(server, B), 'high', label + ' keeps the other window\'s unrelated change');
    const concurrent = w !== undefined && w !== v0;
    if (!concurrent) assert.equal(raised, 0, label + ' raises no conflict without a concurrent change');
    if (concurrent && a2 !== w && (fail || a1 !== w)) assert.ok(raised > 0, label + ' asks instead of overwriting the other window');
    assert.equal(get(server, A), raised && theirs ? w : a2, label + ' ends on the owner\'s latest choice');
    cases++;
  }
  assert.equal(cases, 256);
});
