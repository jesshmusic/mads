import type { Broker } from './core.ts';
import { BadRequest, type AgentId } from './contracts.ts';
import { saveConfig, type ProjectConfig } from './config.ts';
import fs from 'node:fs';
import path from 'node:path';

export const providers = ['claude','codex','gpt'] as const;
export type Provider = typeof providers[number];
export type Access = { paidOverage?:boolean; enabled: boolean; share: boolean; files: boolean; web: boolean; role: string };
export function access(p: ProjectConfig, agent: string): Access {
  const builtin = (providers as readonly string[]).includes(agent);
  const previous = builtin && !p.privateDefaults;
  const saved = p.permissions && Object.hasOwn(p.permissions,agent) ? p.permissions[agent] : undefined;
  return {
    paidOverage:agent==='claude' && saved?.paidOverage === true,   // separate charges are never on unless the owner ticked it
    enabled: saved?.enabled ?? builtin,
    share: saved?.share ?? previous,
    files: !p.folderless && (saved?.files ?? (previous && (agent !== 'gpt' || p.gptFiles !== false))),
    web: agent === 'gpt' && (saved?.web ?? (previous && p.gptWeb !== false)),
    role: saved?.role ?? ''
  };
}
export function refusal(p: ProjectConfig, agent: AgentId): string | undefined {
  if (p.missing) return 'MADS can’t find the project folder. Go to Settings → Projects and choose Locate moved folder.';
  if (agent === 'chatgpt') return;
  const a = access(p,agent as Provider);
  if (!a.enabled) return 'This agent is turned off for this project. Turn it on in Settings → Privacy & Data.';
  if (!a.share) return 'Allow sharing with this agent in Settings → Privacy & Data first.';
  if (!p.folderless && agent !== 'gpt' && !a.files) return 'This agent needs access to the project folder. Allow file access in Settings → Privacy & Data, or start a chat without a folder.';
}
export function setAccess(b: Broker, pid: string, value: any) {
  const p = b.project(pid);
  const agent = value?.agent;
  if (typeof agent!=='string' || !b.adapters[agent]) throw new BadRequest('This agent isn’t available in this version of MADS.');
  const prev = access(p,agent);
  const next = {...prev};
  for (const k of ['enabled','share','files','web'] as const) {
    if (typeof value[k] === 'boolean') next[k] = value[k];
  }
  if (typeof value.role === 'string') next.role = value.role.trim().slice(0,400);
  if(agent==='claude' && typeof value.paidOverage==='boolean')next.paidOverage=value.paidOverage;
  if (!next.share || !next.enabled) next.paidOverage = next.share = next.files = next.web = false;
  if (p.folderless) next.files = false;
  if (agent !== 'gpt') next.web = false;
  const updated = {...p, permissions:{...p.permissions,[agent]:next}};
  if (agent === 'gpt') { updated.gptFiles = next.files; updated.gptWeb = next.web; }
  if (b.configDir) saveConfig(b.configDir, {...b.cfg, projects:b.cfg.projects.map(x => x === p ? updated : x)});
  Object.assign(p,updated);
  if (prev.share && !next.share || prev.files && !next.files || prev.web && !next.web || prev.paidOverage && !next.paidOverage || !next.enabled) {
    b.invalidateTeam(pid,agent);
    for (const r of b.store.all<{id:string}>(`SELECT r.id FROM runs r JOIN conversations c ON c.id=r.conversation_id WHERE c.project_id=? AND r.agent=? AND r.status IN ('queued','running')`,pid,agent)) b.cancel(r.id);
    b.store.run('DELETE FROM agent_sessions WHERE agent=? AND conversation_id IN (SELECT id FROM conversations WHERE project_id=?)',agent,pid);
    b.store.setSetting('ownerQueue',JSON.stringify(b.ownerQueue().map(x => x.req.recipients.includes(agent) && b.conversation(x.conv).project_id === pid ? {...x,held:true,reason:'Not sent because access changed. Check the permissions, then remove this message and send it again.'} : x)));
  }
  // Startup checks only agents that are on somewhere; one turned on later is checked now, so it isn't shown offline
  // until the next restart (Copilot stayed offline after being turned on).
  if (next.enabled && next.share && !b.capabilities[agent as AgentId]) void b.probeAll(agent).catch(() => {});
  return next;
}
/** The connector's agent-access switch: turn an agent on or off and set sharing, file access and
 *  (GPT) web search. Never the billed Claude extra-usage switch or the role; MADS posts what changed in the project. */
export function setAccessFromConnector(b: Broker, pid: string, value: any) {
  const keys = ['enabled','share','files','web'] as const;
  const change: Record<string, unknown> = { agent: value?.agent };
  for (const k of keys) if (typeof value?.[k] === 'boolean') change[k] = value[k];
  if (Object.keys(change).length === 1) throw new BadRequest('Set at least one of enabled, share, files or web.');
  const next = setAccess(b, pid, change);
  return { agent: change.agent, enabled: next.enabled, share: next.share, files: next.files, web: next.web, canEdit: b.canEdit(pid, String(change.agent)) };
}
export function exportProject(b: Broker,pid:string) {
  const project = b.project(pid);
  return {format:'MADS-1',name:project.name,settings:{roles:Object.fromEntries(providers.map(a=>[a,access(project,a).role]))},
    reports:b.store.all('SELECT title,created_at,report FROM production_runs WHERE project_id=? AND report IS NOT NULL',pid),
    history:b.store.all('SELECT task_id,actor,op,at FROM task_events WHERE project_id=?',pid), exportedAt:new Date().toISOString(),
    conversations:b.store.all<{id:string;title:string}>('SELECT id,title FROM conversations WHERE project_id=?',pid)
      .map(c=>({...c,transcript:b.exportMarkdown(c.id)})),
    tasks:b.store.all('SELECT * FROM tasks WHERE project_id=?',pid), memory:b.memory(pid), document:b.projectDocument(pid),
    acceptance:b.store.all('SELECT * FROM acceptance WHERE project_id=?',pid),
    work:b.store.all('SELECT id,task_id,title,status,result FROM work_items WHERE project_id=?',pid)};
}

export function removeLocal(b: Broker, pid: string, conversation?: string) {
  const p = b.project(pid);
  if (conversation && b.conversation(conversation).project_id !== pid) throw new BadRequest('That conversation belongs to a different project.');
  const ids = conversation ? [conversation] : b.store.all<{id:string}>('SELECT id FROM conversations WHERE project_id=?',pid).map(x => x.id);
  if (b.store.get(`SELECT id FROM runs WHERE status IN ('queued','running','waiting_approval')`) ||
      b.workUnderway())
    throw new BadRequest('Stop or finish all running work, then try again.');
  if (b.ownerQueue().some(x=>ids.includes(x.conv))) throw new BadRequest('Remove the queued messages first, then try again.');
  const shared=b.projectFiles(pid).files;
  const retained=new Set<string>(), folders=new Set(ids);
  const settings = b.store.all<{key:string}>('SELECT key FROM settings');
  const linked = new Set(ids);
  for (const id of ids) {
    if (!/^[a-zA-Z0-9_]+$/.test(id)) throw new BadRequest('This conversation’s record is damaged, so nothing was removed.');
    for (const t of ['production_runs','work_items','reservations','job_runs']) {
      for (const row of b.store.all<{id:string}>('SELECT id FROM '+t+' WHERE conversation_id=?',id)) linked.add(row.id);
    }
  }
  b.store.tx(()=>{
    for(const f of shared){
      const a=b.attachment(f.id)!;
      if(conversation){
        if(a.conversation_id===conversation){
          retained.add(a.id);
          b.store.setSetting('shared:'+pid+':'+a.id,f.task??'');
        }
      }else if(!ids.includes(a.conversation_id)){
        if(!/^[a-zA-Z0-9_]+$/.test(a.conversation_id))throw new BadRequest('Damaged file record.');
        folders.add(a.conversation_id);
        b.store.run('DELETE FROM attachments WHERE id=?',a.id);
      }
    }
    for (const id of ids) {
      b.store.run('DELETE FROM production_events WHERE production_id IN (SELECT id FROM production_runs WHERE conversation_id=?)',id);
      for (const t of ['forwarded','events','exchanges','agent_sessions','runs','messages','production_runs','work_items','reservations','job_runs']) {
        b.store.run('DELETE FROM '+t+' WHERE conversation_id=?',id);
      }
      for(const a of b.store.all<{id:string}>('SELECT id FROM attachments WHERE conversation_id=?',id))
        if(!retained.has(a.id))b.store.run('DELETE FROM attachments WHERE id=?',a.id);
      b.store.run('DELETE FROM conversations WHERE id=?',id);
    }
    if (!conversation) {
      for (const t of ['acceptance','evidence','task_events','tasks','work_items','job_runs','reservations']) b.store.run('DELETE FROM '+t+' WHERE project_id=?',pid);
      b.store.run('DELETE FROM projects WHERE id=?',pid);
    }
    for (const {key} of settings) {
      const parts=key.split(':');
      if (parts.slice(1).some(x=>linked.has(x)) || (!conversation && parts[1]===pid)) b.store.run('DELETE FROM settings WHERE key=?',key);
    }
    if (!conversation && b.configDir) saveConfig(b.configDir,{...b.cfg,projects:b.cfg.projects.filter(x=>x!==p)});
  });
  for (const id of ids) forgetChat(b, id);
  if (!conversation) b.cfg.projects.splice(b.cfg.projects.indexOf(p),1);
  for (const id of folders) {
    const folder = b.attachmentsDir(id);
    if (fs.existsSync(folder) && !fs.lstatSync(folder).isSymbolicLink() && fs.realpathSync.native(folder) === path.resolve(folder)
      && ![p,...b.cfg.projects].some(x=> x.root === folder || x.root.startsWith(folder+path.sep))) {
      for (const f of fs.readdirSync(folder,{withFileTypes:true})) if (f.isFile() && !retained.has(f.name.split('-')[0]) && /^att_[a-z0-9_]+/i.test(f.name)) fs.unlinkSync(path.join(folder,f.name));
    }
  }
  return {removed:ids};
}

/** Restore inert content into a new local project. Never import commands, roots, consent or active operations. */
export function restoreProject(b:Broker,data:any) {
  const list=(x:any):any[]=>Array.isArray(x)?x:[];
  if(data?.format!=='MADS-1'|| !Array.isArray(data.conversations) || !Array.isArray(data.tasks) ||
      typeof data.name!=='string'|| data.conversations.some((c:any)=>typeof c?.transcript!=='string'||typeof c?.title!=='string'))
    throw new BadRequest('That file isn’t a MADS project backup. Choose a backup saved by MADS.');
  const {id}=b.addProject((data.name.slice(0,46)+' (restored)').trim(),'',true,'none');
  const source=b.project(id);
  for(const agent of providers){
    const role=data.settings?.roles?.[agent];
    if(typeof role==='string' && role && b.adapters[agent]) setAccess(b,id,{agent,role});
  }
  b.store.tx(()=>{
    const archive=(title:string,text:string)=>{
      const conv=b.createConversation(id,title);
      b.store.insertMessage({conversationId:conv,sender:'system',recipients:[],status:'completed',body:text,provenance:{kind:'restored-archive'}});
    };
    for(const c of data.conversations) archive('Archive · '+c.title,c.transcript);
    const now=new Date().toISOString();
    for(const t of data.tasks){
      if(!t || typeof t.id!=='string'||!/^[A-Za-z0-9-]{1,80}$/.test(t.id)||typeof t.title!=='string')continue;
      // Every saved field comes back (dependencies, blockers, notes, dates); only known columns with plain values.
      const row:Record<string,any>={status:'IDEA',created_at:now,changed_at:Date.now()};
      for(const c of b.store.all<{name:string}>('PRAGMA table_info(tasks)')) if(['string','number'].includes(typeof t[c.name])) row[c.name]=t[c.name];
      row.project_id=id;
      const keys=Object.keys(row);
      b.store.run('INSERT OR IGNORE INTO tasks ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')',...keys.map(k=>row[k]));
    }
    const records={memory:data.memory,document:data.document,history:list(data.history),work:list(data.work),acceptance:list(data.acceptance)};
    archive('Restored records','A copy from your backup. Automation and access are still off.\n\n'+JSON.stringify(records,null,2));
    for (const report of list(data.reports)) if(typeof report?.report==='string') archive('Report · '+String(report.title),report.report);
  });
  return {id:source.id};
}

/** A deleted chat leaves no waiting hand-off or MADS-started turn behind. */
export function forgetChat(b: Broker, id: string) {
  b.dropWaiting(id);
  const turns: { conv: string }[] = JSON.parse(b.store.getSetting('turnsWaiting') ?? '[]');
  if (turns.length) b.store.setSetting('turnsWaiting', JSON.stringify(turns.filter(t => t.conv !== id)));
}
