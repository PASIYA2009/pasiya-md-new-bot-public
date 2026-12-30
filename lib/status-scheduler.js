// Scheduled WhatsApp status posting. Job metadata is mirrored to Firebase;
// media files are kept under ./data/status-scheduled on the server's persistent disk.
import { mkdirSync, existsSync, unlinkSync } from 'fs';
import { readStore, writeStore, loadStore } from './store.js';
import { postStatus, watchStatusAcks } from './status-post.js';
import { currentSessionId, runInSession } from './session-context.js';

const key = () => `status_schedule_${currentSessionId()}`;
const getJobs = () => readStore(key(), { jobs: [] }).jobs || [];
const setJobs = (jobs) => writeStore(key(), { jobs });
export const listStatusSchedules = () => getJobs();
export function addStatusSchedule(job) { const jobs = getJobs(); jobs.push(job); setJobs(jobs); return job; }
export function cancelStatusSchedule(id) { const jobs = getJobs(); const found = jobs.find(j => j.id === id); if (!found) return false; setJobs(jobs.filter(j => j.id !== id)); try { unlinkSync(found.file); } catch {} return true; }

const busy = new Set();
async function runDue(sock) {
  const sid = currentSessionId();
  if (busy.has(sid)) return;
  busy.add(sid);
  try {
    for (const job of getJobs().filter(j => Number(j.at) <= Date.now())) {
      if (!existsSync(job.file)) {
        setJobs(getJobs().filter(j => j.id !== job.id));
        await sock.sendMessage(job.ownerJid, { text: `❌ Scheduled status ${job.id} was not posted: saved media file is missing. Please schedule it again.` }).catch(() => {});
        continue;
      }
      try {
        watchStatusAcks(sock);
        const r = await postStatus(sock, { file: job.file, kind: job.kind, caption: job.caption || '', sessionId: sid, selfJids: [job.selfJid].filter(Boolean), audience: job.audience, onProgress: async () => {} });
        setJobs(getJobs().filter(j => j.id !== job.id));
        try { unlinkSync(job.file); } catch {}
        await sock.sendMessage(job.ownerJid, { text: `${r.acked === false ? '⚠️ Scheduled status sent; WhatsApp did not confirm it.' : '✅ *SCHEDULED STATUS POSTED*'}\n\nID: ${job.id}\nContacts: ${job.audience.length}\nParts: ${r.parts}` }).catch(() => {});
      } catch (e) {
        console.error('[status scheduler]', e?.message || e);
        const updated = getJobs().map(j => j.id === job.id ? { ...j, at: Date.now() + 5 * 60 * 1000, tries: (j.tries || 0) + 1 } : j);
        setJobs(updated);
        await sock.sendMessage(job.ownerJid, { text: `⚠️ Scheduled status ${job.id} failed. I will retry in 5 minutes.\n${String(e?.message || e).slice(0, 180)}` }).catch(() => {});
      }
    }
  } finally { busy.delete(sid); }
}

let started = false;
export function startStatusScheduler(getSockets, wrapSock) {
  if (started) return;
  started = true;
  setInterval(() => {
    for (const { id, sock } of getSockets()) {
      runInSession({ id, ownerJid: () => '' }, async () => {
        await loadStore(key(), { jobs: [] });
        return runDue(wrapSock(sock, null));
      }).catch(e => console.error('Status scheduler error:', e?.message || e));
    }
  }, 5000).unref?.();
}
