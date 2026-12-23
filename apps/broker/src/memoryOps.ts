// Project memory, project documents and instruction files (owner decision 2026-12-13; moved out of core.ts unchanged).
import type { Broker } from './core.ts';
import { parseMemory, addItem, changeItem, renderMemory, parseMemoryBlocks, applyAgentOps, type Memory, type MemKind } from './memory.ts';
import { getVersion as memoryVersion, readDocument, saveDocument, GUIDANCE_LIMIT, INSTRUCTION_NAMES, readInstruction, instructionName, saveInstruction, type MemoryDoc } from './projectMemory.ts';
import { BadRequest, type AgentId } from './contracts.ts';
import { anchorRoot } from './handoff.ts';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_INSTRUCTIONS } from './adapters/gpt.ts';
import { refusal, access, type Provider } from './privacy.ts';
import type { ProjectConfig } from './config.ts';
import { defaultGuidance } from './defaultGuidance.ts';
import { guidanceDelivery, guidanceSource, memoryReader, sharedMemoryInstructions } from './instructionDelivery.ts';

/** Project memory (owner decision, 2026-12-13; src/memory.ts): rules and notes every agent gets every turn. */
export function memory(b: Broker, projectId: string): Memory { b.project(projectId); return parseMemory(b.store.getSetting(`memory:${projectId}`)); }

export function saveMemory(b: Broker, projectId: string, m: Memory) { b.store.setSetting(`memory:${projectId}`, JSON.stringify(m)); }

/** One new passage at the end of the project document (shared by an agent's `add` block and a legacy owner add). */
const appendPassage=(text:string,title:unknown,body:string)=>text+[text?'\n':'',title?'## '+title+'\n':'',body,'\n'].join('');

/**
 * The owner changes memory from Settings: add, update or remove a rule or note. Once the project's memory is MADS.md
 * (the one source of truth) a legacy `add` is saved into that document through the same revision-checked save, with the
 * revision the request names (`expected`) or, if it names none, the one just read. Rules and notes by id no longer exist there.
 */
export function ownerMemory(b: Broker, projectId: string, body: any): Memory {
  if(memoryVersion(b.store,projectId)){
    if(body?.op!=='add' || typeof body.text!=='string' || !body.text.trim())
      throw new BadRequest('This project\'s memory is MADS.md, which has no rule or note ids. Add text with {op:"add", text}, or edit MADS.md in Settings > Agent Instructions & Memory.');
    const doc=projectDocument(b,projectId);
    ownerDocument(b,projectId,{expected:typeof body.expected==='string'?body.expected:doc.revision,
      text:appendPassage(doc.text,body.title||(body.kind==='rule'?'Rule':''),body.text)});
    return memory(b,projectId);
  }
  const m = memory(b, projectId);
  try {
    if (body?.op === 'add') addItem(m, body.kind === 'rule' ? 'rule' : 'note' as MemKind, 'owner', body);
    else if (body?.op === 'update') changeItem(m, 'owner', String(body.id ?? ''), { text: body.text, title: body.title, pinned: body.pinned });
    else if (body?.op === 'remove') changeItem(m, 'owner', String(body.id ?? ''), null);
    else throw new Error('op must be add, update or remove');
  } catch (e: any) { throw new BadRequest(e.message); }
  saveMemory(b, projectId, m); return m;
}

export function memoryRoot(b: Broker, id:string) {
  const p=b.project(id);
  if(p.folderless)return undefined;
  if(p.missing)throw new BadRequest('Locate the project folder before editing memory.');
  const saved=b.anchors.get(id);
  const current=anchorRoot(p.root);
  if(!saved || current.real!==saved.real || current.dev!==saved.dev || current.ino!==saved.ino)
    throw new BadRequest('The project folder changed. Locate it again before accessing memory.');
  return current.real;
}

export function projectDocument(b: Broker, id:string) {
  try{return readDocument(b.store,id,memoryRoot(b, id),memory(b, id));}
  catch(e:any){throw new BadRequest(e.message)}
}

export function ownerDocument(b: Broker, id:string,body:any,actor='owner') {
  if(typeof body?.text!=='string'||typeof body.expected!=='string')throw new BadRequest('Expected the document text and the version you opened.');
  try{return saveDocument(b.store,id,memoryRoot(b, id),memory(b, id),actor,body.expected,body.text);}
  catch(e:any){throw new BadRequest(e.message)}
}

/**
 * MADS-067: what Settings > Agent Instructions & Memory shows. The project files are the source of truth; this reports
 * where they are and how each reaches the agents, including the Team guidance limit, so nothing is omitted silently.
 */
export function instructionSummary(b: Broker, id:string) {
  const p=b.project(id);
  const root=memoryRoot(b, id);
  // Each file is reported on its own: one unreadable file never hides the others.
  let memory:any;
  try{
    const doc=projectDocument(b, id);
    const guidance=guidanceDelivery(doc.text).section;
    const exists=root?fs.existsSync(path.join(root,'MADS.md')):!!doc.text;
    memory={exists,pending:doc.pending,chars:doc.text.length,guidanceChars:guidance.length,guidanceCut:guidance.length>GUIDANCE_LIMIT};
  }catch(e:any){memory={exists:false,error:e.message,chars:0,guidanceChars:0,guidanceCut:false}}
  return {
    folder:root?p.root:null,
    memory:{file:root?path.join(p.root,'MADS.md'):null,guidanceLimit:GUIDANCE_LIMIT,...memory},
    files:root?INSTRUCTION_NAMES.map(name=>{
      try{
        const d=readInstruction(b.store,id,root,name,false);
        return {name,path:path.join(p.root,name),exists:d.exists,bytes:Buffer.byteLength(d.text)};
      }catch(e:any){return {name,path:path.join(p.root,name),exists:true,bytes:0,error:String(e.message)}}
    }):[],
    gptLimit:MAX_INSTRUCTIONS,
    defaultGuidance:defaultGuidance(b.features.board!=='off'),   // offered by the editor's "Add default guidance" button; never applied by MADS itself
    agents:b.agentIds().map(a=>({id:a,name:b.labelOf(a),files:!refusal(p,a) && (p.folderless || access(p,a).files)})),
  };
}

export function instructionFile(b: Broker, id:string,name:string) {
  const root=memoryRoot(b, id);
  if(!root)throw new BadRequest('This project has no folder, so it has no instruction files.');
  try{return readInstruction(b.store,id,root,instructionName(name))}
  catch(e:any){throw new BadRequest(e.message)}
}

export function ownerInstructionFile(b: Broker, id:string,name:string,body:any) {
  if(typeof body?.text!=='string'||typeof body.expected!=='string')throw new BadRequest('Expected the file text and the version you opened.');
  const root=memoryRoot(b, id);
  if(!root)throw new BadRequest('This project has no folder, so it has no instruction files.');
  try{return saveInstruction(b.store,id,root,instructionName(name),'owner',body.expected,body.text)}
  catch(e:any){throw new BadRequest(e.message)}
}

export function sharedMemoryAccess(b: Broker, project:ProjectConfig,agent:AgentId) {
  return agent!=='chatgpt' && !refusal(project,agent) && (project.folderless || access(project,agent as Provider).files);
}

/**
 * The shared-document context one agent's turn carries (every route reaches this through runLaunch). The document is read
 * fresh for each turn, so an edit or a cleared document applies to the next turn; nothing is substituted for guidance
 * that is missing or empty. Withheld access sends nothing.
 */
export function memoryContext(b: Broker, agent:AgentId,project:ProjectConfig,topic:string,write:boolean) {
  const id=project.id;
  if(!sharedMemoryAccess(b, project,agent))return {instructions:'',source:'access withheld'};
  let doc:MemoryDoc;
  try{doc=readDocument(b.store,id,memoryRoot(b, id),memory(b, id),false);}
  catch{return {instructions:'',source:'memory unavailable'}}
  // Before the first save the legacy Rules and Notes are what the owner has; an existing file's Team guidance still applies.
  if(doc.pending){
    const shared=guidanceDelivery(doc.text,memoryReader(agent,!!project.folderless));
    return {instructions:renderMemory(memory(b, id),topic,!project.folderless)+(shared.section?'\nTeam guidance from MADS.md\n'+shared.sent+shared.note+'\n':''),source:'Rules and Notes'};
  }
  const delivery=guidanceDelivery(doc.text,memoryReader(agent,!!project.folderless));
  const instructions=sharedMemoryInstructions({text:doc.text,revision:doc.revision,agent,folderless:!!project.folderless,folder:project.root,canWrite:write},path.sep);
  return {instructions,source:guidanceSource(doc.text,delivery),revision:doc.revision,bytes:Buffer.byteLength(doc.text)};
}

export function updateDocument(b: Broker, conv:string,id:string,agent:AgentId,revision:string,reply:string) {
  const ops=parseMemoryBlocks(reply);
  if(!ops.length)return;
  const project=b.project(id);
  if(!sharedMemoryAccess(b, project,agent) || !b.canEdit(id,agent))throw new BadRequest('Project memory access changed.');
  const doc=projectDocument(b, id);
  if(doc.pending || doc.revision!==revision)throw new BadRequest('Project memory changed during this reply. The saved version was kept.');
  let next=doc.text;
  for(const op of ops){
    if(op?.id!==undefined && ['update','remove'].includes(op.op))throw new BadRequest('Project memory is MADS.md, which has no item ids. Use {"op":"replace","before":"the existing passage","text":"…"} to change it.');
    if(!op || typeof op.text!=='string')throw new BadRequest('Missing memory text.');
    if(op.op==='add' && op.text.trim())next=appendPassage(next,op.title,op.text);
    else if(op.op==='replace' && typeof op.before==='string' && op.before && next.split(op.before).length===2)
      next=next.replace(op.before,()=>op.text);
    else throw new BadRequest('The requested passage was missing or ambiguous.');
  }
  saveDocument(b.store,id,memoryRoot(b, id),memory(b, id),agent,revision,next);
  b.notice(conv,'Project memory updated by '+b.labelOf(agent)+'.');
}

/** Apply the `memory` blocks of any agent's reply; post one notice with what changed and anything refused. */
export function applyMemoryBlocks(b: Broker, conversationId: string, projectId: string, agent: AgentId, reply: string) {
  if(memoryVersion(b.store,projectId))return;
  const ops = parseMemoryBlocks(reply); if (!ops.length) return;
  const m = memory(b, projectId);
  const { done, refused } = applyAgentOps(m, agent, ops);
  if (done.length) saveMemory(b, projectId, m);
  b.notice(conversationId, `Memory${done.length ? ` changed by ${b.labelOf(agent)}:\n${done.map(d => `- ${d}`).join('\n')}` : ''}${refused.length ? `${done.length ? '\n\n' : ' '}not changed:\n${refused.map(d => `- ${d}`).join('\n')}` : ''}`);
}
