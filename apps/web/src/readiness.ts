import { hasFeature } from './features.ts';
import {capacity,type Candidate,type Window} from '../../broker/src/routing.ts';

export function assessAgent(state:any,project:any,id:string) {
  const provider=state.providers?.find((item:any)=>item.id===id);
  const candidate:Candidate|undefined=project?.routing?.candidates?.find((item:Candidate)=>item.id===id);
  const access=project?.access?.[id];
  const shares=!!(access?.enabled && access.share && (id==='gpt'||project.folderless||access.files));
  const files=!!(candidate?.files??access?.files);
  const blocker=project?.missing?'Project folder unavailable':
    project && (!access?.enabled || !access.share)?'Sharing off':project && !shares?'No folder access':
    candidate?.block || (!provider?.ready?provider?.state||'Unavailable':candidate?.ready===false?'Unavailable':undefined);
  const busy=!!(candidate?.busy || state.activeRuns?.some((run:any)=>run.agent===id));
  const options=project?.routing?.options;
  const allowance=candidate && options?.enabled ? capacity(candidate,options) : undefined;
  const availabilityBlock=blocker || (busy?'Busy':allowance?.reserved?'Allowance reserved':undefined);
  const available=(id==='claude'||id==='codex') && !availabilityBlock;
  const implementsRole=!options?.enabled || (options.assignments.implementation.includes(id) &&
    (options.preset!=='Custom' || (id==='codex'?options.codexShare>0:options.codexShare<100)));
  const implementationBlock=availabilityBlock || (id==='gpt'?'Read-only source access':
    !implementsRole?'Excluded from automatic implementation':allowance?.specialist?'Allowance set aside for specialist work':
    id==='claude' && !project?.claudeWrites?'No file access':undefined);
  const chat=blocker || (busy?'Busy':candidate?.edit?'Can edit files':
    (files?'Read files':'Chat')+(hasFeature('board')?' · Task Board':''));
  return {shares,chat,available,availabilityBlock,canImplement:!implementationBlock,implementationBlock};
}

export function agentReadiness(state:any,project:any,id:string) {
  return assessAgent(state,project,id).chat;
}

export function remainingPercent(window?:Window){
  return window && Number.isFinite(window.remaining) && (!window.reset || window.reset>Date.now()) ? window.remaining : undefined;
}

export function remainingText(window?:Window){
  const remaining=remainingPercent(window);
  return remaining===undefined?'Usage unknown':Math.round(remaining)+'% remaining'+(window?.confidence==='inferred'?' · shared estimate':'');
}
