// Agents change MADS with fenced mads blocks (owner decision 2026-12-16): validation and application (moved out of core.ts unchanged).
import { changeQueue } from './deliveryQueue.ts';
import type { Broker } from './core.ts';
import { OP_FEATURE, parseMadsBlocks, isReport, type MadsOp } from './madsBlock.ts';
import { roles, type Options } from './routing.ts';
import { access, setAccess, refusal } from './privacy.ts';
import { requireFeature } from './features.ts';
import { BadRequest, type AgentId } from './contracts.ts';
import type { MessageRow, RunRow } from './store.ts';
import type { Question } from './questions.ts';
import { historyBudget, setHistoryBudget, pin } from './conversationContext.ts';

/** Run one `mads` operation (madsBlock.ts). `source` is the message a removal question replies to. */
export function applyMadsOp(b: Broker, conv: string, pid: string, action: MadsOp, source: string): string {
  const feature = OP_FEATURE[action.op];
  if (feature) {
    if (b.features[feature] === 'off') requireFeature(b, feature);
    return b.featureOp(conv, pid, action);
  }
  if (action.op === 'inspect') {
    const registered = Object.keys(b.adapters).map(id => {
      const model = id === 'claude' ? b.claudeModelChoices(conv) : id === 'gpt' ? { model: b.gpt?.selectedModel() } : b.modelDefaults(pid, id);
      return `- ${b.labelOf(id)} · ${model.model ?? 'provider default'}${model.effort ? ' · ' + model.effort + ' effort' : ''}`;
    });
    const pending = (b.constructor as typeof Broker).BUILT_IN.filter(id => b.cfg.distribution?.providers?.includes(id) && !b.adapters[id]);
    const addable = b.addableAgents();
    const team = b.chatTeam(conv);
    const projectSettings = b.routingOptions(pid);
    const parts: string[] = [];
    if (action.view !== 'team') parts.push('Registered agents\n' + (registered.join('\n') || 'None.'),
      ...(pending.length ? ['Configured, pending startup or unavailable · ' + pending.join(', ')] : []),
      ...(addable.length ? ['Available to add · ' + addable.join(', ')] : []));
    if (action.view !== 'agents') parts.push('Conversation team · ' + (team ? team.agents.map(id => `${b.labelOf(id)}${team.roles[id] ? ' (' + team.roles[id] + ')' : ''}`).join(', ') : 'All agents allowed in this project'),
      'Effective lead preference · ' + (b.chatDriver(conv) ?? projectSettings.driver),
      'Project lead · ' + projectSettings.driver,
      'Project delegation · ' + (projectSettings.delegate ? 'on' : 'off'),
      'Project responsibilities\n' + roles.map(role => `- ${role} · ${projectSettings.assignments[role].join(', ') || 'none'}`).join('\n'),
      'Maximum concurrent sessions · ' + (b.maxSessions() || 'unlimited'),
      'Agent turns at once in this project · ' + (b.projectSlots(pid) || 'no limit'));
    if (action.view === 'settings') parts.push('Project access\n' + Object.keys(b.adapters).map(id => {
      const grant = access(b.project(pid), id);
      return `- ${b.labelOf(id)} · ${grant.enabled ? 'enabled' : 'disabled'}, chat sharing ${grant.share ? 'on' : 'off'}, file access ${grant.files ? 'on' : 'off'}, web access ${grant.web ? 'on' : 'off'}${grant.role ? ' · ' + grant.role : ''}`;
    }).join('\n'), 'Connector · ' + (b.connector?.mode() ?? 'off'), 'Conversation history budget · ' + historyBudget(b, conv) + ' characters');
    return parts.join('\n\n');
  }
  if (action.op === 'routing') {
    b.setRoutingOptions({ [action.field]: action.on }, action.scope === 'project' ? pid : undefined);
    const label = { enabled: 'Team routing', delegate: 'Delegation', failover: 'Automatic fallback' }[action.field];
    return `${label} ${action.on ? 'enabled' : 'disabled'} ${action.scope === 'project' ? 'for this project' : 'in global defaults'}.`;
  }
  if (action.op === 'project-slots') {
    const n = b.setProjectSlots(pid, action.max);
    return `Agent turns at once in this project · ${n || 'no limit'}.`;
  }
  if (action.op === 'sessions') {
    b.setMaxSessions(action.max);
    return `Maximum concurrent sessions · ${action.max || 'unlimited'}.`;
  }
  if (action.op === 'name') {
    b.setOwnerName(action.value);
    return `Saved your display name as ${b.ownerName().name}.`;
  }
  if (action.op === 'title') {
    b.renameConversation(conv, action.value);
    return `Renamed this conversation to ${b.conversation(conv).title}.`;
  }
  if (action.op === 'project-name') {
    b.updateProject(pid, action.value);
    return `Renamed this project to ${b.project(pid).name}.`;
  }
  if (action.op === 'history') {
    setHistoryBudget(b, conv, action.chars);
    return `Saved the history budget for this conversation · ${action.chars} characters.`;
  }
  if (action.op === 'connector') {
    const { mode } = b.setConnectorMode(action.mode);
    return `Connector mode · ${{ off: 'Off', read: 'Read only', post: 'Read and post' }[mode]}.`;
  }
  if (action.op === 'theme') {
    b.setOwnerTheme({ ...b.ownerTheme(), [action.field]: action.value });
    return `Saved your ${action.field === 'tint' ? 'message tint' : action.field + ' color'} · ${action.value || 'default'}.`;
  }
  if (action.op === 'stop') {
    const id = action.agent ? b.aliases().resolve(action.agent.toLowerCase()) ?? action.agent.toLowerCase() : undefined;
    if (id && !b.adapters[id]) throw new BadRequest('That agent is not registered in the running app.');
    const active = b.store.all<{ id: string; agent: string; title: string }>(`SELECT r.id, r.agent, c.title FROM runs r JOIN conversations c ON c.id = r.conversation_id
      WHERE c.project_id = ? AND r.status IN ('queued','running') AND r.output_message_id <> ?${id ? ' AND r.agent = ?' : ''} ORDER BY r.created_at`, pid, source, ...(id ? [id] : []));   // never the turn asking
    if (!active.length) return `${id ? b.labelOf(id) + ' has' : 'No agent has'} no running or queued work in this project.`;
    const lines = active.map(r => { const { status } = b.cancel(r.id, true); return `- ${b.labelOf(r.agent)} · ${r.title} · ${status}`; });
    return `Stopped ${active.length} run${active.length === 1 ? '' : 's'}:\n${lines.join('\n')}`;
  }
  if (action.op === 'queue') {
    const mine = b.ownerQueue().filter(q => q.conv === conv);
    if (!mine.length) return 'Nothing is queued in this conversation.';
    if (action.action === 'show') return 'Queued in this conversation\n' + mine.map((q, i) => `${i + 1}. To ${q.req.recipients.map(r => b.labelOf(r)).join(' + ') || 'Team'}${q.held ? ' (held)' : ''}: ${q.req.body.replace(/\s+/g, ' ').slice(0, 120)}`).join('\n');
    let removed = 0; const kept: string[] = [];
    for (const q of mine) { try { changeQueue(b, conv, q.req.idempotencyKey, 'remove'); removed++; } catch (e) { kept.push((e as Error).message); } }
    return `Removed ${removed} queued message${removed === 1 ? '' : 's'}.${kept.length ? ' Kept ' + kept.length + ': ' + [...new Set(kept)].join(' ') : ''}`;
  }
  if (action.op === 'new-chat') {
    const c = b.conversation(b.createConversation(pid, action.value));
    return `Started “${c.title}” in this project. Open it from the sidebar.`;
  }
  if (action.op === 'new-project') {
    const { id } = b.addProject(action.value, '', true);
    return `Created the folderless project ${b.project(id).name}. Pick it in the project list. A project with a folder needs the folder picker in Projects.`;
  }
  if (action.op === 'pin') {
    const m = b.store.get<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND seq = ?', conv, action.seq);
    if (!m) throw new BadRequest(`This conversation has no message ${action.seq}.`);
    pin(b, m.id, action.on);
    return `${action.on ? 'Pinned' : 'Unpinned'} message ${action.seq}.`;
  }
  if (action.op === 'collab-budget') {
    const tokens = action.tokens ?? b.collaborationBudget(conv).tokens;
    b.setCollaborationBudget(conv, action.turns, tokens);
    return `Collaboration budget for this conversation · ${action.turns} turns${tokens ? ', ' + tokens + ' tokens' : ', no token limit'}.`;
  }
  if (action.op === 'team-budget') {
    const { op: _op, ...patch } = action;
    b.setRoutingOptions(patch, pid);
    const o = b.routingOptions(pid);
    return `Team budget for this project · ${o.calls} agent turns per request, ${o.minutes ? o.minutes + ' minutes' : 'no time limit'}, ${o.parallel} agent${o.parallel === 1 ? '' : 's'} at once.`;
  }
  if (action.op === 'workload') {
    if (action.codexShare !== undefined && (action.codexShare < 0 || action.codexShare > 100)) throw new BadRequest('Codex’s share must be 0 to 100 percent.');
    b.setRoutingOptions(action.preset ? { preset: action.preset as Options['preset'] } : { preset: 'Custom', codexShare: action.codexShare }, pid);
    const o = b.routingOptions(pid);
    return `Workload for this project · ${o.preset}${o.preset === 'Custom' ? ', Codex share ' + o.codexShare + '%' : ''}.`;
  }
  if (!('agent' in action)) return '';
  const handle = action.agent.toLowerCase();
  const id = b.aliases().resolve(handle) ?? handle;
  if (action.op === 'add') {
    if (b.adapters[id]) return `${b.labelOf(id)} is already registered in MADS.`;
    if ((b.constructor as typeof Broker).BUILT_IN.some(provider => provider === id && b.cfg.distribution?.providers?.includes(provider)))
      return `${id} is already configured. MADS will try to start it the next time it opens.`;
    const result = b.addAgent(id);
    return `Saved ${result.added} in Agents. It will start the next time MADS opens. Any required provider sign-in still happens through the provider.`;
  }
  const isDefault = action.op === 'lead' && handle === 'default';
  if (!isDefault && !(action.op === 'lead' && handle === 'auto') && !b.adapters[id])
    throw new BadRequest('That agent is not registered in the running app.');
  const label = b.labelOf(id);
  if (action.op === 'check') {
    void b.probeAll(id).catch(() => {});
    return `Checking ${label}’s connection. Its status updates in Agents when the check finishes.`;
  }
  if (action.op === 'models') {
    const models = id === 'gpt' ? b.gpt?.models?.map(model => model.slug) : b.capabilities[id]?.models;
    if (!models?.length) return `MADS has no current model list for ${label}. Refresh its connection to check what the provider offers.`;
    return `${label} models\n${models.map(model => '- ' + model).join('\n')}`;
  }
  if (action.op === 'access') {
    const current = access(b.project(pid), id);
    if (action.on && action.field !== 'enabled' && !current.enabled) throw new BadRequest('Enable this agent in the project first.');
    if (action.on && (action.field === 'files' || action.field === 'web') && !current.share)
      throw new BadRequest('Allow chat sharing for this agent in the project first.');
    if (action.on && action.field === 'web' && id !== 'gpt') throw new BadRequest('This agent has no web permission setting.');
    if (action.on && action.field === 'files' && b.project(pid).folderless) throw new BadRequest('This project has no folder to share.');
    const next = setAccess(b, pid, { agent: id, [action.field]: action.on });
    return `${label} in this project · ${next.enabled ? 'enabled' : 'disabled'}, chat sharing ${next.share ? 'on' : 'off'}, file access ${next.files ? 'on' : 'off'}, web access ${next.web ? 'on' : 'off'}.`;
  }
  if (action.op === 'responsibility') {
    const project = action.scope === 'project' ? pid : undefined;
    const { assignments } = b.routingOptions(project);
    const current = assignments[action.role];
    const next = action.add ? [...new Set([...current, id])] : current.filter(agent => agent !== id);
    b.setRoutingOptions({ assignments: { ...assignments, [action.role]: next } }, project);
    return `${action.scope === 'project' ? 'Project' : 'Global'} ${action.role} responsibility · ${next.map(agent => b.labelOf(agent)).join(', ') || 'no agents'}.`;
  }
  if (action.op === 'remove') {
    const question: Question = { question: `Remove ${label} from MADS?`, options: [{ label: 'Remove agent' }, { label: 'Cancel' }], multi: false };
    const message = b.store.insertMessage({ conversationId: conv, sender: 'system', recipients: ['owner'], status: 'completed',
      body: 'Removing the agent affects all projects. Its conversation history stays.\n\n```question\n' + JSON.stringify(question) + '\n```', replyTo: source,
      provenance: { kind: 'studio-notice', agentRemoval: { agent: id, revision: b.store.getSetting('agentRegistration:' + id) ?? null, question } } });
    b.emit(conv, null, 'message.committed', { message });
    return '';
  }
  if (action.op === 'lead') {
    const driver = isDefault ? '' : id;
    if (action.scope === 'chat') {
      if (driver && driver !== 'auto' && !b.canLead(driver as AgentId)) throw new BadRequest(`${label} cannot lead a conversation: its adapter cannot be started by MADS.`);
      const denied = driver && driver !== 'auto' && refusal(b.project(pid), driver);
      if (denied) throw new BadRequest(denied);
      b.setChatDriver(conv, driver);
    } else {
      if (!driver) throw new BadRequest('Choose a registered lead or Auto.');
      b.setRoutingOptions({ driver }, action.scope === 'project' ? pid : undefined);
    }
    return `Saved the ${action.scope === 'chat' ? 'conversation' : action.scope} lead preference · ${driver ? label : 'project default'}.`;
  }
  if (action.op === 'role' && action.scope === 'project') {
    const saved = setAccess(b, pid, { agent: id, role: action.role });
    return `Saved ${label}’s role for this project · ${saved.role}.`;
  }
  if (action.op === 'join' || action.op === 'leave' || action.op === 'role') {
    const project = b.project(pid);
    const team = b.chatTeam(conv) ?? { agents: Object.keys(b.adapters).filter(agent => !refusal(project, agent)), roles: {} };
    const members = team.agents.filter(agent => b.adapters[agent] && !refusal(project, agent));
    if (action.op !== 'leave') {
      const denied = refusal(project, id);
      if (denied) throw new BadRequest(denied);
    }
    if (action.op === 'role' && !members.includes(id)) throw new BadRequest('Add this agent to the conversation team first.');
    const agents = action.op === 'leave' ? members.filter(agent => agent !== id) : [...new Set([...members, id])];
    const teamRoles = { ...team.roles };
    const currentLead = b.chatDriver(conv);
    if (!team && currentLead && currentLead !== 'auto' && members.includes(currentLead)) teamRoles[currentLead] = 'Lead';
    if (action.op === 'role') {
      if ((b.constructor as typeof Broker).hasChatRole(action.role, 'Lead')) {
        for (const agent of agents) teamRoles[agent] = (teamRoles[agent] ?? '').split(',').map(role => role.trim()).filter(role => role && role.toLowerCase() !== 'lead').join(', ');
      }
      teamRoles[id] = action.role;
    }
    const saved = b.setChatTeam(conv, { agents, roles: teamRoles }, currentLead === 'auto' ? 'auto' : undefined);
    if (action.op === 'role') return `Saved ${label}’s conversation role · ${saved.roles[id]}.`;
    return action.op === 'join' ? `${label} is on this conversation’s team.` : `${label} was removed from this conversation’s team.`;
  }
  if (action.op === 'model' || action.op === 'effort') {
    if (id === 'claude') {
      const value = action.value.toLowerCase();
      const conversation = action.scope === 'chat' ? conv : undefined;
      b.setClaudeModelPreferences({ conversation, preferences: { [action.op]: conversation && value === 'inherit' ? null : value } });
    } else if (id === 'gpt' && action.op === 'model' && action.scope === 'global') {
      const value = action.value.toLowerCase() === 'default' ? undefined : action.value;
      if (value && !b.gpt?.models?.some(model => model.slug === value)) throw new BadRequest('Choose a model from the current ChatGPT model list.');
      b.setGptModel(value);
    } else throw new BadRequest('This agent has no saved ' + action.op + ' control at that scope.');
    return `Saved ${label}’s ${action.op} preference for ${action.scope === 'chat' ? 'this conversation' : 'MADS'} · ${action.value}.`;
  }
  return '';
}

/**
 * An agent's `mads` blocks (madsBlock.ts): MADS operations the owner asked for. Reports run on any turn; changes only on
 * a turn that started from the owner's own message in MADS (not a schedule, the connector, a script or a board TODO).
 * One notice lists what ran and what was refused.
 */
export function applyMadsBlocks(b: Broker, conv: string, pid: string, agent: AgentId, reply: string, run: RunRow, msgId: string) {
  const { ops, invalid } = parseMadsBlocks(reply);
  if (!ops.length && !invalid.length) return;
  const owner = b.originOwner(run);
  const ownerAsked = owner?.sender === 'owner' && JSON.parse(owner.provenance || '{}').client === 'web-ui';
  const done: string[] = [], refused: string[] = [...invalid];
  for (const o of ops) {
    if (!ownerAsked && !isReport(o)) { refused.push(`${o.op}: changes need a request from the owner in this conversation`); continue; }
    try { const r = applyMadsOp(b, conv, pid, o, msgId); if (r) done.push(r); }
    catch (e) { refused.push(`${o.op}: ${e instanceof BadRequest ? e.message : 'MADS could not complete it'}`); if (!(e instanceof BadRequest)) b.log(`mads ${o.op}: ${(e as Error).message}`); }
  }
  if (done.length || refused.length) b.notice(conv, [...done, ...(refused.length ? [`Not done (${b.labelOf(agent)}):\n${refused.map(r => '- ' + r).join('\n')}`] : [])].join('\n\n'));
}
