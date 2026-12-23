// Attachments and project files (moved out of core.ts unchanged).
import type { Broker } from './core.ts';
import { BadRequest, type AttachmentRef, type PostMessage } from './contracts.ts';
import path from 'node:path';
import { newId, nowIso, type MessageRow } from './store.ts';
import fs from 'node:fs';
import { attachmentMetadata, validateAttachmentPath, ATTACH_TEXT_MAX, ATTACH_IMAGE_EACH_MAX, decodeAttachmentText, ATTACH_FIXTURE_MAX } from './attachments.ts';
import { sha } from './pathUtil.ts';

export const ATTACH_MAX = 20 << 20;
const IMAGE_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
export const TEXT_EXT = /\.(txt|md|json|csv|tsv|log|ini|cfg|toml|ya?ml|xml|html?|svg|css|js|mjs|cjs|ts|tsx|jsx|py|cs|cpp|c|h|hpp|sh|ps1|bat|usf|ush|uplugin|uproject|glsl|hlsl)$/i;
/** True when the bytes really are the image type the extension claims. */
export function imageMagicOk(ext: string, b: Buffer): boolean {
  if (ext === '.png') return b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (ext === '.jpg' || ext === '.jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (ext === '.gif') return b.subarray(0, 4).toString('latin1') === 'GIF8';
  if (ext === '.webp') return b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
  return false;
}
export const imageMime = (file: string) => IMAGE_EXT[path.extname(file).toLowerCase()];

/** Stores a file the owner attached (in the Studio's data folder). Images are checked against their real bytes. */
export function saveAttachment(b: Broker, conversationId: string, rawName: string, data: Buffer): Omit<AttachmentRef, 'path'> {
  b.conversation(conversationId);
  return storeFile(b, conversationId,rawName,data);
}

export function storeFile(b: Broker, conversationId:string,rawName:string,data:Buffer): Omit<AttachmentRef,'path'> {
  if (!data.length) throw new BadRequest('the file is empty');
  if (data.length > ATTACH_MAX) throw new BadRequest(`files are limited to ${ATTACH_MAX >> 20} MB`);
  const name = (path.basename(rawName || '').replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(-120)) || 'file';
  const ext = path.extname(name).toLowerCase();
  const image = !!IMAGE_EXT[ext] && imageMagicOk(ext, data);
  const kind: AttachmentRef['kind'] = image ? 'image' : TEXT_EXT.test(name) ? 'text' : 'file';
  const mime = image ? IMAGE_EXT[ext] : kind === 'text' ? 'text/plain' : 'application/octet-stream';
  const id = newId('att'); const dir = b.attachmentsDir(conversationId);
  const root = path.dirname(dir);
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) throw new BadRequest('Attachment storage is unavailable.');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new BadRequest('Attachment storage is unavailable.');
  const file = path.join(dir, `${id}-${name}`);
  fs.writeFileSync(file, data, { flag: 'wx' });
  b.store.run('INSERT INTO attachments (id, conversation_id, name, mime, kind, size, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, conversationId, name, mime, kind, data.length, file, nowIso());
  return { id, name, mime, kind, size: data.length };
}

export function library(b: Broker, pid:string, chat?:string, through=Number.MAX_SAFE_INTEGER) {
  b.project(pid);
  return b.store.all<AttachmentRef & {conversation_id:string; created_at:string; origin:string|null; task:string|null}>(`
    WITH sent AS (
      SELECT DISTINCT json_extract(j.value,'$.id') AS id FROM messages m
      JOIN conversations c ON c.id=m.conversation_id
      JOIN json_each(m.provenance,'$.attachments') j
      WHERE c.project_id=? AND m.sender='owner' AND m.status='completed'
        AND (c.id!=? OR m.seq<=?)
    )
    SELECT a.*, c.title origin, s.value task FROM attachments a
    LEFT JOIN conversations c ON c.id=a.conversation_id
    LEFT JOIN settings s ON s.key=?||a.id
    WHERE (c.project_id=? AND a.id IN (SELECT id FROM sent))
       OR a.conversation_id=? OR (c.id IS NULL AND s.key IS NOT NULL)
    ORDER BY a.created_at DESC,a.id`,pid,chat??'',through,'shared:'+pid+':',pid,b.projectBucket(pid));
}

export function projectFiles(b: Broker, pid:string) {
  const files=library(b, pid).map(a=>({...attachmentMetadata(a),created:a.created_at,origin:a.origin??b.store.getSetting('fileOrigin:'+pid+':'+a.id),task:a.task||undefined,creator:b.store.getSetting('creator:'+pid+':'+a.id)??'Owner'}));
  return {files,version:sha(JSON.stringify([pid,files.map(f=>f.id)]))};
}

export function saveProjectFile(b: Broker, pid:string,name:string,bytes:Buffer,task?:string) {
  b.project(pid);
  if(task && !b.hasTask(pid,task))throw new BadRequest('Task not found in this project.');
  const f=storeFile(b, b.projectBucket(pid),name,bytes);
  if(task)b.store.setSetting('shared:'+pid+':'+f.id,task);
  return f;
}

export function availableFile(b: Broker, conv:string,id:string) {
  const file=b.attachment(id);
  if(file?.conversation_id===conv)return file;
  return library(b, b.conversation(conv).project_id).find(a=>a.id===id);
}

export function checkedFile(b: Broker, id:string) {
  const f=b.attachment(id);
  if(!f || !/^[\w]+$/.test(f.conversation_id))return;
  try { validateAttachmentPath(b.attachmentsDir(f.conversation_id),f);return f; } catch { return; }
}

export function deleteProjectFiles(b: Broker, pid:string,version:string,target:string) {
  const snapshot=projectFiles(b, pid);
  if(snapshot.version!==version)throw new BadRequest('Shared files changed. Review the updated list first.');
  const files=snapshot.files.filter(f=>target==='all'||target===f.id);
  if(!files.length)throw new BadRequest('No matching shared files in this project.');
  const deleted:string[]=[], failed:string[]=[];
  for(const file of files){
    const a=b.attachment(file.id);
    if(!a || !/^\w+$/.test(a.conversation_id)){failed.push(file.name);continue;}
    const dir=b.attachmentsDir(a.conversation_id);
    if(path.resolve(a.path)!==path.join(dir,a.id+'-'+a.name) || path.dirname(a.path)!==dir){failed.push(file.name);continue;}
    try {
      // A prior interruption after unlink can leave a dangling record.
      // Only reconcile a genuinely missing file under its original directory.
      try{validateAttachmentPath(dir,a);fs.unlinkSync(a.path)}
      catch(e:any){if(e?.code!=='ENOENT')throw e}
      b.store.run('DELETE FROM attachments WHERE id=?',a.id);
      b.store.run('DELETE FROM settings WHERE key IN (?,?,?)','shared:'+pid+':'+a.id,'creator:'+pid+':'+a.id,'fileOrigin:'+pid+':'+a.id);
      deleted.push(a.id);
    } catch {failed.push(file.name);}
  }
  return {deleted,failed};
}

export function sentAttachments(b: Broker, conversationId: string, through = Number.MAX_SAFE_INTEGER, fileId?: string) {
  return b.store.all<AttachmentRef>(`SELECT a.* FROM messages m
    JOIN json_each(m.provenance, '$.attachments') link
    JOIN attachments a ON a.id = json_extract(link.value, '$.id') AND a.conversation_id = m.conversation_id
    WHERE m.conversation_id = ? AND m.sender = 'owner' AND m.status = 'completed' AND m.seq <= ?
      AND (? IS NULL OR a.id = ?)
    GROUP BY a.id ORDER BY MAX(m.seq) DESC, a.id`, conversationId, through, fileId ?? null, fileId ?? null);
}

export function listAttachments(b: Broker, conversationId: string) {
  b.conversation(conversationId);
  return library(b, b.conversation(conversationId).project_id).map(attachmentMetadata);
}

export function readSentAttachment(b: Broker, conversationId: string, fileId: string) {
  b.conversation(conversationId);
  const file = library(b, b.conversation(conversationId).project_id).find(a=>a.id===fileId);
  if (!file) return undefined;
  if ((file.kind === 'text' && file.size > ATTACH_TEXT_MAX) || (file.kind === 'image' && file.size > ATTACH_IMAGE_EACH_MAX) || file.kind === 'file')
    throw new BadRequest('Send UTF-8 text up to 500 KB or a supported image up to 7.5 MB.');
  let data: Buffer;
  try {
    validateAttachmentPath(b.attachmentsDir(file.conversation_id), file);
    data = fs.readFileSync(file.path);
  } catch { throw new BadRequest('File missing or changed. Ask the owner to attach it again.'); }
  if (data.length !== file.size) throw new BadRequest('File missing or changed. Ask the owner to attach it again.');
  if (file.kind === 'text') return { ...attachmentMetadata(file), text: decodeAttachmentText(data) };
  if (imageMime(file.name) !== file.mime || !imageMagicOk(path.extname(file.name).toLowerCase(), data))
    throw new BadRequest('Image missing or changed. Ask the owner to attach it again.');
  return { ...attachmentMetadata(file), data: data.toString('base64') };
}

export function postAttachmentFixture(b: Broker, conversationId: string, input: any) {
  b.conversation(conversationId);
  if (b.unattended(conversationId)) throw new BadRequest('Use a conversation with Away mode off.');
  const { recipient, body, filename, text, requestId } = input ?? {};
  if ((recipient !== 'codex' && recipient !== 'gpt') || typeof body !== 'string' || !body.trim() || body.length > 8_000 ||
      typeof filename !== 'string' || !/^[\w][\w. ()-]{0,119}$/.test(filename) || !TEXT_EXT.test(filename) ||
      typeof text !== 'string' || !text.length || text.includes('\0') || Buffer.byteLength(text) > ATTACH_FIXTURE_MAX ||
      Buffer.from(text).toString('utf8') !== text ||
      typeof requestId !== 'string' || !/^[\w.-]{1,96}$/.test(requestId))
    throw new BadRequest('Provide a Codex or GPT recipient, a message, a UTF-8 text filename and content up to 32 KB, and a unique requestId.');
  const key = 'conn-attachment-'+requestId;
  const message = '*Sent through the MADS connector.*\n\n'+body.trim();
  const previous = b.store.get<MessageRow>('SELECT * FROM messages WHERE idempotency_key = ?', conversationId+':'+key);
  const request = { body: message, recipients: [recipient], mode: 'direct', idempotencyKey: key,
    client: 'connector', codexMode: 'plan', claude: { mode: 'plan' } } satisfies PostMessage;
  if (previous) {
    const saved = attachmentsOf(b, previous)[0];
    const content = saved && readSentAttachment(b, conversationId, saved.id);
    if (!saved || saved.name !== filename || previous.body !== message || previous.recipients !== JSON.stringify([recipient]) ||
        !content || !('text' in content) || content.text !== text)
      throw new BadRequest('Request ID already used for a different attachment message.');
    const result = b.postOwnerMessage(conversationId, request);
    return { messageId: result.message.id, runs: result.runs, attachment: attachmentMetadata(saved) };
  }
  const attachment = saveAttachment(b, conversationId, filename, Buffer.from(text));
  try {
    const result = b.postOwnerMessage(conversationId, { ...request, attachments: [attachment.id] });
    return { messageId: result.message.id, runs: result.runs, attachment };
  } catch (error) {
    if (!sentAttachments(b, conversationId, undefined, attachment.id).length) {
      const stored = b.attachment(attachment.id)!;
      try {
        fs.unlinkSync(stored.path);
        b.store.run('DELETE FROM attachments WHERE id = ?', attachment.id);
      } catch { b.log('Could not clean up an unsent connector attachment.'); }
    }
    throw error;
  }
}

export function attachmentsOf(b: Broker, m: MessageRow | undefined): AttachmentRef[] {
  const ids: string[] = (JSON.parse(m?.provenance || '{}').attachments ?? []).map((a: any) => a.id);
  return m ? ids.flatMap(id => availableFile(b, m.conversation_id,id) ?? []) : [];
}
