// What a turn to one agent would carry from the project's shared guidance, for the instruction editor's preview. It
// reads the document the way a turn does (memoryOps.memoryContext) and uses the same extraction and clipping
// (instructionDelivery.guidanceDelivery); there is no second parser. It is a preview of the saved document now, not a
// record of any earlier turn. The rest of the prompt (technical MADS instructions, operational facts) is summarized
// in plain terms, never dumped.
import path from 'node:path';
import type { Broker } from './core.ts';
import { BadRequest } from './contracts.ts';
import { refusal } from './privacy.ts';
import { readDocument, MD_FILENAME } from './projectMemory.ts';
import { markdownHeadings } from './guidanceSection.ts';
import { guidanceDelivery, memoryReader, type MemoryReader } from './instructionDelivery.ts';
import { memory, memoryRoot, sharedMemoryAccess } from './memoryOps.ts';

export type PreviewState = 'delivered' | 'none' | 'withheld' | 'unavailable';

export interface GuidancePreview {
  agent: string;
  state: PreviewState;
  /** Plain-language explanation of the state. */
  reason: string;
  source: { folderless: boolean; file: string | null; location: string };
  /** The guidance text a turn carries (cut at the limit). Empty unless state is 'delivered'. */
  sent: string;
  chars: number;
  limit: number;
  cut: boolean;
  omitted: number;
  /** How the agent can read what a turn does not carry: its memory tool, the project file, or not at all. */
  reader: MemoryReader;
  /** Other sections of the shared document the agent can ask for by name. */
  headings: string[];
  /** The Rules and Notes that were not yet migrated are also sent, until the document is first saved. */
  legacyPending: boolean;
  /** Technical instructions MADS adds, described briefly. */
  technical: string[];
}

function technicalSummary(reader: MemoryReader, canWrite: boolean): string[] {
  const out = ['How to address other agents and the owner in this project.'];
  out.push(reader === 'tool' ? 'A tool to read other sections of the shared document by heading.'
    : reader === 'file' ? 'Where the shared document is, so the agent can read other sections.'
    : 'No way to read other sections, because this project has no folder.');
  if (canWrite) out.push('How to propose a change to the shared document.');
  out.push('How to receive files and attachments, and how the shared Task Board works.');
  out.push('Current facts such as the project name and selected settings. These do not grant permissions.');
  return out;
}

export function guidancePreview(b: Broker, id: string, agent: string): GuidancePreview {
  const p = b.project(id);
  if (!b.agentIds().includes(agent)) throw new BadRequest('Choose one of this project\'s agents.');
  const folderless = !!p.folderless;
  const reader = memoryReader(agent, folderless);
  const base = {
    agent, sent: '', chars: 0, limit: 0, cut: false, omitted: 0, reader, headings: [] as string[], legacyPending: false,
    source: { folderless, file: folderless ? null : path.join(p.root, MD_FILENAME),
      location: folderless ? 'Stored by MADS with this project (it has no folder).' : path.join(p.root, MD_FILENAME) },
    technical: technicalSummary(reader, b.canEdit(id, agent)),
  };
  if (!sharedMemoryAccess(b, p, agent))
    return { ...base, state: 'withheld', reason: (refusal(p, agent) ?? 'This agent does not receive this project\'s files.') + ' Nothing from the shared guidance is sent to it.' };
  let doc;
  try { doc = readDocument(b.store, id, memoryRoot(b, id), memory(b, id), false); }
  catch (e: any) { return { ...base, state: 'unavailable', reason: 'The shared guidance could not be read, so this agent receives none: ' + e.message }; }
  const d = guidanceDelivery(doc.text, reader);
  const headings = markdownHeadings(doc.text.replace(/\r\n?/g, '\n').split('\n')).map(h => h.title);
  const common = { ...base, chars: d.chars, limit: d.limit, cut: d.cut, omitted: d.cut ? d.chars - d.limit : 0, headings, legacyPending: doc.pending };
  if (!d.section) return { ...common, state: 'none', reason: doc.text.trim()
    ? 'There is no Team guidance section, so no guidance is sent. Other sections are listed for the agent and read on request.'
    : 'No guidance is set for this project, so none is sent and MADS adds nothing in its place.' };
  return { ...common, state: 'delivered', sent: d.sent, reason: d.cut
    ? `The guidance is ${d.chars.toLocaleString()} characters; a turn carries the first ${d.limit.toLocaleString()}. ` + (reader === 'tool' ? 'The agent can read the rest with its memory tool.' : reader === 'file' ? 'The agent can read the rest in the project folder.' : 'This project has no folder, so the rest is not available to this agent. Shorten the guidance.')
    : 'This text is sent at the start of every turn to this agent.' };
}
