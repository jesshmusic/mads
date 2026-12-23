import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {Store} from './store.ts';

// Desktop supplies the packaged Electron version. In browser development use the repository version.
const version: string = process.env.STUDIO_APP_VERSION ||
  JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;

export interface ReleaseNotes { version:string; notes:{title:string;detail:string}[] }

/** What's new, newest first. Every version gets an entry, patches included: add one with each version bump (a test checks it). */
export const releases:ReleaseNotes[] = [
  {version:'0.2.4', notes:[
    {title:'Answers keep the team going', detail:'When you answer an agent\'s question, the work continues and the lead hears back. Agents stop after asking, so the question card appears right away.'},
    {title:'Cleaner replies', detail:'Questions, tasks and other actions no longer show as raw code while a reply is being written.'},
  ]},
  {version:'0.2.3', notes:[
    {title:'Schedules from any reply', detail:'Agents can still propose a schedule after you answer a question or reply to a message. They know today\'s date, and learn why a schedule was not accepted.'},
    {title:'One scheduler', detail:'Agents are told to schedule work only through MADS, so scheduled runs keep the team, the chat and the Task Board.'},
  ]},
  {version:'0.2.2', notes:[
    {title:'Send now sends everything', detail:'Replies, quotes, images, files and messages to several agents can reach agents that are already working.'},
  ]},
  {version:'0.2.1', notes:[
    {title:'Replies in the right order', detail:'When messages arrive while an agent is writing, its reply continues in a new bubble below them.'},
    {title:'Message actions stay in view', detail:'The toolbar on a long message stays visible while you scroll.'},
    {title:'No abandoned drafts', detail:'When Codex starts an answer over, the draft it dropped is removed.'},
  ]},
  {version:'0.2.0', notes:[
    {title:'More room for conversation', detail:'Workstations fit the current activity. Drag the divider to resize them, double-click to reset, or hide them from the session header. Answer access requests in chat.'},
    {title:'Write and review', detail:'Use + for files and formatting. Type Markdown directly, annotate images and inspect code, diagrams and tables in replies.'},
    {title:'Find open work', detail:'Search open tasks across In progress, To do and Backlog together. Filter Work by agent, task or status.'},
    {title:'Start with one agent', detail:'Add a connected agent directly during setup. A project folder is optional for chat.'},
    {title:'Settings shortcuts', detail:'Search for a setting and press Enter to open the first match. Press Esc to clear the search.'},
  ]},
];

export const currentRelease:ReleaseNotes = {version, notes:releases.find(r=>r.version===version)?.notes ?? []};

/**
 * MADS-071: what was seen is the notes, not only the version number. Development builds keep one version, so keying
 * on the version alone hid new notes after the first build. New notes show once on the next start; dismissal sticks.
 */
export function releaseKey(release:{version:string;notes:unknown}) {
  return 'releaseSeen:'+release.version+':'+createHash('sha256').update(JSON.stringify(release.notes)).digest('hex').slice(0,12);
}
/** Each version says whether it is new to this profile, so skipping updates still shows everything since the last one opened. */
export function releaseState(store:Store, release=currentRelease, all=releases) {
  const history=all.map(r=>({...r, unseen:store.getSetting(releaseKey(r)) !== 'yes'}));
  return {...release, history, unseen:!!release.notes.length && store.getSetting(releaseKey(release)) !== 'yes'};
}

export function markReleaseSeen(store:Store, all=releases) {
  for (const r of all) store.setSetting(releaseKey(r),'yes');
}
