// MADS connector: lets the owner's local Claude Code sessions watch MADS and, if the owner allows,
// start conversations and post messages, without the app window. The window sign-in stays as it is; this is a separate,
// owner-switched door with a token kept in a file in the user's own data folder (connector.json).
// Modes: off (default), read (status, conversations, board), post (read + new conversations and messages).
// Never: settings or answering access cards. Post mode can set an agent's project access
// (on, sharing, files, web) through /projects/:id/agent-access; never billed extra usage.
import fs from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Store } from './store.ts';

export type ConnectorMode = 'off' | 'read' | 'post';
export const CONNECTOR_MODES: ConnectorMode[] = ['off', 'read', 'post'];
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export class Connector {
  private store: Store; private file: string; port = 0;
  constructor(store: Store, file: string) { this.store = store; this.file = file; }

  mode(): ConnectorMode { const m = this.store.getSetting('connector:mode') as ConnectorMode | null; return m && CONNECTOR_MODES.includes(m) ? m : 'off'; }

  /** The owner switches the connector. Any change issues a new token (the old one stops working at once). */
  setMode(mode: ConnectorMode) {
    if (!CONNECTOR_MODES.includes(mode)) throw new Error('mode must be off, read or post');
    this.store.setSetting('connector:mode', mode);
    if (mode === 'off') { this.store.run(`DELETE FROM settings WHERE key = 'connector:hash'`); try { fs.rmSync(this.file, { force: true }); } catch {} return; }
    const token = randomBytes(32).toString('base64url');
    this.store.setSetting('connector:hash', hash(token));
    this.write(token);
  }

  /** At startup: keep the token in the file if it still matches, and record the current port. */
  refresh(port: number) {
    this.port = port;
    if (this.mode() === 'off') { try { fs.rmSync(this.file, { force: true }); } catch {} return; }
    let token = '';
    try { token = JSON.parse(fs.readFileSync(this.file, 'utf8')).token ?? ''; } catch {}
    if (!token || hash(token) !== this.store.getSetting('connector:hash')) { this.setMode(this.mode()); return; }
    this.write(token);
  }

  private write(token: string) {
    fs.writeFileSync(this.file, JSON.stringify({ port: this.port, token, mode: this.mode(), note: 'MADS connector token. Keep this file private; switch the connector off in MADS Settings to revoke it.' }, null, 2), { mode: 0o600 });
  }

  /** The mode a request's token grants, or 'off'. */
  check(token: string): ConnectorMode {
    const m = this.mode(); const h = this.store.getSetting('connector:hash');
    if (m === 'off' || !h || !token) return 'off';
    const a = Buffer.from(hash(token)), b = Buffer.from(h);
    return a.length === b.length && timingSafeEqual(a, b) ? m : 'off';
  }
}
