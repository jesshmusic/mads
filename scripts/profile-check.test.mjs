import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../apps/broker/src/store.ts';
import {compare,compareStartup,inspect,idle,verify} from './profile-check.mjs';
import {mirror} from './verified-copy.mjs';

test('Startup verification accepts confirmed process cleanup and rejects rewritten history', () => {
  const original = new Store(':memory:'), started = new Store(':memory:');
  try {
    for (const store of [original, started]) {
      store.ensureProject('p','Project');
      store.run("INSERT INTO runs(id,conversation_id,agent,status,input_message_id,output_message_id,mode,created_at) VALUES ('r','c','claude','cancel_uncertain','q','a','direct','now')");
      store.run("INSERT INTO events(conversation_id,run_id,type,payload,created_at) VALUES ('c','r','existing','{}','now')");
      store.setSetting('runProcs:r','[]');
      store.setSetting('ownerQueue','[]');
    }
    const columns = Object.fromEntries(['runs','events','conversations'].map(table =>
      [table, original.db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name)]));
    const before = {columns, counts:{runs:1,events:1,messages:1,conversations:0}, hashes:{messages:'unchanged'}, schema:1};
    const after = {...before, counts:{...before.counts,events:2,conversations:1}};
    started.run("UPDATE runs SET status='interrupted',error=' · provider processes confirmed stopped' WHERE id='r'");
    started.run("DELETE FROM settings WHERE key='runProcs:r'");
    started.setSetting('brokers','[]');
    started.run("INSERT INTO conversations(id,project_id,title,created_at) VALUES ('new','p','New conversation','now')");
    started.setSetting('teamDefault:new','on');
    started.run("INSERT INTO events(conversation_id,run_id,type,payload,created_at) VALUES ('c','r','run.interrupted',?,'now')",
      JSON.stringify({runId:'r',messageId:'a',status:'interrupted',reason:'provider processes confirmed stopped'}));
    const compare = () => compareStartup(before, after, original.db, started.db);
    compare();
    started.setSetting('ownerQueue','[{}]');
    assert.throws(compare, /Unexpected settings/);
    started.setSetting('ownerQueue','[]');
    started.run("UPDATE events SET payload='changed' WHERE type='existing'");
    assert.throws(compare, /Existing event history changed/);
  } finally {original.db.close();started.db.close()}
});
