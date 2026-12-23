// Read-only performance report for the MADS connector: what is slow or growing while the owner uses the app.
// Samples the broker's event loop, times the queries a chat load makes, sizes the busiest data and lists MADS's own Windows processes.
// It changes nothing and never reads message text out of the database (sizes only).
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { execFile } from 'node:child_process';
import type { Broker } from './core.ts';

export interface StreamInfo { conv: string; queuedBytes: number }
const ms = (n: number) => Math.round(n * 10) / 10;
const mb = (n: number) => Math.round(n / 1048576 * 10) / 10;

function mads(): Promise<{ count: number; totalMb: number; largestMb: number; processes: { pid: number; mb: number }[] } | { unavailable: string }> {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve({ unavailable: 'process list is Windows-only' });
    execFile('tasklist', ['/FI', 'IMAGENAME eq MADS.exe', '/FO', 'CSV', '/NH'], { timeout: 5000, windowsHide: true }, (err, out) => {
      if (err) return resolve({ unavailable: 'tasklist failed: ' + err.message });
      const rows = out.split(/\r?\n/).map(l => /^"MADS\.exe","(\d+)","[^"]*","\d+","([\d,.\s]+)\s*K"/i.exec(l)).filter(Boolean)
        .map(m => ({ pid: Number(m![1]), mb: mb(Number(m![2].replace(/[^\d]/g, '')) * 1024) })).sort((a, b) => b.mb - a.mb);
      resolve({ count: rows.length, totalMb: ms(rows.reduce((n, r) => n + r.mb, 0)), largestMb: rows[0]?.mb ?? 0, processes: rows.slice(0, 6) });
    });
  });
}

export async function performanceReport(b: Broker, o: { conversationId?: string; sampleMs?: number; streams: StreamInfo[] }) {
  const sample = Math.min(10000, Math.max(500, Math.floor(o.sampleMs ?? 2000)));
  const loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable();
  const procs = mads();
  await new Promise(r => setTimeout(r, sample));
  loop.disable();
  const mem = process.memoryUsage();
  const one = <T>(sql: string, ...a: unknown[]) => b.store.get<T>(sql, ...a);
  const time = <T>(f: () => T) => { const t = performance.now(); const v = f(); return { v, ms: ms(performance.now() - t) }; };

  const conv = o.conversationId ?? one<{ id: string }>('SELECT conversation_id id FROM messages ORDER BY created_at DESC LIMIT 1')?.id;
  const page = conv ? time(() => b.store.all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT 80', conv)) : undefined;
  const count = time(() => one<{ n: number }>('SELECT COUNT(*) n FROM events')!.n);
  const chat = conv ? {
    conversationId: conv, title: one<{ title: string }>('SELECT title FROM conversations WHERE id = ?', conv)?.title,
    ...one<{ messages: number; textKb: number; metadataKb: number }>(
      'SELECT COUNT(*) messages, CAST(COALESCE(SUM(LENGTH(body)),0)/1024 AS INT) textKb, CAST(COALESCE(SUM(LENGTH(provenance)),0)/1024 AS INT) metadataKb FROM messages WHERE conversation_id = ?', conv),
    events: one<{ n: number }>('SELECT COUNT(*) n FROM events WHERE conversation_id = ?', conv)?.n,
    eventsLastHour: one<{ n: number }>("SELECT COUNT(*) n FROM events WHERE conversation_id = ? AND created_at > ?", conv, new Date(Date.now() - 3600_000).toISOString())?.n,
    pageOf80LoadMs: page!.ms, activeRuns: one<{ n: number }>("SELECT COUNT(*) n FROM runs WHERE conversation_id = ? AND status IN ('queued','running')", conv)?.n,
    streams: o.streams.filter(s => s.conv === conv || s.conv === '*').length,
  } : undefined;
  const db = one<{ pages: number; size: number }>('SELECT (SELECT page_count FROM pragma_page_count) pages, (SELECT page_size FROM pragma_page_size) size');
  const desktop = await procs;
  const p99 = ms(loop.percentile(99) / 1e6), max = ms(loop.max / 1e6);
  const report = {
    sampledMs: sample,
    broker: { eventLoopDelayMs: { mean: ms(loop.mean / 1e6), p99, max }, rssMb: mb(mem.rss), heapUsedMb: mb(mem.heapUsed), externalMb: mb(mem.external), uptimeMin: Math.round(process.uptime() / 60) },
    database: { sizeMb: mb((db?.pages ?? 0) * (db?.size ?? 0)), messages: one<{ n: number }>('SELECT COUNT(*) n FROM messages')!.n, events: count.v, countEventsMs: count.ms },
    streams: { open: o.streams.length, largestQueueKb: Math.round(Math.max(0, ...o.streams.map(s => s.queuedBytes)) / 1024) },
    chat, desktopProcesses: desktop,
    findings: [] as string[],
  };
  const f = report.findings;
  if (p99 > 100) f.push(`The broker's event loop stalled up to ${max} ms (p99 ${p99} ms): something is blocking it.`);
  if (page && page.ms > 100) f.push(`Loading one page of the chat took ${page.ms} ms.`);
  if (chat && (chat.metadataKb ?? 0) > (chat.textKb ?? 0)) f.push(`This chat's metadata (${chat.metadataKb} KB) is larger than its text (${chat.textKb} KB).`);
  if (report.streams.largestQueueKb > 1024) f.push('A live stream has over 1 MB queued: a slow window is not keeping up.');
  if ('largestMb' in desktop && desktop.largestMb > 1500) f.push(`The largest MADS process is ${desktop.largestMb} MB (likely the window).`);
  if (!f.length) f.push('Nothing outside the normal range in this sample.');
  return report;
}
