// MADS connector as an MCP server (stdio) for local MCP clients.
// Register once:  claude mcp add --scope user mads -- node <path>/apps/broker/src/mcp.ts
// It reads connector.json from the MADS data folder (switched on in MADS Settings > Connector) and calls MADS's
// /api/connector routes on 127.0.0.1. No dependencies: newline-delimited JSON-RPC 2.0 on stdin/stdout.
import { profileId } from './profileId.ts';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

// The installed copy (<MADS>\app\resources\broker\apps\broker\src) reads <MADS>\data; a copy in this repo reads .studio-data.
const { madsHome } = createRequire(import.meta.url)('./home.cjs');
const dataDir = process.env.STUDIO_DATA_DIR
  || madsHome(path.resolve(import.meta.dirname, '..', '..', '..', '..'))?.data
  || path.resolve(import.meta.dirname, '..', '..', '..', '.studio-data');

const profile = profileId(dataDir);
const version = '0.4.0';
const hint = 'Compare the profile ID with MADS Settings > Connector or the welcome screen. No agent sign-in is required.';
function conn(): { port: number; token: string } {
  let c;
  try { c = JSON.parse(fs.readFileSync(path.join(dataDir, 'connector.json'), 'utf8')); }
  catch (e: any) {
    const issue = e.code === 'ENOENT' ? 'Connection file missing. Open MADS and check whether the connector is enabled.'
      : e instanceof SyntaxError ? 'Invalid connection file. Reapply the connector mode in MADS.'
      : ['EACCES','EPERM'].includes(e.code) ? 'Access denied reading the connection file. Check the Windows account and file permissions.'
      : 'Cannot read the connection file. Check the data folder.';
    throw new Error(`MADS profile ${profile}. ${issue} ${hint}`);
  }
  if (!Number.isInteger(c?.port) || c.port < 1 || c.port > 65535 || typeof c.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(c.token))
    throw new Error(`Invalid connection settings for MADS profile ${profile}. Reapply the connector mode in MADS.`);
  return c;
}

async function call(method: 'GET' | 'POST', p: string, body?: unknown) {
  const c = conn();
  const signal = AbortSignal.timeout(10000);
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${c.port}/api/connector${p}`, { method, signal, redirect:'error',
      headers: { 'x-mads-connector': c.token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error(`MADS profile ${profile}. Broker ${signal.aborted ? 'timed out' : 'unreachable'}. Check that MADS is running.${method==='POST'?' Verify the result before retrying.':''}`);
  }
  if (r.status === 401) throw new Error(`MADS rejected the connection for profile ${profile}. Check the connector mode and refresh the connection.`);
  const j = await r.json().catch(() => null);
  if (r.status===403 && j?.error==='Edit conversation not enabled')throw new Error('The launcher has not enabled this conversation for connector editing.');
  if (r.status === 403) throw new Error(j?.error === 'Connector disabled'
    ? 'MADS has disabled connector access. Check application access in Settings.'
    : 'MADS denied this action. Check whether the connector is read-only.');
  const attachmentRoute = /\/(?:attachments(?:\/[^/]+)?|attachment-message)$/.test(p);
  if (((r.status===400 && (p.endsWith('/project-memory')||p.endsWith('/publish-note')||p.endsWith('/team-preview')||p.endsWith('/board')||p.endsWith('/reconcile-no-op')||p.endsWith('/codex-turn')||p.endsWith('/unattended')||p.endsWith('/messages'))) ||
       (attachmentRoute && (r.status===400 || r.status===404))) && typeof j?.error==='string') throw new Error(j.error.slice(0,500));
  if (!r.ok) throw new Error(r.status === 404 ? 'MADS could not find that resource or route. Check the ID and broker version.' : `MADS request failed (HTTP ${r.status}).`);
  if (!j || typeof j !== 'object') throw new Error('Invalid MADS response. Check the broker version and profile.');
  return j;
}

async function status(a: any) {
  const params = new URLSearchParams();
  for (const key of ['projectId','query','offset','limit']) if (a[key] != null) params.set(key,String(a[key]));
  const result = await call('GET', '/status?' + params);
  if (!Array.isArray(result.projects)) throw new Error('Unexpected MADS status response.');
  if (!result.profile && params.size) throw new Error('Update the MADS broker to filter or page conversations.');
  return {...result, mcpVersion:version, clientProfile:profile,
    warning: !result.profile ? 'Older broker. Profile and connection diagnostics unavailable.'
      : result.profile.id !== profile ? 'The broker and client use different profile paths.' : undefined};
}

const str = (d: string) => ({ type: 'string', description: d });
const TOOLS: { name: string; description: string; inputSchema: object; run: (a: any) => Promise<any> }[] = [
  {name:'mads_project_memory',description:'Read the approved editing conversation’s shared MADS.md or its pending legacy migration preview.',
    inputSchema:{type:'object',properties:{conversationId:str('Approved conversation')},required:['conversationId']},
    run:(a:any)=>call('GET','/conversations/'+encodeURIComponent(a.conversationId)+'/project-memory')},
  {name:'mads_save_project_memory',description:'Save a user-requested revision to MADS.md for the approved editing conversation. Include the complete document and expected revision. Saving a pending preview adopts it.',
    inputSchema:{type:'object',properties:{conversationId:str('Approved conversation'),expected:str('Revision from mads_project_memory'),text:str('Updated Markdown')},required:['conversationId','expected','text']},
    run:(a:any)=>call('POST','/conversations/'+encodeURIComponent(a.conversationId)+'/project-memory',{expected:a.expected,text:a.text})},
  {name:'mads_reconcile_no_op',description:'Retire a verified no-op interruption or a stopped read-only consultation after confirming earlier writers finished with unchanged Git evidence and no outstanding operations. Requires posting access. Does not approve, resubmit or rerun.',
    inputSchema:{type:'object',properties:{projectId:str('Project ID'),requestId:str('Inspection id from mads_status')},required:['projectId','requestId']},
    run:(a:any)=>call('POST','/projects/'+encodeURIComponent(a.projectId)+'/reconcile-no-op',{requestId:a.requestId})},
  { name: 'mads_status', description: 'Check the MADS profile, agent connections, project permissions, editing conflicts, recent sanitized failures, active work and conversations. No connected agents required. Filters apply only to conversations. Use nextOffset for the next page.',
    inputSchema: { type:'object', properties: { projectId:str('Filter conversations by project ID'), query:str('Search conversation titles'), offset:{type:'integer',minimum:0}, limit:{type:'integer',minimum:1,maximum:100,default:25} } }, run:status },
  { name: 'mads_read_conversation', description: 'Messages of a MADS conversation after a sequence number (bodies clipped to max characters).', inputSchema: { type: 'object', properties: { conversationId: str('Conversation id'), after: { type: 'number', description: 'Only messages after this seq' }, max: { type: 'number', description: 'Max characters per message (default 4000)' } }, required: ['conversationId'] },
    run: (a: any) => call('GET', `/conversations/${encodeURIComponent(a.conversationId)}?after=${Number(a.after ?? 0)}&max=${Number(a.max ?? 4000)}`) },
  { name:'mads_retry_interrupted_question',description:'Retry the existing read-only Send now question stalled by a route change. Never interrupts work or changes access.',
    inputSchema:{type:'object',properties:{conversationId:str('Conversation ID')},required:['conversationId']},
    run:(a:any)=>call('POST','/conversations/'+encodeURIComponent(a.conversationId)+'/retry-question',{})},
  { name:'mads_publish_note',description:'Post a review note with optional inline PNGs. Requires posting permission. No agent, task, or schedule starts, and it works during Away mode: agents read it as information from the connector, never as an owner instruction or authorization. Use the same requestId for an identical retry.',
    inputSchema:{type:'object',properties:{conversationId:str('Conversation ID'),body:str('Review note in Markdown'),requestId:str('Unique retry key'),
      images:{type:'array',maxItems:6,items:{type:'object',properties:{name:str('PNG filename'),data:str('Inline PNG in base64')},required:['name','data']}}},
      required:['conversationId','body','requestId']},
    run:(a:any)=>call('POST',`/conversations/${encodeURIComponent(a.conversationId)}/publish-note`,{body:a.body,requestId:a.requestId,images:a.images}) },
  { name:'mads_set_agent_access',description:'Turn an agent on or off in a project and set its sharing, project-file access and (GPT) web search, as Settings > Privacy & Data does. Requires posting permission. Never changes billed extra usage.',
    inputSchema:{type:'object',additionalProperties:false,properties:{projectId:str('Project ID'),agent:str('Agent ID, e.g. copilot'),enabled:{type:'boolean'},share:{type:'boolean'},files:{type:'boolean'},web:{type:'boolean'}},required:['projectId','agent']},
    run:(a:any)=>{const {projectId,...v}=a;return call('POST',`/projects/${encodeURIComponent(projectId)}/agent-access`,v);} },
  { name: 'mads_performance', description: 'Read-only performance check of the running MADS while the owner uses it: broker event-loop delay, query timings, memory, event and stream backlog, the busiest chat\'s size (text and metadata), and MADS process memory, with plain findings. Samples for a few seconds. Changes nothing.',
    inputSchema: { type:'object', additionalProperties:false, properties:{conversationId:str('Chat to size; default the most recently active'),sampleMs:{type:'number',description:'Sample length in ms, 500 to 10000, default 2000'}} },
    run: (a:any)=>call('GET',`/performance?${new URLSearchParams({...(a.conversationId&&{conversationId:String(a.conversationId)}),...(a.sampleMs&&{sampleMs:String(a.sampleMs)})})}`) },
  { name: 'mads_run_status', description: 'Read a conversation production report, project activity, plan availability, next schedules and morning queue. No dispatch.',
    inputSchema: { type:'object', properties:{conversationId:str('Conversation ID')}, required:['conversationId'] },
    run: (a:any)=>call('GET',`/conversations/${encodeURIComponent(a.conversationId)}/status`) },
  { name: 'mads_team_preview', description: 'Read the effective Team policy and initial routing decision for a proposed regular chat message. No send, settings changes or provider calls. Later agent-requested help cannot be predicted.',
    inputSchema: {type:'object',properties:{conversationId:str('Conversation ID'),body:str('Proposed chat text'),mode:{type:'string',enum:['auto','edit']}},required:['conversationId','body']},
    run: (a:any)=>call('POST',`/conversations/${encodeURIComponent(a.conversationId)}/team-preview`,{body:a.body,mode:a.mode}) },
  { name: 'mads_list_attachments', description: 'List sent owner attachments shared across the project of this conversation.',
    inputSchema: { type: 'object', properties: { conversationId: str('Conversation ID') }, required: ['conversationId'] },
    run: (a: any) => call('GET', `/conversations/${encodeURIComponent(a.conversationId)}/attachments`) },
  { name: 'mads_read_attachment', description: 'Read one shared attachment by ID in the conversation’s project. Supports UTF-8 text up to 500 KB and images up to 7.5 MB.',
    inputSchema: { type: 'object', properties: { conversationId: str('Conversation ID'), fileId: str('File ID from mads_list_attachments') }, required: ['conversationId','fileId'] },
    run: (a: any) => call('GET', `/conversations/${encodeURIComponent(a.conversationId)}/attachments/${encodeURIComponent(a.fileId)}`) },
  { name: 'mads_attach_message', description: 'Post a read-only message with a small inline UTF-8 fixture to Codex or GPT in one conversation. Requires posting access and Away mode off. Reuse requestId for an identical retry.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { conversationId: str('Conversation ID'),
      recipient: { type: 'string', enum: ['codex','gpt'] }, body: str('Message text'), filename: str('Text filename such as NewPlan.md'),
      text: str('UTF-8 file content up to 32 KB'), requestId: str('Unique retry key') },
      required: ['conversationId','recipient','body','filename','text','requestId'] },
    run: (a: any) => { const { conversationId, ...message } = a; return call('POST', `/conversations/${encodeURIComponent(conversationId)}/attachment-message`, message); } },
  { name: 'mads_new_conversation', description: 'Create a MADS conversation (needs the connector set to allow posting).', inputSchema: { type: 'object', properties: { projectId: str('Project id'), title: str('Title') }, required: ['projectId', 'title'] }, run: (a: any) => call('POST', '/conversations', a) },
  { name:'mads_team_turn',description:'Send a regular Team message. MADS selects the agent using the chat driver, workload and availability. Reuse requestId for identical retries. No access changes.',
    inputSchema:{type:'object',properties:{conversationId:str('Conversation ID'),body:str('Team message'),mode:{type:'string',enum:['auto','edit']},requestId:str('Unique request ID')},required:['conversationId','body','requestId']},
    run:(a:any)=>call('POST','/conversations/'+encodeURIComponent(a.conversationId)+'/team-turn',{body:a.body,mode:a.mode,requestId:a.requestId})},
  { name:'mads_codex_turn',description:'Start one direct Codex edit in the launcher-approved chat. Requires posting, project edit permission and owner authorization. No delegation, automatic submission or Away mode. Reuse requestId only for identical retries.',
    inputSchema:{type:'object',properties:{conversationId:str('Approved chat ID'),body:str('Scoped owner request'),requestId:str('Unique retry key')},required:['conversationId','body','requestId']},
    run:(a:any)=>call('POST','/conversations/'+encodeURIComponent(a.conversationId)+'/codex-turn',{body:a.body,requestId:a.requestId})},
  { name: 'mads_post_message', description: "Post a message in a MADS conversation for Claude (default), Codex or GPT. It is labeled as sent through the connector. unattended:true turns on owner-away mode (questions go to GPT; MADS keeps Claude going until the named tasks are done).", inputSchema: { type: 'object', properties: { conversationId: str('Conversation id'), body: str('Message text'), recipients: { type: 'array', items: { type: 'string', enum: ['claude', 'codex', 'gpt'] } }, unattended: { type: 'boolean' } }, required: ['conversationId', 'body'] },
    run: (a: any) => call('POST', `/conversations/${encodeURIComponent(a.conversationId)}/messages`, a) },
];
// Pro's tools, when this app includes Pro.
const proTools = path.join(import.meta.dirname, 'pro', 'mcpTools.ts');
if (fs.existsSync(proTools)) TOOLS.push(...(await import(pathToFileURL(proTools).href)).proTools(call));

const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let msg: any; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;   // notifications
  try {
    if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mads', version } } });
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ run, ...t }) => t) } });
    if (method === 'tools/call') {
      const t = TOOLS.find(x => x.name === params?.name);
      if (!t) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
      try {
        const r = await t.run(params?.arguments ?? {});
        if (t.name === 'mads_read_attachment') {
          const {data,text,...metadata} = r;
          const file = data ? { type:'image', data, mimeType:metadata.mime } : { type:'text', text };
          return send({ jsonrpc:'2.0', id, result:{ content:[{ type:'text', text:JSON.stringify(metadata) },file] } });
        }
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }] } });
      }
      catch (e: any) { return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: e.message }], isError: true } }); }
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e: any) { send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } }); }
});
