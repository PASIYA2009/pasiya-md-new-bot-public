// Admin-only channel tools, driven from the Master Dashboard:
//   • follow a channel with the linked bots           (job: follow)
//   • react to ONE channel post with the linked bots  (job: react)  – emoji pack, each bot picks one at random
//   • vote in a channel poll with the linked bots     (job: poll)
//   • AUTO react: every new post of a channel is reacted to by the bots, with your emoji pack (config: channelauto)
// Several bot servers can share one Firebase. A job is split between the servers (alloc) and every server runs its own part;
// the dashboard shows the sum. "count" = how many bots to use (0 = all of them).
import { readStore, writeStore, loadStore } from './store.js';
import { fbGet, fbSet, fbDelete, encKey } from './firebase.js';
import { config } from '../config.js';
import { parseChannelLink, resolveChannel, followChannel, reactToChannelPost, voteChannelPoll, numericId } from './channels.js';

const SERVER_ID = String(process.env.SERVER_ID || process.env.RAILWAY_SERVICE_NAME || process.env.HOSTNAME || 'server-1').replace(/[^\w.-]/g, '_');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const AUTO = 'channelauto';

let getSockets = () => [];   // [{ id, phone, sock }]  injected by connection.js (no circular import)
export const initChannelTools = (fn) => { getSockets = fn; };

/* ───────────────────────── helpers ───────────────────────── */

export function cleanEmojis(list) {
  const arr = Array.isArray(list) ? list : String(list || '').split(/\s+/);
  const out = [];
  for (const e of arr.map((x) => String(x).trim()).filter(Boolean)) if (EMOJI_RE.test(e) && e.length <= 12 && !out.includes(e)) out.push(e);
  return out.slice(0, 12);
}
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

/* ───────────────────────── AUTO react (config shared by all servers through Firebase) ───────────────────────── */

export const getAuto = () => readStore(AUTO, { channels: {} }).channels || {};
export function setAuto(channels) { writeStore(AUTO, { channels }); }
let botsTotal = 0;
export async function refreshAuto() {
  await loadStore(AUTO, { channels: {} }).catch(() => {});
  try { const all = await fbGet('servers'); botsTotal = Object.values(all || {}).filter((s) => Date.now() - Number(s.at || 0) < 60000).reduce((n, s) => n + Number(s.bots || 0), 0); } catch {}
}

export async function addAuto(sock, link, emojis, count) {
  const { code } = parseChannelLink(link);
  const list = cleanEmojis(emojis);
  if (!list.length) throw new Error('Choose at least one emoji.');
  const ch = await resolveChannel(sock, code);
  const id = numericId(ch.jid);
  setAuto({ ...getAuto(), [id]: { id, jid: ch.jid, code, name: ch.name, emojis: list, count: Math.max(0, Math.min(500, Number(count) || 0)), enabled: true, at: Date.now() } });
  return { id, name: ch.name };
}
export function removeAuto(id) { const m = { ...getAuto() }; delete m[id]; setAuto(m); }
export function toggleAuto(id, enabled) { const m = { ...getAuto() }; if (m[id]) m[id] = { ...m[id], enabled: Boolean(enabled) }; setAuto(m); }

const reacted = new Set();
// Called for every channel post a bot receives (see handler.js).
export async function handleChannelPost(rawSock, message, jid, sessionId, legacyEmoji) {
  const id = numericId(jid);
  const cfg = getAuto()[id];
  let emoji = '';
  if (cfg?.enabled && cfg.emojis?.length) {
    if (cfg.count > 0 && botsTotal > cfg.count && Math.random() > cfg.count / botsTotal) return;   // only about "count" bots react
    emoji = pick(cfg.emojis);
  } else if (legacyEmoji) emoji = legacyEmoji;
  if (!emoji) return;
  const serverId = message.key.server_id || message.key.id;
  if (!serverId) return;
  const k = `${sessionId}:${id}:${serverId}`;
  if (reacted.has(k)) return;
  reacted.add(k); if (reacted.size > 3000) reacted.delete(reacted.values().next().value);
  await sleep(rnd(1500, 7000));
  try { await rawSock.newsletterReactMessage(jid, String(serverId), emoji); console.log(`💟 [${sessionId}] Channel ${id} post ${serverId} reacted ${emoji}`); }
  catch (e) { reacted.delete(k); console.error(`Channel auto react failed [${sessionId}]:`, e?.message || e); }
}

// Bots must follow the channel and keep a "live updates" subscription, or WhatsApp does not push new posts to them.
const followed = new Set(); const subscribedAt = new Map(); const liveFail = new Map();   // liveFail: after an error that channel is skipped for 10 min and the error is logged once
export async function keepChannelsLive() {
  const cfgs = Object.values(getAuto()).filter((c) => c.enabled);
  if (!cfgs.length) return;
  for (const { id: sid, sock } of getSockets()) {
    for (const c of cfgs) {
      const fk = `${sid}:${c.id}`;
      if (Date.now() < (liveFail.get(fk)?.until || 0)) continue;
      try {
        if (!followed.has(fk)) { try { await sock.newsletterFollow(c.jid); } catch (e) { if (!/already|subscri|exist/i.test(String(e?.message))) throw e; } followed.add(fk); await sleep(rnd(500, 1500)); }
        if (Date.now() - (subscribedAt.get(fk) || 0) > 3 * 60 * 1000) { subscribedAt.set(fk, Date.now()); await sock.subscribeNewsletterUpdates?.(c.jid); }
        if (liveFail.has(fk)) liveFail.delete(fk);
      } catch (e) {
        const f = liveFail.get(fk) || { n: 0 };
        f.n++; f.until = Date.now() + 10 * 60 * 1000; liveFail.set(fk, f);
        if (f.n === 1) console.error(`Channel live [${sid}/${c.id}]: ${String(e?.message || e).slice(0, 120)} (retry in 10 min, not logged again)`);
      }
    }
  }
}

/* ───────────────────────── JOBS (follow / react / poll) ───────────────────────── */

// bots whose owner typed ".creact join"
const joined = ({ id }) => readStore(id === config.sessionId ? 'settings' : `settings_${id}`, {}).creactJoin === true;
let poolSaved = '';
async function publishPool() {   // every server tells the others how many of its bots joined
  const n = getSockets().filter(joined).length;
  const mark = `${n}:${Math.floor(Date.now() / 60000)}`;
  if (mark === poolSaved) return;
  await fbSet(`creactPool/${encKey(SERVER_ID)}`, { id: SERVER_ID, bots: n, at: Date.now() });
  poolSaved = mark;
}

const running = new Set();
const jobPath = (id) => `adminJobs/${id}`;

export async function createJob({ type, link, emojis, option, optionText, count, joinedOnly = false }) {
  if (!['follow', 'react', 'poll'].includes(type)) throw new Error('Unknown job type.');
  const p = parseChannelLink(link);
  if (type !== 'follow' && !p.postId) throw new Error('This needs a POST link: https://whatsapp.com/channel/CODE/123 (open the post ➜ Share ➜ Copy link).');
  const list = cleanEmojis(emojis);
  if (type === 'react' && !list.length) throw new Error('Choose at least one emoji.');
  const opt = Number(option);
  if (type === 'poll' && !(Number.isInteger(opt) && opt >= 1 && opt <= 12)) throw new Error('Choose the poll option number (1-12).');
  const want = Math.max(0, Math.min(1000, Number(count) || 0));

  // split the wanted number of bots between the servers
  let servers = [];
  if (joinedOnly) await publishPool().catch(() => {});
  try { servers = Object.values((await fbGet(joinedOnly ? 'creactPool' : 'servers')) || {}).filter((s) => Date.now() - Number(s.at || 0) < (joinedOnly ? 150000 : 60000) && Number(s.bots || 0) > 0); } catch {}
  const local = joinedOnly ? getSockets().filter(joined).length : getSockets().length;
  if (!servers.length && local) servers = [{ id: SERVER_ID, bots: local, priority: 1 }];
  if (!servers.length) throw new Error(joinedOnly ? 'No bot has joined yet. Bot owners can join with .creact join' : 'No bot is online right now.');
  servers.sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100));
  let left = want || Infinity; const alloc = {};
  for (const s of servers) { const n = Math.min(Number(s.bots), left); if (n > 0) alloc[encKey(s.id)] = n; left -= n; if (left <= 0) break; }
  const total = Object.values(alloc).reduce((a, b) => a + b, 0);
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const job = { id, type, link: p.url, emojis: list, option: opt || 0, optionText: String(optionText || '').slice(0, 200), count: want, joinedOnly: Boolean(joinedOnly), alloc, planned: total, createdAt: Date.now() };
  await fbSet(jobPath(id), job);
  return job;
}

export async function getJob(id) {
  const job = await fbGet(jobPath(String(id).replace(/[^\w-]/g, '')));
  if (!job) return null;
  const results = Object.values(job.results || {});
  const sum = (k) => results.reduce((n, r) => n + Number(r[k] || 0), 0);
  const servers = Object.keys(job.alloc || {}).length;
  return { id: job.id, type: job.type, link: job.link, planned: job.planned, ok: sum('ok'), failed: sum('failed'), finished: results.filter((r) => r.state === 'done').length >= servers,
    errors: results.flatMap((r) => r.errors || []).slice(0, 8), createdAt: job.createdAt };
}

async function runJob(job, quota) {
  const key = encKey(SERVER_ID);
  const sockets = shuffle(job.joinedOnly ? getSockets().filter(joined) : getSockets()).slice(0, quota);
  const res = { server: SERVER_ID, state: 'running', ok: 0, failed: 0, errors: [], startedAt: Date.now() };
  await fbSet(`${jobPath(job.id)}/results/${key}`, res).catch(() => {});
  for (const { id, sock } of sockets) {
    try {
      if (job.type === 'follow') await followChannel(sock, job.link);
      else if (job.type === 'react') await reactToChannelPost(sock, job.link, pick(job.emojis));
      else await voteChannelPoll(sock, job.link, job.option, job.optionText);
      res.ok++;
    } catch (e) {
      res.failed++;
      const msg = String(e?.message || e).slice(0, 140);
      if (res.errors.length < 4 && !res.errors.includes(msg)) res.errors.push(msg);
      if (job.type === 'poll' && /has only/i.test(msg)) break;   // same answer for every bot
    }
    await sleep(rnd(900, 2600));   // human-like pace, protects the numbers
  }
  res.state = 'done'; res.finishedAt = Date.now();
  await fbSet(`${jobPath(job.id)}/results/${key}`, res).catch(() => {});
}

let busy = false;
export async function processJobs() {
  if (busy) return; busy = true;
  try {
    await publishPool().catch(() => {});
    const jobs = await fbGet('adminJobs').catch(() => null);
    for (const job of Object.values(jobs || {})) {
      if (!job?.id) continue;
      if (Date.now() - Number(job.createdAt || 0) > 3600 * 1000) { fbDelete(jobPath(job.id)).catch(() => {}); continue; }
      const key = encKey(SERVER_ID);
      const quota = Number(job.alloc?.[key] || 0);
      if (!quota || job.results?.[key] || running.has(job.id)) continue;
      running.add(job.id);
      try { await runJob(job, quota); } finally { running.delete(job.id); }
    }
  } finally { busy = false; }
}
