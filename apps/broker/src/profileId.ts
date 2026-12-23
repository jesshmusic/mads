import { createHash } from 'node:crypto';
import path from 'node:path';

export function profileId(dir: string) {
  const name = path.resolve(dir);
  return createHash('sha256').update(process.platform === 'win32' ? name.toLowerCase() : name).digest('hex').slice(0, 12);
}
