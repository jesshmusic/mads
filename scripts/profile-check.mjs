// Development replacement gate. All access to the actual Studio database is read-only.
import {DatabaseSync,backup} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const check=(ok,why)=>{if(!ok)throw Error(why)};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const digest=data=>createHash('sha256').update(data).digest('hex');
const quoted=name=>'"'+name.replaceAll('"','""')+'"';
// installedBuilds: MADS records each newly installed build at startup (MADS-069).
const excluded = ['installedBuilds','appPort','maintenance'];
// Each agent's last successful connection check, any agent (2026-12-16: Copilot's failed a rebuild).
// releaseSeen: a new version records at startup that its release notes were shown.
const volatile = /^(providerSuccess|releaseSeen):/;
// Settings the Local Agent removal migration (8803f71) deletes or adds on purpose.
const retired = /^(registeredAgents$|registeredReviewer:|registeredTeamLead:|itemReview:|historicalAgentName:)/;
export function inspect(db,profile,original=profile,prior) {
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  check(all('PRAGMA integrity_check').map(x=>x.integrity_check).join()==='ok','SQLite integrity failed');
  check(!all('PRAGMA foreign_key_check').length,'Foreign keys failed');
  const uid=all("SELECT value FROM settings WHERE key='profileUid'")[0]?.value;
  check(uid,'Profile identity missing');
  const cfg=path.join(profile,'studio.config.json');
  const projects=read(cfg).projects;
  const ids=all('SELECT id FROM projects ORDER BY id').map(p=>p.id);
  check(ids.length && projects.length===ids.length && ids.every(id=>projects.some(p=>p.id===id)),'Project configuration mismatch');
  const files={};
  for(const row of all('SELECT id,path,size FROM attachments')) {
    const rel=path.relative(original,row.path);
    check(rel.startsWith('attachments'+path.sep),'Attachment outside profile');
    const target=path.join(profile,rel);
    check(fs.statSync(target).size===row.size,'Attachment size mismatch');
    files[row.id]=digest(fs.readFileSync(target));
  }
  const counts={},hashes={},columns={};
  const tables=all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  for(const {name} of tables) {
    const t=quoted(name);
    counts[name]=all('SELECT count(*) n FROM '+t)[0].n;
    columns[name]=prior?.columns[name] ?? all('PRAGMA table_info('+t+')').map(c=>c.name);
    if(name==='schema_version')continue;
    const hash=createHash('sha256');
    for(const row of db.prepare('SELECT '+columns[name].map(quoted).join(',')+' FROM '+t+' ORDER BY rowid').iterate()){
      // The Work projection is derived state, rebuilt at startup from the real records (workflows.ts projectWork); only non-projection rows are data.
      if((name==='assignments' || name==='workflows') && row.source==='projection')continue;
      if(name==='settings' && (excluded.includes(row.key) || retired.test(row.key) || volatile.test(row.key)))continue;
      hash.update(JSON.stringify(row)+'\n');
    }
    hashes[name]=hash.digest('hex');
  }
  return {counts,hashes,columns,identity:digest(uid),projects:ids,attachments:files,config:digest(fs.readFileSync(cfg)),
    schema:all('select v from schema_version')[0].v,
    pending:all("SELECT count(*) n FROM messages WHERE json_extract(provenance,'$.submitRequest.status')='pending' OR json_extract(provenance,'$.accessRequest.status')='pending'")[0].n};
}
export function compare(before,after) {
  for(const field of ['identity','config','projects','attachments','pending'])
    check(JSON.stringify(before[field])===JSON.stringify(after[field]),field+' changed');
  for(const [table,hash] of Object.entries(before.hashes)){
    check(hash===after.hashes[table],'Existing records changed in '+table);
    if(table!=='settings')check(before.counts[table]===after.counts[table],'Count mismatch in '+table);
  }
  check(after.schema>=before.schema,'Database version regressed');
}
// Startup can record provider process evidence and reconcile old, uncertain runs.
export function compareStartup(previous, current, saved, live) {
  const allowed = new Set([...excluded, 'brokers', 'runProcs:broker']);
  const reconciled = new Map();
  const rows = (db, table, order) => db.prepare(
    'SELECT ' + previous.columns[table].map(quoted).join(',') + ' FROM ' + quoted(table) + ' ORDER BY ' + order
  ).iterate();
  const savedRuns = [...rows(saved, 'runs', 'rowid')];
  const liveRuns = [...rows(live, 'runs', 'rowid')];
  check(savedRuns.length === liveRuns.length, 'Run count changed during startup');
  for (let i = 0; i < savedRuns.length; i++) {
    const original = savedRuns[i], actual = liveRuns[i];
    if (JSON.stringify(original) === JSON.stringify(actual)) continue;
    const reason = 'provider processes confirmed stopped';
    const expected = {...original, status: 'interrupted', error: (original.error ?? '') + ' · ' + reason};
    check(original.status === 'cancel_uncertain' && JSON.stringify(actual) === JSON.stringify(expected),
      'Unexpected run change during startup');
    reconciled.set(actual.id, actual);
    allowed.add('runProcs:' + actual.id);
  }

  const savedEvents = rows(saved, 'events', 'seq');
  const liveEvents = rows(live, 'events', 'seq');
  for (const e of savedEvents) {
    check(JSON.stringify(liveEvents.next().value) === JSON.stringify(e), 'Existing event history changed');
  }
  for (const e of liveEvents) {
    const r = reconciled.get(e.run_id);
    const p = JSON.parse(e.payload);
    // Startup also holds a team route that was in flight when the data was copied (core.ts recover: active -> reconcile/held). It changes
    // that owner message's routing status and nothing else.
    if (e.type === 'message.updated' && ['owner', 'system'].includes(p.message?.sender) && ['reconcile', 'held', 'cancelled'].includes(JSON.parse(p.message.provenance ?? '{}').routing?.status)) continue;
    check(r && e.type === 'run.interrupted' && r.conversation_id === e.conversation_id
      && p.runId === r.id && p.messageId === r.output_message_id && p.status === 'interrupted'
      && p.reason === 'provider processes confirmed stopped', 'Unexpected event added during startup: '+e.type+' '+String(e.payload).slice(0,300));
    reconciled.delete(r.id);
  }
  check(!reconciled.size, 'Recovered run is missing its interruption event');

  // Opening the restored desktop can create a blank chat before verification finishes.
  const liveChats = rows(live, 'conversations', 'rowid');
  for (const chat of rows(saved, 'conversations', 'rowid')) {
    check(JSON.stringify(liveChats.next().value) === JSON.stringify(chat), 'Existing conversations changed');
  }
  for (const chat of liveChats) {
    check(chat.title === 'New conversation' &&
      !live.prepare('SELECT 1 FROM messages WHERE conversation_id=?').get(chat.id),
    'Unexpected conversation added during startup');
    const key = 'teamDefault:' + chat.id;
    const mode = live.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
    check(!saved.prepare('SELECT 1 FROM settings WHERE key=?').get(key) && (mode === undefined || mode === 'on'),
      'Unexpected default for a new conversation');
    allowed.add(key);
  }

  // Per-run process evidence may only be removed for a run just confirmed stopped.
  // Startup migrations: the Local Agent removal and the saved Claude model default (MADS-079).
  const migrated = key => retired.test(key) || volatile.test(key) || key === 'claudeModelDefaults' || key === 'installedBuilds';
  // MADS-079 follow-up (12-20): the one-time budget migration (core.ts raiseOldBudgets) moves old default budgets to the new defaults and drops per-project slot counts saved as the old default (2). The saved copy is
  // migrated here with the same rules, so any OTHER change to those settings is still caught.
  const raised = row => {
    if (row.key === 'budgetDefaults') return null;
    if (/^projectSlots:/.test(row.key) && row.value === '2') return null;
    if (row.key === 'teamDefaults' || row.key.startsWith('teamPolicy:')) {
      try { const o = JSON.parse(row.value); if (o && typeof o === 'object') {
        if (o.calls === 8) o.calls = 'default'; if (o.minutes === 30 || o.minutes === 240) o.minutes = 'default'; if (o.parallel === 1 || o.parallel === 2) o.parallel = 'default';
        return { key: row.key, value: JSON.stringify(o) }; } } catch { /* unparsable: compared as is */ }
    }
    return row;
  };
  const settings = (db, saved) => db.prepare('SELECT key,value FROM settings ORDER BY key').all().filter(row => !allowed.has(row.key) && !migrated(row.key)).map(row => saved ? raised(row) : row).filter(Boolean);
  for (const key of allowed) {
    if (key.startsWith('runProcs:') && key !== 'runProcs:broker')
      check(!live.prepare('SELECT 1 FROM settings WHERE key=?').get(key), 'Recovered run still has process evidence');
  }
  const savedSettings = settings(saved, true), liveSettings = settings(live, false).filter(row => row.key !== 'budgetDefaults');
  // A migrated live value is its default: compare it as 'default' only where the saved side was an old default.
  const norm = (row, other) => { if (!(row.key === 'teamDefaults' || row.key.startsWith('teamPolicy:'))) return row; try {
    const o = JSON.parse(row.value), q = other.find(r => r.key === row.key); const t = q && JSON.parse(q.value);
    for (const f of ['calls', 'minutes', 'parallel']) if (t && t[f] === 'default') o[f] = 'default';
    return { key: row.key, value: JSON.stringify(o) }; } catch { return row; } };
  check(JSON.stringify(savedSettings) === JSON.stringify(liveSettings.map(r => norm(r, savedSettings))), 'Unexpected settings change during startup');

  const counts = {...current.counts, events: previous.counts.events, conversations: previous.counts.conversations};
  const hashes = {...current.hashes, events: previous.hashes.events, conversations: previous.hashes.conversations,
    runs: previous.hashes.runs, settings: previous.hashes.settings};
  compare(previous, {...current, counts, hashes});
}
export function idle(db,recoverConversation){
  // The new broker keeps legacy route-change drafts parked until an explicit retry.
  // Only the specific interrupted read-only Send now request may survive a repair.
  const queue=JSON.parse(db.prepare("SELECT value FROM settings WHERE key='ownerQueue'").get()?.value??'[]');
  check(Array.isArray(queue),'Invalid owner queue');
  if(queue.length){
    const q=queue[0];
    const stalled=q?.reason==='Team route changed. Review and resend.';
    const recoverable=!!recoverConversation && queue.length===1 && q?.conv===recoverConversation && stalled &&
      !q.held && q.req?.client==='web-ui' && q.req.team && q.req.routing?.edit===false &&
      Array.isArray(q.interrupted) && q.interrupted.length && q.interrupted.every(id=>
        db.prepare("SELECT 1 FROM runs WHERE id=? AND conversation_id=? AND status='interrupted'").get(id,q.conv));
    check(recoverable,'MADS is busy. Check queued messages'+(stalled?' (route changed)':''));
  }
  for(const q of [
    "runs WHERE status IN ('queued','running','waiting_handoff')",
    "production_runs WHERE status IN ('RUNNING','WAITING_FOR_ALLOWANCE','PAUSED')",
    "job_runs WHERE status IN ('queued','running')",
    "exchanges WHERE status='publishing'",
    "messages WHERE json_extract(provenance,'$.submitRequest.status')='running'",
    "settings WHERE key LIKE 'workspace:%' AND json_extract(value,'$.status') IN ('creating','syncing')",
    "settings WHERE key IN ('handoffWaiting','turnsWaiting') AND json_array_length(value)>0"
  ]) check(!db.prepare('SELECT 1 FROM '+q+' LIMIT 1').get(),'MADS is busy. Check '+q.split(' ')[0]);
}
export async function verify(mode,profile,recovery,save,stage,recoverConversation){
  const db=new DatabaseSync(path.join(profile,'studio.db'),{readOnly:true});
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const previous=mode==='after'?read(path.join(save,'baseline.json')):undefined;
    const before=inspect(db,profile,profile,previous);
    const marker=read(path.join(recovery,'profile.json'));
    check(path.relative(marker.dir,profile)==='' && marker.uid && digest(marker.uid)===before.identity,'Recovery record mismatch');
    if(mode==='after') {
      const saved = new DatabaseSync(path.join(save,'snapshot.db'),{readOnly:true});
      try { compareStartup(previous, before, saved, db); } finally { saved.close(); }
      fs.writeFileSync(path.join(save,'after.json'),JSON.stringify(before,null,2),{flag:'wx'});
    } else {
      idle(db,recoverConversation);
      if(mode==='backup'){
        fs.writeFileSync(path.join(save,'baseline.json'),JSON.stringify(before,null,2),{flag:'wx'});
        const sqlite=path.join(save,'snapshot.db');
        check(!fs.existsSync(sqlite),'Snapshot already exists');
        await backup(db,sqlite);
        const copy=new DatabaseSync(sqlite,{readOnly:true});
        try {compare(before,inspect(copy,path.join(save,'profile'),profile))} finally {copy.close()}
        // Exercise the staged migration code against a third, disposable database.
        const file=path.join(save,'rehearsal.db');
        fs.copyFileSync(sqlite,file,fs.constants.COPYFILE_EXCL);
        const {Store,SCHEMA_VERSION}=await import(pathToFileURL(path.join(stage,'broker/apps/broker/src/store.ts')));
        const trial=new Store(file);
        try {
          const result=inspect(trial.db,path.join(save,'profile'),profile,before);
          compare(before,result);
          check(result.schema===SCHEMA_VERSION,'Migration did not reach the staged version');
        } finally {trial.db.close()}
      }
    }
    console.log(mode,'SQLite integrity OK, foreign keys OK, projects',before.projects,'counts',before.counts,'pending',before.pending);
  } finally {db.close()}
}
if(process.argv[1] && path.resolve(process.argv[1])===import.meta.filename)await verify(...process.argv.slice(2));
