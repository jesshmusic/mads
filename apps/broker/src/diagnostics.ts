// Shared by the renderer (including legacy messages) and the local connector.
// Never forward arbitrary provider text, commands, paths, prompts, URLs or account identifiers.
const rules: [RegExp,string,string,string][] = [
  [/Unconfirmed Team edits/i,'Interrupted edit','An earlier edit stopped before confirming its result.','You can review the interruption in the original conversation and keep chatting.'],
  [/sandbox|managed networking|restricted token/i,'Sandbox','The provider could not enforce the workspace restrictions.','Check the Windows sandbox setup and retry with the same permissions.'],
  [/spawn|createprocess|process startup|executable|ENOENT.*(?:codex|claude)|CLI not found/i,'Process startup','The agent process could not start.','Check the CLI installation and Windows execution permissions.'],
  [/working directory|project folder and configured|cwd|can.t find the project folder|ENOTDIR/i,'Working directory','The project or agent folder cannot be opened.','Check the folder in Settings → Projects and the configured agent subfolder.'],
  [/401\b|unauthenticated|authentication|not signed|not logged|sign.in required|log in again|invalid.grant|token expired/i,'Authentication','The provider rejected the sign-in.','Sign in again in Settings → Agents.'],
  [/usage limit|quota|rate.limit|limit is used up|429\b|allowance|credits exhausted/i,'Usage limit','The provider has reached a usage limit.','Wait for the reset or choose an agent on a different plan.'],
  [/another editor|workspace conflict|submission is running|(?:Agent Tasks|Automation) is active|conflicting edits/i,'Workspace conflict','Another operation has reserved this work.','Use Plan or wait for the active operation to finish. Check Automation before releasing any work.'],
  [/access|permission|sharing|revoked|editing is disabled|turned off|EACCES|EPERM|403\b|denied/i,'Permission','Project or command access was denied.','Check the agent’s project permissions or use Plan.'],
  [/model|reasoning.effort|unsupported effort/i,'Model compatibility','The requested model or reasoning effort could not be verified.','Check the project model policy against the available models.'],
  [/thread\/resume|resume thread/i,'Thread resumption','The previous thread could not be restored.','Retry in this conversation to rebuild context from its history.'],
  [/ECONN|ENOTFOUND|network|offline|connection (?:lost|failed|refused)|fetch failed/i,'Connection','The provider could not be reached.','Check connectivity and retry when the provider is reachable.'],
  [/lockdown|initialize|handshake|thread\/start|readiness|mcpServerStatus/i,'Agent initialization','The provider failed its startup checks.','Check the installed CLI version and tool restrictions in the broker log.'],
  [/unavailable|not available|not configured|not set up|503\b/i,'Provider unavailable','The agent is currently unavailable.','Check provider availability or choose another agent.'],
  [/tool|exec_command|command failed|exit code/i,'Tool execution','A requested tool failed.','Check the command and its output before retrying.'],
];
export function diagnose(error:unknown, rejected=false) {
  const raw=String(error??'');
  const [,category,summary,action]=rules.find(([match])=>match.test(raw)) ??
    (rejected || /not dispatched/i.test(raw)
      ? [null,'Broker rejection','MADS stopped the request before dispatch.','Review the mode and current project activity, then retry.']
      : [null,'Adapter error','The provider did not finish this reply.','Check any partial changes and the broker log before retrying.']);
  const phase = rejected ? 'Before dispatch' : /not dispatched/i.test(raw) ? 'Before provider turn' : 'Adapter';
  const markers = raw.match(/\b(?:EPERM|EACCES|ENOENT|ENOTDIR|EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|EPIPE|ETIMEDOUT|UND_ERR_[A-Z0-9_]+|401|403|429|503|thread\/resume|thread\/start|turn\/start|model\/list|managed networking|lockdown|app-server|model mismatch|another editor|Agent Tasks is active|submission is running|assignment reservation is active|unresolved reservation|editing is disabled|permissions? denied|spawn)\b/gi) ?? [];
  const known = [...new Set(markers)].slice(0,6).join(', ');
  return {category,summary,action,detail:[phase,known || category].join(' · ')};
}
