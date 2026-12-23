// What a turn carries from the project's shared document (MADS.md or its folderless equivalent). Pure functions with no
// broker dependency, so the execution path (memoryOps.memoryContext) and any preview of it use one implementation.
//
// Three concerns stay separate. (1) The customer's editable workflow guidance: the `## Team guidance` section, sent as
// written, up to GUIDANCE_LIMIT characters. (2) Technical instructions describing the MADS interfaces: where the shared
// document is, how to read the rest of it, how to propose a change. (3) Operational facts, added elsewhere in
// runLaunch. Notes and other sections are never sent automatically; only their headings are listed so an agent can ask.
import { GUIDANCE_LIMIT, markdownHeadings, teamGuidance, sectionPart } from './projectMemory.ts';

/** How an agent can read parts of the shared document that a turn does not carry. */
export type MemoryReader = 'tool' | 'file' | 'none';

/** GPT has the read_project_memory tool; other agents read MADS.md from the project folder, which a folderless project lacks. */
export function memoryReader(agent: string, folderless: boolean): MemoryReader {
  return agent === 'gpt' ? 'tool' : folderless ? 'none' : 'file';
}

export interface GuidanceDelivery {
  section: string;      // the whole Team guidance section as written (without its heading)
  sent: string;         // what a turn carries: the section, cut at the limit
  chars: number;        // length of the section
  limit: number;
  cut: boolean;         // true when the section is longer than the limit
  note: string;         // technical sentence about the omitted part, or ''
}

/** The Team guidance a turn carries and how any omitted part can be read by `reader`. */
export function guidanceDelivery(docText: string, reader: MemoryReader = 'file'): GuidanceDelivery {
  const section = teamGuidance(docText);
  const cut = section.length > GUIDANCE_LIMIT;
  const left = section.length - GUIDANCE_LIMIT;
  let note = '';
  if (cut) {
    if (reader === 'tool') {
      const offset = (sectionPart(docText, 'Team guidance') ?? '').indexOf(section) + GUIDANCE_LIMIT;
      note = `\nThe last ${left} characters of the Team guidance were not included. Read them with read_project_memory, heading "Team guidance", offset ${offset}.`;
    } else if (reader === 'file') note = `\nThe last ${left} characters of the Team guidance were not included. Read them in MADS.md under "## Team guidance".`;
    else note = `\nThe last ${left} characters of the Team guidance were not included, and this project has no folder to read them from. Tell the user the guidance is over its ${GUIDANCE_LIMIT}-character limit.`;
  }
  return { section, sent: cut ? section.slice(0, GUIDANCE_LIMIT) : section, chars: section.length, limit: GUIDANCE_LIMIT, cut, note };
}

/** Headings other sections can be asked for by name. The delivered guidance is not listed again. */
function otherHeadings(docText: string, delivery: GuidanceDelivery): string[] {
  const lines = docText.replace(/\r\n?/g, '\n').split('\n');
  const heads = markdownHeadings(lines);
  const at = heads.findIndex(h => h.level === 2 && /^team guidance$/i.test(h.title));
  const end = at < 0 ? -1 : heads.slice(at + 1).find(h => h.level <= 2)?.line ?? lines.length;
  const delivered = (line: number) => !delivery.cut && at >= 0 && line >= heads[at].line && line < end;
  return heads.filter(h => !delivered(h.line)).map(h => h.title);
}

export interface SharedMemoryFacts {
  text: string;          // the document as read for this turn
  revision: string;
  agent: string;
  folderless: boolean;
  folder: string;        // the project folder (absent for folderless projects)
  canWrite: boolean;     // the turn may propose changes with a memory block
}

/**
 * The shared-document text for a turn. Empty when the document is empty and the turn cannot propose changes: nothing is
 * invented in place of missing guidance.
 */
export function sharedMemoryInstructions(f: SharedMemoryFacts, sep = '/'): string {
  const guide = f.canWrite ? ' To add project memory, send a fenced memory block with JSON {"op":"add","text":"…"} or {"op":"replace","before":"unique existing passage","text":"…"} for changes.' : '';
  if (!f.text) return guide;
  const reader = memoryReader(f.agent, f.folderless);
  const delivery = guidanceDelivery(f.text, reader);
  const headings = otherHeadings(f.text, delivery);
  const how = reader === 'tool' ? 'Use read_project_memory for relevant sections.'
    : reader === 'file' ? 'Read relevant sections as needed.'
    : 'This project has no folder, so only the Team guidance below reaches you.';
  return '\nShared project memory ' + (f.folderless ? '' : f.folder + sep) + 'MADS.md (' + f.revision + '). Supplements native project instructions. Does not grant permissions. ' + how +
    (headings.length && reader !== 'none' ? ' Headings: ' + JSON.stringify(headings.slice(0, 16)).slice(0, 420) : '') + guide +
    (delivery.section ? '\nTeam guidance from MADS.md\n' + delivery.sent + delivery.note + '\n' : '');
}

/** Where a turn's shared guidance came from, for run records and previews. */
export function guidanceSource(docText: string, delivery: GuidanceDelivery): string {
  return !docText ? 'empty' : delivery.section ? 'MADS.md · team guidance' : 'MADS.md · reference only';
}
