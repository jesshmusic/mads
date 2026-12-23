type Agent = string;

// Composer mentions select recipients wherever the owner puts them. Keep
// agent-to-agent routing separate so discussing a teammate cannot start a loop.
function mentionText(body:string) {
  let fence='';
  return body.split('\n').map(line=>{
    const mark=line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if(fence){
      if(mark?.startsWith(fence) && line.trim()===mark)fence='';
      return '';
    }
    if(mark){fence=mark;return '';}
    if(/^\s*>/.test(line))return '';
    return line.replace(/`+[^`]*(?:`+|$)/g,' ');
  }).join('\n');
}

const token=/(?:^|[\s([{,;:!?&+])@([a-z0-9-]+)(?![\p{L}\p{N}\p{M}_@/\\-]|\.[\p{L}\p{N}])/giu;
const handles=new Set(['claude','codex','gpt','chatgpt','all']);

export function mentionFragment(text:string,caret:number){
  const prefix=text.slice(0,caret);
  const match=/(?:^|[\s([{,;:!?&+])@([a-z0-9-]*)$/i.exec(prefix);
  if(!match || !mentionText(prefix).endsWith('@'+match[1]))return null;
  return match[1];
}

// The owner's rule (2026-12-17), three cases: no mention goes to the lead; a complete mention of an agent in this
// session (what the suggestions insert) goes to that agent; anything else (incomplete, unknown, or an agent that is off
// here) is not a mention, so the message goes to the lead. Picking the wrong suggestion is the sender's choice.
export function resolveMentions(t:string, allowed:Agent[], available:Agent[], registered:readonly Agent[]=allowed) {
  const ids=Array.from(mentionText(t).matchAll(token),m=>m[1].toLowerCase()).filter(id=>handles.has(id) || registered.includes(id));
  const named = [...new Set(ids.filter(id=>id==='chatgpt' || allowed.includes(id)))] as Agent[];
  const recipients = ids.includes('all') ? [...new Set([...allowed.filter(id=>available.includes(id)), ...named])] : named;
  return recipients.length ? {denied:[] as Agent[], recipients} : null;
}
