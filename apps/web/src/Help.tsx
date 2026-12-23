import { hasFeature } from './features.ts';
import {useState} from 'react';
import {FeedbackDialog,type FeedbackTarget} from './FeedbackDialog.tsx';
import './help.css';

const allTopics=[
  ["Getting started","How do I start a session?","Choose a project at the top left. Select the pencil beside Chat, choose agents and select Start session. Describe the outcome you want. Type @ to address specific agents.","Add a search box to the task list and test it with an empty list."],
  ["Session","How do I find work that needs my attention?","Select Needs you above the session list. One waiting session opens directly. If several are waiting, choose one from the filtered list. Select Show all to clear the filter. Activity lists questions and requests across the project. Choose Answer or Review to jump to the message in chat."],
  ["Getting started","Where do I find my work?","Chat contains your sessions. Task Board organizes planned work. Activity shows what is happening across sessions and who needs you. Shared Files lists uploads. Automation manages scheduled and unattended work."],
  ["Session","What are the tabs above chat?","Workstations shows who is running, what they’re working on and their remaining allowance. Codex and GPT share the ChatGPT allowance. Reviews appears for queued, active or recorded reviews. Open it to see findings, changes requested and review history. Jobs shows job runs and scheduled work for this session. For a run that ended with blockers, open View blockers in Project activity. Checklist appears when there are steps to track. Timeline shows runs, handoffs, approvals and notices in time order."],
  ["Session","How do I answer a question or handle an approval?","Answer in the chat. For a single choice, selecting an option sends it immediately. To write your own reply, type in Other and press Enter or select Send custom answer. For several questions, answer them all before pressing Enter in Other or selecting Send answer. For an access request, review the folder before allowing access or denying it."],
  ["Team","How do I change agents or the lead in an existing session?","Select the agent names at the top of Chat or choose Session agents from the … menu. Choose participants, one lead and any roles, then Save. Type @ to direct one message to someone else. The lead coordinates the team. Change default roles in Settings → Team & Roles."],
  ["Team","Why can’t I start a session?","Connect a chat agent in Settings → Agents. Provider account setup alone doesn’t enable chat. In Settings → Project access, check the project name and review which agents can receive messages and access files. Return to Chat when ready."],
  ["Editing","When can agents edit files?","Check the folder in Project settings and each agent’s file access in Project access. Claude and Codex can edit when permitted. Set standing instructions in Agent Instructions & Memory. For a review without edits, say so in your request."],
  ["Task Board","How do I find and start a task?","Search open tasks in the session sidebar or open Task Board. Move a task from Backlog to To do to notify the lead. Check the session before retrying interrupted work. If Retry is offered beside To do, use it to notify the lead again."],
  ["Troubleshooting","How do I reconnect an agent?","Open Settings → Agents and check the connection. Sign in if prompted. Check Usage for the remaining allowance and review the last response before retrying."],
  ['Session','How do I choose a model or effort?', 'Select the gear beside the message box (Models & Modes). It shows model and effort options for the selected agents. Choose Use Settings to follow the defaults from Settings → Agents.'],
  ['Instructions','Where do I set rules for the agents?', 'Open Settings → Agent Instructions & Memory (search for rules, notes, MADS.md, AGENTS.md or CLAUDE.md). MADS.md is shared memory every agent gets through MADS; its Team guidance section goes with every turn. AGENTS.md is read by Codex and CLAUDE.md by Claude Code; MADS sends both to GPT. They are your project files, so changes apply on the next turn without a MADS update.'],
  ['Troubleshooting','Why has work stopped?', 'Check the latest reply for a question, a failed run or an unmet dependency. Open the task to read its progress note. Check Settings → Agents for a disconnected account and Usage for remaining allowance. If a message is queued, check which agent is still replying before resending it.'],
  ['Messages','How do I format a message, and what can replies show?', 'The message box formats Markdown as you type (bold, lists, code, quotes). Choose + → Formatting for commands and shortcuts. Ctrl+B adds bold, Ctrl+I adds italics and Ctrl+Shift+U shows the Markdown source. Replies can show highlighted code, tables, callouts, math, diagrams (mermaid), graphs (dot), charts (vega-lite), diffs, data (json, yaml, csv), music (abc) and color palettes. Every block has Source, Copy and Expand. Showing a block never runs anything. Settings → Appearance has switches for formatting, highlighting, wrapping, line numbers and diagrams.','Try: a fenced block that starts with three backticks and the word mermaid.'],
  ['Messages','How do I mark up an image?', 'Open an image, or select Annotate on a picture waiting to be sent, to draw on it: pen, highlighter, arrow, line, box, circle, text and numbered markers. Undo works until you close it. Attach annotated image adds the marked-up picture to your message; nothing is sent until you send it. The original file is never changed. Copy image and Save a copy are there too.'],
  ['Files','How do I share files across sessions?', 'Select + and upload a file or choose one under Shared Files. Open Shared Files in the same project to find it again. Name the file in a later session so the agent knows which one to use. Project memory in MADS.md is for guidance that should carry across sessions.'],
  ['Automation','How do I schedule work?', 'Open Automation and choose Add schedule. Pick the days and time, then add a prompt, tasks or both. Save the schedule and leave MADS running. You can switch projects. Open the run’s session to see what happened.', 'Schedule a weekly build for Friday at 7 AM.'],
  ['Usage','What do the usage bars mean?', 'The bars show how much allowance remains. Open Usage for details and reset information when available. Codex and GPT can share a plan. Unknown means MADS has no current figure.'],
];
// Free has no Task Board, Activity, Jobs, Checklist or Automation, so its Help leaves them out.
const freeText=(text:string)=>text
  .replace(' Task Board organizes planned work. Activity shows what is happening across sessions and who needs you.','')
  .replace(' Automation manages scheduled and unattended work.','')
  .replace(' Activity lists questions and requests across the project. Choose Answer or Review to jump to the message in chat.','')
  .replace(' Jobs shows job runs and scheduled work for this session. For a run that ended with blockers, open View blockers in Project activity. Checklist appears when there are steps to track.','')
  .replace(', a failed run or an unmet dependency. Open the task to read its progress note.',' or a failed run.');
export const helpTopics=()=>hasFeature('board')&&hasFeature('automation') ? allTopics
  : allTopics.filter(([category])=>category!=='Task Board'&&category!=='Automation').map(topic=>topic.map(freeText));

export function Help({state,setup,chat}:{state:any;setup:()=>void;chat:()=>void}){
  const [query,search]=useState('');
  const [target,feedback]=useState<FeedbackTarget>();
  const words=query.trim().toLowerCase().split(/\s+/);
  const matches=helpTopics().filter(t=>words.every(w=>t.join(' ').toLowerCase().includes(w)));
  return <main className="main setup" aria-label="Help">
    <div className="help-guide">
      <header><h1>Help</h1><button onClick={chat}>Return to session</button></header>
      <input type="search" aria-label="Search help" placeholder="Search help topics" value={query} onChange={e=>search(e.currentTarget.value)}/>
      {!matches.length&&<p role="status">No topics found. <button onClick={()=>search('')}>Show all topics</button></p>}
      {matches.map(([category,title,answer,example])=>
        <details key={title+!!query.trim()} open={query.trim()?true:undefined}>
          <summary>{title}<small>{category}</small></summary>
          <p>{answer}</p>{example&&<blockquote>{example}</blockquote>}
        </details>)}
      <footer>
        <button onClick={setup}>Setup and connections</button>
        <button onClick={()=>feedback({kind:'Report a problem'})}>Report a problem</button>
        <button onClick={()=>feedback({kind:'Request a feature'})}>Request a feature</button>
      </footer>
      {target&&<FeedbackDialog target={target} version={state.release?.version} support={state.links?.report??state.links?.support} close={()=>feedback(undefined)}/>}
    </div>
  </main>;
}
